import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryDatabase } from '../server/db.js';
import { gateRecallCandidates, loadGateConfig } from '../server/gate.js';
import { seedIfEmpty } from '../server/sync.js';

interface HookInput {
  hookEventName?: string;
  conversationId?: string;
  workspacePaths?: string[];
  cwd?: string;
  lastUserInput?: string;
  invocationNum?: number;
}

interface ConvHookState {
  lastQueryHash: string;
  turn: number;
  injectedAtTurn: Record<string, number>;
}

const TRIVIAL_INPUT_RE =
  /^(?:继续|好的|好|行|嗯|收到|谢谢|感谢|可以|没问题|明白了|了解|知道了|ok|okay|yes|no|sure|thanks|thx|continue|go|a|b|c|d|1|2|3|4|选[a-d1-4])[!！。.~～?？]*$/i;

function readStdin(): string {
  try {
    return fs.readFileSync(0, 'utf-8');
  } catch {
    return '';
  }
}

function getDataDir(): string {
  return (
    process.env.PLUGIN_DATA ||
    path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'memory-atlas')
  );
}

function loadHookState(statePath: string): Record<string, ConvHookState> {
  try {
    if (fs.existsSync(statePath)) {
      const raw = JSON.parse(fs.readFileSync(statePath, 'utf-8')) as Record<string, unknown>;
      const normalized: Record<string, ConvHookState> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'string') {
          normalized[k] = { lastQueryHash: v, turn: 1, injectedAtTurn: {} };
        } else if (v && typeof v === 'object') {
          const o = v as Partial<ConvHookState>;
          normalized[k] = {
            lastQueryHash: String(o.lastQueryHash || ''),
            turn: Number(o.turn || 0),
            injectedAtTurn: o.injectedAtTurn && typeof o.injectedAtTurn === 'object' ? o.injectedAtTurn : {},
          };
        }
      }
      return normalized;
    }
  } catch {
    // ignore
  }
  return {};
}

function saveHookState(statePath: string, state: Record<string, ConvHookState>): void {
  try {
    const keys = Object.keys(state);
    if (keys.length > 80) {
      for (const k of keys.slice(0, keys.length - 80)) delete state[k];
    }
    fs.writeFileSync(statePath, JSON.stringify(state), 'utf-8');
  } catch {
    // ignore
  }
}

function detectProjectHint(workspacePaths: string[] = [], cwd = ''): string | undefined {
  const first = (workspacePaths && workspacePaths[0]) || cwd || '';
  if (!first) return undefined;
  const base = path.basename(path.normalize(first)).trim();
  if (!base || /^[A-Za-z]:?$/.test(base)) return undefined;
  return base;
}

function isTrivialQuery(query: string): boolean {
  const q = query.trim();
  if (q.length < 4 || q.startsWith('/')) return true;
  if (TRIVIAL_INPUT_RE.test(q)) return true;
  return false;
}

