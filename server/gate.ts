import fs from 'node:fs';
import path from 'node:path';
import type {
  GateConfig,
  GateProvider,
  GatePublicConfig,
  GateTestResult,
  MemoryEntity,
  SearchHit,
} from '../shared/types.js';

const DEFAULT_CONFIG: GateConfig = {
  provider: 'off',
  baseUrl: 'http://127.0.0.1:8788/v1/rerank',
  model: 'bge-reranker-base-int8',
  apiKey: '',
  timeoutMs: 1500,
  rerankThreshold: 0.55,
  skipRuleNodes: true,
  cooldownTurns: 4,
  autoLinkOnWrite: true,
  disabledProjects: [],
};

function configPathOf(dataDir: string): string {
  return path.join(dataDir, 'gate_config.json');
}

function maskKey(key: string): string {
  const k = key.trim();
  if (!k) return '';
  if (k.length <= 8) return '****';
  return `${k.slice(0, 4)}…${k.slice(-4)}`;
}

export function isLocalEndpoint(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    return ['127.0.0.1', 'localhost', '::1'].includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function resolveEmbedEndpoint(cfg: GateConfig): string | null {
  const envUrl = process.env.MEMORY_ATLAS_EMBED_URL?.trim();
  if (envUrl) return envUrl;
  if (cfg.baseUrl && isLocalEndpoint(cfg.baseUrl)) {
    try {
      const u = new URL(cfg.baseUrl);
      u.pathname = '/v1/embeddings';
      u.search = '';
      return u.toString();
    } catch {
      return null;
    }
  }
  return 'http://127.0.0.1:8788/v1/embeddings';
}

export async function fetchEmbeddings(
  cfg: GateConfig,
  texts: string[],
  timeoutMs?: number
): Promise<{ model: string; vectors: Float32Array[] } | null> {
  if (texts.length === 0) return null;
  const endpoint = resolveEmbedEndpoint(cfg);
  if (!endpoint) return null;
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs ?? Math.min(2500, Math.max(400, cfg.timeoutMs))),
      body: JSON.stringify({ input: texts }),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      model?: string;
      data?: { index: number; embedding: number[] }[];
    };
    if (!Array.isArray(data.data) || data.data.length !== texts.length) return null;
    const sorted = [...data.data].sort((a, b) => a.index - b.index);
    const vectors = sorted.map((d) => new Float32Array(d.embedding));
    return {
      model: String(data.model || 'bge-small-zh-v1.5-int8'),
      vectors,
    };
  } catch {
    return null;
  }
}

export interface NeuralVectorStoreLike {
  getEntitiesNeedingNeuralEmbed(
    model: string,
    opts?: { entityIds?: string[]; limit?: number; includeArchived?: boolean }
  ): { id: string; text: string; textHash: string }[];
  saveNeuralVector(entityId: string, model: string, vec: Float32Array, textHash: string): void;
}

export async function syncEntityNeuralEmbeddings(
  store: NeuralVectorStoreLike,
  cfg: GateConfig,
  opts?: { entityIds?: string[]; maxBatch?: number; timeoutMs?: number }
): Promise<{ embedded: number; model: string | null }> {
  const endpoint = resolveEmbedEndpoint(cfg);
  if (!endpoint) return { embedded: 0, model: null };

  let activeModel = 'bge-small-zh-v1.5-int8';
  try {
    const hUrl = new URL(endpoint);
    hUrl.pathname = '/health';
    const hr = await fetch(hUrl.toString(), { signal: AbortSignal.timeout(600) });
    if (!hr.ok) return { embedded: 0, model: null };
    const hData = (await hr.json()) as { embed_ready?: boolean; embed_model?: string };
    if (!hData.embed_ready) return { embedded: 0, model: null };
    if (hData.embed_model) activeModel = String(hData.embed_model);
  } catch {
    return { embedded: 0, model: null };
  }

  const todo = store.getEntitiesNeedingNeuralEmbed(activeModel, {
    entityIds: opts?.entityIds,
    limit: opts?.maxBatch ?? 64,
  });
  if (todo.length === 0) return { embedded: 0, model: activeModel };

  let embedded = 0;
  const chunkSize = 32;
  for (let i = 0; i < todo.length; i += chunkSize) {
    const slice = todo.slice(i, i + chunkSize);
    const res = await fetchEmbeddings(
      cfg,
      slice.map((s) => s.text),
      opts?.timeoutMs ?? 6000
    );
    if (!res) break;
    activeModel = res.model;
    for (let j = 0; j < slice.length; j++) {
      store.saveNeuralVector(slice[j].id, res.model, res.vectors[j], slice[j].textHash);
      embedded += 1;
    }
  }
  return { embedded, model: activeModel };
}

