import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ActivityItem,
  EntityStatus,
  EntityType,
  GraphPayload,
  GraphStats,
  MemoryEntity,
  MemoryObservation,
  MemoryRelation,
  MemorySource,
  SearchHit,
} from '../shared/types.js';

const VALID_ENTITY_TYPES = new Set<string>([
  'project',
  'decision',
  'pitfall',
  'preference',
  'paper',
  'concept',
  'tool',
  'rule',
  'artifact',
  'person',
]);

const VECTOR_DIM = 512;

const STOPWORDS = new Set<string>([
  // Common Chinese conversational / meta fillers that cause false FTS collisions
  '什么', '怎么', '怎样', '如何', '一下', '这个', '那个', '这些', '那些', '这里', '那里',
  '部分', '这部分', '还有', '然后', '以及', '或者', '但是', '不过', '因为', '所以', '如果',
  '可以', '能够', '需要', '应该', '现在', '已经', '刚刚', '顺手', '直接', '一些',
  '仔细', '检查', '看看', '帮我', '帮忙', '方向', '问题', '情况', '东西', '内容',
  '优化', '改进', '升级', '调整', '处理', '实现', '使用', '通过', '进行', '相关', '关于',
  '是否', '有没有', '是不是', '能不能', '要不要', '我们', '你们', '他们', '自己', '目前',
  '非常', '比较', '还是', '就是', '不是', '没有', '一个', '一种', '主要', '具体', '里面',
  // Common English fillers
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'what', 'how', 'can', 'are', 'you',
]);

export function normalizeEntityType(raw?: string): EntityType {
  if (!raw) return 'concept';
  const k = raw.trim().toLowerCase();
  if (VALID_ENTITY_TYPES.has(k)) return k as EntityType;
  if (k.includes('proj')) return 'project';
  if (k.includes('decis') || k.includes('arch') || k.includes('plan')) return 'decision';
  if (k.includes('pit') || k.includes('bug') || k.includes('err') || k.includes('warn') || k.includes('feedback')) return 'pitfall';
  if (k.includes('pref') || k.includes('user') || k.includes('style')) return 'preference';
  if (k.includes('paper') || k.includes('research') || k.includes('study')) return 'paper';
  if (k.includes('tool') || k.includes('plugin') || k.includes('mcp') || k.includes('script')) return 'tool';
  if (k.includes('rule') || k.includes('guide') || k.includes('policy')) return 'rule';
  if (k.includes('doc') || k.includes('art') || k.includes('summary') || k.includes('note') || k.includes('file')) return 'artifact';
  if (k.includes('person') || k.includes('people') || k.includes('author')) return 'person';
  return 'concept';
}

/**
 * Dual-channel tokenizer for Chinese (CJK unigrams + bigrams) and Latin/code tokens.
 * Enables high-precision SQLite FTS5 matching for both Chinese prose and technical identifiers.
 */
export function tokenizeText(text: string): string[] {
  if (!text) return [];
  const lower = text.toLowerCase();
  const tokens: string[] = [];

  // Latin words, numbers, snake_case, kebab-case
  const asciiMatches = lower.match(/[a-z0-9][a-z0-9_\-.]{1,40}/g);
  if (asciiMatches) {
    for (const m of asciiMatches) {
      if (!STOPWORDS.has(m)) tokens.push(m);
      if (m.includes('_') || m.includes('-') || m.includes('.')) {
        for (const sub of m.split(/[_\-.]+/)) {
          if (sub.length >= 2 && !STOPWORDS.has(sub)) tokens.push(sub);
        }
      }
    }
  }

  // CJK contiguous runs -> bigrams + trigrams (skip single-char noise when run >= 2)
  const cjkRuns = lower.match(/[\u4e00-\u9fff]{1,}/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      if (run.length === 1) {
        if (!STOPWORDS.has(run)) tokens.push(run);
        continue;
      }
      for (let i = 0; i < run.length; i++) {
        if (i + 1 < run.length) {
          const bi = run.slice(i, i + 2);
          if (!STOPWORDS.has(bi)) tokens.push(bi);
        }
        if (i + 2 < run.length && run.length <= 64) {
          const tri = run.slice(i, i + 3);
          if (!STOPWORDS.has(tri)) tokens.push(tri);
        }
      }
    }
  }

  return tokens;
}

export function buildSearchDocument(text: string): string {
  return tokenizeText(text).join(' ');
}

function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Compute a deterministic 512-dim L2-normalized semantic projection vector
 * using unbiased signed feature hashing (independent high bit for sign so
 * bucket index parity never correlates with sign).
 */
export function computeEmbedding(parts: { text: string; weight: number }[]): Float32Array {
  const vec = new Float32Array(VECTOR_DIM);
  for (const part of parts) {
    if (!part.text) continue;
    const tokens = tokenizeText(part.text);
    for (const tok of tokens) {
      // Longer tokens carry stronger semantic specificity than single CJK chars
      const specificity = tok.length >= 2 ? 1.5 : 0.6;
      const h1 = fnv1a(tok);
      const h2 = fnv1a(tok + '#2');
      const idx1 = h1 & (VECTOR_DIM - 1);
      const sign1 = ((h1 >>> 16) & 1) === 0 ? 1 : -1;
      const idx2 = h2 & (VECTOR_DIM - 1);
      const sign2 = ((h2 >>> 16) & 1) === 0 ? 1 : -1;
      vec[idx1] += sign1 * part.weight * specificity;
      vec[idx2] += sign2 * part.weight * specificity * 0.5;
    }
  }
  let normSq = 0;
  for (let i = 0; i < VECTOR_DIM; i++) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq);
  if (norm > 1e-8) {
    for (let i = 0; i < VECTOR_DIM; i++) vec[i] /= norm;
  }
  return vec;
}

function tokenOverlapStats(textA: string, textB: string): { shared: number; jaccard: number } {
  const setA = new Set(tokenizeText(textA).filter((t) => t.length >= 2));
  const setB = new Set(tokenizeText(textB).filter((t) => t.length >= 2));
  if (setA.size === 0 || setB.size === 0) return { shared: 0, jaccard: 0 };
  let shared = 0;
  for (const t of setA) {
    if (setB.has(t)) shared++;
  }
  const union = setA.size + setB.size - shared;
  return { shared, jaccard: union > 0 ? shared / union : 0 };
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) dot += a[i] * b[i];
  return Math.max(0, Math.min(1, dot));
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export interface UpsertEntityInput {
  id?: string;
  name: string;
  entityType?: EntityType | string;
  project?: string;
  summary?: string;
  importance?: number;
  status?: EntityStatus;
  source?: MemorySource;
  sourcePath?: string | null;
  tags?: string[];
  observations?: string[];
  replaceObservations?: boolean;
}

export interface UpsertRelationInput {
  from: string; // entity id or exact name
  to: string; // entity id or exact name
  relationType: string;
  weight?: number;
  description?: string;
}