async function main(): Promise<void> {
  const raw = readStdin().trim();
  if (!raw) {
    process.stdout.write('{}');
    return;
  }

  let input: HookInput;
  try {
    input = JSON.parse(raw);
  } catch {
    process.stdout.write('{}');
    return;
  }

  const dataDir = getDataDir();
  const cfg = loadGateConfig(dataDir);
  const db = new MemoryDatabase(dataDir);
  seedIfEmpty(db, input.workspacePaths ?? []);

  const event = input.hookEventName || '';
  const projectHint = detectProjectHint(input.workspacePaths, input.cwd);

  if (event === 'SessionStart') {
    const all = db.getAllEntities().filter((e) => {
      if (e.status === 'archived') return false;
      // Hard optimization #1: skip always-on rule nodes already injected by Antigravity
      if (cfg.skipRuleNodes && e.entityType === 'rule') return false;
      return true;
    });

    const relevant = all
      .filter(
        (e) =>
          (e.status === 'pinned' || e.importance >= 4) &&
          (!projectHint || e.project === projectHint || e.project === '__global__')
      )
      .sort((a, b) => {
        const pa = projectHint && a.project === projectHint ? 1 : 0;
        const pb = projectHint && b.project === projectHint ? 1 : 0;
        if (pa !== pb) return pb - pa;
        return b.importance - a.importance;
      })
      .slice(0, 5);

    if (relevant.length === 0) {
      db.close();
      process.stdout.write('{}');
      return;
    }

    const lines = relevant.map((e) => {
      const obs = e.observations[0]?.content ? ` — ${e.observations[0].content.slice(0, 88)}` : '';
      return `- [${e.entityType}] ${e.name}: ${(e.summary || '').slice(0, 88)}${obs}`;
    });
    const msg = `<MEMORY_ATLAS_CONTEXT project="${projectHint || 'global'}">\n以下为当前环境高度相关的核心长期记忆（已自动排除常驻规则，可用 memory_recall 深入检索或 open_memory_atlas 查看星图）：\n${lines.join('\n')}\n</MEMORY_ATLAS_CONTEXT>`;

    db.close();
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: msg.slice(0, 900),
            },
          },
        ],
      })
    );
    return;
  }

  if (event === 'PreInvocation') {
    const query = (input.lastUserInput || '').trim();
    // Hard optimization #3: trivial/short/confirmation input short-circuit
    if (isTrivialQuery(query)) {
      db.close();
      process.stdout.write('{}');
      return;
    }

    const convId = input.conversationId || 'default';
    const qHash = crypto.createHash('sha1').update(query).digest('hex').slice(0, 12);
    const statePath = path.join(dataDir, 'hook_state.json');
    const allStates = loadHookState(statePath);
    const convState: ConvHookState = allStates[convId] ?? {
      lastQueryHash: '',
      turn: 0,
      injectedAtTurn: {},
    };

    // Same user input across multi-step tool loop -> deduplicate immediately
    if (convState.lastQueryHash === qHash) {
      db.close();
      process.stdout.write('{}');
      return;
    }

    convState.lastQueryHash = qHash;
    convState.turn += 1;

    // Coarse hybrid recall pool (Top 12 before hard filters & System-One gate)
    const rawHits = db.hybridSearch(query, {
      limit: 12,
      includeArchived: false,
      recordAccess: false,
    });

    // Hard optimizations #1 (skip rule), #2 (session cooldown), #4 (workspace project boost)
    const filtered = rawHits
      .filter((h) => {
        if (cfg.skipRuleNodes && h.entity.entityType === 'rule') return false;
        const lastTurn = convState.injectedAtTurn[h.entity.id];
        if (lastTurn !== undefined && convState.turn - lastTurn < cfg.cooldownTurns) {
          return false;
        }
        return true;
      })
      .map((h) => {
        let adjusted = h.score;
        if (projectHint && h.entity.project === projectHint) adjusted += 0.07;
        // Slightly dampen self-referential plugin meta card unless user explicitly searches plugin internals
        if (h.entity.name.startsWith('插件:') && !/插件|plugin|mcp/i.test(query)) {
          adjusted -= 0.1;
        }
        return { ...h, score: Number(adjusted.toFixed(4)) };
      })
      .filter((h) => h.score >= 0.24)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);

    const gated = await gateRecallCandidates(query, filtered, cfg, projectHint);

    if (gated.hits.length === 0) {
      allStates[convId] = convState;
      saveHookState(statePath, allStates);
      db.close();
      process.stdout.write('{}');
      return;
    }

    // Record injected entity turns for session cooldown & real recall analytics
    for (const h of gated.hits) {
      convState.injectedAtTurn[h.entity.id] = convState.turn;
    }
    allStates[convId] = convState;
    saveHookState(statePath, allStates);
    db.recordRecalls(
      gated.hits.map((h) => h.entity.id),
      query
    );

    const lines = gated.hits.map((h) => {
      const e = h.entity;
      const obs = (h.matchedObservations[0] || e.observations[0]?.content || '').slice(0, 105);
      const summary = (e.summary || '').slice(0, 115);
      const isDup = Boolean(obs && summary && (summary.includes(obs.slice(0, 24)) || obs.includes(summary.slice(0, 24))));
      const rel = h.neighbors[0]
        ? ` | 关联: ${h.neighbors[0].relationType} ${h.neighbors[0].entityName}`
        : '';
      const body = summary ? (obs && !isDup ? `${summary} (${obs})` : summary) : obs;
      return `- [${e.entityType}|${e.project}] ${e.name}: ${body}${rel}`;
    });

    const msg = `<MEMORY_ATLAS_RECALL gate="${gated.usedEngine}">\n自动唤起 ${gated.hits.length} 条高相关长期记忆：\n${lines.join('\n')}\n</MEMORY_ATLAS_RECALL>`;

    db.close();
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: msg.slice(0, 950),
            },
          },
        ],
      })
    );
    return;
  }

  db.close();
  process.stdout.write('{}');
}

main().catch(() => {
  process.stdout.write('{}');
});