export function loadGateConfig(dataDir: string): GateConfig {
  let fileCfg: Partial<GateConfig> = {};
  const p = configPathOf(dataDir);
  try {
    if (fs.existsSync(p)) {
      fileCfg = JSON.parse(fs.readFileSync(p, 'utf-8')) as Partial<GateConfig>;
    }
  } catch {
    fileCfg = {};
  }

  const merged: GateConfig = {
    ...DEFAULT_CONFIG,
    ...fileCfg,
    disabledProjects: Array.isArray(fileCfg.disabledProjects)
      ? fileCfg.disabledProjects.map(String).filter(Boolean)
      : DEFAULT_CONFIG.disabledProjects,
  };

  if (process.env.MEMORY_ATLAS_GATE_PROVIDER) {
    const ep = process.env.MEMORY_ATLAS_GATE_PROVIDER as GateProvider;
    if (['off', 'rerank', 'systemone', 'openai_json'].includes(ep)) merged.provider = ep;
  }
  if (process.env.MEMORY_ATLAS_GATE_URL) {
    merged.baseUrl = process.env.MEMORY_ATLAS_GATE_URL;
  }
  if (process.env.MEMORY_ATLAS_GATE_MODEL) {
    merged.model = process.env.MEMORY_ATLAS_GATE_MODEL;
  }
  if (!merged.apiKey && process.env.TYPESAFE_API_KEY) {
    merged.apiKey = process.env.TYPESAFE_API_KEY;
    if (merged.provider === 'off') {
      merged.provider = 'systemone';
      merged.baseUrl = 'https://api.typesafe.ai/v1/systemone';
      merged.model = 'jev-latest';
    }
  }

  merged.timeoutMs = Math.max(300, Math.min(8000, Number(merged.timeoutMs) || 1500));
  merged.cooldownTurns = Math.max(0, Math.min(20, Number(merged.cooldownTurns) ?? 4));
  merged.rerankThreshold = Math.max(0.05, Math.min(0.98, Number(merged.rerankThreshold) || 0.55));
  return merged;
}

export function saveGateConfig(dataDir: string, patch: Partial<GateConfig>): GateConfig {
  fs.mkdirSync(dataDir, { recursive: true });
  const current = loadGateConfig(dataDir);
  const next: GateConfig = {
    ...current,
    ...patch,
    apiKey:
      patch.apiKey === undefined || patch.apiKey === '__KEEP__'
        ? current.apiKey
        : String(patch.apiKey).trim(),
    disabledProjects: Array.isArray(patch.disabledProjects)
      ? patch.disabledProjects.map(String).filter(Boolean)
      : current.disabledProjects,
  };
  fs.writeFileSync(configPathOf(dataDir), JSON.stringify(next, null, 2), 'utf-8');
  return next;
}

export function toPublicGateConfig(cfg: GateConfig): GatePublicConfig {
  return {
    provider: cfg.provider,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    hasApiKey: cfg.apiKey.trim().length > 0,
    apiKeyMasked: maskKey(cfg.apiKey),
    timeoutMs: cfg.timeoutMs,
    rerankThreshold: cfg.rerankThreshold,
    skipRuleNodes: cfg.skipRuleNodes,
    cooldownTurns: cfg.cooldownTurns,
    autoLinkOnWrite: cfg.autoLinkOnWrite,
    disabledProjects: cfg.disabledProjects,
  };
}

