import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryDatabase } from '../server/db.js';
import {
  fetchEmbeddings,
  gateRecallCandidates,
  loadGateConfig,
  syncEntityNeuralEmbeddings,
} from '../server/gate.js';
import { isHandoverMarkdownPath, seedIfEmpty, syncHandoverFile } from '../server/sync.js';

interface ToolCallPayload {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
}

interface HookInput {
  hookEventName?: string;
  conversationId?: string;
  workspacePaths?: string[];
  transcriptPath?: string;
  cwd?: string;
  lastUserInput?: string;
  invocationNum?: number;
  // PostToolUse fields
  toolCall?: ToolCallPayload;
  error?: string;
  // Stop fields
  executionNum?: number;
  terminationReason?: string;
  fullyIdle?: boolean;
  continuationActive?: boolean;
}

interface ConvHookState {
  lastQueryHash: string;
  turn: number;
  injectedAtTurn: Record<string, number>;
  lastMemoryWriteTurn?: number;
  lastMemoryPromptTurn?: number;
}

const TRIVIAL_INPUT_RE =
  /^(?:继续|好的|好|行|嗯|收到|谢谢|感谢|可以|没问题|明白了|了解|知道了|ok|okay|yes|no|sure|thanks|thx|continue|go|a|b|c|d|1|2|3|4|选[a-d1-4])[!！。.~～?？]*$/i;

const STOP_COOLDOWN_TURNS = 6;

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

function unquoteArg(val: unknown): string {
  if (val === undefined || val === null) return '';
  const raw = String(val).trim();
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed === 'string') return parsed.trim();
    } catch {
      return raw.slice(1, -1).trim();
    }
  }
  return raw;
}