export class MemoryDatabase {
  private db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, 'memory_atlas.db');
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS entities (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        entity_type TEXT NOT NULL DEFAULT 'concept',
        project TEXT NOT NULL DEFAULT '__global__',
        summary TEXT NOT NULL DEFAULT '',
        importance INTEGER NOT NULL DEFAULT 3,
        status TEXT NOT NULL DEFAULT 'active',
        source TEXT NOT NULL DEFAULT 'agent',
        source_path TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        access_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_accessed_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_entities_project ON entities(project);
      CREATE INDEX IF NOT EXISTS idx_entities_type ON entities(entity_type);
      CREATE INDEX IF NOT EXISTS idx_entities_source_path ON entities(source_path);

      CREATE TABLE IF NOT EXISTS observations (
        id TEXT PRIMARY KEY,
        entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'general',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_observations_entity ON observations(entity_id);

      CREATE TABLE IF NOT EXISTS relations (
        id TEXT PRIMARY KEY,
        from_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        to_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        relation_type TEXT NOT NULL,
        weight REAL NOT NULL DEFAULT 0.65,
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        UNIQUE(from_id, to_id, relation_type)
      );

      CREATE INDEX IF NOT EXISTS idx_relations_from ON relations(from_id);
      CREATE INDEX IF NOT EXISTS idx_relations_to ON relations(to_id);

      CREATE TABLE IF NOT EXISTS activity_log (
        id TEXT PRIMARY KEY,
        action TEXT NOT NULL,
        entity_id TEXT,
        entity_name TEXT,
        detail TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_log(created_at DESC);

      CREATE TABLE IF NOT EXISTS entity_vectors (
        entity_id TEXT PRIMARY KEY REFERENCES entities(id) ON DELETE CASCADE,
        vector_blob BLOB NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS entity_neural_vectors (
        entity_id TEXT PRIMARY KEY REFERENCES entities(id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        vector_blob BLOB NOT NULL,
        text_hash TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_entity_neural_model ON entity_neural_vectors(model);

      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        entity_id UNINDEXED,
        name_tokens,
        body_tokens,
        tags_tokens,
        tokenize = 'unicode61'
      );

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // Auto-migrate stale 256-dim orthant-biased vectors to unbiased 512-dim vectors
    const VEC_SCHEMA = '512_unbiased_v2';
    if (this.getMeta('vec_schema') !== VEC_SCHEMA) {
      const cntRow = this.db.prepare('SELECT COUNT(*) AS c FROM entities').get() as { c: number } | undefined;
      if (cntRow && Number(cntRow.c) > 0) {
        this.reindexAll();
      }
      this.setMeta('vec_schema', VEC_SCHEMA);
    }
  }

  public getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  public setMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  public logActivity(action: string, entityId: string | null, entityName: string | null, detail: string, createdAt?: string): void {
    const ts = createdAt ?? new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO activity_log (id, action, entity_id, entity_name, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(makeId('act'), action, entityId, entityName, detail.slice(0, 280), ts);
  }

  public recordRecalls(entityIds: string[], query: string): void {
    if (entityIds.length === 0) return;
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      'UPDATE entities SET access_count = access_count + 1, last_accessed_at = ? WHERE id = ?'
    );
    let firstName: string | null = null;
    for (const id of entityIds) {
      stmt.run(now, id);
      if (!firstName) {
        const ent = this.getEntityById(id);
        firstName = ent?.name ?? null;
      }
    }
    this.logActivity('recall', entityIds[0], firstName, `唤起 "${query.slice(0, 56)}" (${entityIds.length} 条)`, now);
  }

  public reindexAll(): void {
    const rows = this.db.prepare('SELECT id FROM entities').all() as { id: string }[];
    for (const r of rows) this.reindexEntity(r.id);
  }

  public reindexEntity(entityId: string): void {
    const entity = this.getEntityById(entityId);
    if (!entity) return;

    const obsText = entity.observations.map((o) => o.content).join('\n');
    const tagsText = entity.tags.join(' ');
    const nameTokens = buildSearchDocument(`${entity.name} ${entity.project}`);
    const bodyTokens = buildSearchDocument(`${entity.summary} ${obsText}`);
    const tagsTokens = buildSearchDocument(`${tagsText} ${entity.entityType}`);

    this.db.prepare('DELETE FROM memory_fts WHERE entity_id = ?').run(entityId);
    this.db
      .prepare('INSERT INTO memory_fts (entity_id, name_tokens, body_tokens, tags_tokens) VALUES (?, ?, ?, ?)')
      .run(entityId, nameTokens, bodyTokens, tagsTokens);

    const vec = computeEmbedding([
      { text: entity.name, weight: 3.0 },
      { text: `${entity.project} ${tagsText}`, weight: 2.0 },
      { text: entity.summary, weight: 1.6 },
      { text: obsText, weight: 1.0 },
    ]);
    const buf = Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
    this.db
      .prepare(
        `INSERT INTO entity_vectors (entity_id, vector_blob, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(entity_id) DO UPDATE SET vector_blob = excluded.vector_blob, updated_at = excluded.updated_at`
      )
      .run(entityId, buf, new Date().toISOString());
  }

  public buildNeuralEmbedText(ent: MemoryEntity): string {
    const obsPreview = ent.observations
      .slice(0, 4)
      .map((o) => o.content.trim())
      .filter(Boolean)
      .join('；')
      .slice(0, 360);
    const tagsStr = ent.tags.length > 0 ? ` [${ent.tags.slice(0, 8).join(', ')}]` : '';
    const head = `[${ent.entityType}|${ent.project}] ${ent.name}${tagsStr}`;
    const body = [ent.summary?.trim(), obsPreview].filter(Boolean).join('\n');
    return `${head}\n${body}`.trim().slice(0, 720);
  }

  public computeTextHash(text: string): string {
    return crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
  }

  public saveNeuralVector(entityId: string, model: string, vec: Float32Array, textHash: string): void {
    const buf = Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
    this.db
      .prepare(
        `INSERT INTO entity_neural_vectors (entity_id, model, vector_blob, text_hash, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(entity_id) DO UPDATE SET
           model = excluded.model,
           vector_blob = excluded.vector_blob,
           text_hash = excluded.text_hash,
           updated_at = excluded.updated_at`
      )
      .run(entityId, model, buf, textHash, new Date().toISOString());
  }

  public getEntitiesNeedingNeuralEmbed(
    model: string,
    opts?: { entityIds?: string[]; limit?: number; includeArchived?: boolean }
  ): { id: string; text: string; textHash: string }[] {
    const existingRows = this.db
      .prepare('SELECT entity_id, model, text_hash FROM entity_neural_vectors')
      .all() as { entity_id: string; model: string; text_hash: string }[];
    const existingMap = new Map(existingRows.map((r) => [r.entity_id, r]));

    const entities = opts?.entityIds?.length
      ? (opts.entityIds.map((id) => this.getEntityById(id)).filter(Boolean) as MemoryEntity[])
      : this.getAllEntities().filter((e) => opts?.includeArchived || e.status !== 'archived');

    const limit = Math.max(1, opts?.limit ?? 1000);
    const out: { id: string; text: string; textHash: string }[] = [];
    for (const ent of entities) {
      const text = this.buildNeuralEmbedText(ent);
      const textHash = this.computeTextHash(text);
      const prev = existingMap.get(ent.id);
      if (!prev || prev.model !== model || prev.text_hash !== textHash) {
        out.push({ id: ent.id, text, textHash });
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  public getNeuralVectorStats(): { totalActive: number; embeddedActive: number; models: string[] } {
    const totRow = this.db
      .prepare("SELECT COUNT(*) AS c FROM entities WHERE status != 'archived'")
      .get() as { c: number } | undefined;
    const embRow = this.db
      .prepare(
        `SELECT COUNT(*) AS c
         FROM entity_neural_vectors nv
         JOIN entities e ON e.id = nv.entity_id
         WHERE e.status != 'archived'`
      )
      .get() as { c: number } | undefined;
    const modelRows = this.db
      .prepare('SELECT DISTINCT model FROM entity_neural_vectors')
      .all() as { model: string }[];
    return {
      totalActive: Number(totRow?.c ?? 0),
      embeddedActive: Number(embRow?.c ?? 0),
      models: modelRows.map((m) => m.model),
    };
  }

  public getEntityById(id: string): MemoryEntity | null {
    const row = this.db.prepare('SELECT * FROM entities WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.hydrateEntity(row);
  }

  public getEntityByName(name: string): MemoryEntity | null {
    const row = this.db
      .prepare('SELECT * FROM entities WHERE name = ? COLLATE NOCASE')
      .get(name.trim()) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.hydrateEntity(row);
  }

  public resolveEntityId(idOrName: string): string | null {
    const key = idOrName.trim();
    const byId = this.db.prepare('SELECT id FROM entities WHERE id = ?').get(key) as { id: string } | undefined;
    if (byId) return byId.id;
    const byName = this.db
      .prepare('SELECT id FROM entities WHERE name = ? COLLATE NOCASE')
      .get(key) as { id: string } | undefined;
    return byName ? byName.id : null;
  }

  private hydrateEntity(row: Record<string, unknown>, obsMap?: Map<string, MemoryObservation[]>): MemoryEntity {
    const id = String(row.id);
    let tags: string[] = [];
    try {
      const parsed = JSON.parse(String(row.tags_json || '[]'));
      if (Array.isArray(parsed)) tags = parsed.map(String);
    } catch {
      tags = [];
    }

    let observations: MemoryObservation[];
    if (obsMap) {
      observations = obsMap.get(id) ?? [];
    } else {
      const obsRows = this.db
        .prepare('SELECT * FROM observations WHERE entity_id = ? ORDER BY created_at ASC')
        .all(id) as Record<string, unknown>[];
      observations = obsRows.map((o) => ({
        id: String(o.id),
        entityId: String(o.entity_id),
        content: String(o.content),
        category: String(o.category || 'general'),
        createdAt: String(o.created_at),
      }));
    }

    return {
      id,
      name: String(row.name),
      entityType: normalizeEntityType(String(row.entity_type)),
      project: String(row.project || '__global__'),
      summary: String(row.summary || ''),
      importance: Math.max(1, Math.min(5, Number(row.importance || 3))),
      status: (['active', 'pinned', 'archived'].includes(String(row.status))
        ? String(row.status)
        : 'active') as EntityStatus,
      source: (['manual', 'agent', 'sync', 'import'].includes(String(row.source))
        ? String(row.source)
        : 'agent') as MemorySource,
      sourcePath: row.source_path ? String(row.source_path) : null,
      tags,
      accessCount: Number(row.access_count || 0),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      lastAccessedAt: row.last_accessed_at ? String(row.last_accessed_at) : null,
      observations,
    };
  }

  public getEntitiesBySourcePath(sourcePath: string): MemoryEntity[] {
    const norm = path.normalize(sourcePath.trim());
    if (!norm) return [];
    const targetKey = process.platform === 'win32' ? norm.toLowerCase() : norm;
    const rows = this.db
      .prepare('SELECT * FROM entities WHERE source_path IS NOT NULL')
      .all() as Record<string, unknown>[];
    const matched: MemoryEntity[] = [];
    for (const r of rows) {
      const sp = path.normalize(String(r.source_path || ''));
      const key = process.platform === 'win32' ? sp.toLowerCase() : sp;
      if (key === targetKey) {
        matched.push(this.hydrateEntity(r));
      }
    }
    return matched;
  }

  public upsertEntity(input: UpsertEntityInput): MemoryEntity {
    const now = new Date().toISOString();
    const cleanName = input.name.trim();
    if (!cleanName) throw new Error('Entity name is required');

    const byName = this.getEntityByName(cleanName);
    let existing: MemoryEntity | null = null;
    if (input.id) {
      existing = this.getEntityById(input.id);
      if (existing && byName && byName.id !== existing.id) {
        this.mergeEntities(byName.id, existing.id);
        existing = this.getEntityById(byName.id);
      }
    }
    if (!existing) existing = byName;

    const entityType = input.entityType
      ? normalizeEntityType(input.entityType)
      : existing?.entityType ?? 'concept';
    const project = (input.project ?? existing?.project ?? '__global__').trim() || '__global__';
    const summary = input.summary !== undefined ? input.summary.trim() : existing?.summary ?? '';
    const importance = Math.max(1, Math.min(5, Math.round(input.importance ?? existing?.importance ?? 3)));
    const status: EntityStatus = input.status ?? existing?.status ?? 'active';
    const source: MemorySource = input.source ?? existing?.source ?? 'agent';
    const rawSourcePath = input.sourcePath !== undefined ? input.sourcePath : existing?.sourcePath ?? null;
    const sourcePath = rawSourcePath ? path.normalize(rawSourcePath) : null;

    const mergedTags = input.tags
      ? Array.from(new Set(input.tags.map((t) => t.trim()).filter(Boolean)))
      : existing?.tags ?? [];

    let entityId: string;
    if (existing) {
      entityId = existing.id;
      this.db
        .prepare(
          `UPDATE entities
           SET name = ?, entity_type = ?, project = ?, summary = ?, importance = ?,
               status = ?, source = ?, source_path = ?, tags_json = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          cleanName,
          entityType,
          project,
          summary,
          importance,
          status,
          source,
          sourcePath,
          JSON.stringify(mergedTags),
          now,
          entityId
        );
      if (input.source !== 'sync') {
        this.logActivity('update_entity', entityId, cleanName, `更新记忆节点 [${entityType}]`, now);
      }
    } else {
      entityId = input.id && input.id.trim() ? input.id.trim() : makeId('ent');
      this.db
        .prepare(
          `INSERT INTO entities
            (id, name, entity_type, project, summary, importance, status, source, source_path, tags_json, access_count, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        )
        .run(
          entityId,
          cleanName,
          entityType,
          project,
          summary,
          importance,
          status,
          source,
          sourcePath,
          JSON.stringify(mergedTags),
          now,
          now
        );
      this.logActivity('create_entity', entityId, cleanName, `新建记忆节点 [${entityType}]`, now);
    }

    if (input.observations) {
      if (input.replaceObservations) {
        this.db.prepare('DELETE FROM observations WHERE entity_id = ?').run(entityId);
      }
      if (input.observations.length > 0) {
        const existingObs = new Set(
          (
            this.db.prepare('SELECT content FROM observations WHERE entity_id = ?').all(entityId) as {
              content: string;
            }[]
          ).map((r) => r.content.trim())
        );
        const insertObs = this.db.prepare(
          'INSERT INTO observations (id, entity_id, content, category, created_at) VALUES (?, ?, ?, ?, ?)'
        );
        for (const obs of input.observations) {
          const text = obs.trim();
          if (!text || existingObs.has(text)) continue;
          insertObs.run(makeId('obs'), entityId, text, 'general', now);
          existingObs.add(text);
        }
      }
    }

    this.reindexEntity(entityId);
    return this.getEntityById(entityId)!;
  }

  public addObservation(entityIdOrName: string, content: string, category = 'general'): MemoryObservation {
    const entityId = this.resolveEntityId(entityIdOrName);
    if (!entityId) throw new Error(`Entity not found: ${entityIdOrName}`);
    const clean = content.trim();
    if (!clean) throw new Error('Observation content cannot be empty');

    const dup = this.db
      .prepare('SELECT * FROM observations WHERE entity_id = ? AND content = ?')
      .get(entityId, clean) as Record<string, unknown> | undefined;
    if (dup) {
      return {
        id: String(dup.id),
        entityId: String(dup.entity_id),
        content: String(dup.content),
        category: String(dup.category),
        createdAt: String(dup.created_at),
      };
    }

    const now = new Date().toISOString();
    const id = makeId('obs');
    this.db
      .prepare('INSERT INTO observations (id, entity_id, content, category, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, entityId, clean, category, now);
    this.db.prepare('UPDATE entities SET updated_at = ? WHERE id = ?').run(now, entityId);

    const ent = this.getEntityById(entityId);
    this.logActivity('add_observation', entityId, ent?.name ?? null, clean.slice(0, 120), now);
    this.reindexEntity(entityId);

    return { id, entityId, content: clean, category, createdAt: now };
  }

  public deleteObservation(observationId: string): boolean {
    const row = this.db
      .prepare('SELECT entity_id, content FROM observations WHERE id = ?')
      .get(observationId) as { entity_id: string; content: string } | undefined;
    if (!row) return false;
    this.db.prepare('DELETE FROM observations WHERE id = ?').run(observationId);
    this.db.prepare('UPDATE entities SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), row.entity_id);
    this.reindexEntity(row.entity_id);
    this.logActivity('delete_observation', row.entity_id, null, `移除观察: ${row.content.slice(0, 80)}`);
    return true;
  }

  public deleteEntity(entityIdOrName: string): boolean {
    const entityId = this.resolveEntityId(entityIdOrName);
    if (!entityId) return false;
    const ent = this.getEntityById(entityId);
    this.db.prepare('DELETE FROM memory_fts WHERE entity_id = ?').run(entityId);
    this.db.prepare('DELETE FROM entities WHERE id = ?').run(entityId);
    this.logActivity('delete_entity', entityId, ent?.name ?? null, `删除节点 ${ent?.name ?? entityId}`);
    return true;
  }

  public upsertRelation(input: UpsertRelationInput): MemoryRelation {
    const fromId = this.resolveEntityId(input.from);
    const toId = this.resolveEntityId(input.to);
    if (!fromId) throw new Error(`Source entity not found: ${input.from}`);
    if (!toId) throw new Error(`Target entity not found: ${input.to}`);
    if (fromId === toId) throw new Error('Cannot create self-loop relation');

    const relationType = input.relationType.trim().toUpperCase().replace(/\s+/g, '_') || 'RELATES_TO';
    const weight = Math.max(0.1, Math.min(1.0, Number(input.weight ?? 0.7)));
    const description = (input.description ?? '').trim();
    const now = new Date().toISOString();

    const existing = this.db
      .prepare('SELECT id, created_at FROM relations WHERE from_id = ? AND to_id = ? AND relation_type = ?')
      .get(fromId, toId, relationType) as { id: string; created_at: string } | undefined;

    let id: string;
    let createdAt: string;
    if (existing) {
      id = existing.id;
      createdAt = existing.created_at;
      this.db
        .prepare('UPDATE relations SET weight = ?, description = ? WHERE id = ?')
        .run(weight, description, id);
    } else {
      id = makeId('rel');
      createdAt = now;
      this.db
        .prepare(
          'INSERT INTO relations (id, from_id, to_id, relation_type, weight, description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        .run(id, fromId, toId, relationType, weight, description, now);
      const f = this.getEntityById(fromId);
      const t = this.getEntityById(toId);
      this.logActivity('create_relation', fromId, f?.name ?? null, `${f?.name} —[${relationType}]→ ${t?.name}`, now);
    }

    const fromEnt = this.getEntityById(fromId)!;
    const toEnt = this.getEntityById(toId)!;
    return {
      id,
      fromId,
      toId,
      fromName: fromEnt.name,
      toName: toEnt.name,
      relationType,
      weight,
      description,
      createdAt,
    };
  }

  public deleteRelation(relationId: string): boolean {
    const info = this.db.prepare('DELETE FROM relations WHERE id = ?').run(relationId);
    return Number(info.changes) > 0;
  }

  /**
   * Find existing active/pinned entities semantically similar to a candidate title+summary,
   * used to prevent fragmented duplicate memories and surface merge/supersede suggestions.
   */
  public findSimilarEntities(
    name: string,
    summary: string,
    opts?: { excludeId?: string; entityType?: string; project?: string; threshold?: number; limit?: number }
  ): { entity: MemoryEntity; similarity: number }[] {
    const threshold = opts?.threshold ?? 0.62;
    const limit = opts?.limit ?? 4;
    const qVec = computeEmbedding([
      { text: name, weight: 3.0 },
      { text: summary, weight: 1.5 },
    ]);
    const vecRows = this.db.prepare('SELECT entity_id, vector_blob FROM entity_vectors').all() as {
      entity_id: string;
      vector_blob: Uint8Array;
    }[];
    const all = new Map(this.getAllEntities().map((e) => [e.id, e]));
    const hits: { entity: MemoryEntity; similarity: number }[] = [];

    const queryText = `${name} ${summary}`;
    for (const r of vecRows) {
      if (opts?.excludeId && r.entity_id === opts.excludeId) continue;
      const ent = all.get(r.entity_id);
      if (!ent || ent.status === 'archived') continue;
      if (opts?.entityType && ent.entityType !== opts.entityType) continue;
      if (opts?.project && ent.project !== opts.project && ent.project !== '__global__') continue;
      const bytes = r.vector_blob;
      if (!bytes || bytes.byteLength !== VECTOR_DIM * 4) continue;
      const arr = new Float32Array(bytes.buffer, bytes.byteOffset, VECTOR_DIM);
      const sim = cosineSimilarity(qVec, arr);
      if (sim >= threshold) {
        // Guard against long-node hubness: require meaningful lexical overlap alongside vector similarity
        const ov = tokenOverlapStats(queryText, `${ent.name} ${ent.summary}`);
        if (ov.shared >= 2 || ov.jaccard >= 0.22 || sim >= 0.84) {
          hits.push({ entity: ent, similarity: Number(sim.toFixed(4)) });
        }
      }
    }
    hits.sort((a, b) => b.similarity - a.similarity);
    return hits.slice(0, limit);
  }

  /**
   * Mark an older entity as archived and create a SUPERSEDES evolution edge from the newer entity.
   */
  public supersedeEntity(
    newEntityIdOrName: string,
    oldEntityIdOrName: string,
    reason = '新决策/结论取代旧记忆'
  ): { newEntity: MemoryEntity; oldEntity: MemoryEntity; relation: MemoryRelation } {
    const newId = this.resolveEntityId(newEntityIdOrName);
    const oldId = this.resolveEntityId(oldEntityIdOrName);
    if (!newId) throw new Error(`New entity not found: ${newEntityIdOrName}`);
    if (!oldId) throw new Error(`Old entity not found: ${oldEntityIdOrName}`);
    if (newId === oldId) throw new Error('Entity cannot supersede itself');

    const oldEnt = this.getEntityById(oldId)!;
    const now = new Date().toISOString();
    this.db.prepare("UPDATE entities SET status = 'archived', updated_at = ? WHERE id = ?").run(now, oldId);
    const relation = this.upsertRelation({
      from: newId,
      to: oldId,
      relationType: 'SUPERSEDES',
      weight: 0.95,
      description: reason,
    });
    const newEnt = this.getEntityById(newId)!;
    this.logActivity('supersede', newId, newEnt.name, `取代并归档旧记忆「${oldEnt.name}」`, now);
    return { newEntity: newEnt, oldEntity: this.getEntityById(oldId)!, relation };
  }

  /**
   * Merge source entity's observations, tags, and relations into target entity, then remove source.
   */
  public mergeEntities(
    keepIdOrName: string,
    dropIdOrName: string
  ): { kept: MemoryEntity; observationsMoved: number; relationsMoved: number } {
    const keepId = this.resolveEntityId(keepIdOrName);
    const dropId = this.resolveEntityId(dropIdOrName);
    if (!keepId || !dropId) throw new Error('Both keep and drop entities must exist');
    if (keepId === dropId) throw new Error('Cannot merge an entity with itself');

    const keepEnt = this.getEntityById(keepId)!;
    const dropEnt = this.getEntityById(dropId)!;

    const existingObs = new Set(keepEnt.observations.map((o) => o.content.trim()));
    let observationsMoved = 0;
    for (const o of dropEnt.observations) {
      if (!existingObs.has(o.content.trim())) {
        this.addObservation(keepId, o.content, o.category);
        existingObs.add(o.content.trim());
        observationsMoved++;
      }
    }
    if (dropEnt.summary && !keepEnt.summary.includes(dropEnt.summary.slice(0, 20))) {
      this.addObservation(keepId, `合并摘要：${dropEnt.summary}`, 'merged');
      observationsMoved++;
    }

    const mergedTags = Array.from(new Set([...keepEnt.tags, ...dropEnt.tags]));
    this.upsertEntity({
      id: keepId,
      name: keepEnt.name,
      importance: Math.max(keepEnt.importance, dropEnt.importance),
      tags: mergedTags,
      source: keepEnt.source,
    });

    const rels = this.getAllRelations().filter((r) => r.fromId === dropId || r.toId === dropId);
    let relationsMoved = 0;
    for (const r of rels) {
      const nf = r.fromId === dropId ? keepId : r.fromId;
      const nt = r.toId === dropId ? keepId : r.toId;
      if (nf === nt) continue;
      try {
        this.upsertRelation({
          from: nf,
          to: nt,
          relationType: r.relationType,
          weight: r.weight,
          description: r.description,
        });
        relationsMoved++;
      } catch {
        // ignore duplicates
      }
    }

    this.deleteEntity(dropId);
    this.logActivity('merge', keepId, keepEnt.name, `合并重复节点「${dropEnt.name}」(+${observationsMoved}观察)`);
    return { kept: this.getEntityById(keepId)!, observationsMoved, relationsMoved };
  }

  /**
   * Ensure a non-project entity is anchored to its canonical project hub via PART_OF,
   * preventing isolated orphans in the graph.
   */
  public ensureProjectAnchor(entityId: string): boolean {
    const ent = this.getEntityById(entityId);
    if (!ent || ent.status === 'archived' || ent.entityType === 'project') return false;
    const proj = (ent.project || '').trim();
    if (!proj || proj === '__global__') return false;

    const rootProj = proj.includes('/') ? proj.split('/')[0].trim() : proj;
    let hub = this.getEntityByName(proj) ?? (rootProj !== proj ? this.getEntityByName(rootProj) : null);
    if (!hub || hub.entityType !== 'project') {
      hub = this.upsertEntity({
        name: rootProj,
        entityType: 'project',
        project: rootProj,
        summary: `${rootProj} 项目知识枢纽与核心沉淀`,
        importance: 5,
        status: 'pinned',
        source: 'sync',
        tags: [rootProj.toLowerCase()],
      });
    }
    if (hub.id === ent.id) return false;

    const exists = this.db
      .prepare('SELECT 1 FROM relations WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?) LIMIT 1')
      .get(ent.id, hub.id, hub.id, ent.id);
    if (exists) return false;

    this.upsertRelation({
      from: ent.id,
      to: hub.id,
      relationType: 'PART_OF',
      weight: 0.78,
      description: '自动归属项目枢纽',
    });
    return true;
  }

  /**
   * Graph Health & Weaving Engine:
   * 1. Anchor all isolated non-project active nodes to their canonical project hub.
   * 2. Weave high-confidence peer-to-peer semantic edges (within same project) using
   *    unbiased 512-dim cosine similarity + lexical token overlap so star leaves become
   *    cohesive topical sub-clusters without hairball bloat.
   */
  public weaveGraph(opts?: {
    semanticThreshold?: number;
    maxPeerEdgesPerNode?: number;
    maxTotalNewEdges?: number;
  }): { anchoredOrphans: number; peerEdgesCreated: number; remainingOrphans: number } {
    const semThreshold = opts?.semanticThreshold ?? 0.42;
    const maxPeerPerNode = opts?.maxPeerEdgesPerNode ?? 3;
    const maxTotalNew = opts?.maxTotalNewEdges ?? 180;

    let anchoredOrphans = 0;
    const allBefore = this.getAllEntities().filter((e) => e.status !== 'archived');
    const relsBefore = this.getAllRelations();
    const degMap = new Map<string, number>();
    const existingPairs = new Set<string>();
    const peerEdgeCount = new Map<string, number>();

    const activeIds = new Set(allBefore.map((e) => e.id));
    const entById = new Map(allBefore.map((e) => [e.id, e]));

    for (const r of relsBefore) {
      if (!activeIds.has(r.fromId) || !activeIds.has(r.toId)) continue;
      degMap.set(r.fromId, (degMap.get(r.fromId) ?? 0) + 1);
      degMap.set(r.toId, (degMap.get(r.toId) ?? 0) + 1);
      const pairKey = r.fromId < r.toId ? `${r.fromId}::${r.toId}` : `${r.toId}::${r.fromId}`;
      existingPairs.add(pairKey);
      const fe = entById.get(r.fromId);
      const te = entById.get(r.toId);
      if (fe && te && fe.entityType !== 'project' && te.entityType !== 'project' && r.relationType !== 'DOCUMENTS') {
        peerEdgeCount.set(r.fromId, (peerEdgeCount.get(r.fromId) ?? 0) + 1);
        peerEdgeCount.set(r.toId, (peerEdgeCount.get(r.toId) ?? 0) + 1);
      }
    }

    // Step 1: Anchor orphan nodes (deg === 0)
    for (const e of allBefore) {
      if (e.entityType === 'project') continue;
      if ((degMap.get(e.id) ?? 0) === 0) {
        if (this.ensureProjectAnchor(e.id)) {
          anchoredOrphans++;
          degMap.set(e.id, 1);
        }
      }
    }

    // Step 2: Weave high-confidence peer-to-peer semantic edges within same project (skip rule/project)
    const vecRows = this.db.prepare('SELECT entity_id, vector_blob FROM entity_vectors').all() as {
      entity_id: string;
      vector_blob: Uint8Array;
    }[];
    const vecMap = new Map<string, Float32Array>();
    for (const r of vecRows) {
      if (r.vector_blob && r.vector_blob.byteLength === VECTOR_DIM * 4) {
        vecMap.set(r.entity_id, new Float32Array(r.vector_blob.buffer, r.vector_blob.byteOffset, VECTOR_DIM));
      }
    }

    const candidates: { a: MemoryEntity; b: MemoryEntity; sim: number; relType: string }[] = [];
    const peers = this.getAllEntities().filter(
      (e) => e.status !== 'archived' && e.entityType !== 'project' && e.entityType !== 'rule'
    );
    const byProject = new Map<string, MemoryEntity[]>();
    for (const e of peers) {
      const rootProj = e.project.includes('/') ? e.project.split('/')[0] : e.project;
      const list = byProject.get(rootProj) ?? [];
      list.push(e);
      byProject.set(rootProj, list);
    }

    for (const group of byProject.values()) {
      for (let i = 0; i < group.length; i++) {
        const a = group[i];
        const va = vecMap.get(a.id);
        if (!va) continue;
        const textA = `${a.name} ${a.summary} ${a.tags.join(' ')}`;
        for (let j = i + 1; j < group.length; j++) {
          const b = group[j];
          const pairKey = a.id < b.id ? `${a.id}::${b.id}` : `${b.id}::${a.id}`;
          if (existingPairs.has(pairKey)) continue;
          const vb = vecMap.get(b.id);
          if (!vb) continue;
          const sim = cosineSimilarity(va, vb);
          if (sim < semThreshold) continue;
          const textB = `${b.name} ${b.summary} ${b.tags.join(' ')}`;
          const ov = tokenOverlapStats(textA, textB);
          if (ov.shared < 2 && ov.jaccard < 0.16) continue;

          let relType = 'RELATES_TO';
          if (a.entityType === 'decision' && b.entityType === 'pitfall') relType = 'SOLVES';
          else if (b.entityType === 'decision' && a.entityType === 'pitfall') relType = 'SOLVES';
          else if (a.entityType === 'paper' && b.entityType === 'paper') relType = 'EXTENDS';
          else if (a.entityType === 'decision' && b.entityType === 'tool') relType = 'USES';

          candidates.push({ a, b, sim, relType });
        }
      }
    }

    candidates.sort((x, y) => y.sim - x.sim);
    let peerEdgesCreated = 0;
    for (const c of candidates) {
      if (peerEdgesCreated >= maxTotalNew) break;
      const ca = peerEdgeCount.get(c.a.id) ?? 0;
      const cb = peerEdgeCount.get(c.b.id) ?? 0;
      if (ca >= maxPeerPerNode || cb >= maxPeerPerNode) continue;
      const pairKey = c.a.id < c.b.id ? `${c.a.id}::${c.b.id}` : `${c.b.id}::${c.a.id}`;
      if (existingPairs.has(pairKey)) continue;
      try {
        const fromId = c.relType === 'SOLVES' && c.b.entityType === 'decision' ? c.b.id : c.a.id;
        const toId = fromId === c.a.id ? c.b.id : c.a.id;
        this.upsertRelation({
          from: fromId,
          to: toId,
          relationType: c.relType,
          weight: Number(Math.min(0.88, Math.max(0.55, c.sim)).toFixed(2)),
          description: `语义自动织网 (sim=${c.sim.toFixed(2)})`,
        });
        existingPairs.add(pairKey);
        peerEdgeCount.set(c.a.id, ca + 1);
        peerEdgeCount.set(c.b.id, cb + 1);
        peerEdgesCreated++;
      } catch {
        // ignore
      }
    }

    // Recompute remaining orphans
    const finalActive = this.getAllEntities().filter((e) => e.status !== 'archived');
    const finalActiveIds = new Set(finalActive.map((e) => e.id));
    const finalDeg = new Map<string, number>();
    for (const r of this.getAllRelations()) {
      if (finalActiveIds.has(r.fromId) && finalActiveIds.has(r.toId)) {
        finalDeg.set(r.fromId, (finalDeg.get(r.fromId) ?? 0) + 1);
        finalDeg.set(r.toId, (finalDeg.get(r.toId) ?? 0) + 1);
      }
    }
    const remainingOrphans = finalActive.filter((e) => e.entityType !== 'project' && (finalDeg.get(e.id) ?? 0) === 0).length;

    if (anchoredOrphans > 0 || peerEdgesCreated > 0) {
      this.logActivity(
        'weave',
        null,
        'Graph Weave',
        `收容孤岛 ${anchoredOrphans} 个 · 织入语义边 ${peerEdgesCreated} 条`
      );
    }

    return { anchoredOrphans, peerEdgesCreated, remainingOrphans };
  }

  /**
   * Scan active graph for potential duplicate/overlapping entity pairs (same-type & high-confidence cross-type).
   */
  public findConsolidationCandidates(threshold = 0.62): {
    entityA: { id: string; name: string; entityType: string; project: string; updatedAt: string };
    entityB: { id: string; name: string; entityType: string; project: string; updatedAt: string };
    similarity: number;
  }[] {
    const entities = this.getAllEntities().filter((e) => e.status !== 'archived' && e.entityType !== 'project');
    const vecRows = this.db.prepare('SELECT entity_id, vector_blob FROM entity_vectors').all() as {
      entity_id: string;
      vector_blob: Uint8Array;
    }[];
    const vecMap = new Map<string, Float32Array>();
    for (const r of vecRows) {
      if (r.vector_blob && r.vector_blob.byteLength === VECTOR_DIM * 4) {
        vecMap.set(r.entity_id, new Float32Array(r.vector_blob.buffer, r.vector_blob.byteOffset, VECTOR_DIM));
      }
    }

    const pairs: {
      entityA: { id: string; name: string; entityType: string; project: string; updatedAt: string };
      entityB: { id: string; name: string; entityType: string; project: string; updatedAt: string };
      similarity: number;
    }[] = [];

    for (let i = 0; i < entities.length; i++) {
      const a = entities[i];
      const va = vecMap.get(a.id);
      if (!va) continue;
      for (let j = i + 1; j < entities.length; j++) {
        const b = entities[j];
        const sameType = a.entityType === b.entityType;
        const needed = sameType ? threshold : Math.min(0.82, threshold + 0.08);
        const vb = vecMap.get(b.id);
        if (!vb) continue;
        const sim = cosineSimilarity(va, vb);
        if (sim < needed) continue;
        const ov = tokenOverlapStats(`${a.name} ${a.summary}`, `${b.name} ${b.summary}`);
        if (ov.shared < 2 && ov.jaccard < 0.22 && sim < 0.85) continue;
        pairs.push({
          entityA: { id: a.id, name: a.name, entityType: a.entityType, project: a.project, updatedAt: a.updatedAt },
          entityB: { id: b.id, name: b.name, entityType: b.entityType, project: b.project, updatedAt: b.updatedAt },
          similarity: Number(sim.toFixed(4)),
        });
      }
    }
    pairs.sort((x, y) => y.similarity - x.similarity);
    return pairs.slice(0, 15);
  }

  public getAllEntities(): MemoryEntity[] {
    const entRows = this.db
      .prepare('SELECT * FROM entities ORDER BY importance DESC, updated_at DESC')
      .all() as Record<string, unknown>[];
    const obsRows = this.db
      .prepare('SELECT * FROM observations ORDER BY created_at ASC')
      .all() as Record<string, unknown>[];

    const obsMap = new Map<string, MemoryObservation[]>();
    for (const o of obsRows) {
      const eid = String(o.entity_id);
      let list = obsMap.get(eid);
      if (!list) {
        list = [];
        obsMap.set(eid, list);
      }
      list.push({
        id: String(o.id),
        entityId: eid,
        content: String(o.content),
        category: String(o.category || 'general'),
        createdAt: String(o.created_at),
      });
    }

    return entRows.map((row) => this.hydrateEntity(row, obsMap));
  }

  public getAllRelations(): MemoryRelation[] {
    const rows = this.db
      .prepare(
        `SELECT r.*, f.name AS from_name, t.name AS to_name
         FROM relations r
         JOIN entities f ON f.id = r.from_id
         JOIN entities t ON t.id = r.to_id
         ORDER BY r.weight DESC, r.created_at DESC`
      )
      .all() as Record<string, unknown>[];

    return rows.map((r) => ({
      id: String(r.id),
      fromId: String(r.from_id),
      toId: String(r.to_id),
      fromName: String(r.from_name),
      toName: String(r.to_name),
      relationType: String(r.relation_type),
      weight: Number(r.weight || 0.65),
      description: String(r.description || ''),
      createdAt: String(r.created_at),
    }));
  }

  public getGraphPayload(options?: {
    initialFocus?: string;
    initialView?: '3d' | '2d' | 'analytics';
    initialQuery?: string;
    lightweight?: boolean;
  }): GraphPayload {
    const fullEntities = this.getAllEntities();
    const relations = this.getAllRelations();
    const stats = this.computeStats(fullEntities, relations);
    const entities = options?.lightweight
      ? fullEntities.map((e) => ({
          ...e,
          observationCount: e.observations.length,
          observations: [],
        }))
      : fullEntities.map((e) => ({
          ...e,
          observationCount: e.observations.length,
        }));
    return {
      entities,
      relations,
      stats,
      initialFocus: options?.initialFocus,
      initialView: options?.initialView,
      initialQuery: options?.initialQuery,
    };
  }

  private computeStats(entities: MemoryEntity[], relations: MemoryRelation[]): GraphStats {
    let observationCount = 0;
    let pinnedCount = 0;
    let totalRecalls = 0;
    const projectMap = new Map<string, number>();
    const typeCounts: Record<string, number> = {};

    for (const e of entities) {
      observationCount += e.observations.length;
      if (e.status === 'pinned') pinnedCount++;
      totalRecalls += e.accessCount;
      projectMap.set(e.project, (projectMap.get(e.project) ?? 0) + 1);
      typeCounts[e.entityType] = (typeCounts[e.entityType] ?? 0) + 1;
    }

    const projects = Array.from(projectMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);

    const heatmap: number[][] = Array.from({ length: 7 }, () => new Array(24).fill(0));
    const dailyMap = new Map<string, number>();

    const actRows = this.db
      .prepare('SELECT * FROM activity_log ORDER BY created_at DESC LIMIT 400')
      .all() as Record<string, unknown>[];

    const recordTimestamp = (iso: string) => {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return;
      heatmap[d.getDay()][d.getHours()] += 1;
      const key = d.toISOString().slice(0, 10);
      dailyMap.set(key, (dailyMap.get(key) ?? 0) + 1);
    };

    for (const a of actRows) recordTimestamp(String(a.created_at));
    if (actRows.length < 15) {
      for (const e of entities) recordTimestamp(e.updatedAt);
    }

    const dailyTrend = Array.from(dailyMap.entries())
      .map(([date, count]) => ({ date, count }))
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-30);

    const recentActivities: ActivityItem[] = actRows.slice(0, 40).map((r) => ({
      id: String(r.id),
      action: String(r.action),
      entityId: r.entity_id ? String(r.entity_id) : null,
      entityName: r.entity_name ? String(r.entity_name) : null,
      detail: String(r.detail || ''),
      createdAt: String(r.created_at),
    }));

    return {
      entityCount: entities.length,
      observationCount,
      relationCount: relations.length,
      pinnedCount,
      totalRecalls,
      projects,
      typeCounts,
      heatmap,
      dailyTrend,
      recentActivities,
    };
  }

  /**
   * Three-way hybrid search:
   * 1. CJK-aware FTS5 BM25
   * 2. Neural 512-dim embeddings (when local ONNX server is active) with zero-dependency FNV-1a 512-dim fallback
   * 3. Importance + recency boost + 1-hop knowledge graph spreading activation (viaGraph passthrough)
   */
  public hybridSearch(
    query: string,
    opts?: {
      limit?: number;
      project?: string;
      includeArchived?: boolean;
      recordAccess?: boolean;
      queryNeuralVec?: Float32Array | null;
      neuralModel?: string | null;
    }
  ): SearchHit[] {
    const limit = Math.max(1, Math.min(30, opts?.limit ?? 8));
    const includeArchived = opts?.includeArchived ?? false;
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    const tokens = Array.from(new Set(tokenizeText(cleanQuery))).filter((t) => t.length >= 1);
    const ftsScores = new Map<string, number>();

    if (tokens.length > 0) {
      // Prioritize multi-char tokens when available for precision
      const multiTokens = tokens.filter((t) => t.length >= 2);
      const queryTokens = (multiTokens.length > 0 ? multiTokens : tokens).slice(0, 18);
      const ftsExpr = queryTokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');

      try {
        const rows = this.db
          .prepare(
            `SELECT entity_id, bm25(memory_fts, 0.0, 3.0, 1.0, 2.0) AS rank
             FROM memory_fts
             WHERE memory_fts MATCH ?
             ORDER BY rank ASC
             LIMIT 60`
          )
          .all(ftsExpr) as { entity_id: string; rank: number }[];

        for (const r of rows) {
          // SQLite bm25() returns negative values where more negative is better
          const pos = Math.max(0, -Number(r.rank));
          const norm = pos / (pos + 4.0);
          ftsScores.set(r.entity_id, norm);
        }
      } catch {
        // Fallback silently to vector + substring matching
      }
    }

    const qVec = computeEmbedding([{ text: cleanQuery, weight: 1.0 }]);
    const vecRows = this.db.prepare('SELECT entity_id, vector_blob FROM entity_vectors').all() as {
      entity_id: string;
      vector_blob: Uint8Array;
    }[];
    const vecScores = new Map<string, number>();
    for (const r of vecRows) {
      const bytes = r.vector_blob;
      if (!bytes || bytes.byteLength !== VECTOR_DIM * 4) continue;
      const arr = new Float32Array(bytes.buffer, bytes.byteOffset, VECTOR_DIM);
      const sim = cosineSimilarity(qVec, arr);
      if (sim > 0.05) vecScores.set(r.entity_id, sim);
    }

    // Optional calibrated neural embedding similarity (BGE v1.5 anisotropic floor ~0.42)
    const neuralScores = new Map<string, number>();
    const qNeural = opts?.queryNeuralVec;
    if (qNeural && qNeural.length > 0) {
      const nRows = opts?.neuralModel
        ? (this.db
            .prepare('SELECT entity_id, vector_blob FROM entity_neural_vectors WHERE model = ?')
            .all(opts.neuralModel) as { entity_id: string; vector_blob: Uint8Array }[])
        : (this.db
            .prepare('SELECT entity_id, vector_blob FROM entity_neural_vectors')
            .all() as { entity_id: string; vector_blob: Uint8Array }[]);
      const dim = qNeural.length;
      for (const r of nRows) {
        const bytes = r.vector_blob;
        if (!bytes || bytes.byteLength !== dim * 4) continue;
        const arr = new Float32Array(bytes.buffer, bytes.byteOffset, dim);
        const rawCos = cosineSimilarity(qNeural, arr);
        const calibrated = Math.max(0, Math.min(1, (rawCos - 0.42) / 0.42));
        if (calibrated > 0.04) neuralScores.set(r.entity_id, calibrated);
      }
    }

    const allEntities = this.getAllEntities();
    const allRelations = this.getAllRelations();
    const entityMap = new Map(allEntities.map((e) => [e.id, e]));
    const lowerQ = cleanQuery.toLowerCase();
    const nowMs = Date.now();

    const scored: {
      entity: MemoryEntity;
      score: number;
      ftsScore: number;
      semanticScore: number;
      matchedObservations: string[];
      viaGraph?: boolean;
      viaGraphFrom?: string;
    }[] = [];

    for (const ent of allEntities) {
      if (!includeArchived && ent.status === 'archived') continue;
      if (opts?.project && opts.project !== 'all' && ent.project !== opts.project && ent.project !== '__global__') {
        continue;
      }

      let fts = ftsScores.get(ent.id) ?? 0;
      const fnvSem = vecScores.get(ent.id) ?? 0;
      const neuralSem = neuralScores.get(ent.id) ?? 0;
      const hasNeural = neuralSem > 0;
      const sem = hasNeural ? Math.max(fnvSem, neuralSem) : fnvSem;

      // Exact/substring boost for entity name or tags
      let exactBoost = 0;
      if (ent.name.toLowerCase() === lowerQ) exactBoost = 0.55;
      else if (ent.name.toLowerCase().includes(lowerQ)) exactBoost = 0.32;
      else if (ent.summary.toLowerCase().includes(lowerQ)) exactBoost = 0.18;
      else if (ent.tags.some((t) => t.toLowerCase().includes(lowerQ))) exactBoost = 0.22;

      const matchedObs = ent.observations
        .map((o) => o.content)
        .filter((c) => {
          const lc = c.toLowerCase();
          return lc.includes(lowerQ) || tokens.some((t) => t.length >= 2 && lc.includes(t));
        })
        .slice(0, 4);

      if (matchedObs.length > 0 && fts === 0) {
        fts = 0.25;
      }

      if (fts === 0 && sem < 0.22 && exactBoost === 0) continue;

      // Multiplicative prior weighting; when lexical overlap is zero, allow strong neural paraphrases into pool
      const semWeight = hasNeural ? (fts === 0 ? 0.62 : 0.44) : 0.34;
      const textRelevance = 0.56 * fts + semWeight * sem + exactBoost;
      if (textRelevance < 0.18) continue;

      const impNorm = (ent.importance - 1) / 4; // 0..1
      const ageDays = Math.max(0, (nowMs - new Date(ent.updatedAt).getTime()) / 86400000);
      const recency = Math.exp(-ageDays / 45);
      const pinBoost = ent.status === 'pinned' ? 0.08 : 0;

      const total = textRelevance * (1.0 + 0.16 * impNorm + 0.08 * recency + pinBoost);

      scored.push({
        entity: ent,
        score: Number(total.toFixed(4)),
        ftsScore: Number(fts.toFixed(4)),
        semanticScore: Number(sem.toFixed(4)),
        matchedObservations: matchedObs,
      });
    }

    // True 1-hop graph spreading activation from top direct hits (calibrated so neighbors actually reach reranker)
    scored.sort((a, b) => b.score - a.score);
    const scoreById = new Map(scored.map((s) => [s.entity.id, s]));
    const seeds = scored.slice(0, 8);
    for (const seed of seeds) {
      if (seed.score < 0.26) continue;
      for (const r of allRelations) {
        if (r.relationType === 'PART_OF' && seed.entity.entityType === 'project') continue;
        const nbId = r.fromId === seed.entity.id ? r.toId : r.toId === seed.entity.id ? r.fromId : null;
        if (!nbId) continue;
        const nbEnt = entityMap.get(nbId);
        if (!nbEnt || nbEnt.entityType === 'project' || nbEnt.entityType === 'rule') continue;
        if (!includeArchived && nbEnt.status === 'archived') continue;
        if (opts?.project && opts.project !== 'all' && nbEnt.project !== opts.project && nbEnt.project !== '__global__') {
          continue;
        }
        const boost = Math.min(0.28, seed.score * (r.weight || 0.65) * 0.32);
        const existing = scoreById.get(nbId);
        if (existing) {
          existing.score = Number((existing.score + boost * 0.6).toFixed(4));
        } else if (boost >= 0.08) {
          const nbSem = Math.max(vecScores.get(nbId) ?? 0, neuralScores.get(nbId) ?? 0);
          const graphScore = Math.min(0.42, boost + 0.30 * nbSem);
          const item = {
            entity: nbEnt,
            score: Number(graphScore.toFixed(4)),
            ftsScore: 0,
            semanticScore: Number(nbSem.toFixed(4)),
            matchedObservations: [],
            viaGraph: true,
            viaGraphFrom: seed.entity.name,
          };
          scoreById.set(nbId, item);
          scored.push(item);
        }
      }
    }

    scored.sort((a, b) => b.score - a.score);
    let top = scored.slice(0, limit);
    // Reserve up to 2 slots for strong 1-hop graph neighbors when limit >= 6 so reranker can judge them
    if (limit >= 6) {
      const topIds = new Set(top.map((t) => t.entity.id));
      const extraGraph = scored
        .filter((s) => s.viaGraph && !topIds.has(s.entity.id) && s.score >= 0.12)
        .slice(0, 2);
      if (extraGraph.length > 0 && top.length >= limit) {
        top = [...top.slice(0, limit - extraGraph.length), ...extraGraph];
      }
    }

    if (opts?.recordAccess && top.length > 0) {
      const now = new Date().toISOString();
      const stmt = this.db.prepare(
        'UPDATE entities SET access_count = access_count + 1, last_accessed_at = ? WHERE id = ?'
      );
      for (const item of top.slice(0, 5)) {
        stmt.run(now, item.entity.id);
        item.entity.accessCount += 1;
        item.entity.lastAccessedAt = now;
      }
      this.logActivity('recall', top[0].entity.id, top[0].entity.name, `检索 "${cleanQuery.slice(0, 60)}" 命中 ${top.length} 条`, now);
    }

    return top.map((item) => {
      const neighbors = allRelations
        .filter((r) => r.fromId === item.entity.id || r.toId === item.entity.id)
        .sort((a, b) => b.weight - a.weight)
        .slice(0, 6)
        .map((r) => {
          const isOut = r.fromId === item.entity.id;
          const otherId = isOut ? r.toId : r.fromId;
          const other = entityMap.get(otherId);
          return {
            entityId: otherId,
            entityName: isOut ? r.toName : r.fromName,
            entityType: other?.entityType ?? 'concept',
            relationType: r.relationType,
            direction: (isOut ? 'out' : 'in') as 'out' | 'in',
            weight: r.weight,
          };
        });

      return {
        ...item,
        neighbors,
      };
    });
  }

  /**
   * Import standard Anthropic MCP memory.json (JSONL) or full Memory Atlas JSON backup.
   */
  public importMemoryText(rawText: string, defaultProject = '__global__'): { entitiesImported: number; relationsImported: number } {
    const trimmed = rawText.trim();
    if (!trimmed) return { entitiesImported: 0, relationsImported: 0 };

    let entitiesImported = 0;
    let relationsImported = 0;

    // Try full JSON object first
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed.entities)) {
          for (const e of parsed.entities) {
            if (!e?.name) continue;
            const obs = Array.isArray(e.observations)
              ? e.observations.map((o: unknown) => (typeof o === 'string' ? o : (o as { content?: string })?.content ?? '')).filter(Boolean)
              : [];
            this.upsertEntity({
              name: String(e.name),
              entityType: e.entityType || e.type || 'concept',
              project: e.project || defaultProject,
              summary: e.summary || '',
              importance: e.importance || 3,
              status: e.status || 'active',
              source: 'import',
              tags: Array.isArray(e.tags) ? e.tags : [],
              observations: obs,
            });
            entitiesImported++;
          }
          if (Array.isArray(parsed.relations)) {
            for (const r of parsed.relations) {
              const from = r.from || r.fromName;
              const to = r.to || r.toName;
              if (!from || !to) continue;
              try {
                this.upsertRelation({
                  from: String(from),
                  to: String(to),
                  relationType: String(r.relationType || r.type || 'RELATES_TO'),
                  weight: r.weight ?? 0.7,
                  description: r.description || '',
                });
                relationsImported++;
              } catch {
                // Skip dangling endpoints
              }
            }
          }
          return { entitiesImported, relationsImported };
        }
      } catch {
        // Fall through to JSONL parser
      }
    }

    // Standard MCP server-memory JSONL format
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim());
    const pendingRelations: { from: string; to: string; relationType: string }[] = [];

    for (const line of lines) {
      try {
        const obj = JSON.parse(line);
        if (obj.type === 'entity' && obj.name) {
          this.upsertEntity({
            name: String(obj.name),
            entityType: obj.entityType || 'concept',
            project: obj.project || defaultProject,
            summary: obj.summary || '',
            source: 'import',
            observations: Array.isArray(obj.observations) ? obj.observations.map(String) : [],
          });
          entitiesImported++;
        } else if (obj.type === 'relation' && obj.from && obj.to) {
          pendingRelations.push({
            from: String(obj.from),
            to: String(obj.to),
            relationType: String(obj.relationType || 'RELATES_TO'),
          });
        }
      } catch {
        // Ignore malformed lines
      }
    }

    for (const rel of pendingRelations) {
      try {
        // Auto-create missing endpoint so imported graph stays intact
        if (!this.resolveEntityId(rel.from)) {
          this.upsertEntity({ name: rel.from, entityType: 'concept', project: defaultProject, source: 'import' });
          entitiesImported++;
        }
        if (!this.resolveEntityId(rel.to)) {
          this.upsertEntity({ name: rel.to, entityType: 'concept', project: defaultProject, source: 'import' });
          entitiesImported++;
        }
        this.upsertRelation(rel);
        relationsImported++;
      } catch {
        // Skip self-loops
      }
    }

    return { entitiesImported, relationsImported };
  }

  public exportJsonl(): string {
    const entities = this.getAllEntities();
    const relations = this.getAllRelations();
    const lines: string[] = [];
    for (const e of entities) {
      lines.push(
        JSON.stringify({
          type: 'entity',
          name: e.name,
          entityType: e.entityType,
          project: e.project,
          summary: e.summary,
          importance: e.importance,
          status: e.status,
          tags: e.tags,
          observations: e.observations.map((o) => o.content),
        })
      );
    }
    for (const r of relations) {
      lines.push(
        JSON.stringify({
          type: 'relation',
          from: r.fromName,
          to: r.toName,
          relationType: r.relationType,
          weight: r.weight,
        })
      );
    }
    return lines.join('\n');
  }

  public exportMarkdownVault(targetDir: string): { filesWritten: number; vaultDir: string } {
    fs.mkdirSync(targetDir, { recursive: true });
    const entities = this.getAllEntities();
    const relations = this.getAllRelations();
    let filesWritten = 0;

    for (const e of entities) {
      const safeName = e.name.replace(/[<>:"/\\|?*]+/g, '_').slice(0, 80);
      const outRels = relations.filter((r) => r.fromId === e.id);
      const inRels = relations.filter((r) => r.toId === e.id);

      const md = [
        '---',
        `id: ${e.id}`,
        `type: ${e.entityType}`,
        `project: ${e.project}`,
        `importance: ${e.importance}`,
        `status: ${e.status}`,
        `tags: [${e.tags.join(', ')}]`,
        `updatedAt: ${e.updatedAt}`,
        '---',
        '',
        `# ${e.name}`,
        '',
        e.summary ? `> ${e.summary}\n` : '',
        '## Observations',
        ...(e.observations.length > 0
          ? e.observations.map((o) => `- ${o.content}`)
          : ['- （暂无观察记录）']),
        '',
        '## Relations',
        ...outRels.map((r) => `- ${r.relationType} → [[${r.toName}]]`),
        ...inRels.map((r) => `- [[${r.fromName}]] —${r.relationType}→ 本节点`),
        '',
      ].join('\n');

      fs.writeFileSync(path.join(targetDir, `${safeName}.md`), md, 'utf-8');
      filesWritten++;
    }

    return { filesWritten, vaultDir: targetDir };
  }

  public close(): void {
    this.db.close();
  }
}