function extractSystemOneChoice(rawAnswer: unknown): string {
  if (typeof rawAnswer === 'string') return rawAnswer.trim().toLowerCase();
  if (typeof rawAnswer === 'boolean') return rawAnswer ? 'yes' : 'no';
  if (rawAnswer && typeof rawAnswer === 'object') {
    const obj = rawAnswer as Record<string, unknown>;
    for (const key of ['choice', 'value', 'answer', 'label', 'selected']) {
      if (typeof obj[key] === 'string') return String(obj[key]).trim().toLowerCase();
      if (typeof obj[key] === 'boolean') return obj[key] ? 'yes' : 'no';
    }
    if (typeof obj.probability === 'number') return obj.probability >= 0.5 ? 'yes' : 'no';
    if (typeof obj.score === 'number') return obj.score >= 0.5 ? 'yes' : 'no';
    let bestKey = '';
    let bestVal = -Infinity;
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'number' && v > bestVal) {
        bestVal = v;
        bestKey = k;
      }
    }
    if (bestKey) return bestKey.trim().toLowerCase();
  }
  return '';
}

async function callRerankRaw(
  cfg: GateConfig,
  query: string,
  documents: string[]
): Promise<{ index: number; relevance_score: number }[]> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  const resp = await fetch(cfg.baseUrl, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(cfg.timeoutMs),
    body: JSON.stringify({
      model: cfg.model || 'bge-reranker-base-int8',
      query,
      documents,
      top_n: documents.length,
    }),
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`HTTP ${resp.status}: ${txt.slice(0, 160)}`);
  }
  const data = (await resp.json()) as {
    results?: { index: number; relevance_score?: number; score?: number }[];
  };
  return (data.results ?? []).map((r) => ({
    index: Number(r.index),
    relevance_score: Number(r.relevance_score ?? r.score ?? 0),
  }));
}

async function callSystemOneRaw(
  cfg: GateConfig,
  state: string,
  questions: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  const resp = await fetch(cfg.baseUrl, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(cfg.timeoutMs),
    body: JSON.stringify({
      model: cfg.model || 'jev-latest',
      state,
      questions,
    }),
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`HTTP ${resp.status}: ${txt.slice(0, 160)}`);
  }
  const data = (await resp.json()) as { answers?: Record<string, unknown>; results?: Record<string, unknown> };
  return data.answers ?? data.results ?? (data as unknown as Record<string, unknown>);
}

async function callOpenAiJsonRaw(
  cfg: GateConfig,
  systemPrompt: string,
  userPrompt: string
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  const resp = await fetch(cfg.baseUrl, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(cfg.timeoutMs),
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0,
      max_tokens: 180,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`HTTP ${resp.status}: ${txt.slice(0, 160)}`);
  }
  const data = (await resp.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const content = data.choices?.[0]?.message?.content?.trim() ?? '{}';
  const jsonMatch = content.match(/\{[\s\S]*\}/);
  return JSON.parse(jsonMatch ? jsonMatch[0] : content) as Record<string, unknown>;
}

export interface GateRecallOutcome {
  hits: SearchHit[];
  usedEngine: 'local' | 'rerank' | 'systemone' | 'openai_json';
  blockedByGate: boolean;
  scores?: number[];
  fallbackReason?: string;
}

function compactCandidateDoc(h: SearchHit): string {
  const e = h.entity;
  const obs = (h.matchedObservations[0] || e.observations[0]?.content || '').slice(0, 140);
  const sum = (e.summary || '').slice(0, 120);
  const body = sum && obs && !sum.includes(obs.slice(0, 20)) ? `${sum}；${obs}` : sum || obs;
  return `[${e.entityType}|${e.project}] ${e.name}：${body}`;
}