function extractCleanUserRequest(raw: string): string {
  if (!raw) return '';
  const m = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const body = m ? m[1] : raw;
  return body.trim();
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
            lastMemoryWriteTurn: o.lastMemoryWriteTurn !== undefined ? Number(o.lastMemoryWriteTurn) : undefined,
            lastMemoryPromptTurn: o.lastMemoryPromptTurn !== undefined ? Number(o.lastMemoryPromptTurn) : undefined,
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
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    const keys = Object.keys(state);
    if (keys.length > 80) {
      for (const k of keys.slice(0, keys.length - 80)) delete state[k];
    }
    const tmp = `${statePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(state), 'utf-8');
    fs.renameSync(tmp, statePath);
  } catch {
    // ignore
  }
}

function detectProjectHint(
  workspacePaths: string[] = [],
  cwd = '',
  knownProjects: string[] = []
): string | undefined {
  const roots = [...workspacePaths, cwd].map((p) => (p ? path.normalize(p).trim() : '')).filter(Boolean);
  const first = roots[0] || '';
  const basenames = roots
    .map((r) => path.basename(r).trim())
    .filter((b) => b && !/^[A-Za-z]:?$/.test(b));
  const joinedLower = roots.join(' ').toLowerCase();

  // 1. Exact case-insensitive match on workspace folder basename
  for (const base of basenames) {
    const exact = knownProjects.find((p) => p.toLowerCase() === base.toLowerCase());
    if (exact) return exact;
  }

  // 2. Dynamic match against known projects in SQLite (no hardcoded private paths)
  let bestProj: string | undefined;
  let bestScore = 0;
  for (const proj of knownProjects) {
    const pLower = proj.toLowerCase();
    let score = 0;
    if (joinedLower.includes(pLower)) score = Math.max(score, 100 + pLower.length);
    for (const base of basenames) {
      const bLower = base.toLowerCase();
      if (bLower.length >= 2 && pLower.includes(bLower)) {
        score = Math.max(score, 80 + bLower.length);
      } else if (pLower.length >= 2 && bLower.includes(pLower)) {
        score = Math.max(score, 85 + pLower.length);
      }
    }
    // Check meaningful tokens inside known project name (e.g. "Antigravity 工具链" -> "antigravity")
    const projTokens = pLower.split(/[\s/_-]+/).filter((t) => t.length >= 2);
    for (const tok of projTokens) {
      if (basenames.some((b) => b.toLowerCase().includes(tok))) {
        score = Math.max(score, 60 + tok.length);
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestProj = proj;
    }
  }
  if (bestProj) return bestProj;

  if (first) {
    const base = path.basename(first).trim();
    if (base && !/^[A-Za-z]:?$/.test(base)) return base;
  }
  return undefined;
}

/**
 * Detect whether the user's query explicitly targets a specific project (cross-project override),
 * e.g. asking about `context-ring` / `memory-atlas` plugins while inside another workspace.
 */
function detectQueryProjectHint(query: string, knownProjects: string[]): string | undefined {
  const qLower = query.toLowerCase();
  if (!qLower) return undefined;

  // Direct mention of a known project name or distinctive ASCII slug
  for (const proj of knownProjects) {
    const pLower = proj.toLowerCase();
    if (pLower.length >= 2 && qLower.includes(pLower)) return proj;
    const asciiTokens = pLower.match(/[a-z][a-z0-9_-]{3,}/g) ?? [];
    for (const tok of asciiTokens) {
      if (qLower.includes(tok)) return proj;
    }
  }

  // Mentioning local plugin suite names maps to the toolchain project if present
  if (/(?:memory-atlas|context-ring|codex-bridge|exp-board|gpu-pilot|blind-eval|night-lab|compact-new|插件)/i.test(query)) {
    const toolProj = knownProjects.find((p) => /antigravity|工具链|plugin/i.test(p));
    if (toolProj) return toolProj;
  }
  return undefined;
}

function buildBudgetedXmlBlock(openTag: string, header: string, lines: string[], closeTag: string, maxChars: number): string {
  const kept: string[] = [];
  let len = openTag.length + header.length + closeTag.length + 4;
  for (const ln of lines) {
    if (len + ln.length + 1 > maxChars && kept.length > 0) break;
    const room = Math.max(40, maxChars - len - 1);
    const trimmed = ln.length > room ? ln.slice(0, room - 1) + '…' : ln;
    kept.push(trimmed);
    len += trimmed.length + 1;
  }
  return `${openTag}\n${header}\n${kept.join('\n')}\n${closeTag}`;
}

function isTrivialQuery(query: string): boolean {
  const q = query.trim();
  if (q.length < 4 || q.startsWith('/')) return true;
  if (TRIVIAL_INPUT_RE.test(q)) return true;
  return false;
}

interface TurnTranscriptSummary {
  calledMemoryTool: boolean;
  touchedHandoverDoc: boolean;
  editedFiles: boolean;
  finalModelResponse: string;
}

function inspectLatestTurnTranscript(transcriptPath?: string): TurnTranscriptSummary {
  const result: TurnTranscriptSummary = {
    calledMemoryTool: false,
    touchedHandoverDoc: false,
    editedFiles: false,
    finalModelResponse: '',
  };
  if (!transcriptPath) return result;

  try {
    if (!fs.existsSync(transcriptPath)) return result;
    const stat = fs.statSync(transcriptPath);
    if (!stat.isFile() || stat.size === 0) return result;

    const readBytes = Math.min(stat.size, 48 * 1024);
    const startOffset = Math.max(0, stat.size - readBytes);
    const fd = fs.openSync(transcriptPath, 'r');
    const buf = Buffer.alloc(readBytes);
    fs.readSync(fd, buf, 0, readBytes, startOffset);
    fs.closeSync(fd);

    const text = buf.toString('utf-8');
    const lines = text.split(/\r?\n/).filter(Boolean);
    // If we read from middle of file, skip potentially partial first line
    const cleanLines = startOffset > 0 ? lines.slice(1) : lines;

    const parsed: Record<string, unknown>[] = [];
    let lastUserIdx = -1;
    for (let i = 0; i < cleanLines.length; i++) {
      try {
        const obj = JSON.parse(cleanLines[i]) as Record<string, unknown>;
        parsed.push(obj);
        if (obj.type === 'USER_INPUT') {
          lastUserIdx = parsed.length - 1;
        }
      } catch {
        // ignore malformed line
      }
    }

    const turnSlice = lastUserIdx >= 0 ? parsed.slice(lastUserIdx + 1) : parsed;
    for (const step of turnSlice) {
      const rawStep = JSON.stringify(step);
      if (rawStep.includes('memory_remember') || rawStep.includes('memory_sync_workspace')) {
        result.calledMemoryTool = true;
      }
      if (rawStep.includes('精简交接摘要') && rawStep.includes('.md')) {
        result.touchedHandoverDoc = true;
      }
      if (Array.isArray(step.tool_calls)) {
        for (const tc of step.tool_calls as Record<string, unknown>[]) {
          const n = String(tc.name || '').toLowerCase();
          if (
            n === 'write_file' ||
            n === 'edit_file' ||
            n === 'write_to_file' ||
            n === 'replace_file_content' ||
            n === 'multi_replace_file_content'
          ) {
            result.editedFiles = true;
          }
        }
      }
      if (step.type === 'PLANNER_RESPONSE' && typeof step.content === 'string' && step.content.trim()) {
        result.finalModelResponse = step.content.trim();
      }
    }
  } catch {
    // ignore transcript read errors
  }

  return result;
}

function resolveHandoverPathFromToolCall(
  tc: ToolCallPayload | undefined,
  workspacePaths: string[] = [],
  cwd = ''
): string | null {
  if (!tc) return null;
  const args = tc.args ?? {};
  const directCandidates = [
    args.Path,
    args.TargetFile,
    args.path,
    args.filePath,
    args.target_file,
  ]
    .map(unquoteArg)
    .filter(Boolean);

  for (const p of directCandidates) {
    const resolved = path.isAbsolute(p) ? p : path.resolve(cwd || workspacePaths[0] || process.cwd(), p);
    if (isHandoverMarkdownPath(resolved) && fs.existsSync(resolved)) {
      return path.normalize(resolved);
    }
  }

  // Also catch shell-script writes to *_精简交接摘要.md inside run_command
  const cmdLine = unquoteArg(args.CommandLine ?? args.command);
  if (cmdLine && (cmdLine.includes('交接') || cmdLine.includes('摘要')) && cmdLine.includes('.md')) {
    const roots = Array.from(new Set([...workspacePaths, cwd].filter(Boolean)));
    const now = Date.now();
    for (const r of roots) {
      try {
        if (!fs.existsSync(r)) continue;
        for (const entry of fs.readdirSync(r, { withFileTypes: true })) {
          if (!entry.isFile() || !isHandoverMarkdownPath(entry.name)) continue;
          const full = path.join(r, entry.name);
          const mtime = fs.statSync(full).mtimeMs;
          if (now - mtime <= 15000) {
            return path.normalize(full);
          }
        }
      } catch {
        // ignore
      }
    }
  }

  return null;
}

function isMemoryWriteToolCall(tc: ToolCallPayload | undefined): boolean {
  if (!tc) return false;
  const name = String(tc.name || '').toLowerCase();
  if (name.includes('memory_remember') || name.includes('memory_sync_workspace')) return true;
  const args = tc.args ?? {};
  const mcpTool = unquoteArg(args.ToolName ?? args.toolName).toLowerCase();
  return mcpTool === 'memory_remember' || mcpTool === 'memory_sync_workspace';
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

  const event = input.hookEventName || '';
  const dataDir = getDataDir();
  const statePath = path.join(dataDir, 'hook_state.json');
  const convId = input.conversationId || 'default';

  // ── 1. PostToolUse Fast-Path: Auto-sync handover .md & track memory writes (<5ms when idle) ──
  if (event === 'PostToolUse') {
    if (input.error) {
      process.stdout.write('{}');
      return;
    }

    if (isMemoryWriteToolCall(input.toolCall)) {
      const allStates = loadHookState(statePath);
      const convState = allStates[convId] ?? { lastQueryHash: '', turn: 1, injectedAtTurn: {} };
      convState.lastMemoryWriteTurn = Math.max(1, convState.turn);
      convState.lastMemoryPromptTurn = convState.lastMemoryWriteTurn;
      allStates[convId] = convState;
      saveHookState(statePath, allStates);
      process.stdout.write('{}');
      return;
    }

    const handoverPath = resolveHandoverPathFromToolCall(input.toolCall, input.workspacePaths, input.cwd);
    if (handoverPath) {
      const db = new MemoryDatabase(dataDir);
      try {
        seedIfEmpty(db, input.workspacePaths ?? []);
        const res = syncHandoverFile(db, handoverPath);
        if (res.synced) {
          db.logActivity(
            'sync',
            res.docEntityId,
            path.basename(handoverPath),
            `自动去重同步交接摘要 (原子节点 ${res.upsertedAtoms} · 语义合并 ${res.mergedSimilar} · 归档旧项 ${res.archivedStale})`
          );
          const cfg = loadGateConfig(dataDir);
          await syncEntityNeuralEmbeddings(db, cfg, { maxBatch: 24, timeoutMs: 1200 }).catch(() => {});
        }
        const allStates = loadHookState(statePath);
        const convState = allStates[convId] ?? { lastQueryHash: '', turn: 1, injectedAtTurn: {} };
        convState.lastMemoryWriteTurn = Math.max(1, convState.turn);
        convState.lastMemoryPromptTurn = convState.lastMemoryWriteTurn;
        allStates[convId] = convState;
        saveHookState(statePath, allStates);
      } finally {
        db.close();
      }
    }

    process.stdout.write('{}');
    return;
  }

  // ── 2. Stop Gatekeeper (1A): High-signal decision / milestone catch with cooldown lock ──
  if (event === 'Stop') {
    // Never loop more than once per turn, and never interfere with errors/cancels
    if (
      input.continuationActive ||
      (input.executionNum ?? 0) > 0 ||
      Boolean(input.error) ||
      (input.terminationReason && input.terminationReason !== 'NO_TOOL_CALL')
    ) {
      process.stdout.write(JSON.stringify({ decision: 'allow' }));
      return;
    }

    const userQuery = extractCleanUserRequest(input.lastUserInput || '');
    if (!userQuery || userQuery.startsWith('/compact') || userQuery.startsWith('/memory-atlas')) {
      process.stdout.write(JSON.stringify({ decision: 'allow' }));
      return;
    }

    const allStates = loadHookState(statePath);
    const convState = allStates[convId] ?? { lastQueryHash: '', turn: 1, injectedAtTurn: {} };
    const currentTurn = Math.max(1, convState.turn);

    // Skip if memory was already written or prompted in this turn
    if (
      convState.lastMemoryWriteTurn === currentTurn ||
      convState.lastMemoryPromptTurn === currentTurn
    ) {
      process.stdout.write(JSON.stringify({ decision: 'allow' }));
      return;
    }

    const turnSummary = inspectLatestTurnTranscript(input.transcriptPath);
    if (turnSummary.calledMemoryTool || turnSummary.touchedHandoverDoc) {
      convState.lastMemoryWriteTurn = currentTurn;
      convState.lastMemoryPromptTurn = currentTurn;
      allStates[convId] = convState;
      saveHookState(statePath, allStates);
      process.stdout.write(JSON.stringify({ decision: 'allow' }));
      return;
    }

    const explicitRememberCmd =
      /(?:记住|记下|记入|写入|存进|同步到).{0,10}(?:星图|记忆|memory)/i.test(userQuery) ||
      /^(?:记住这个|把这(?:个|条)记下来)/.test(userQuery);

    const isExploratoryQuestion =
      !explicitRememberCmd &&
      (/[?？]$/.test(userQuery) ||
        /(?:有什么方案|哪个效果好|怎么实现|讲讲|为什么|怎么弄|是什么|能不能|要不要|对不对|是吗|吗[?？]?$)/.test(
          userQuery
        ));

    const explicitSignOff =
      !isExploratoryQuestion &&
      /(?:就按这个(?:方案|思路|来|定|办)|拍板|定稿|以后(?:统一|都)(?:按|用)|定死用|最终就选)/.test(userQuery) &&
      turnSummary.finalModelResponse.length >= 60;

    const isTierS = explicitRememberCmd || explicitSignOff;

    const turnsSincePrompt =
      convState.lastMemoryPromptTurn !== undefined
        ? currentTurn - convState.lastMemoryPromptTurn
        : STOP_COOLDOWN_TURNS + 1;

    const isTierA =
      !isExploratoryQuestion &&
      turnsSincePrompt >= STOP_COOLDOWN_TURNS &&
      turnSummary.editedFiles &&
      turnSummary.finalModelResponse.length >= 120 &&
      /(?:根因(?:是|在于)|踩坑|避坑|核心决策|架构升级|修复完成|实测通过|验证通过|闭环完成|最终参数|消融结果)/.test(
        turnSummary.finalModelResponse
      );

    if (isTierS || isTierA) {
      convState.lastMemoryPromptTurn = currentTurn;
      allStates[convId] = convState;
      saveHookState(statePath, allStates);
      process.stdout.write(
        JSON.stringify({
          decision: 'continue',
          reason:
            '[Memory Atlas 自动闭环守门] 检测到本轮已有明确拍板的方案、工程里程碑或关键避坑结论尚未写入星图。请立即调用一次 memory_remember（传 mergeSimilar: true 自动语义去重；若本轮结论取代了旧方案，传 supersedes: ["旧节点名称"] 自动归档旧记忆；若评估仅为一次性琐碎改动无需长期沉淀，直接一句话说明跳过即可），完成后简短收尾，切勿重复前文回答。',
        })
      );
      return;
    }

    process.stdout.write(JSON.stringify({ decision: 'allow' }));
    return;
  }

  // ── 3. SessionStart & PreInvocation: Recall from Memory Atlas ──
  const cfg = loadGateConfig(dataDir);
  const db = new MemoryDatabase(dataDir);
  seedIfEmpty(db, input.workspacePaths ?? []);
  const allActiveForHint = db.getAllEntities().filter((e) => e.status !== 'archived');
  const knownProjects = Array.from(new Set(allActiveForHint.map((e) => e.project).filter((p) => p && p !== '__global__')));
  const projectHint = detectProjectHint(input.workspacePaths, input.cwd, knownProjects);

  if (event === 'SessionStart') {
    const all = allActiveForHint.filter((e) => {
      if (e.entityType === 'project') return false;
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
        const pinDiff = (b.status === 'pinned' ? 1 : 0) - (a.status === 'pinned' ? 1 : 0);
        if (pinDiff !== 0) return pinDiff;
        if (b.importance !== a.importance) return b.importance - a.importance;
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      })
      .slice(0, 5);

    if (relevant.length === 0) {
      db.close();
      process.stdout.write('{}');
      return;
    }

    const lines = relevant.map((e) => {
      const obs = e.observations[0]?.content ? ` — ${e.observations[0].content.slice(0, 72)}` : '';
      return `- [${e.entityType}] ${e.name}: ${(e.summary || '').slice(0, 72)}${obs}`;
    });
    const msg = buildBudgetedXmlBlock(
      `<MEMORY_ATLAS_CONTEXT project="${projectHint || 'global'}">`,
      '以下为当前环境高度相关的核心长期记忆（已自动排除常驻规则，可用 memory_recall 深入检索或 open_memory_atlas 查看星图）：',
      lines,
      '</MEMORY_ATLAS_CONTEXT>',
      900
    );

    db.close();
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: msg,
            },
          },
        ],
      })
    );
    return;
  }

  if (event === 'PreInvocation') {
    const query = extractCleanUserRequest(input.lastUserInput || '');
    if (isTrivialQuery(query)) {
      db.close();
      process.stdout.write('{}');
      return;
    }

    const qHash = crypto.createHash('sha1').update(query).digest('hex').slice(0, 12);
    const allStates = loadHookState(statePath);
    const convState: ConvHookState = allStates[convId] ?? {
      lastQueryHash: '',
      turn: 0,
      injectedAtTurn: {},
    };

    if (convState.lastQueryHash === qHash) {
      db.close();
      process.stdout.write('{}');
      return;
    }

    convState.lastQueryHash = qHash;
    convState.turn += 1;

    // Cross-project override: if user explicitly asks about another project/plugin, don't force workspace bias
    const queryProjectHint = detectQueryProjectHint(query, knownProjects);
    const effectiveProjectHint = queryProjectHint || projectHint;
    const isCrossProjectQuery = Boolean(queryProjectHint && projectHint && queryProjectHint !== projectHint);

    // Optional local neural query embedding (~2ms when ONNX server is running; null fallback offline)
    const embedRes = await fetchEmbeddings(cfg, [query.slice(0, 260)], Math.min(600, cfg.timeoutMs));
    const queryNeuralVec = embedRes?.vectors[0] ?? null;
    const neuralModel = embedRes?.model ?? null;

    const rawHits = db.hybridSearch(query, {
      limit: 14,
      includeArchived: false,
      recordAccess: false,
      queryNeuralVec,
      neuralModel,
    });

    const scoredPool = rawHits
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
        if (effectiveProjectHint && h.entity.project === effectiveProjectHint) {
          adjusted += isCrossProjectQuery ? 0.09 : 0.06;
        }
        if (h.entity.name.startsWith('插件:') && !/插件|plugin|mcp/i.test(query)) {
          adjusted -= 0.1;
        }
        return { ...h, score: Number(adjusted.toFixed(4)) };
      });

    // Preserve up to 2 strong 1-hop graph neighbors alongside direct hits so reranker can evaluate them
    const directCandidates = scoredPool
      .filter((h) => !h.viaGraph && h.score >= 0.22)
      .sort((a, b) => b.score - a.score)
      .slice(0, 6);
    const graphCandidates = scoredPool
      .filter((h) => Boolean(h.viaGraph) && h.score >= 0.1)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2);
    const filtered = [...directCandidates, ...graphCandidates]
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);

    const gated = await gateRecallCandidates(query, filtered, cfg, effectiveProjectHint);

    if (gated.hits.length === 0) {
      allStates[convId] = convState;
      saveHookState(statePath, allStates);
      db.close();
      process.stdout.write('{}');
      return;
    }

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

    const msg = buildBudgetedXmlBlock(
      `<MEMORY_ATLAS_RECALL gate="${gated.usedEngine}">`,
      `自动唤起 ${gated.hits.length} 条高相关长期记忆：`,
      lines,
      '</MEMORY_ATLAS_RECALL>',
      960
    );

    db.close();
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: msg,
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