export async function gateRecallCandidates(
  query: string,
  candidates: SearchHit[],
  cfg: GateConfig,
  projectHint?: string
): Promise<GateRecallOutcome> {
  if (candidates.length === 0) {
    return { hits: [], usedEngine: 'local', blockedByGate: false };
  }

  const blockedForProject =
    projectHint &&
    cfg.disabledProjects.some((p) => p.toLowerCase() === projectHint.toLowerCase()) &&
    !isLocalEndpoint(cfg.baseUrl);

  if (cfg.provider === 'off' || blockedForProject || !cfg.baseUrl) {
    const localKept = candidates
      .filter((h) => (h.viaGraph ? h.score >= 0.24 : h.score >= 0.36))
      .slice(0, 3);
    return { hits: localKept, usedEngine: 'local', blockedByGate: false };
  }

  if (!isLocalEndpoint(cfg.baseUrl) && !cfg.apiKey) {
    const localKept = candidates.filter((h) => h.score >= 0.36).slice(0, 3);
    return {
      hits: localKept,
      usedEngine: 'local',
      blockedByGate: false,
      fallbackReason: 'missing_api_key',
    };
  }

  const pool = candidates.slice(0, 8);

  try {
    if (cfg.provider === 'rerank') {
      const docs = pool.map(compactCandidateDoc);
      const ranked = await callRerankRaw(cfg, query.slice(0, 260), docs);
      const scoreByIdx = new Array<number>(pool.length).fill(0);
      for (const r of ranked) {
        if (r.index >= 0 && r.index < pool.length) {
          scoreByIdx[r.index] = r.relevance_score;
        }
      }

      const kept = ranked
        .filter((r) => r.index >= 0 && r.index < pool.length && r.relevance_score >= cfg.rerankThreshold)
        .slice(0, 3)
        .map((r) => ({
          ...pool[r.index],
          score: Number(r.relevance_score.toFixed(4)),
        }));

      return {
        hits: kept,
        usedEngine: 'rerank',
        blockedByGate: kept.length === 0,
        scores: scoreByIdx,
      };
    }

    const state = [
      `User query: ${query.slice(0, 200)}`,
      `Candidate memories:`,
      ...pool.slice(0, 6).map((h, i) => `[${i}] ${compactCandidateDoc(h).slice(0, 110)}`),
    ].join('\n');

    if (cfg.provider === 'systemone') {
      const subPool = pool.slice(0, 6);
      const questions: Record<string, unknown> = {
        need_memory: {
          type: 'choice',
          instructions: 'Does the user query genuinely benefit from recalling stored project/history memories?',
          criteria: {
            yes: 'Query asks about a project, technical task, past decision, bug, paper, or workflow where memory helps',
            no: 'Casual greeting, trivial confirmation, or self-contained chat that needs no prior memory',
          },
        },
      };
      for (let i = 0; i < subPool.length; i++) {
        questions[`c${i}`] = {
          type: 'choice',
          instructions: `How useful is candidate memory [${i}] for answering the user query?`,
          criteria: {
            essential: 'Directly answers or provides critical context/constraints for the query',
            helpful: 'Moderately relevant background that enriches the answer',
            irrelevant: 'Unrelated, generic, or only accidental keyword overlap',
          },
        };
      }

      const answers = await callSystemOneRaw(cfg, state, questions);
      const needChoice = extractSystemOneChoice(answers.need_memory);
      if (needChoice === 'no') {
        return { hits: [], usedEngine: 'systemone', blockedByGate: true };
      }

      const ranked: { hit: SearchHit; tier: number }[] = [];
      for (let i = 0; i < subPool.length; i++) {
        const c = extractSystemOneChoice(answers[`c${i}`]);
        if (c === 'essential') ranked.push({ hit: subPool[i], tier: 2 });
        else if (c === 'helpful') ranked.push({ hit: subPool[i], tier: 1 });
      }
      ranked.sort((a, b) => b.tier - a.tier || b.hit.score - a.hit.score);
      return {
        hits: ranked.slice(0, 3).map((r) => r.hit),
        usedEngine: 'systemone',
        blockedByGate: ranked.length === 0,
      };
    }

    if (cfg.provider === 'openai_json') {
      const subPool = pool.slice(0, 6);
      const sys =
        'You are a strict memory retrieval gate for an AI coding assistant. Output JSON ONLY: {"need_memory": boolean, "keep": number[]}. Keep at most 3 candidate indices that genuinely help answer the user query; reject accidental keyword overlaps or redundant meta entries.';
      const obj = await callOpenAiJsonRaw(cfg, sys, state);
      if (obj.need_memory === false) {
        return { hits: [], usedEngine: 'openai_json', blockedByGate: true };
      }
      const indices = Array.isArray(obj.keep)
        ? obj.keep.map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < subPool.length)
        : [];
      const kept = Array.from(new Set(indices))
        .slice(0, 3)
        .map((i) => subPool[i]);
      return {
        hits: kept,
        usedEngine: 'openai_json',
        blockedByGate: kept.length === 0,
      };
    }
  } catch (err) {
    const localKept = candidates.filter((h) => h.score >= 0.36).slice(0, 3);
    return {
      hits: localKept,
      usedEngine: 'local',
      blockedByGate: false,
      fallbackReason: err instanceof Error ? err.message : String(err),
    };
  }

  const localKept = candidates.filter((h) => h.score >= 0.36).slice(0, 3);
  return { hits: localKept, usedEngine: 'local', blockedByGate: false };
}

export async function suggestRelationsWithGate(
  newEnt: MemoryEntity,
  candidates: MemoryEntity[],
  cfg: GateConfig
): Promise<{ toId: string; toName: string; relationType: string; weight: number }[]> {
  if (!cfg.autoLinkOnWrite || cfg.provider === 'off' || candidates.length === 0) return [];
  if (!isLocalEndpoint(cfg.baseUrl) && !cfg.apiKey) return [];
  if (
    cfg.disabledProjects.some((p) => p.toLowerCase() === newEnt.project.toLowerCase()) &&
    !isLocalEndpoint(cfg.baseUrl)
  ) {
    return [];
  }

  const pool = candidates.filter((c) => c.id !== newEnt.id).slice(0, 4);
  if (pool.length === 0) return [];

  const validTypes = new Set(['PART_OF', 'USES', 'SOLVES', 'CAUSES', 'EXTENDS', 'SUPERSEDES', 'RELATES_TO']);

  try {
    if (cfg.provider === 'rerank') {
      const q = `${newEnt.name}：${newEnt.summary}`;
      const docs = pool.map((c) => `${c.name}：${c.summary}`);
      const ranked = await callRerankRaw(cfg, q, docs);
      const out: { toId: string; toName: string; relationType: string; weight: number }[] = [];
      for (const r of ranked) {
        if (r.index >= 0 && r.index < pool.length && r.relevance_score >= Math.max(0.65, cfg.rerankThreshold)) {
          const tgt = pool[r.index];
          const inferredType =
            tgt.entityType === 'project'
              ? 'PART_OF'
              : newEnt.entityType === 'decision' && tgt.entityType === 'pitfall'
                ? 'SOLVES'
                : 'RELATES_TO';
          out.push({
            toId: tgt.id,
            toName: tgt.name,
            relationType: inferredType,
            weight: Number(Math.min(0.95, Math.max(0.55, r.relevance_score)).toFixed(2)),
          });
        }
      }
      return out.slice(0, 2);
    }

    const state = [
      `New memory: [${newEnt.entityType}|${newEnt.project}] ${newEnt.name} — ${newEnt.summary.slice(0, 120)}`,
      `Existing memories:`,
      ...pool.map((c, i) => `[${i}] (${c.entityType}|${c.project}) ${c.name}: ${c.summary.slice(0, 80)}`),
    ].join('\n');

    if (cfg.provider === 'systemone') {
      const questions: Record<string, unknown> = {};
      for (let i = 0; i < pool.length; i++) {
        questions[`r${i}`] = {
          type: 'choice',
          instructions: `Choose the best directed relation from New memory to Existing memory [${i}], or none.`,
          criteria: {
            none: 'No meaningful relation',
            part_of: 'New memory belongs to or is part of this project/system',
            uses: 'New memory uses this tool/method/component',
            solves: 'New memory fixes or mitigates this bug/pitfall/problem',
            causes: 'New memory triggers or leads to this issue',
            extends: 'New memory builds upon or updates this concept/paper',
            relates_to: 'Clear semantic association',
          },
        };
      }
      const answers = await callSystemOneRaw(cfg, state, questions);
      const out: { toId: string; toName: string; relationType: string; weight: number }[] = [];
      for (let i = 0; i < pool.length; i++) {
        const choice = extractSystemOneChoice(answers[`r${i}`]).toUpperCase();
        if (validTypes.has(choice)) {
          out.push({
            toId: pool[i].id,
            toName: pool[i].name,
            relationType: choice,
            weight: choice === 'RELATES_TO' ? 0.65 : 0.82,
          });
        }
      }
      return out;
    }

    if (cfg.provider === 'openai_json') {
      const sys =
        'Determine directed relations from New memory to Existing memories. Output JSON ONLY: {"links":[{"index":0,"relation":"PART_OF|USES|SOLVES|CAUSES|EXTENDS|SUPERSEDES|RELATES_TO"}]}. Omit unrelated items.';
      const obj = await callOpenAiJsonRaw(cfg, sys, state);
      const links = Array.isArray(obj.links) ? (obj.links as Record<string, unknown>[]) : [];
      const out: { toId: string; toName: string; relationType: string; weight: number }[] = [];
      for (const l of links) {
        const idx = Number(l.index);
        const rel = String(l.relation ?? '').toUpperCase();
        if (Number.isInteger(idx) && idx >= 0 && idx < pool.length && validTypes.has(rel)) {
          out.push({
            toId: pool[idx].id,
            toName: pool[idx].name,
            relationType: rel,
            weight: rel === 'RELATES_TO' ? 0.65 : 0.82,
          });
        }
      }
      return out;
    }
  } catch {
    return [];
  }
  return [];
}

export async function testGateConnection(cfg: GateConfig): Promise<GateTestResult> {
  const t0 = Date.now();
  if (cfg.provider === 'off') {
    return {
      ok: true,
      provider: 'off',
      elapsedMs: Date.now() - t0,
      summary: '当前为纯本地增强门控模式（已启用跳过 rule、停用词净化、会话冷却与三路混合检索）。',
    };
  }

  const fakeHits: SearchHit[] = [
    {
      entity: {
        id: 't0',
        name: '数据库批量写入优化',
        entityType: 'decision',
        project: '示例后端项目',
        summary: 'executemany 每批 500 条提交显著降低锁竞争',
        importance: 5,
        status: 'pinned',
        source: 'manual',
        tags: ['sqlite', 'perf'],
        accessCount: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        observations: [],
      },
      score: 0.72,
      ftsScore: 0.8,
      semanticScore: 0.7,
      matchedObservations: ['单批 500 条吞吐提升 4 倍'],
      neighbors: [],
    },
    {
      entity: {
        id: 't1',
        name: '回复排版与盘古留白规范',
        entityType: 'artifact',
        project: 'Antigravity 工具链',
        summary: '禁止使用 ASCII 字符画，中文与英文间留空格',
        importance: 3,
        status: 'active',
        source: 'sync',
        tags: ['排版'],
        accessCount: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        observations: [],
      },
      score: 0.41,
      ftsScore: 0.3,
      semanticScore: 0.35,
      matchedObservations: [],
      neighbors: [],
    },
  ];

  const outcome = await gateRecallCandidates('数据库批量插入太慢怎么调优？', fakeHits, cfg);
  const elapsedMs = Date.now() - t0;

  if (outcome.fallbackReason) {
    return {
      ok: false,
      provider: cfg.provider,
      elapsedMs,
      summary: '连接失败（已自动安全降级本地引擎）',
      error: outcome.fallbackReason,
    };
  }

  const keptIndices = outcome.hits.map((h) => (h.entity.id === 't0' ? 0 : 1));
  const passedSmartCheck = keptIndices.includes(0) && !keptIndices.includes(1);
  const scoreNote =
    outcome.scores && outcome.scores.length >= 2
      ? `（正样本=${outcome.scores[0].toFixed(3)} vs 干扰项=${outcome.scores[1].toFixed(3)}）`
      : '';

  return {
    ok: true,
    provider: outcome.usedEngine === 'local' ? 'off' : outcome.usedEngine,
    elapsedMs,
    needMemory: !outcome.blockedByGate,
    keptIndices,
    scores: outcome.scores,
    summary: passedSmartCheck
      ? `连通成功（${elapsedMs} ms）：精准放行「数据库调优」、拦下无关排版干扰项${scoreNote}`
      : `连通成功（${elapsedMs} ms）：放行索引 [${keptIndices.join(', ')}]${scoreNote}`,
  };
}
