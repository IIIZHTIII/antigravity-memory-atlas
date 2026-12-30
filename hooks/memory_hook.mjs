// hooks/memory_hook.ts
import crypto2 from "node:crypto";
import fs4 from "node:fs";
import os2 from "node:os";
import path4 from "node:path";

// server/db.ts
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
var VALID_ENTITY_TYPES = /* @__PURE__ */ new Set([
  "project",
  "decision",
  "pitfall",
  "preference",
  "paper",
  "concept",
  "tool",
  "rule",
  "artifact",
  "person"
]);
var VECTOR_DIM = 512;
var STOPWORDS = /* @__PURE__ */ new Set([
  // Common Chinese conversational / meta fillers that cause false FTS collisions
  "\u4EC0\u4E48",
  "\u600E\u4E48",
  "\u600E\u6837",
  "\u5982\u4F55",
  "\u4E00\u4E0B",
  "\u8FD9\u4E2A",
  "\u90A3\u4E2A",
  "\u8FD9\u4E9B",
  "\u90A3\u4E9B",
  "\u8FD9\u91CC",
  "\u90A3\u91CC",
  "\u90E8\u5206",
  "\u8FD9\u90E8\u5206",
  "\u8FD8\u6709",
  "\u7136\u540E",
  "\u4EE5\u53CA",
  "\u6216\u8005",
  "\u4F46\u662F",
  "\u4E0D\u8FC7",
  "\u56E0\u4E3A",
  "\u6240\u4EE5",
  "\u5982\u679C",
  "\u53EF\u4EE5",
  "\u80FD\u591F",
  "\u9700\u8981",
  "\u5E94\u8BE5",
  "\u73B0\u5728",
  "\u5DF2\u7ECF",
  "\u521A\u521A",
  "\u987A\u624B",
  "\u76F4\u63A5",
  "\u4E00\u4E9B",
  "\u4ED4\u7EC6",
  "\u68C0\u67E5",
  "\u770B\u770B",
  "\u5E2E\u6211",
  "\u5E2E\u5FD9",
  "\u65B9\u5411",
  "\u95EE\u9898",
  "\u60C5\u51B5",
  "\u4E1C\u897F",
  "\u5185\u5BB9",
  "\u4F18\u5316",
  "\u6539\u8FDB",
  "\u5347\u7EA7",
  "\u8C03\u6574",
  "\u5904\u7406",
  "\u5B9E\u73B0",
  "\u4F7F\u7528",
  "\u901A\u8FC7",
  "\u8FDB\u884C",
  "\u76F8\u5173",
  "\u5173\u4E8E",
  "\u662F\u5426",
  "\u6709\u6CA1\u6709",
  "\u662F\u4E0D\u662F",
  "\u80FD\u4E0D\u80FD",
  "\u8981\u4E0D\u8981",
  "\u6211\u4EEC",
  "\u4F60\u4EEC",
  "\u4ED6\u4EEC",
  "\u81EA\u5DF1",
  "\u76EE\u524D",
  "\u975E\u5E38",
  "\u6BD4\u8F83",
  "\u8FD8\u662F",
  "\u5C31\u662F",
  "\u4E0D\u662F",
  "\u6CA1\u6709",
  "\u4E00\u4E2A",
  "\u4E00\u79CD",
  "\u4E3B\u8981",
  "\u5177\u4F53",
  "\u91CC\u9762",
  // Common English fillers
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "have",
  "what",
  "how",
  "can",
  "are",
  "you"
]);
function normalizeEntityType(raw) {
  if (!raw) return "concept";
  const k = raw.trim().toLowerCase();
  if (VALID_ENTITY_TYPES.has(k)) return k;
  if (k.includes("proj")) return "project";
  if (k.includes("decis") || k.includes("arch") || k.includes("plan")) return "decision";
  if (k.includes("pit") || k.includes("bug") || k.includes("err") || k.includes("warn") || k.includes("feedback")) return "pitfall";
  if (k.includes("pref") || k.includes("user") || k.includes("style")) return "preference";
  if (k.includes("paper") || k.includes("research") || k.includes("study")) return "paper";
  if (k.includes("tool") || k.includes("plugin") || k.includes("mcp") || k.includes("script")) return "tool";
  if (k.includes("rule") || k.includes("guide") || k.includes("policy")) return "rule";
  if (k.includes("doc") || k.includes("art") || k.includes("summary") || k.includes("note") || k.includes("file")) return "artifact";
  if (k.includes("person") || k.includes("people") || k.includes("author")) return "person";
  return "concept";
}
function tokenizeText(text) {
  if (!text) return [];
  const lower = text.toLowerCase();
  const tokens = [];
  const asciiMatches = lower.match(/[a-z0-9][a-z0-9_\-.]{1,40}/g);
  if (asciiMatches) {
    for (const m of asciiMatches) {
      if (!STOPWORDS.has(m)) tokens.push(m);
      if (m.includes("_") || m.includes("-") || m.includes(".")) {
        for (const sub of m.split(/[_\-.]+/)) {
          if (sub.length >= 2 && !STOPWORDS.has(sub)) tokens.push(sub);
        }
      }
    }
  }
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
function buildSearchDocument(text) {
  return tokenizeText(text).join(" ");
}
function fnv1a(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function computeEmbedding(parts) {
  const vec = new Float32Array(VECTOR_DIM);
  for (const part of parts) {
    if (!part.text) continue;
    const tokens = tokenizeText(part.text);
    for (const tok of tokens) {
      const specificity = tok.length >= 2 ? 1.5 : 0.6;
      const h1 = fnv1a(tok);
      const h2 = fnv1a(tok + "#2");
      const idx1 = h1 & VECTOR_DIM - 1;
      const sign1 = (h1 >>> 16 & 1) === 0 ? 1 : -1;
      const idx2 = h2 & VECTOR_DIM - 1;
      const sign2 = (h2 >>> 16 & 1) === 0 ? 1 : -1;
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
function tokenOverlapStats(textA, textB) {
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
function cosineSimilarity(a, b) {
  let dot = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) dot += a[i] * b[i];
  return Math.max(0, Math.min(1, dot));
}
function makeId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}
var MemoryDatabase = class {
  db;
  dbPath;
  constructor(dataDir) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, "memory_atlas.db");
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
  }
  initSchema() {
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
    const VEC_SCHEMA = "512_unbiased_v2";
    if (this.getMeta("vec_schema") !== VEC_SCHEMA) {
      const cntRow = this.db.prepare("SELECT COUNT(*) AS c FROM entities").get();
      if (cntRow && Number(cntRow.c) > 0) {
        this.reindexAll();
      }
      this.setMeta("vec_schema", VEC_SCHEMA);
    }
  }
  getMeta(key) {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return row ? row.value : null;
  }
  setMeta(key, value) {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }
  logActivity(action, entityId, entityName, detail, createdAt) {
    const ts = createdAt ?? (/* @__PURE__ */ new Date()).toISOString();
    this.db.prepare(
      "INSERT INTO activity_log (id, action, entity_id, entity_name, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(makeId("act"), action, entityId, entityName, detail.slice(0, 280), ts);
  }
  recordRecalls(entityIds, query) {
    if (entityIds.length === 0) return;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const stmt = this.db.prepare(
      "UPDATE entities SET access_count = access_count + 1, last_accessed_at = ? WHERE id = ?"
    );
    let firstName = null;
    for (const id of entityIds) {
      stmt.run(now, id);
      if (!firstName) {
        const ent = this.getEntityById(id);
        firstName = ent?.name ?? null;
      }
    }
    this.logActivity("recall", entityIds[0], firstName, `\u5524\u8D77 "${query.slice(0, 56)}" (${entityIds.length} \u6761)`, now);
  }
  reindexAll() {
    const rows = this.db.prepare("SELECT id FROM entities").all();
    for (const r of rows) this.reindexEntity(r.id);
  }
  reindexEntity(entityId) {
    const entity = this.getEntityById(entityId);
    if (!entity) return;
    const obsText = entity.observations.map((o) => o.content).join("\n");
    const tagsText = entity.tags.join(" ");
    const nameTokens = buildSearchDocument(`${entity.name} ${entity.project}`);
    const bodyTokens = buildSearchDocument(`${entity.summary} ${obsText}`);
    const tagsTokens = buildSearchDocument(`${tagsText} ${entity.entityType}`);
    this.db.prepare("DELETE FROM memory_fts WHERE entity_id = ?").run(entityId);
    this.db.prepare("INSERT INTO memory_fts (entity_id, name_tokens, body_tokens, tags_tokens) VALUES (?, ?, ?, ?)").run(entityId, nameTokens, bodyTokens, tagsTokens);
    const vec = computeEmbedding([
      { text: entity.name, weight: 3 },
      { text: `${entity.project} ${tagsText}`, weight: 2 },
      { text: entity.summary, weight: 1.6 },
      { text: obsText, weight: 1 }
    ]);
    const buf = Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
    this.db.prepare(
      `INSERT INTO entity_vectors (entity_id, vector_blob, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(entity_id) DO UPDATE SET vector_blob = excluded.vector_blob, updated_at = excluded.updated_at`
    ).run(entityId, buf, (/* @__PURE__ */ new Date()).toISOString());
  }
  buildNeuralEmbedText(ent) {
    const obsPreview = ent.observations.slice(0, 4).map((o) => o.content.trim()).filter(Boolean).join("\uFF1B").slice(0, 360);
    const tagsStr = ent.tags.length > 0 ? ` [${ent.tags.slice(0, 8).join(", ")}]` : "";
    const head = `[${ent.entityType}|${ent.project}] ${ent.name}${tagsStr}`;
    const body = [ent.summary?.trim(), obsPreview].filter(Boolean).join("\n");
    return `${head}
${body}`.trim().slice(0, 720);
  }
  computeTextHash(text) {
    return crypto.createHash("sha1").update(text).digest("hex").slice(0, 12);
  }
  saveNeuralVector(entityId, model, vec, textHash) {
    const buf = Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
    this.db.prepare(
      `INSERT INTO entity_neural_vectors (entity_id, model, vector_blob, text_hash, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(entity_id) DO UPDATE SET
           model = excluded.model,
           vector_blob = excluded.vector_blob,
           text_hash = excluded.text_hash,
           updated_at = excluded.updated_at`
    ).run(entityId, model, buf, textHash, (/* @__PURE__ */ new Date()).toISOString());
  }
  getEntitiesNeedingNeuralEmbed(model, opts) {
    const existingRows = this.db.prepare("SELECT entity_id, model, text_hash FROM entity_neural_vectors").all();
    const existingMap = new Map(existingRows.map((r) => [r.entity_id, r]));
    const entities = opts?.entityIds?.length ? opts.entityIds.map((id) => this.getEntityById(id)).filter(Boolean) : this.getAllEntities().filter((e) => opts?.includeArchived || e.status !== "archived");
    const limit = Math.max(1, opts?.limit ?? 1e3);
    const out = [];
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
  getNeuralVectorStats() {
    const totRow = this.db.prepare("SELECT COUNT(*) AS c FROM entities WHERE status != 'archived'").get();
    const embRow = this.db.prepare(
      `SELECT COUNT(*) AS c
         FROM entity_neural_vectors nv
         JOIN entities e ON e.id = nv.entity_id
         WHERE e.status != 'archived'`
    ).get();
    const modelRows = this.db.prepare("SELECT DISTINCT model FROM entity_neural_vectors").all();
    return {
      totalActive: Number(totRow?.c ?? 0),
      embeddedActive: Number(embRow?.c ?? 0),
      models: modelRows.map((m) => m.model)
    };
  }
  getEntityById(id) {
    const row = this.db.prepare("SELECT * FROM entities WHERE id = ?").get(id);
    if (!row) return null;
    return this.hydrateEntity(row);
  }
  getEntityByName(name) {
    const row = this.db.prepare("SELECT * FROM entities WHERE name = ? COLLATE NOCASE").get(name.trim());
    if (!row) return null;
    return this.hydrateEntity(row);
  }
  resolveEntityId(idOrName) {
    const key = idOrName.trim();
    const byId = this.db.prepare("SELECT id FROM entities WHERE id = ?").get(key);
    if (byId) return byId.id;
    const byName = this.db.prepare("SELECT id FROM entities WHERE name = ? COLLATE NOCASE").get(key);
    return byName ? byName.id : null;
  }
  hydrateEntity(row, obsMap) {
    const id = String(row.id);
    let tags = [];
    try {
      const parsed = JSON.parse(String(row.tags_json || "[]"));
      if (Array.isArray(parsed)) tags = parsed.map(String);
    } catch {
      tags = [];
    }
    let observations;
    if (obsMap) {
      observations = obsMap.get(id) ?? [];
    } else {
      const obsRows = this.db.prepare("SELECT * FROM observations WHERE entity_id = ? ORDER BY created_at ASC").all(id);
      observations = obsRows.map((o) => ({
        id: String(o.id),
        entityId: String(o.entity_id),
        content: String(o.content),
        category: String(o.category || "general"),
        createdAt: String(o.created_at)
      }));
    }
    return {
      id,
      name: String(row.name),
      entityType: normalizeEntityType(String(row.entity_type)),
      project: String(row.project || "__global__"),
      summary: String(row.summary || ""),
      importance: Math.max(1, Math.min(5, Number(row.importance || 3))),
      status: ["active", "pinned", "archived"].includes(String(row.status)) ? String(row.status) : "active",
      source: ["manual", "agent", "sync", "import"].includes(String(row.source)) ? String(row.source) : "agent",
      sourcePath: row.source_path ? String(row.source_path) : null,
      tags,
      accessCount: Number(row.access_count || 0),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      lastAccessedAt: row.last_accessed_at ? String(row.last_accessed_at) : null,
      observations
    };
  }
  getEntitiesBySourcePath(sourcePath) {
    const norm = path.normalize(sourcePath.trim());
    if (!norm) return [];
    const targetKey = process.platform === "win32" ? norm.toLowerCase() : norm;
    const rows = this.db.prepare("SELECT * FROM entities WHERE source_path IS NOT NULL").all();
    const matched = [];
    for (const r of rows) {
      const sp = path.normalize(String(r.source_path || ""));
      const key = process.platform === "win32" ? sp.toLowerCase() : sp;
      if (key === targetKey) {
        matched.push(this.hydrateEntity(r));
      }
    }
    return matched;
  }
  upsertEntity(input) {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const cleanName = input.name.trim();
    if (!cleanName) throw new Error("Entity name is required");
    const byName = this.getEntityByName(cleanName);
    let existing = null;
    if (input.id) {
      existing = this.getEntityById(input.id);
      if (existing && byName && byName.id !== existing.id) {
        this.mergeEntities(byName.id, existing.id);
        existing = this.getEntityById(byName.id);
      }
    }
    if (!existing) existing = byName;
    const entityType = input.entityType ? normalizeEntityType(input.entityType) : existing?.entityType ?? "concept";
    const project = (input.project ?? existing?.project ?? "__global__").trim() || "__global__";
    const summary = input.summary !== void 0 ? input.summary.trim() : existing?.summary ?? "";
    const importance = Math.max(1, Math.min(5, Math.round(input.importance ?? existing?.importance ?? 3)));
    const status = input.status ?? existing?.status ?? "active";
    const source = input.source ?? existing?.source ?? "agent";
    const rawSourcePath = input.sourcePath !== void 0 ? input.sourcePath : existing?.sourcePath ?? null;
    const sourcePath = rawSourcePath ? path.normalize(rawSourcePath) : null;
    const mergedTags = input.tags ? Array.from(new Set(input.tags.map((t) => t.trim()).filter(Boolean))) : existing?.tags ?? [];
    let entityId;
    if (existing) {
      entityId = existing.id;
      this.db.prepare(
        `UPDATE entities
           SET name = ?, entity_type = ?, project = ?, summary = ?, importance = ?,
               status = ?, source = ?, source_path = ?, tags_json = ?, updated_at = ?
           WHERE id = ?`
      ).run(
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
      if (input.source !== "sync") {
        this.logActivity("update_entity", entityId, cleanName, `\u66F4\u65B0\u8BB0\u5FC6\u8282\u70B9 [${entityType}]`, now);
      }
    } else {
      entityId = input.id && input.id.trim() ? input.id.trim() : makeId("ent");
      this.db.prepare(
        `INSERT INTO entities
            (id, name, entity_type, project, summary, importance, status, source, source_path, tags_json, access_count, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      ).run(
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
      this.logActivity("create_entity", entityId, cleanName, `\u65B0\u5EFA\u8BB0\u5FC6\u8282\u70B9 [${entityType}]`, now);
    }
    if (input.observations) {
      if (input.replaceObservations) {
        this.db.prepare("DELETE FROM observations WHERE entity_id = ?").run(entityId);
      }
      if (input.observations.length > 0) {
        const existingObs = new Set(
          this.db.prepare("SELECT content FROM observations WHERE entity_id = ?").all(entityId).map((r) => r.content.trim())
        );
        const insertObs = this.db.prepare(
          "INSERT INTO observations (id, entity_id, content, category, created_at) VALUES (?, ?, ?, ?, ?)"
        );
        for (const obs of input.observations) {
          const text = obs.trim();
          if (!text || existingObs.has(text)) continue;
          insertObs.run(makeId("obs"), entityId, text, "general", now);
          existingObs.add(text);
        }
      }
    }
    this.reindexEntity(entityId);
    return this.getEntityById(entityId);
  }
  addObservation(entityIdOrName, content, category = "general") {
    const entityId = this.resolveEntityId(entityIdOrName);
    if (!entityId) throw new Error(`Entity not found: ${entityIdOrName}`);
    const clean = content.trim();
    if (!clean) throw new Error("Observation content cannot be empty");
    const dup = this.db.prepare("SELECT * FROM observations WHERE entity_id = ? AND content = ?").get(entityId, clean);
    if (dup) {
      return {
        id: String(dup.id),
        entityId: String(dup.entity_id),
        content: String(dup.content),
        category: String(dup.category),
        createdAt: String(dup.created_at)
      };
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const id = makeId("obs");
    this.db.prepare("INSERT INTO observations (id, entity_id, content, category, created_at) VALUES (?, ?, ?, ?, ?)").run(id, entityId, clean, category, now);
    this.db.prepare("UPDATE entities SET updated_at = ? WHERE id = ?").run(now, entityId);
    const ent = this.getEntityById(entityId);
    this.logActivity("add_observation", entityId, ent?.name ?? null, clean.slice(0, 120), now);
    this.reindexEntity(entityId);
    return { id, entityId, content: clean, category, createdAt: now };
  }
  deleteObservation(observationId) {
    const row = this.db.prepare("SELECT entity_id, content FROM observations WHERE id = ?").get(observationId);
    if (!row) return false;
    this.db.prepare("DELETE FROM observations WHERE id = ?").run(observationId);
    this.db.prepare("UPDATE entities SET updated_at = ? WHERE id = ?").run((/* @__PURE__ */ new Date()).toISOString(), row.entity_id);
    this.reindexEntity(row.entity_id);
    this.logActivity("delete_observation", row.entity_id, null, `\u79FB\u9664\u89C2\u5BDF: ${row.content.slice(0, 80)}`);
    return true;
  }
  deleteEntity(entityIdOrName) {
    const entityId = this.resolveEntityId(entityIdOrName);
    if (!entityId) return false;
    const ent = this.getEntityById(entityId);
    this.db.prepare("DELETE FROM memory_fts WHERE entity_id = ?").run(entityId);
    this.db.prepare("DELETE FROM entities WHERE id = ?").run(entityId);
    this.logActivity("delete_entity", entityId, ent?.name ?? null, `\u5220\u9664\u8282\u70B9 ${ent?.name ?? entityId}`);
    return true;
  }
  upsertRelation(input) {
    const fromId = this.resolveEntityId(input.from);
    const toId = this.resolveEntityId(input.to);
    if (!fromId) throw new Error(`Source entity not found: ${input.from}`);
    if (!toId) throw new Error(`Target entity not found: ${input.to}`);
    if (fromId === toId) throw new Error("Cannot create self-loop relation");
    const relationType = input.relationType.trim().toUpperCase().replace(/\s+/g, "_") || "RELATES_TO";
    const weight = Math.max(0.1, Math.min(1, Number(input.weight ?? 0.7)));
    const description = (input.description ?? "").trim();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const existing = this.db.prepare("SELECT id, created_at FROM relations WHERE from_id = ? AND to_id = ? AND relation_type = ?").get(fromId, toId, relationType);
    let id;
    let createdAt;
    if (existing) {
      id = existing.id;
      createdAt = existing.created_at;
      this.db.prepare("UPDATE relations SET weight = ?, description = ? WHERE id = ?").run(weight, description, id);
    } else {
      id = makeId("rel");
      createdAt = now;
      this.db.prepare(
        "INSERT INTO relations (id, from_id, to_id, relation_type, weight, description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).run(id, fromId, toId, relationType, weight, description, now);
      const f = this.getEntityById(fromId);
      const t = this.getEntityById(toId);
      this.logActivity("create_relation", fromId, f?.name ?? null, `${f?.name} \u2014[${relationType}]\u2192 ${t?.name}`, now);
    }
    const fromEnt = this.getEntityById(fromId);
    const toEnt = this.getEntityById(toId);
    return {
      id,
      fromId,
      toId,
      fromName: fromEnt.name,
      toName: toEnt.name,
      relationType,
      weight,
      description,
      createdAt
    };
  }
  deleteRelation(relationId) {
    const info = this.db.prepare("DELETE FROM relations WHERE id = ?").run(relationId);
    return Number(info.changes) > 0;
  }
  /**
   * Find existing active/pinned entities semantically similar to a candidate title+summary,
   * used to prevent fragmented duplicate memories and surface merge/supersede suggestions.
   */
  findSimilarEntities(name, summary, opts) {
    const threshold = opts?.threshold ?? 0.62;
    const limit = opts?.limit ?? 4;
    const qVec = computeEmbedding([
      { text: name, weight: 3 },
      { text: summary, weight: 1.5 }
    ]);
    const vecRows = this.db.prepare("SELECT entity_id, vector_blob FROM entity_vectors").all();
    const all = new Map(this.getAllEntities().map((e) => [e.id, e]));
    const hits = [];
    const queryText = `${name} ${summary}`;
    for (const r of vecRows) {
      if (opts?.excludeId && r.entity_id === opts.excludeId) continue;
      const ent = all.get(r.entity_id);
      if (!ent || ent.status === "archived") continue;
      if (opts?.entityType && ent.entityType !== opts.entityType) continue;
      if (opts?.project && ent.project !== opts.project && ent.project !== "__global__") continue;
      const bytes = r.vector_blob;
      if (!bytes || bytes.byteLength !== VECTOR_DIM * 4) continue;
      const arr = new Float32Array(bytes.buffer, bytes.byteOffset, VECTOR_DIM);
      const sim = cosineSimilarity(qVec, arr);
      if (sim >= threshold) {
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
  supersedeEntity(newEntityIdOrName, oldEntityIdOrName, reason = "\u65B0\u51B3\u7B56/\u7ED3\u8BBA\u53D6\u4EE3\u65E7\u8BB0\u5FC6") {
    const newId = this.resolveEntityId(newEntityIdOrName);
    const oldId = this.resolveEntityId(oldEntityIdOrName);
    if (!newId) throw new Error(`New entity not found: ${newEntityIdOrName}`);
    if (!oldId) throw new Error(`Old entity not found: ${oldEntityIdOrName}`);
    if (newId === oldId) throw new Error("Entity cannot supersede itself");
    const oldEnt = this.getEntityById(oldId);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    this.db.prepare("UPDATE entities SET status = 'archived', updated_at = ? WHERE id = ?").run(now, oldId);
    const relation = this.upsertRelation({
      from: newId,
      to: oldId,
      relationType: "SUPERSEDES",
      weight: 0.95,
      description: reason
    });
    const newEnt = this.getEntityById(newId);
    this.logActivity("supersede", newId, newEnt.name, `\u53D6\u4EE3\u5E76\u5F52\u6863\u65E7\u8BB0\u5FC6\u300C${oldEnt.name}\u300D`, now);
    return { newEntity: newEnt, oldEntity: this.getEntityById(oldId), relation };
  }
  /**
   * Merge source entity's observations, tags, and relations into target entity, then remove source.
   */
  mergeEntities(keepIdOrName, dropIdOrName) {
    const keepId = this.resolveEntityId(keepIdOrName);
    const dropId = this.resolveEntityId(dropIdOrName);
    if (!keepId || !dropId) throw new Error("Both keep and drop entities must exist");
    if (keepId === dropId) throw new Error("Cannot merge an entity with itself");
    const keepEnt = this.getEntityById(keepId);
    const dropEnt = this.getEntityById(dropId);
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
      this.addObservation(keepId, `\u5408\u5E76\u6458\u8981\uFF1A${dropEnt.summary}`, "merged");
      observationsMoved++;
    }
    const mergedTags = Array.from(/* @__PURE__ */ new Set([...keepEnt.tags, ...dropEnt.tags]));
    this.upsertEntity({
      id: keepId,
      name: keepEnt.name,
      importance: Math.max(keepEnt.importance, dropEnt.importance),
      tags: mergedTags,
      source: keepEnt.source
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
          description: r.description
        });
        relationsMoved++;
      } catch {
      }
    }
    this.deleteEntity(dropId);
    this.logActivity("merge", keepId, keepEnt.name, `\u5408\u5E76\u91CD\u590D\u8282\u70B9\u300C${dropEnt.name}\u300D(+${observationsMoved}\u89C2\u5BDF)`);
    return { kept: this.getEntityById(keepId), observationsMoved, relationsMoved };
  }
  /**
   * Ensure a non-project entity is anchored to its canonical project hub via PART_OF,
   * preventing isolated orphans in the graph.
   */
  ensureProjectAnchor(entityId) {
    const ent = this.getEntityById(entityId);
    if (!ent || ent.status === "archived" || ent.entityType === "project") return false;
    const proj = (ent.project || "").trim();
    if (!proj || proj === "__global__") return false;
    const rootProj = proj.includes("/") ? proj.split("/")[0].trim() : proj;
    let hub = this.getEntityByName(proj) ?? (rootProj !== proj ? this.getEntityByName(rootProj) : null);
    if (!hub || hub.entityType !== "project") {
      hub = this.upsertEntity({
        name: rootProj,
        entityType: "project",
        project: rootProj,
        summary: `${rootProj} \u9879\u76EE\u77E5\u8BC6\u67A2\u7EBD\u4E0E\u6838\u5FC3\u6C89\u6DC0`,
        importance: 5,
        status: "pinned",
        source: "sync",
        tags: [rootProj.toLowerCase()]
      });
    }
    if (hub.id === ent.id) return false;
    const exists = this.db.prepare("SELECT 1 FROM relations WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?) LIMIT 1").get(ent.id, hub.id, hub.id, ent.id);
    if (exists) return false;
    this.upsertRelation({
      from: ent.id,
      to: hub.id,
      relationType: "PART_OF",
      weight: 0.78,
      description: "\u81EA\u52A8\u5F52\u5C5E\u9879\u76EE\u67A2\u7EBD"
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
  weaveGraph(opts) {
    const semThreshold = opts?.semanticThreshold ?? 0.42;
    const maxPeerPerNode = opts?.maxPeerEdgesPerNode ?? 3;
    const maxTotalNew = opts?.maxTotalNewEdges ?? 180;
    let anchoredOrphans = 0;
    const allBefore = this.getAllEntities().filter((e) => e.status !== "archived");
    const relsBefore = this.getAllRelations();
    const degMap = /* @__PURE__ */ new Map();
    const existingPairs = /* @__PURE__ */ new Set();
    const peerEdgeCount = /* @__PURE__ */ new Map();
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
      if (fe && te && fe.entityType !== "project" && te.entityType !== "project" && r.relationType !== "DOCUMENTS") {
        peerEdgeCount.set(r.fromId, (peerEdgeCount.get(r.fromId) ?? 0) + 1);
        peerEdgeCount.set(r.toId, (peerEdgeCount.get(r.toId) ?? 0) + 1);
      }
    }
    for (const e of allBefore) {
      if (e.entityType === "project") continue;
      if ((degMap.get(e.id) ?? 0) === 0) {
        if (this.ensureProjectAnchor(e.id)) {
          anchoredOrphans++;
          degMap.set(e.id, 1);
        }
      }
    }
    const vecRows = this.db.prepare("SELECT entity_id, vector_blob FROM entity_vectors").all();
    const vecMap = /* @__PURE__ */ new Map();
    for (const r of vecRows) {
      if (r.vector_blob && r.vector_blob.byteLength === VECTOR_DIM * 4) {
        vecMap.set(r.entity_id, new Float32Array(r.vector_blob.buffer, r.vector_blob.byteOffset, VECTOR_DIM));
      }
    }
    const candidates = [];
    const peers = this.getAllEntities().filter(
      (e) => e.status !== "archived" && e.entityType !== "project" && e.entityType !== "rule"
    );
    const byProject = /* @__PURE__ */ new Map();
    for (const e of peers) {
      const rootProj = e.project.includes("/") ? e.project.split("/")[0] : e.project;
      const list = byProject.get(rootProj) ?? [];
      list.push(e);
      byProject.set(rootProj, list);
    }
    for (const group of byProject.values()) {
      for (let i = 0; i < group.length; i++) {
        const a = group[i];
        const va = vecMap.get(a.id);
        if (!va) continue;
        const textA = `${a.name} ${a.summary} ${a.tags.join(" ")}`;
        for (let j = i + 1; j < group.length; j++) {
          const b = group[j];
          const pairKey = a.id < b.id ? `${a.id}::${b.id}` : `${b.id}::${a.id}`;
          if (existingPairs.has(pairKey)) continue;
          const vb = vecMap.get(b.id);
          if (!vb) continue;
          const sim = cosineSimilarity(va, vb);
          if (sim < semThreshold) continue;
          const textB = `${b.name} ${b.summary} ${b.tags.join(" ")}`;
          const ov = tokenOverlapStats(textA, textB);
          if (ov.shared < 2 && ov.jaccard < 0.16) continue;
          let relType = "RELATES_TO";
          if (a.entityType === "decision" && b.entityType === "pitfall") relType = "SOLVES";
          else if (b.entityType === "decision" && a.entityType === "pitfall") relType = "SOLVES";
          else if (a.entityType === "paper" && b.entityType === "paper") relType = "EXTENDS";
          else if (a.entityType === "decision" && b.entityType === "tool") relType = "USES";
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
        const fromId = c.relType === "SOLVES" && c.b.entityType === "decision" ? c.b.id : c.a.id;
        const toId = fromId === c.a.id ? c.b.id : c.a.id;
        this.upsertRelation({
          from: fromId,
          to: toId,
          relationType: c.relType,
          weight: Number(Math.min(0.88, Math.max(0.55, c.sim)).toFixed(2)),
          description: `\u8BED\u4E49\u81EA\u52A8\u7EC7\u7F51 (sim=${c.sim.toFixed(2)})`
        });
        existingPairs.add(pairKey);
        peerEdgeCount.set(c.a.id, ca + 1);
        peerEdgeCount.set(c.b.id, cb + 1);
        peerEdgesCreated++;
      } catch {
      }
    }
    const finalActive = this.getAllEntities().filter((e) => e.status !== "archived");
    const finalActiveIds = new Set(finalActive.map((e) => e.id));
    const finalDeg = /* @__PURE__ */ new Map();
    for (const r of this.getAllRelations()) {
      if (finalActiveIds.has(r.fromId) && finalActiveIds.has(r.toId)) {
        finalDeg.set(r.fromId, (finalDeg.get(r.fromId) ?? 0) + 1);
        finalDeg.set(r.toId, (finalDeg.get(r.toId) ?? 0) + 1);
      }
    }
    const remainingOrphans = finalActive.filter((e) => e.entityType !== "project" && (finalDeg.get(e.id) ?? 0) === 0).length;
    if (anchoredOrphans > 0 || peerEdgesCreated > 0) {
      this.logActivity(
        "weave",
        null,
        "Graph Weave",
        `\u6536\u5BB9\u5B64\u5C9B ${anchoredOrphans} \u4E2A \xB7 \u7EC7\u5165\u8BED\u4E49\u8FB9 ${peerEdgesCreated} \u6761`
      );
    }
    return { anchoredOrphans, peerEdgesCreated, remainingOrphans };
  }
  /**
   * Scan active graph for potential duplicate/overlapping entity pairs (same-type & high-confidence cross-type).
   */
  findConsolidationCandidates(threshold = 0.62) {
    const entities = this.getAllEntities().filter((e) => e.status !== "archived" && e.entityType !== "project");
    const vecRows = this.db.prepare("SELECT entity_id, vector_blob FROM entity_vectors").all();
    const vecMap = /* @__PURE__ */ new Map();
    for (const r of vecRows) {
      if (r.vector_blob && r.vector_blob.byteLength === VECTOR_DIM * 4) {
        vecMap.set(r.entity_id, new Float32Array(r.vector_blob.buffer, r.vector_blob.byteOffset, VECTOR_DIM));
      }
    }
    const pairs = [];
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
          similarity: Number(sim.toFixed(4))
        });
      }
    }
    pairs.sort((x, y) => y.similarity - x.similarity);
    return pairs.slice(0, 15);
  }
  getAllEntities() {
    const entRows = this.db.prepare("SELECT * FROM entities ORDER BY importance DESC, updated_at DESC").all();
    const obsRows = this.db.prepare("SELECT * FROM observations ORDER BY created_at ASC").all();
    const obsMap = /* @__PURE__ */ new Map();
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
        category: String(o.category || "general"),
        createdAt: String(o.created_at)
      });
    }
    return entRows.map((row) => this.hydrateEntity(row, obsMap));
  }
  getAllRelations() {
    const rows = this.db.prepare(
      `SELECT r.*, f.name AS from_name, t.name AS to_name
         FROM relations r
         JOIN entities f ON f.id = r.from_id
         JOIN entities t ON t.id = r.to_id
         ORDER BY r.weight DESC, r.created_at DESC`
    ).all();
    return rows.map((r) => ({
      id: String(r.id),
      fromId: String(r.from_id),
      toId: String(r.to_id),
      fromName: String(r.from_name),
      toName: String(r.to_name),
      relationType: String(r.relation_type),
      weight: Number(r.weight || 0.65),
      description: String(r.description || ""),
      createdAt: String(r.created_at)
    }));
  }
  getGraphPayload(options) {
    const fullEntities = this.getAllEntities();
    const relations = this.getAllRelations();
    const stats = this.computeStats(fullEntities, relations);
    const entities = options?.lightweight ? fullEntities.map((e) => ({
      ...e,
      observationCount: e.observations.length,
      observations: []
    })) : fullEntities.map((e) => ({
      ...e,
      observationCount: e.observations.length
    }));
    return {
      entities,
      relations,
      stats,
      initialFocus: options?.initialFocus,
      initialView: options?.initialView,
      initialQuery: options?.initialQuery
    };
  }
  computeStats(entities, relations) {
    let observationCount = 0;
    let pinnedCount = 0;
    let totalRecalls = 0;
    const projectMap = /* @__PURE__ */ new Map();
    const typeCounts = {};
    for (const e of entities) {
      observationCount += e.observations.length;
      if (e.status === "pinned") pinnedCount++;
      totalRecalls += e.accessCount;
      projectMap.set(e.project, (projectMap.get(e.project) ?? 0) + 1);
      typeCounts[e.entityType] = (typeCounts[e.entityType] ?? 0) + 1;
    }
    const projects = Array.from(projectMap.entries()).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
    const heatmap = Array.from({ length: 7 }, () => new Array(24).fill(0));
    const dailyMap = /* @__PURE__ */ new Map();
    const actRows = this.db.prepare("SELECT * FROM activity_log ORDER BY created_at DESC LIMIT 400").all();
    const recordTimestamp = (iso) => {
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
    const dailyTrend = Array.from(dailyMap.entries()).map(([date, count]) => ({ date, count })).sort((a, b) => a.date.localeCompare(b.date)).slice(-30);
    const recentActivities = actRows.slice(0, 40).map((r) => ({
      id: String(r.id),
      action: String(r.action),
      entityId: r.entity_id ? String(r.entity_id) : null,
      entityName: r.entity_name ? String(r.entity_name) : null,
      detail: String(r.detail || ""),
      createdAt: String(r.created_at)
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
      recentActivities
    };
  }
  /**
   * Three-way hybrid search:
   * 1. CJK-aware FTS5 BM25
   * 2. Neural 512-dim embeddings (when local ONNX server is active) with zero-dependency FNV-1a 512-dim fallback
   * 3. Importance + recency boost + 1-hop knowledge graph spreading activation (viaGraph passthrough)
   */
  hybridSearch(query, opts) {
    const limit = Math.max(1, Math.min(30, opts?.limit ?? 8));
    const includeArchived = opts?.includeArchived ?? false;
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];
    const tokens = Array.from(new Set(tokenizeText(cleanQuery))).filter((t) => t.length >= 1);
    const ftsScores = /* @__PURE__ */ new Map();
    if (tokens.length > 0) {
      const multiTokens = tokens.filter((t) => t.length >= 2);
      const queryTokens = (multiTokens.length > 0 ? multiTokens : tokens).slice(0, 18);
      const ftsExpr = queryTokens.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
      try {
        const rows = this.db.prepare(
          `SELECT entity_id, bm25(memory_fts, 0.0, 3.0, 1.0, 2.0) AS rank
             FROM memory_fts
             WHERE memory_fts MATCH ?
             ORDER BY rank ASC
             LIMIT 60`
        ).all(ftsExpr);
        for (const r of rows) {
          const pos = Math.max(0, -Number(r.rank));
          const norm = pos / (pos + 4);
          ftsScores.set(r.entity_id, norm);
        }
      } catch {
      }
    }
    const qVec = computeEmbedding([{ text: cleanQuery, weight: 1 }]);
    const vecRows = this.db.prepare("SELECT entity_id, vector_blob FROM entity_vectors").all();
    const vecScores = /* @__PURE__ */ new Map();
    for (const r of vecRows) {
      const bytes = r.vector_blob;
      if (!bytes || bytes.byteLength !== VECTOR_DIM * 4) continue;
      const arr = new Float32Array(bytes.buffer, bytes.byteOffset, VECTOR_DIM);
      const sim = cosineSimilarity(qVec, arr);
      if (sim > 0.05) vecScores.set(r.entity_id, sim);
    }
    const neuralScores = /* @__PURE__ */ new Map();
    const qNeural = opts?.queryNeuralVec;
    if (qNeural && qNeural.length > 0) {
      const nRows = opts?.neuralModel ? this.db.prepare("SELECT entity_id, vector_blob FROM entity_neural_vectors WHERE model = ?").all(opts.neuralModel) : this.db.prepare("SELECT entity_id, vector_blob FROM entity_neural_vectors").all();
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
    const scored = [];
    for (const ent of allEntities) {
      if (!includeArchived && ent.status === "archived") continue;
      if (opts?.project && opts.project !== "all" && ent.project !== opts.project && ent.project !== "__global__") {
        continue;
      }
      let fts = ftsScores.get(ent.id) ?? 0;
      const fnvSem = vecScores.get(ent.id) ?? 0;
      const neuralSem = neuralScores.get(ent.id) ?? 0;
      const hasNeural = neuralSem > 0;
      const sem = hasNeural ? Math.max(fnvSem, neuralSem) : fnvSem;
      let exactBoost = 0;
      if (ent.name.toLowerCase() === lowerQ) exactBoost = 0.55;
      else if (ent.name.toLowerCase().includes(lowerQ)) exactBoost = 0.32;
      else if (ent.summary.toLowerCase().includes(lowerQ)) exactBoost = 0.18;
      else if (ent.tags.some((t) => t.toLowerCase().includes(lowerQ))) exactBoost = 0.22;
      const matchedObs = ent.observations.map((o) => o.content).filter((c) => {
        const lc = c.toLowerCase();
        return lc.includes(lowerQ) || tokens.some((t) => t.length >= 2 && lc.includes(t));
      }).slice(0, 4);
      if (matchedObs.length > 0 && fts === 0) {
        fts = 0.25;
      }
      if (fts === 0 && sem < 0.22 && exactBoost === 0) continue;
      const semWeight = hasNeural ? fts === 0 ? 0.62 : 0.44 : 0.34;
      const textRelevance = 0.56 * fts + semWeight * sem + exactBoost;
      if (textRelevance < 0.18) continue;
      const impNorm = (ent.importance - 1) / 4;
      const ageDays = Math.max(0, (nowMs - new Date(ent.updatedAt).getTime()) / 864e5);
      const recency = Math.exp(-ageDays / 45);
      const pinBoost = ent.status === "pinned" ? 0.08 : 0;
      const total = textRelevance * (1 + 0.16 * impNorm + 0.08 * recency + pinBoost);
      scored.push({
        entity: ent,
        score: Number(total.toFixed(4)),
        ftsScore: Number(fts.toFixed(4)),
        semanticScore: Number(sem.toFixed(4)),
        matchedObservations: matchedObs
      });
    }
    scored.sort((a, b) => b.score - a.score);
    const scoreById = new Map(scored.map((s) => [s.entity.id, s]));
    const seeds = scored.slice(0, 8);
    for (const seed of seeds) {
      if (seed.score < 0.26) continue;
      for (const r of allRelations) {
        if (r.relationType === "PART_OF" && seed.entity.entityType === "project") continue;
        const nbId = r.fromId === seed.entity.id ? r.toId : r.toId === seed.entity.id ? r.fromId : null;
        if (!nbId) continue;
        const nbEnt = entityMap.get(nbId);
        if (!nbEnt || nbEnt.entityType === "project" || nbEnt.entityType === "rule") continue;
        if (!includeArchived && nbEnt.status === "archived") continue;
        if (opts?.project && opts.project !== "all" && nbEnt.project !== opts.project && nbEnt.project !== "__global__") {
          continue;
        }
        const boost = Math.min(0.28, seed.score * (r.weight || 0.65) * 0.32);
        const existing = scoreById.get(nbId);
        if (existing) {
          existing.score = Number((existing.score + boost * 0.6).toFixed(4));
        } else if (boost >= 0.08) {
          const nbSem = Math.max(vecScores.get(nbId) ?? 0, neuralScores.get(nbId) ?? 0);
          const graphScore = Math.min(0.42, boost + 0.3 * nbSem);
          const item = {
            entity: nbEnt,
            score: Number(graphScore.toFixed(4)),
            ftsScore: 0,
            semanticScore: Number(nbSem.toFixed(4)),
            matchedObservations: [],
            viaGraph: true,
            viaGraphFrom: seed.entity.name
          };
          scoreById.set(nbId, item);
          scored.push(item);
        }
      }
    }
    scored.sort((a, b) => b.score - a.score);
    let top = scored.slice(0, limit);
    if (limit >= 6) {
      const topIds = new Set(top.map((t) => t.entity.id));
      const extraGraph = scored.filter((s) => s.viaGraph && !topIds.has(s.entity.id) && s.score >= 0.12).slice(0, 2);
      if (extraGraph.length > 0 && top.length >= limit) {
        top = [...top.slice(0, limit - extraGraph.length), ...extraGraph];
      }
    }
    if (opts?.recordAccess && top.length > 0) {
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const stmt = this.db.prepare(
        "UPDATE entities SET access_count = access_count + 1, last_accessed_at = ? WHERE id = ?"
      );
      for (const item of top.slice(0, 5)) {
        stmt.run(now, item.entity.id);
        item.entity.accessCount += 1;
        item.entity.lastAccessedAt = now;
      }
      this.logActivity("recall", top[0].entity.id, top[0].entity.name, `\u68C0\u7D22 "${cleanQuery.slice(0, 60)}" \u547D\u4E2D ${top.length} \u6761`, now);
    }
    return top.map((item) => {
      const neighbors = allRelations.filter((r) => r.fromId === item.entity.id || r.toId === item.entity.id).sort((a, b) => b.weight - a.weight).slice(0, 6).map((r) => {
        const isOut = r.fromId === item.entity.id;
        const otherId = isOut ? r.toId : r.fromId;
        const other = entityMap.get(otherId);
        return {
          entityId: otherId,
          entityName: isOut ? r.toName : r.fromName,
          entityType: other?.entityType ?? "concept",
          relationType: r.relationType,
          direction: isOut ? "out" : "in",
          weight: r.weight
        };
      });
      return {
        ...item,
        neighbors
      };
    });
  }
  /**
   * Import standard Anthropic MCP memory.json (JSONL) or full Memory Atlas JSON backup.
   */
  importMemoryText(rawText, defaultProject = "__global__") {
    const trimmed = rawText.trim();
    if (!trimmed) return { entitiesImported: 0, relationsImported: 0 };
    let entitiesImported = 0;
    let relationsImported = 0;
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed.entities)) {
          for (const e of parsed.entities) {
            if (!e?.name) continue;
            const obs = Array.isArray(e.observations) ? e.observations.map((o) => typeof o === "string" ? o : o?.content ?? "").filter(Boolean) : [];
            this.upsertEntity({
              name: String(e.name),
              entityType: e.entityType || e.type || "concept",
              project: e.project || defaultProject,
              summary: e.summary || "",
              importance: e.importance || 3,
              status: e.status || "active",
              source: "import",
              tags: Array.isArray(e.tags) ? e.tags : [],
              observations: obs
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
                  relationType: String(r.relationType || r.type || "RELATES_TO"),
                  weight: r.weight ?? 0.7,
                  description: r.description || ""
                });
                relationsImported++;
              } catch {
              }
            }
          }
          return { entitiesImported, relationsImported };
        }
      } catch {
      }
    }
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim());
    const pendingRelations = [];
    for (const line of lines) {
      try {
        const obj = JSON.parse(line);
        if (obj.type === "entity" && obj.name) {
          this.upsertEntity({
            name: String(obj.name),
            entityType: obj.entityType || "concept",
            project: obj.project || defaultProject,
            summary: obj.summary || "",
            source: "import",
            observations: Array.isArray(obj.observations) ? obj.observations.map(String) : []
          });
          entitiesImported++;
        } else if (obj.type === "relation" && obj.from && obj.to) {
          pendingRelations.push({
            from: String(obj.from),
            to: String(obj.to),
            relationType: String(obj.relationType || "RELATES_TO")
          });
        }
      } catch {
      }
    }
    for (const rel of pendingRelations) {
      try {
        if (!this.resolveEntityId(rel.from)) {
          this.upsertEntity({ name: rel.from, entityType: "concept", project: defaultProject, source: "import" });
          entitiesImported++;
        }
        if (!this.resolveEntityId(rel.to)) {
          this.upsertEntity({ name: rel.to, entityType: "concept", project: defaultProject, source: "import" });
          entitiesImported++;
        }
        this.upsertRelation(rel);
        relationsImported++;
      } catch {
      }
    }
    return { entitiesImported, relationsImported };
  }
  exportJsonl() {
    const entities = this.getAllEntities();
    const relations = this.getAllRelations();
    const lines = [];
    for (const e of entities) {
      lines.push(
        JSON.stringify({
          type: "entity",
          name: e.name,
          entityType: e.entityType,
          project: e.project,
          summary: e.summary,
          importance: e.importance,
          status: e.status,
          tags: e.tags,
          observations: e.observations.map((o) => o.content)
        })
      );
    }
    for (const r of relations) {
      lines.push(
        JSON.stringify({
          type: "relation",
          from: r.fromName,
          to: r.toName,
          relationType: r.relationType,
          weight: r.weight
        })
      );
    }
    return lines.join("\n");
  }
  exportMarkdownVault(targetDir) {
    fs.mkdirSync(targetDir, { recursive: true });
    const entities = this.getAllEntities();
    const relations = this.getAllRelations();
    let filesWritten = 0;
    for (const e of entities) {
      const safeName = e.name.replace(/[<>:"/\\|?*]+/g, "_").slice(0, 80);
      const outRels = relations.filter((r) => r.fromId === e.id);
      const inRels = relations.filter((r) => r.toId === e.id);
      const md = [
        "---",
        `id: ${e.id}`,
        `type: ${e.entityType}`,
        `project: ${e.project}`,
        `importance: ${e.importance}`,
        `status: ${e.status}`,
        `tags: [${e.tags.join(", ")}]`,
        `updatedAt: ${e.updatedAt}`,
        "---",
        "",
        `# ${e.name}`,
        "",
        e.summary ? `> ${e.summary}
` : "",
        "## Observations",
        ...e.observations.length > 0 ? e.observations.map((o) => `- ${o.content}`) : ["- \uFF08\u6682\u65E0\u89C2\u5BDF\u8BB0\u5F55\uFF09"],
        "",
        "## Relations",
        ...outRels.map((r) => `- ${r.relationType} \u2192 [[${r.toName}]]`),
        ...inRels.map((r) => `- [[${r.fromName}]] \u2014${r.relationType}\u2192 \u672C\u8282\u70B9`),
        ""
      ].join("\n");
      fs.writeFileSync(path.join(targetDir, `${safeName}.md`), md, "utf-8");
      filesWritten++;
    }
    return { filesWritten, vaultDir: targetDir };
  }
  close() {
    this.db.close();
  }
};

// server/gate.ts
import fs2 from "node:fs";
import path2 from "node:path";
var DEFAULT_CONFIG = {
  provider: "off",
  baseUrl: "http://127.0.0.1:8788/v1/rerank",
  model: "bge-reranker-base-int8",
  apiKey: "",
  timeoutMs: 1500,
  rerankThreshold: 0.55,
  skipRuleNodes: true,
  cooldownTurns: 4,
  autoLinkOnWrite: true,
  disabledProjects: []
};
function configPathOf(dataDir) {
  return path2.join(dataDir, "gate_config.json");
}
function isLocalEndpoint(urlStr) {
  try {
    const u = new URL(urlStr);
    return ["127.0.0.1", "localhost", "::1"].includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}
function resolveEmbedEndpoint(cfg) {
  const envUrl = process.env.MEMORY_ATLAS_EMBED_URL?.trim();
  if (envUrl) return envUrl;
  if (cfg.baseUrl && isLocalEndpoint(cfg.baseUrl)) {
    try {
      const u = new URL(cfg.baseUrl);
      u.pathname = "/v1/embeddings";
      u.search = "";
      return u.toString();
    } catch {
      return null;
    }
  }
  return "http://127.0.0.1:8788/v1/embeddings";
}
async function fetchEmbeddings(cfg, texts, timeoutMs) {
  if (texts.length === 0) return null;
  const endpoint = resolveEmbedEndpoint(cfg);
  if (!endpoint) return null;
  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(timeoutMs ?? Math.min(2500, Math.max(400, cfg.timeoutMs))),
      body: JSON.stringify({ input: texts })
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    if (!Array.isArray(data.data) || data.data.length !== texts.length) return null;
    const sorted = [...data.data].sort((a, b) => a.index - b.index);
    const vectors = sorted.map((d) => new Float32Array(d.embedding));
    return {
      model: String(data.model || "bge-small-zh-v1.5-int8"),
      vectors
    };
  } catch {
    return null;
  }
}
async function syncEntityNeuralEmbeddings(store, cfg, opts) {
  const endpoint = resolveEmbedEndpoint(cfg);
  if (!endpoint) return { embedded: 0, model: null };
  let activeModel = "bge-small-zh-v1.5-int8";
  try {
    const hUrl = new URL(endpoint);
    hUrl.pathname = "/health";
    const hr = await fetch(hUrl.toString(), { signal: AbortSignal.timeout(600) });
    if (!hr.ok) return { embedded: 0, model: null };
    const hData = await hr.json();
    if (!hData.embed_ready) return { embedded: 0, model: null };
    if (hData.embed_model) activeModel = String(hData.embed_model);
  } catch {
    return { embedded: 0, model: null };
  }
  const todo = store.getEntitiesNeedingNeuralEmbed(activeModel, {
    entityIds: opts?.entityIds,
    limit: opts?.maxBatch ?? 64
  });
  if (todo.length === 0) return { embedded: 0, model: activeModel };
  let embedded = 0;
  const chunkSize = 32;
  for (let i = 0; i < todo.length; i += chunkSize) {
    const slice = todo.slice(i, i + chunkSize);
    const res = await fetchEmbeddings(
      cfg,
      slice.map((s) => s.text),
      opts?.timeoutMs ?? 6e3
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
function loadGateConfig(dataDir) {
  let fileCfg = {};
  const p = configPathOf(dataDir);
  try {
    if (fs2.existsSync(p)) {
      fileCfg = JSON.parse(fs2.readFileSync(p, "utf-8"));
    }
  } catch {
    fileCfg = {};
  }
  const merged = {
    ...DEFAULT_CONFIG,
    ...fileCfg,
    disabledProjects: Array.isArray(fileCfg.disabledProjects) ? fileCfg.disabledProjects.map(String).filter(Boolean) : DEFAULT_CONFIG.disabledProjects
  };
  if (process.env.MEMORY_ATLAS_GATE_PROVIDER) {
    const ep = process.env.MEMORY_ATLAS_GATE_PROVIDER;
    if (["off", "rerank", "systemone", "openai_json"].includes(ep)) merged.provider = ep;
  }
  if (process.env.MEMORY_ATLAS_GATE_URL) {
    merged.baseUrl = process.env.MEMORY_ATLAS_GATE_URL;
  }
  if (process.env.MEMORY_ATLAS_GATE_MODEL) {
    merged.model = process.env.MEMORY_ATLAS_GATE_MODEL;
  }
  if (!merged.apiKey && process.env.TYPESAFE_API_KEY) {
    merged.apiKey = process.env.TYPESAFE_API_KEY;
    if (merged.provider === "off") {
      merged.provider = "systemone";
      merged.baseUrl = "https://api.typesafe.ai/v1/systemone";
      merged.model = "jev-latest";
    }
  }
  merged.timeoutMs = Math.max(300, Math.min(8e3, Number(merged.timeoutMs) || 1500));
  merged.cooldownTurns = Math.max(0, Math.min(20, Number(merged.cooldownTurns) ?? 4));
  merged.rerankThreshold = Math.max(0.05, Math.min(0.98, Number(merged.rerankThreshold) || 0.55));
  return merged;
}
function extractSystemOneChoice(rawAnswer) {
  if (typeof rawAnswer === "string") return rawAnswer.trim().toLowerCase();
  if (typeof rawAnswer === "boolean") return rawAnswer ? "yes" : "no";
  if (rawAnswer && typeof rawAnswer === "object") {
    const obj = rawAnswer;
    for (const key of ["choice", "value", "answer", "label", "selected"]) {
      if (typeof obj[key] === "string") return String(obj[key]).trim().toLowerCase();
      if (typeof obj[key] === "boolean") return obj[key] ? "yes" : "no";
    }
    if (typeof obj.probability === "number") return obj.probability >= 0.5 ? "yes" : "no";
    if (typeof obj.score === "number") return obj.score >= 0.5 ? "yes" : "no";
    let bestKey = "";
    let bestVal = -Infinity;
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "number" && v > bestVal) {
        bestVal = v;
        bestKey = k;
      }
    }
    if (bestKey) return bestKey.trim().toLowerCase();
  }
  return "";
}
async function callRerankRaw(cfg, query, documents) {
  const headers = {
    "Content-Type": "application/json"
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  const resp = await fetch(cfg.baseUrl, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(cfg.timeoutMs),
    body: JSON.stringify({
      model: cfg.model || "bge-reranker-base-int8",
      query,
      documents,
      top_n: documents.length
    })
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw new Error(`HTTP ${resp.status}: ${txt.slice(0, 160)}`);
  }
  const data = await resp.json();
  return (data.results ?? []).map((r) => ({
    index: Number(r.index),
    relevance_score: Number(r.relevance_score ?? r.score ?? 0)
  }));
}
async function callSystemOneRaw(cfg, state, questions) {
  const headers = {
    "Content-Type": "application/json"
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  const resp = await fetch(cfg.baseUrl, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(cfg.timeoutMs),
    body: JSON.stringify({
      model: cfg.model || "jev-latest",
      state,
      questions
    })
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw new Error(`HTTP ${resp.status}: ${txt.slice(0, 160)}`);
  }
  const data = await resp.json();
  return data.answers ?? data.results ?? data;
}
async function callOpenAiJsonRaw(cfg, systemPrompt, userPrompt) {
  const headers = {
    "Content-Type": "application/json"
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  const resp = await fetch(cfg.baseUrl, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(cfg.timeoutMs),
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0,
      max_tokens: 180,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt }
      ]
    })
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw new Error(`HTTP ${resp.status}: ${txt.slice(0, 160)}`);
  }
  const data = await resp.json();
  const content = data.choices?.[0]?.message?.content?.trim() ?? "{}";
  const jsonMatch = content.match(/\{[\s\S]*\}/);
  return JSON.parse(jsonMatch ? jsonMatch[0] : content);
}
function compactCandidateDoc(h) {
  const e = h.entity;
  const obs = (h.matchedObservations[0] || e.observations[0]?.content || "").slice(0, 140);
  const sum = (e.summary || "").slice(0, 120);
  const body = sum && obs && !sum.includes(obs.slice(0, 20)) ? `${sum}\uFF1B${obs}` : sum || obs;
  return `[${e.entityType}|${e.project}] ${e.name}\uFF1A${body}`;
}
async function gateRecallCandidates(query, candidates, cfg, projectHint) {
  if (candidates.length === 0) {
    return { hits: [], usedEngine: "local", blockedByGate: false };
  }
  const blockedForProject = projectHint && cfg.disabledProjects.some((p) => p.toLowerCase() === projectHint.toLowerCase()) && !isLocalEndpoint(cfg.baseUrl);
  if (cfg.provider === "off" || blockedForProject || !cfg.baseUrl) {
    const localKept2 = candidates.filter((h) => h.viaGraph ? h.score >= 0.24 : h.score >= 0.36).slice(0, 3);
    return { hits: localKept2, usedEngine: "local", blockedByGate: false };
  }
  if (!isLocalEndpoint(cfg.baseUrl) && !cfg.apiKey) {
    const localKept2 = candidates.filter((h) => h.score >= 0.36).slice(0, 3);
    return {
      hits: localKept2,
      usedEngine: "local",
      blockedByGate: false,
      fallbackReason: "missing_api_key"
    };
  }
  const pool = candidates.slice(0, 8);
  try {
    if (cfg.provider === "rerank") {
      const docs = pool.map(compactCandidateDoc);
      const ranked = await callRerankRaw(cfg, query.slice(0, 260), docs);
      const scoreByIdx = new Array(pool.length).fill(0);
      for (const r of ranked) {
        if (r.index >= 0 && r.index < pool.length) {
          scoreByIdx[r.index] = r.relevance_score;
        }
      }
      const kept = ranked.filter((r) => r.index >= 0 && r.index < pool.length && r.relevance_score >= cfg.rerankThreshold).slice(0, 3).map((r) => ({
        ...pool[r.index],
        score: Number(r.relevance_score.toFixed(4))
      }));
      return {
        hits: kept,
        usedEngine: "rerank",
        blockedByGate: kept.length === 0,
        scores: scoreByIdx
      };
    }
    const state = [
      `User query: ${query.slice(0, 200)}`,
      `Candidate memories:`,
      ...pool.slice(0, 6).map((h, i) => `[${i}] ${compactCandidateDoc(h).slice(0, 110)}`)
    ].join("\n");
    if (cfg.provider === "systemone") {
      const subPool = pool.slice(0, 6);
      const questions = {
        need_memory: {
          type: "choice",
          instructions: "Does the user query genuinely benefit from recalling stored project/history memories?",
          criteria: {
            yes: "Query asks about a project, technical task, past decision, bug, paper, or workflow where memory helps",
            no: "Casual greeting, trivial confirmation, or self-contained chat that needs no prior memory"
          }
        }
      };
      for (let i = 0; i < subPool.length; i++) {
        questions[`c${i}`] = {
          type: "choice",
          instructions: `How useful is candidate memory [${i}] for answering the user query?`,
          criteria: {
            essential: "Directly answers or provides critical context/constraints for the query",
            helpful: "Moderately relevant background that enriches the answer",
            irrelevant: "Unrelated, generic, or only accidental keyword overlap"
          }
        };
      }
      const answers = await callSystemOneRaw(cfg, state, questions);
      const needChoice = extractSystemOneChoice(answers.need_memory);
      if (needChoice === "no") {
        return { hits: [], usedEngine: "systemone", blockedByGate: true };
      }
      const ranked = [];
      for (let i = 0; i < subPool.length; i++) {
        const c = extractSystemOneChoice(answers[`c${i}`]);
        if (c === "essential") ranked.push({ hit: subPool[i], tier: 2 });
        else if (c === "helpful") ranked.push({ hit: subPool[i], tier: 1 });
      }
      ranked.sort((a, b) => b.tier - a.tier || b.hit.score - a.hit.score);
      return {
        hits: ranked.slice(0, 3).map((r) => r.hit),
        usedEngine: "systemone",
        blockedByGate: ranked.length === 0
      };
    }
    if (cfg.provider === "openai_json") {
      const subPool = pool.slice(0, 6);
      const sys = 'You are a strict memory retrieval gate for an AI coding assistant. Output JSON ONLY: {"need_memory": boolean, "keep": number[]}. Keep at most 3 candidate indices that genuinely help answer the user query; reject accidental keyword overlaps or redundant meta entries.';
      const obj = await callOpenAiJsonRaw(cfg, sys, state);
      if (obj.need_memory === false) {
        return { hits: [], usedEngine: "openai_json", blockedByGate: true };
      }
      const indices = Array.isArray(obj.keep) ? obj.keep.map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < subPool.length) : [];
      const kept = Array.from(new Set(indices)).slice(0, 3).map((i) => subPool[i]);
      return {
        hits: kept,
        usedEngine: "openai_json",
        blockedByGate: kept.length === 0
      };
    }
  } catch (err) {
    const localKept2 = candidates.filter((h) => h.score >= 0.36).slice(0, 3);
    return {
      hits: localKept2,
      usedEngine: "local",
      blockedByGate: false,
      fallbackReason: err instanceof Error ? err.message : String(err)
    };
  }
  const localKept = candidates.filter((h) => h.score >= 0.36).slice(0, 3);
  return { hits: localKept, usedEngine: "local", blockedByGate: false };
}

// server/sync.ts
import fs3 from "node:fs";
import os from "node:os";
import path3 from "node:path";
function sameNormalizedPath(a, b) {
  if (!a || !b) return false;
  const na = path3.normalize(a.trim());
  const nb = path3.normalize(b.trim());
  return process.platform === "win32" ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}
function isHandoverMarkdownPath(filePath) {
  if (!filePath) return false;
  const base = path3.basename(filePath.trim());
  if (!/\.md$/i.test(base)) return false;
  return base.includes("\u6458\u8981") || base.includes("\u4EA4\u63A5");
}
function readTextSafe(filePath, maxChars = 16e3) {
  try {
    const stat = fs3.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) return "";
    const fd = fs3.openSync(filePath, "r");
    const buf = Buffer.alloc(Math.min(stat.size, maxChars * 3));
    const bytesRead = fs3.readSync(fd, buf, 0, buf.length, 0);
    fs3.closeSync(fd);
    return buf.toString("utf-8", 0, bytesRead).slice(0, maxChars);
  } catch {
    return "";
  }
}
function extractMarkdownTitle(content, fallback) {
  const m = content.match(/^#\s+(.+)$/m);
  if (m) return m[1].replace(/[`*_#]/g, "").trim().slice(0, 80);
  return fallback;
}
function extractBulletsAndHeadings(content, limit = 8) {
  const bullets = [];
  const headings = [];
  const lines = content.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^[-*]\s+/.test(line) && !/^[-*]\s+\[.\]/.test(line)) {
      const cleaned = line.replace(/^[-*]\s+/, "").replace(/\*\*/g, "").replace(/`/g, "").trim();
      if (cleaned.length >= 10 && cleaned.length <= 220) {
        bullets.push(cleaned);
      }
    } else if (/^#{2,3}\s+/.test(line)) {
      const heading = line.replace(/^#{2,3}\s+/, "").replace(/[`*]/g, "").trim();
      if (heading.length >= 2 && heading.length <= 100) {
        headings.push(`\u7AE0\u8282\uFF1A${heading}`);
      }
    }
  }
  const combined = [...bullets.slice(0, limit), ...headings];
  return combined.slice(0, limit);
}
function inferProjectFromText(filePath, _content) {
  try {
    const normalized = path3.normalize(filePath);
    const normSlash = normalized.replace(/\\/g, "/").toLowerCase();
    if (normSlash.includes("/.gemini/antigravity/brain/")) {
      return "__global__";
    }
    const dirName = path3.basename(path3.dirname(normalized));
    if (dirName && dirName.length >= 2 && !/^[A-Za-z]:?$/.test(dirName) && dirName !== ".gemini") {
      return dirName;
    }
  } catch {
  }
  return "__global__";
}
function inferArtifactType(filePath, content) {
  const lower = `${filePath} ${content.slice(0, 600)}`.toLowerCase();
  if (lower.includes("paper") || lower.includes("literature") || lower.includes("framework") || lower.includes("xray")) {
    return "paper";
  }
  if (lower.includes("agents.md") || lower.includes("gemini.md") || lower.includes("\u89C4\u5219") || lower.includes("\u89C4\u8303")) {
    return "rule";
  }
  return "artifact";
}
function ensureProjectHub(db, projectName, summary, tags) {
  const hub = db.upsertEntity({
    name: projectName,
    entityType: "project",
    project: projectName,
    summary,
    importance: 5,
    status: "pinned",
    source: "sync",
    tags
  });
  return hub.id;
}
function seedIfEmpty(db, workspacePaths = []) {
  if (db.getMeta("seeded_v1") === "1") return;
  ensureProjectHub(
    db,
    "Antigravity \u5DE5\u5177\u94FE",
    "Antigravity \u5BA2\u6237\u7AEF\u89C4\u5219\u3001\u6280\u80FD\u3001\u63D2\u4EF6\u914D\u7F6E\u4E0E\u8DE8\u4F1A\u8BDD\u7ECF\u9A8C\u6C89\u6DC0",
    ["antigravity", "plugins"]
  );
  syncAntigravityAssets(db, workspacePaths);
  db.setMeta("seeded_v1", "1");
}
function upsertDeduplicatedHandoverAtom(db, params) {
  const exact = db.getEntityByName(params.name);
  if (exact) {
    const sameSrc = exact.source === "sync" && sameNormalizedPath(exact.sourcePath, params.filePath);
    const ent2 = db.upsertEntity({
      id: exact.id,
      name: exact.name,
      entityType: sameSrc ? params.entityType : exact.entityType,
      project: params.project,
      summary: sameSrc ? params.summary : exact.summary || params.summary,
      importance: Math.max(exact.importance, params.importance),
      status: exact.status === "pinned" ? "pinned" : params.status,
      source: sameSrc ? "sync" : exact.source,
      sourcePath: sameSrc ? params.filePath : exact.sourcePath,
      tags: Array.from(/* @__PURE__ */ new Set([...exact.tags, ...params.tags])),
      observations: params.observations,
      replaceObservations: sameSrc
    });
    return { id: ent2.id, merged: false };
  }
  const similar = db.findSimilarEntities(params.name, `${params.summary} ${params.observations.join(" ")}`, {
    entityType: params.entityType,
    project: params.project,
    threshold: 0.66,
    limit: 3
  });
  const matchedCandidate = similar.find((c) => {
    const sameSrc = c.entity.source === "sync" && sameNormalizedPath(c.entity.sourcePath, params.filePath);
    return sameSrc ? c.similarity >= 0.66 : c.similarity >= 0.74;
  });
  if (matchedCandidate) {
    const target = matchedCandidate.entity;
    const sameSrc = target.source === "sync" && sameNormalizedPath(target.sourcePath, params.filePath);
    const ent2 = db.upsertEntity({
      id: target.id,
      name: sameSrc ? params.name : target.name,
      entityType: sameSrc ? params.entityType : target.entityType,
      project: target.project || params.project,
      summary: sameSrc ? params.summary : target.summary || params.summary,
      importance: Math.max(target.importance, params.importance),
      status: target.status === "pinned" ? "pinned" : params.status,
      source: sameSrc ? "sync" : target.source,
      sourcePath: sameSrc ? params.filePath : target.sourcePath,
      tags: Array.from(/* @__PURE__ */ new Set([...target.tags, ...params.tags])),
      observations: sameSrc ? params.observations : [params.summary, ...params.observations].filter(Boolean),
      replaceObservations: sameSrc
    });
    return { id: ent2.id, merged: true };
  }
  const ent = db.upsertEntity({
    name: params.name,
    entityType: params.entityType,
    project: params.project,
    summary: params.summary,
    importance: params.importance,
    status: params.status,
    source: "sync",
    sourcePath: params.filePath,
    tags: params.tags,
    observations: params.observations,
    replaceObservations: true
  });
  return { id: ent.id, merged: false };
}
function applyInlineSupersedes(db, newEntityId, rawText) {
  const matches = rawText.matchAll(/(?:\[|（|\()(?:取代|替代|supersedes)[：:]\s*([^\]）)]+)(?:\]|）|\))/gi);
  for (const m of matches) {
    const targets = m[1].split(/[、,，;；]/).map((s) => s.trim()).filter(Boolean);
    for (const oldName of targets) {
      try {
        db.supersedeEntity(newEntityId, oldName, "\u4EA4\u63A5\u6458\u8981\u6F14\u8FDB\u53D6\u4EE3\u65E7\u7ED3\u8BBA");
      } catch {
      }
    }
  }
}
function ingestHandoverInsights(db, filePath, docEntityId) {
  const touchedIds = /* @__PURE__ */ new Set();
  let upsertedAtoms = 0;
  let mergedSimilar = 0;
  const text = readTextSafe(filePath, 2e4);
  if (!text) return { touchedIds, upsertedAtoms, mergedSimilar };
  const project = inferProjectFromText(filePath, text);
  const projectHubName = project === "Antigravity" ? "Antigravity \u5DE5\u5177\u94FE" : project;
  ensureProjectHub(
    db,
    projectHubName,
    `${projectHubName} \u9879\u76EE\u4E3B\u7EBF\u4E0E\u5173\u952E\u6210\u679C\u6C47\u603B`,
    [project.toLowerCase()]
  );
  const docTitle = extractMarkdownTitle(text, path3.basename(filePath, ".md"));
  const docTarget = docEntityId || db.resolveEntityId(docTitle);
  const pitfallMatch = text.match(/##\s*[^\n]*(?:踩坑|避坑|坑点)[^\n]*\n([\s\S]*?)(?=\n##\s|$)/);
  if (pitfallMatch) {
    const lines = pitfallMatch[1].split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[-*]\s+\*\*/.test(l));
    for (const line of lines.slice(0, 6)) {
      const m = line.match(/^[-*]\s+\*\*(.+?)\*\*[：:]\s*(.+)$/);
      if (!m) continue;
      const title = m[1].replace(/`/g, "").trim();
      const body = m[2].trim();
      const res = upsertDeduplicatedHandoverAtom(db, {
        name: title,
        entityType: "pitfall",
        project: projectHubName,
        summary: body.slice(0, 180),
        importance: 3,
        status: "active",
        filePath,
        tags: ["\u907F\u5751", projectHubName],
        observations: [body]
      });
      touchedIds.add(res.id);
      upsertedAtoms++;
      if (res.merged) mergedSimilar++;
      applyInlineSupersedes(db, res.id, line);
      try {
        db.upsertRelation({
          from: res.id,
          to: docTarget || projectHubName,
          relationType: docTarget ? "DOCUMENTS" : "PART_OF",
          weight: 0.78,
          description: docTarget ? "\u6E90\u81EA\u4EA4\u63A5\u6458\u8981\u907F\u5751\u8BB0\u5F55" : "\u9879\u76EE\u5173\u952E\u907F\u5751\u8BB0\u5F55"
        });
      } catch {
      }
    }
  }
  const subSections = text.split(/\n(?=###\s+)/);
  for (const rawSec of subSections.slice(1)) {
    const sec = rawSec.split(/\n#{1,2}\s+/)[0];
    const headerMatch = sec.match(/^###\s+(.+)/);
    if (!headerMatch) continue;
    const rawHeading = headerMatch[1].replace(/[`*]/g, "").trim();
    const cleanHeading = rawHeading.replace(/^(?:\d+(?:\.\d+)*\.?\s+|[A-Za-z][.、)]\s+|[一二三四五六七八九十]+[、.．]\s*)/, "").replace(/(?:\[|（|\()(?:取代|替代|supersedes)[：:][^\]）)]+(?:\]|）|\))/gi, "").trim();
    if (cleanHeading.length < 3 || cleanHeading.length > 72) continue;
    if (/^(?:下一步|待办|next steps|状态|目录|附录|原始日志|回查索引|文件清单|产物清单|关键文件|支线.*文件|部署与环境拓扑)/i.test(cleanHeading)) continue;
    const bodyLines = sec.split(/\r?\n/).slice(1).map((l) => l.trim()).filter((l) => /^[-*\d.]+\s+/.test(l)).map((l) => l.replace(/^[-*\d.]+\s+/, "").replace(/\*\*/g, "").replace(/`/g, "").trim()).filter((l) => l.length >= 12 && l.length <= 240);
    if (bodyLines.length < 2) continue;
    const isPaperSec = /论文|超图|实验|hyper|rag|方法|基线|模块/i.test(cleanHeading + " " + bodyLines[0]);
    const isPitfallSec = /坑|报错|乱码|失败|红线|冲突/i.test(cleanHeading);
    const eType = isPitfallSec ? "pitfall" : isPaperSec ? "paper" : "decision";
    const res = upsertDeduplicatedHandoverAtom(db, {
      name: cleanHeading,
      entityType: eType,
      project: projectHubName,
      summary: bodyLines[0].slice(0, 175),
      importance: 4,
      status: "active",
      filePath,
      tags: ["\u539F\u5B50\u6458\u8981", projectHubName],
      observations: bodyLines.slice(0, 6)
    });
    touchedIds.add(res.id);
    upsertedAtoms++;
    if (res.merged) mergedSimilar++;
    applyInlineSupersedes(db, res.id, sec);
    try {
      db.upsertRelation({
        from: res.id,
        to: projectHubName,
        relationType: "PART_OF",
        weight: 0.84,
        description: "\u4EA4\u63A5\u6458\u8981\u62C6\u89E3\u51FA\u7684\u539F\u5B50\u51B3\u7B56/\u77E5\u8BC6\u8282\u70B9"
      });
    } catch {
    }
    try {
      if (docTarget) {
        db.upsertRelation({
          from: res.id,
          to: docTarget,
          relationType: "DOCUMENTS",
          weight: 0.72,
          description: "\u6E90\u81EA\u4EA4\u63A5\u6458\u8981\u5C0F\u8282"
        });
      }
    } catch {
    }
  }
  return { touchedIds, upsertedAtoms, mergedSimilar };
}
function syncHandoverFile(db, filePath) {
  const fullPath = path3.normalize(filePath.trim());
  const content = readTextSafe(fullPath, 2e4);
  if (content.length < 80) {
    return { synced: false, docEntityId: null, project: "__global__", upsertedAtoms: 0, mergedSimilar: 0, archivedStale: 0 };
  }
  const projRaw = inferProjectFromText(fullPath, content);
  const projectHubName = projRaw === "Antigravity" ? "Antigravity \u5DE5\u5177\u94FE" : projRaw;
  if (projectHubName !== "__global__") {
    ensureProjectHub(db, projectHubName, `${projectHubName} \u5DE5\u4F5C\u533A\u4E0E\u4EA4\u63A5\u6C89\u6DC0`, [projectHubName]);
  }
  const existingBySource = db.getEntitiesBySourcePath(fullPath);
  const existingMainDoc = existingBySource.find(
    (e) => e.entityType === "artifact" && e.tags.includes("handover")
  );
  const fileName = path3.basename(fullPath);
  const parentName = path3.basename(path3.dirname(fullPath));
  const title = extractMarkdownTitle(content, fileName.replace(/\.md$/i, ""));
  const obs = extractBulletsAndHeadings(content, 8);
  const isSummary = fileName.includes("\u6458\u8981");
  const docEnt = db.upsertEntity({
    id: existingMainDoc?.id,
    name: title,
    entityType: "artifact",
    project: projectHubName,
    summary: `\u5DE5\u4F5C\u533A\u6838\u5FC3\u4EA4\u63A5\u6458\u8981 (${parentName}/${fileName})`,
    importance: isSummary ? 5 : 3,
    status: isSummary ? "pinned" : "active",
    source: "sync",
    sourcePath: fullPath,
    tags: ["handover", parentName],
    observations: obs,
    replaceObservations: true
  });
  if (projectHubName !== "__global__") {
    try {
      db.upsertRelation({
        from: docEnt.id,
        to: projectHubName,
        relationType: "DOCUMENTS",
        weight: 0.9,
        description: "\u5DE5\u4F5C\u533A\u4EA4\u63A5\u6458\u8981\u4E0E\u6587\u6863"
      });
    } catch {
    }
    if (docEnt.status === "pinned") {
      const siblingPinnedHandovers = db.getAllEntities().filter(
        (e) => e.id !== docEnt.id && e.project === projectHubName && e.entityType === "artifact" && e.status === "pinned" && e.tags.includes("handover") && !sameNormalizedPath(e.sourcePath, fullPath)
      );
      for (const oldDoc of siblingPinnedHandovers) {
        db.upsertEntity({
          id: oldDoc.id,
          name: oldDoc.name,
          status: "active",
          importance: 3,
          source: oldDoc.source
        });
      }
    }
  }
  const insights = ingestHandoverInsights(db, fullPath, docEnt.id);
  let archivedStale = 0;
  for (const prev of existingBySource) {
    if (prev.id === docEnt.id) continue;
    if (prev.source === "sync" && prev.status !== "archived" && !insights.touchedIds.has(prev.id)) {
      db.upsertEntity({
        id: prev.id,
        name: prev.name,
        status: "archived",
        source: "sync"
      });
      archivedStale++;
    }
  }
  return {
    synced: true,
    docEntityId: docEnt.id,
    project: projectHubName,
    upsertedAtoms: insights.upsertedAtoms,
    mergedSimilar: insights.mergedSimilar,
    archivedStale
  };
}
function syncAntigravityAssets(db, workspacePaths = []) {
  const home = os.homedir();
  const pluginsRoot = path3.join(home, ".gemini", "config", "plugins");
  const brainRoot = path3.join(home, ".gemini", "antigravity", "brain");
  const report = {
    pluginsSynced: 0,
    rulesSynced: 0,
    artifactsSynced: 0,
    relationsCreated: 0,
    workspacesScanned: []
  };
  const agyHubId = ensureProjectHub(
    db,
    "Antigravity \u5DE5\u5177\u94FE",
    "Antigravity \u684C\u9762\u5BA2\u6237\u7AEF\u3001\u5168\u5C40\u63D2\u4EF6\u3001\u89C4\u5219\u7CFB\u7EDF\u4E0E\u5DE5\u4F5C\u6D41\u57FA\u7840\u8BBE\u65BD",
    ["antigravity", "mcp", "plugins"]
  );
  if (fs3.existsSync(pluginsRoot)) {
    const dirs = fs3.readdirSync(pluginsRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
    for (const dir of dirs) {
      const pDir = path3.join(pluginsRoot, dir.name);
      const manifestPath = path3.join(pDir, "plugin.json");
      if (!fs3.existsSync(manifestPath)) continue;
      let manifest = {};
      try {
        const raw = fs3.readFileSync(manifestPath, "utf-8");
        manifest = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ""));
      } catch {
        continue;
      }
      const pluginName = manifest.displayName || manifest.name || dir.name;
      const skillsDir = path3.join(pDir, "skills");
      const skillNames = [];
      if (fs3.existsSync(skillsDir)) {
        try {
          for (const sd of fs3.readdirSync(skillsDir, { withFileTypes: true })) {
            if (sd.isDirectory() && fs3.existsSync(path3.join(skillsDir, sd.name, "SKILL.md"))) {
              skillNames.push(sd.name);
            }
          }
        } catch {
        }
      }
      const observations = [];
      if (manifest.version) observations.push(`\u7248\u672C\uFF1Av${manifest.version}`);
      if (skillNames.length > 0) {
        observations.push(
          `\u5305\u542B\u6280\u80FD (${skillNames.length})\uFF1A${skillNames.slice(0, 12).join(", ")}${skillNames.length > 12 ? " \u7B49" : ""}`
        );
      }
      const pluginEnt = db.upsertEntity({
        name: `\u63D2\u4EF6: ${pluginName}`,
        entityType: "tool",
        project: "Antigravity \u5DE5\u5177\u94FE",
        summary: (manifest.description || `Antigravity \u5168\u5C40\u63D2\u4EF6 ${dir.name}`).slice(0, 220),
        importance: ["memory-atlas", "context-ring", "usage-pulse"].includes(dir.name) ? 4 : 3,
        status: "active",
        source: "sync",
        sourcePath: manifestPath,
        tags: ["plugin", dir.name],
        observations,
        replaceObservations: true
      });
      report.pluginsSynced++;
      try {
        db.upsertRelation({
          from: pluginEnt.id,
          to: agyHubId,
          relationType: "PART_OF",
          weight: 0.8,
          description: "\u5168\u5C40\u5B89\u88C5\u7684 Antigravity \u63D2\u4EF6"
        });
        report.relationsCreated++;
      } catch {
      }
      const rulePath = path3.join(pDir, "rules", "AGENTS.md");
      if (fs3.existsSync(rulePath)) {
        const ruleText = readTextSafe(rulePath, 1e4);
        if (ruleText) {
          const ruleTitle = extractMarkdownTitle(ruleText, `${pluginName} \u5168\u5C40\u89C4\u5219`);
          const ruleObs = extractBulletsAndHeadings(ruleText, 8);
          const ruleEnt = db.upsertEntity({
            name: ruleTitle,
            entityType: "rule",
            project: "Antigravity \u5DE5\u5177\u94FE",
            summary: `\u6765\u81EA\u63D2\u4EF6 ${dir.name} \u7684\u5168\u5C40\u5E38\u9A7B\u884C\u4E3A\u89C4\u8303`,
            importance: 4,
            status: "active",
            source: "sync",
            sourcePath: rulePath,
            tags: ["rule", dir.name],
            observations: ruleObs,
            replaceObservations: true
          });
          report.rulesSynced++;
          try {
            db.upsertRelation({
              from: ruleEnt.id,
              to: pluginEnt.id,
              relationType: "GOVERNS",
              weight: 0.9,
              description: "\u7531\u63D2\u4EF6\u6CE8\u5165\u7684\u5168\u5C40\u89C4\u5219"
            });
            report.relationsCreated++;
          } catch {
          }
        }
      }
    }
  }
  if (fs3.existsSync(brainRoot)) {
    const convDirs = fs3.readdirSync(brainRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
    for (const cDir of convDirs) {
      const fullConv = path3.join(brainRoot, cDir.name);
      let entries = [];
      try {
        entries = fs3.readdirSync(fullConv, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const f of entries) {
        if (!f.isFile() || !f.name.endsWith(".md")) continue;
        const fullPath = path3.join(fullConv, f.name);
        const content = readTextSafe(fullPath, 12e3);
        if (content.length < 100) continue;
        const projRaw = inferProjectFromText(fullPath, content);
        const projectHubName = projRaw === "Antigravity" ? "Antigravity \u5DE5\u5177\u94FE" : projRaw;
        if (projectHubName !== "__global__") {
          ensureProjectHub(db, projectHubName, `${projectHubName} \u76F8\u5173\u7814\u7A76\u4E0E\u5DE5\u7A0B\u6C89\u6DC0`, [projectHubName]);
        }
        const title = extractMarkdownTitle(content, f.name.replace(/\.md$/i, ""));
        const eType = inferArtifactType(fullPath, content);
        const obs = extractBulletsAndHeadings(content, 6);
        const artEnt = db.upsertEntity({
          name: title,
          entityType: eType,
          project: projectHubName,
          summary: `\u4F1A\u8BDD Artifact (${f.name})`,
          importance: eType === "paper" ? 4 : 3,
          status: "active",
          source: "sync",
          sourcePath: fullPath,
          tags: ["artifact", projectHubName !== "__global__" ? projectHubName : "general"],
          observations: obs,
          replaceObservations: true
        });
        report.artifactsSynced++;
        if (projectHubName !== "__global__") {
          try {
            db.upsertRelation({
              from: artEnt.id,
              to: projectHubName,
              relationType: "DOCUMENTS",
              weight: 0.78,
              description: "\u5173\u8054\u9879\u76EE\u6587\u6863\u4E0E\u5206\u6790\u62A5\u544A"
            });
            report.relationsCreated++;
          } catch {
          }
        }
      }
    }
  }
  const scanRoots = Array.from(
    new Set(
      [...workspacePaths].filter(Boolean).map((p) => path3.normalize(p)).filter((p) => fs3.existsSync(p))
    )
  );
  for (const root of scanRoots) {
    report.workspacesScanned.push(root);
    let entries = [];
    try {
      entries = fs3.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const f of entries) {
      if (!f.isFile() || !f.name.endsWith(".md")) continue;
      if (!f.name.includes("\u6458\u8981") && !f.name.includes("\u4EA4\u63A5") && !/^(AGENTS|GEMINI|README|CLAUDE)\.md$/i.test(f.name)) {
        continue;
      }
      const fullPath = path3.join(root, f.name);
      if (isHandoverMarkdownPath(fullPath)) {
        const res = syncHandoverFile(db, fullPath);
        if (res.synced) {
          report.artifactsSynced++;
          report.relationsCreated++;
        }
        continue;
      }
      const content = readTextSafe(fullPath, 16e3);
      if (content.length < 80) continue;
      const projRaw = inferProjectFromText(fullPath, content);
      const projectHubName = projRaw === "Antigravity" ? "Antigravity \u5DE5\u5177\u94FE" : projRaw;
      if (projectHubName !== "__global__") {
        ensureProjectHub(db, projectHubName, `${projectHubName} \u5DE5\u4F5C\u533A\u4E0E\u4EA4\u63A5\u6C89\u6DC0`, [projectHubName]);
      }
      const existingDoc = db.getEntitiesBySourcePath(fullPath).find((e) => e.entityType === "artifact");
      const title = extractMarkdownTitle(content, f.name.replace(/\.md$/i, ""));
      const obs = extractBulletsAndHeadings(content, 8);
      const docEnt = db.upsertEntity({
        id: existingDoc?.id,
        name: title,
        entityType: "artifact",
        project: projectHubName,
        summary: `\u5DE5\u4F5C\u533A\u6838\u5FC3\u6587\u6863 (${path3.basename(root)}/${f.name})`,
        importance: 3,
        status: "active",
        source: "sync",
        sourcePath: fullPath,
        tags: ["handover", path3.basename(root)],
        observations: obs,
        replaceObservations: true
      });
      report.artifactsSynced++;
      if (projectHubName !== "__global__") {
        try {
          db.upsertRelation({
            from: docEnt.id,
            to: projectHubName,
            relationType: "DOCUMENTS",
            weight: 0.9,
            description: "\u5DE5\u4F5C\u533A\u4EA4\u63A5\u6458\u8981\u4E0E\u6587\u6863"
          });
          report.relationsCreated++;
        } catch {
        }
      }
    }
  }
  const entities = db.getAllEntities();
  for (const src of entities) {
    if (src.entityType === "project") continue;
    const blob = `${src.summary} ${src.observations.map((o) => o.content).join(" ")}`.toLowerCase();
    for (const tgt of entities) {
      if (src.id === tgt.id || tgt.entityType === "project") continue;
      const needle = tgt.name.replace(/^插件:\s*/, "").toLowerCase();
      if (needle.length < 4) continue;
      if (blob.includes(needle)) {
        try {
          db.upsertRelation({
            from: src.id,
            to: tgt.id,
            relationType: "RELATES_TO",
            weight: 0.55,
            description: "\u5185\u5BB9\u8BED\u4E49\u4EA4\u53C9\u5F15\u7528"
          });
          report.relationsCreated++;
        } catch {
        }
      }
    }
  }
  db.logActivity(
    "sync",
    null,
    "Antigravity Sync",
    `\u540C\u6B65 ${report.pluginsSynced} \u63D2\u4EF6 \xB7 ${report.rulesSynced} \u89C4\u5219 \xB7 ${report.artifactsSynced} \u6587\u6863`
  );
  return report;
}

// hooks/memory_hook.ts
var TRIVIAL_INPUT_RE = /^(?:继续|好的|好|行|嗯|收到|谢谢|感谢|可以|没问题|明白了|了解|知道了|ok|okay|yes|no|sure|thanks|thx|continue|go|a|b|c|d|1|2|3|4|选[a-d1-4])[!！。.~～?？]*$/i;
var STOP_COOLDOWN_TURNS = 6;
function readStdin() {
  try {
    return fs4.readFileSync(0, "utf-8");
  } catch {
    return "";
  }
}
function getDataDir() {
  return process.env.PLUGIN_DATA || path4.join(os2.homedir(), ".gemini", "antigravity", "plugin_data", "memory-atlas");
}
function unquoteArg(val) {
  if (val === void 0 || val === null) return "";
  const raw = String(val).trim();
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed === "string") return parsed.trim();
    } catch {
      return raw.slice(1, -1).trim();
    }
  }
  return raw;
}
function extractCleanUserRequest(raw) {
  if (!raw) return "";
  const m = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const body = m ? m[1] : raw;
  return body.trim();
}
function loadHookState(statePath) {
  try {
    if (fs4.existsSync(statePath)) {
      const raw = JSON.parse(fs4.readFileSync(statePath, "utf-8"));
      const normalized = {};
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === "string") {
          normalized[k] = { lastQueryHash: v, turn: 1, injectedAtTurn: {} };
        } else if (v && typeof v === "object") {
          const o = v;
          normalized[k] = {
            lastQueryHash: String(o.lastQueryHash || ""),
            turn: Number(o.turn || 0),
            injectedAtTurn: o.injectedAtTurn && typeof o.injectedAtTurn === "object" ? o.injectedAtTurn : {},
            lastMemoryWriteTurn: o.lastMemoryWriteTurn !== void 0 ? Number(o.lastMemoryWriteTurn) : void 0,
            lastMemoryPromptTurn: o.lastMemoryPromptTurn !== void 0 ? Number(o.lastMemoryPromptTurn) : void 0
          };
        }
      }
      return normalized;
    }
  } catch {
  }
  return {};
}
function saveHookState(statePath, state) {
  try {
    fs4.mkdirSync(path4.dirname(statePath), { recursive: true });
    const keys = Object.keys(state);
    if (keys.length > 80) {
      for (const k of keys.slice(0, keys.length - 80)) delete state[k];
    }
    const tmp = `${statePath}.tmp.${process.pid}`;
    fs4.writeFileSync(tmp, JSON.stringify(state), "utf-8");
    fs4.renameSync(tmp, statePath);
  } catch {
  }
}
function detectProjectHint(workspacePaths = [], cwd = "", knownProjects = []) {
  const roots = [...workspacePaths, cwd].map((p) => p ? path4.normalize(p).trim() : "").filter(Boolean);
  const first = roots[0] || "";
  const basenames = roots.map((r) => path4.basename(r).trim()).filter((b) => b && !/^[A-Za-z]:?$/.test(b));
  const joinedLower = roots.join(" ").toLowerCase();
  for (const base of basenames) {
    const exact = knownProjects.find((p) => p.toLowerCase() === base.toLowerCase());
    if (exact) return exact;
  }
  let bestProj;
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
    const base = path4.basename(first).trim();
    if (base && !/^[A-Za-z]:?$/.test(base)) return base;
  }
  return void 0;
}
function detectQueryProjectHint(query, knownProjects) {
  const qLower = query.toLowerCase();
  if (!qLower) return void 0;
  for (const proj of knownProjects) {
    const pLower = proj.toLowerCase();
    if (pLower.length >= 2 && qLower.includes(pLower)) return proj;
    const asciiTokens = pLower.match(/[a-z][a-z0-9_-]{3,}/g) ?? [];
    for (const tok of asciiTokens) {
      if (qLower.includes(tok)) return proj;
    }
  }
  if (/(?:memory-atlas|context-ring|codex-bridge|exp-board|gpu-pilot|blind-eval|night-lab|compact-new|插件)/i.test(query)) {
    const toolProj = knownProjects.find((p) => /antigravity|工具链|plugin/i.test(p));
    if (toolProj) return toolProj;
  }
  return void 0;
}
function buildBudgetedXmlBlock(openTag, header, lines, closeTag, maxChars) {
  const kept = [];
  let len = openTag.length + header.length + closeTag.length + 4;
  for (const ln of lines) {
    if (len + ln.length + 1 > maxChars && kept.length > 0) break;
    const room = Math.max(40, maxChars - len - 1);
    const trimmed = ln.length > room ? ln.slice(0, room - 1) + "\u2026" : ln;
    kept.push(trimmed);
    len += trimmed.length + 1;
  }
  return `${openTag}
${header}
${kept.join("\n")}
${closeTag}`;
}
function isTrivialQuery(query) {
  const q = query.trim();
  if (q.length < 4 || q.startsWith("/")) return true;
  if (TRIVIAL_INPUT_RE.test(q)) return true;
  return false;
}
function inspectLatestTurnTranscript(transcriptPath) {
  const result = {
    calledMemoryTool: false,
    touchedHandoverDoc: false,
    editedFiles: false,
    finalModelResponse: ""
  };
  if (!transcriptPath) return result;
  try {
    if (!fs4.existsSync(transcriptPath)) return result;
    const stat = fs4.statSync(transcriptPath);
    if (!stat.isFile() || stat.size === 0) return result;
    const readBytes = Math.min(stat.size, 48 * 1024);
    const startOffset = Math.max(0, stat.size - readBytes);
    const fd = fs4.openSync(transcriptPath, "r");
    const buf = Buffer.alloc(readBytes);
    fs4.readSync(fd, buf, 0, readBytes, startOffset);
    fs4.closeSync(fd);
    const text = buf.toString("utf-8");
    const lines = text.split(/\r?\n/).filter(Boolean);
    const cleanLines = startOffset > 0 ? lines.slice(1) : lines;
    const parsed = [];
    let lastUserIdx = -1;
    for (let i = 0; i < cleanLines.length; i++) {
      try {
        const obj = JSON.parse(cleanLines[i]);
        parsed.push(obj);
        if (obj.type === "USER_INPUT") {
          lastUserIdx = parsed.length - 1;
        }
      } catch {
      }
    }
    const turnSlice = lastUserIdx >= 0 ? parsed.slice(lastUserIdx + 1) : parsed;
    for (const step of turnSlice) {
      const rawStep = JSON.stringify(step);
      if (rawStep.includes("memory_remember") || rawStep.includes("memory_sync_workspace")) {
        result.calledMemoryTool = true;
      }
      if (rawStep.includes("\u7CBE\u7B80\u4EA4\u63A5\u6458\u8981") && rawStep.includes(".md")) {
        result.touchedHandoverDoc = true;
      }
      if (Array.isArray(step.tool_calls)) {
        for (const tc of step.tool_calls) {
          const n = String(tc.name || "").toLowerCase();
          if (n === "write_file" || n === "edit_file" || n === "write_to_file" || n === "replace_file_content" || n === "multi_replace_file_content") {
            result.editedFiles = true;
          }
        }
      }
      if (step.type === "PLANNER_RESPONSE" && typeof step.content === "string" && step.content.trim()) {
        result.finalModelResponse = step.content.trim();
      }
    }
  } catch {
  }
  return result;
}
function resolveHandoverPathFromToolCall(tc, workspacePaths = [], cwd = "") {
  if (!tc) return null;
  const args = tc.args ?? {};
  const directCandidates = [
    args.Path,
    args.TargetFile,
    args.path,
    args.filePath,
    args.target_file
  ].map(unquoteArg).filter(Boolean);
  for (const p of directCandidates) {
    const resolved = path4.isAbsolute(p) ? p : path4.resolve(cwd || workspacePaths[0] || process.cwd(), p);
    if (isHandoverMarkdownPath(resolved) && fs4.existsSync(resolved)) {
      return path4.normalize(resolved);
    }
  }
  const cmdLine = unquoteArg(args.CommandLine ?? args.command);
  if (cmdLine && (cmdLine.includes("\u4EA4\u63A5") || cmdLine.includes("\u6458\u8981")) && cmdLine.includes(".md")) {
    const roots = Array.from(new Set([...workspacePaths, cwd].filter(Boolean)));
    const now = Date.now();
    for (const r of roots) {
      try {
        if (!fs4.existsSync(r)) continue;
        for (const entry of fs4.readdirSync(r, { withFileTypes: true })) {
          if (!entry.isFile() || !isHandoverMarkdownPath(entry.name)) continue;
          const full = path4.join(r, entry.name);
          const mtime = fs4.statSync(full).mtimeMs;
          if (now - mtime <= 15e3) {
            return path4.normalize(full);
          }
        }
      } catch {
      }
    }
  }
  return null;
}
function isMemoryWriteToolCall(tc) {
  if (!tc) return false;
  const name = String(tc.name || "").toLowerCase();
  if (name.includes("memory_remember") || name.includes("memory_sync_workspace")) return true;
  const args = tc.args ?? {};
  const mcpTool = unquoteArg(args.ToolName ?? args.toolName).toLowerCase();
  return mcpTool === "memory_remember" || mcpTool === "memory_sync_workspace";
}
async function main() {
  const raw = readStdin().trim();
  if (!raw) {
    process.stdout.write("{}");
    return;
  }
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    process.stdout.write("{}");
    return;
  }
  const event = input.hookEventName || "";
  const dataDir = getDataDir();
  const statePath = path4.join(dataDir, "hook_state.json");
  const convId = input.conversationId || "default";
  if (event === "PostToolUse") {
    if (input.error) {
      process.stdout.write("{}");
      return;
    }
    if (isMemoryWriteToolCall(input.toolCall)) {
      const allStates = loadHookState(statePath);
      const convState = allStates[convId] ?? { lastQueryHash: "", turn: 1, injectedAtTurn: {} };
      convState.lastMemoryWriteTurn = Math.max(1, convState.turn);
      convState.lastMemoryPromptTurn = convState.lastMemoryWriteTurn;
      allStates[convId] = convState;
      saveHookState(statePath, allStates);
      process.stdout.write("{}");
      return;
    }
    const handoverPath = resolveHandoverPathFromToolCall(input.toolCall, input.workspacePaths, input.cwd);
    if (handoverPath) {
      const db2 = new MemoryDatabase(dataDir);
      try {
        seedIfEmpty(db2, input.workspacePaths ?? []);
        const res = syncHandoverFile(db2, handoverPath);
        if (res.synced) {
          db2.logActivity(
            "sync",
            res.docEntityId,
            path4.basename(handoverPath),
            `\u81EA\u52A8\u53BB\u91CD\u540C\u6B65\u4EA4\u63A5\u6458\u8981 (\u539F\u5B50\u8282\u70B9 ${res.upsertedAtoms} \xB7 \u8BED\u4E49\u5408\u5E76 ${res.mergedSimilar} \xB7 \u5F52\u6863\u65E7\u9879 ${res.archivedStale})`
          );
          const cfg2 = loadGateConfig(dataDir);
          await syncEntityNeuralEmbeddings(db2, cfg2, { maxBatch: 24, timeoutMs: 1200 }).catch(() => {
          });
        }
        const allStates = loadHookState(statePath);
        const convState = allStates[convId] ?? { lastQueryHash: "", turn: 1, injectedAtTurn: {} };
        convState.lastMemoryWriteTurn = Math.max(1, convState.turn);
        convState.lastMemoryPromptTurn = convState.lastMemoryWriteTurn;
        allStates[convId] = convState;
        saveHookState(statePath, allStates);
      } finally {
        db2.close();
      }
    }
    process.stdout.write("{}");
    return;
  }
  if (event === "Stop") {
    if (input.continuationActive || (input.executionNum ?? 0) > 0 || Boolean(input.error) || input.terminationReason && input.terminationReason !== "NO_TOOL_CALL") {
      process.stdout.write(JSON.stringify({ decision: "allow" }));
      return;
    }
    const userQuery = extractCleanUserRequest(input.lastUserInput || "");
    if (!userQuery || userQuery.startsWith("/compact") || userQuery.startsWith("/memory-atlas")) {
      process.stdout.write(JSON.stringify({ decision: "allow" }));
      return;
    }
    const allStates = loadHookState(statePath);
    const convState = allStates[convId] ?? { lastQueryHash: "", turn: 1, injectedAtTurn: {} };
    const currentTurn = Math.max(1, convState.turn);
    if (convState.lastMemoryWriteTurn === currentTurn || convState.lastMemoryPromptTurn === currentTurn) {
      process.stdout.write(JSON.stringify({ decision: "allow" }));
      return;
    }
    const turnSummary = inspectLatestTurnTranscript(input.transcriptPath);
    if (turnSummary.calledMemoryTool || turnSummary.touchedHandoverDoc) {
      convState.lastMemoryWriteTurn = currentTurn;
      convState.lastMemoryPromptTurn = currentTurn;
      allStates[convId] = convState;
      saveHookState(statePath, allStates);
      process.stdout.write(JSON.stringify({ decision: "allow" }));
      return;
    }
    const explicitRememberCmd = /(?:记住|记下|记入|写入|存进|同步到).{0,10}(?:星图|记忆|memory)/i.test(userQuery) || /^(?:记住这个|把这(?:个|条)记下来)/.test(userQuery);
    const isExploratoryQuestion = !explicitRememberCmd && (/[?？]$/.test(userQuery) || /(?:有什么方案|哪个效果好|怎么实现|讲讲|为什么|怎么弄|是什么|能不能|要不要|对不对|是吗|吗[?？]?$)/.test(
      userQuery
    ));
    const explicitSignOff = !isExploratoryQuestion && /(?:就按这个(?:方案|思路|来|定|办)|拍板|定稿|以后(?:统一|都)(?:按|用)|定死用|最终就选)/.test(userQuery) && turnSummary.finalModelResponse.length >= 60;
    const isTierS = explicitRememberCmd || explicitSignOff;
    const turnsSincePrompt = convState.lastMemoryPromptTurn !== void 0 ? currentTurn - convState.lastMemoryPromptTurn : STOP_COOLDOWN_TURNS + 1;
    const isTierA = !isExploratoryQuestion && turnsSincePrompt >= STOP_COOLDOWN_TURNS && turnSummary.editedFiles && turnSummary.finalModelResponse.length >= 120 && /(?:根因(?:是|在于)|踩坑|避坑|核心决策|架构升级|修复完成|实测通过|验证通过|闭环完成|最终参数|消融结果)/.test(
      turnSummary.finalModelResponse
    );
    if (isTierS || isTierA) {
      convState.lastMemoryPromptTurn = currentTurn;
      allStates[convId] = convState;
      saveHookState(statePath, allStates);
      process.stdout.write(
        JSON.stringify({
          decision: "continue",
          reason: '[Memory Atlas \u81EA\u52A8\u95ED\u73AF\u5B88\u95E8] \u68C0\u6D4B\u5230\u672C\u8F6E\u5DF2\u6709\u660E\u786E\u62CD\u677F\u7684\u65B9\u6848\u3001\u5DE5\u7A0B\u91CC\u7A0B\u7891\u6216\u5173\u952E\u907F\u5751\u7ED3\u8BBA\u5C1A\u672A\u5199\u5165\u661F\u56FE\u3002\u8BF7\u7ACB\u5373\u8C03\u7528\u4E00\u6B21 memory_remember\uFF08\u4F20 mergeSimilar: true \u81EA\u52A8\u8BED\u4E49\u53BB\u91CD\uFF1B\u82E5\u672C\u8F6E\u7ED3\u8BBA\u53D6\u4EE3\u4E86\u65E7\u65B9\u6848\uFF0C\u4F20 supersedes: ["\u65E7\u8282\u70B9\u540D\u79F0"] \u81EA\u52A8\u5F52\u6863\u65E7\u8BB0\u5FC6\uFF1B\u82E5\u8BC4\u4F30\u4EC5\u4E3A\u4E00\u6B21\u6027\u7410\u788E\u6539\u52A8\u65E0\u9700\u957F\u671F\u6C89\u6DC0\uFF0C\u76F4\u63A5\u4E00\u53E5\u8BDD\u8BF4\u660E\u8DF3\u8FC7\u5373\u53EF\uFF09\uFF0C\u5B8C\u6210\u540E\u7B80\u77ED\u6536\u5C3E\uFF0C\u5207\u52FF\u91CD\u590D\u524D\u6587\u56DE\u7B54\u3002'
        })
      );
      return;
    }
    process.stdout.write(JSON.stringify({ decision: "allow" }));
    return;
  }
  const cfg = loadGateConfig(dataDir);
  const db = new MemoryDatabase(dataDir);
  seedIfEmpty(db, input.workspacePaths ?? []);
  const allActiveForHint = db.getAllEntities().filter((e) => e.status !== "archived");
  const knownProjects = Array.from(new Set(allActiveForHint.map((e) => e.project).filter((p) => p && p !== "__global__")));
  const projectHint = detectProjectHint(input.workspacePaths, input.cwd, knownProjects);
  if (event === "SessionStart") {
    const all = allActiveForHint.filter((e) => {
      if (e.entityType === "project") return false;
      if (cfg.skipRuleNodes && e.entityType === "rule") return false;
      return true;
    });
    const relevant = all.filter(
      (e) => (e.status === "pinned" || e.importance >= 4) && (!projectHint || e.project === projectHint || e.project === "__global__")
    ).sort((a, b) => {
      const pa = projectHint && a.project === projectHint ? 1 : 0;
      const pb = projectHint && b.project === projectHint ? 1 : 0;
      if (pa !== pb) return pb - pa;
      const pinDiff = (b.status === "pinned" ? 1 : 0) - (a.status === "pinned" ? 1 : 0);
      if (pinDiff !== 0) return pinDiff;
      if (b.importance !== a.importance) return b.importance - a.importance;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    }).slice(0, 5);
    if (relevant.length === 0) {
      db.close();
      process.stdout.write("{}");
      return;
    }
    const lines = relevant.map((e) => {
      const obs = e.observations[0]?.content ? ` \u2014 ${e.observations[0].content.slice(0, 72)}` : "";
      return `- [${e.entityType}] ${e.name}: ${(e.summary || "").slice(0, 72)}${obs}`;
    });
    const msg = buildBudgetedXmlBlock(
      `<MEMORY_ATLAS_CONTEXT project="${projectHint || "global"}">`,
      "\u4EE5\u4E0B\u4E3A\u5F53\u524D\u73AF\u5883\u9AD8\u5EA6\u76F8\u5173\u7684\u6838\u5FC3\u957F\u671F\u8BB0\u5FC6\uFF08\u5DF2\u81EA\u52A8\u6392\u9664\u5E38\u9A7B\u89C4\u5219\uFF0C\u53EF\u7528 memory_recall \u6DF1\u5165\u68C0\u7D22\u6216 open_memory_atlas \u67E5\u770B\u661F\u56FE\uFF09\uFF1A",
      lines,
      "</MEMORY_ATLAS_CONTEXT>",
      900
    );
    db.close();
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: msg
            }
          }
        ]
      })
    );
    return;
  }
  if (event === "PreInvocation") {
    const query = extractCleanUserRequest(input.lastUserInput || "");
    if (isTrivialQuery(query)) {
      db.close();
      process.stdout.write("{}");
      return;
    }
    const qHash = crypto2.createHash("sha1").update(query).digest("hex").slice(0, 12);
    const allStates = loadHookState(statePath);
    const convState = allStates[convId] ?? {
      lastQueryHash: "",
      turn: 0,
      injectedAtTurn: {}
    };
    if (convState.lastQueryHash === qHash) {
      db.close();
      process.stdout.write("{}");
      return;
    }
    convState.lastQueryHash = qHash;
    convState.turn += 1;
    const queryProjectHint = detectQueryProjectHint(query, knownProjects);
    const effectiveProjectHint = queryProjectHint || projectHint;
    const isCrossProjectQuery = Boolean(queryProjectHint && projectHint && queryProjectHint !== projectHint);
    const embedRes = await fetchEmbeddings(cfg, [query.slice(0, 260)], Math.min(600, cfg.timeoutMs));
    const queryNeuralVec = embedRes?.vectors[0] ?? null;
    const neuralModel = embedRes?.model ?? null;
    const rawHits = db.hybridSearch(query, {
      limit: 14,
      includeArchived: false,
      recordAccess: false,
      queryNeuralVec,
      neuralModel
    });
    const scoredPool = rawHits.filter((h) => {
      if (cfg.skipRuleNodes && h.entity.entityType === "rule") return false;
      const lastTurn = convState.injectedAtTurn[h.entity.id];
      if (lastTurn !== void 0 && convState.turn - lastTurn < cfg.cooldownTurns) {
        return false;
      }
      return true;
    }).map((h) => {
      let adjusted = h.score;
      if (effectiveProjectHint && h.entity.project === effectiveProjectHint) {
        adjusted += isCrossProjectQuery ? 0.09 : 0.06;
      }
      if (h.entity.name.startsWith("\u63D2\u4EF6:") && !/插件|plugin|mcp/i.test(query)) {
        adjusted -= 0.1;
      }
      return { ...h, score: Number(adjusted.toFixed(4)) };
    });
    const directCandidates = scoredPool.filter((h) => !h.viaGraph && h.score >= 0.22).sort((a, b) => b.score - a.score).slice(0, 6);
    const graphCandidates = scoredPool.filter((h) => Boolean(h.viaGraph) && h.score >= 0.1).sort((a, b) => b.score - a.score).slice(0, 2);
    const filtered = [...directCandidates, ...graphCandidates].sort((a, b) => b.score - a.score).slice(0, 8);
    const gated = await gateRecallCandidates(query, filtered, cfg, effectiveProjectHint);
    if (gated.hits.length === 0) {
      allStates[convId] = convState;
      saveHookState(statePath, allStates);
      db.close();
      process.stdout.write("{}");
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
      const obs = (h.matchedObservations[0] || e.observations[0]?.content || "").slice(0, 105);
      const summary = (e.summary || "").slice(0, 115);
      const isDup = Boolean(obs && summary && (summary.includes(obs.slice(0, 24)) || obs.includes(summary.slice(0, 24))));
      const rel = h.neighbors[0] ? ` | \u5173\u8054: ${h.neighbors[0].relationType} ${h.neighbors[0].entityName}` : "";
      const body = summary ? obs && !isDup ? `${summary} (${obs})` : summary : obs;
      return `- [${e.entityType}|${e.project}] ${e.name}: ${body}${rel}`;
    });
    const msg = buildBudgetedXmlBlock(
      `<MEMORY_ATLAS_RECALL gate="${gated.usedEngine}">`,
      `\u81EA\u52A8\u5524\u8D77 ${gated.hits.length} \u6761\u9AD8\u76F8\u5173\u957F\u671F\u8BB0\u5FC6\uFF1A`,
      lines,
      "</MEMORY_ATLAS_RECALL>",
      960
    );
    db.close();
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: msg
            }
          }
        ]
      })
    );
    return;
  }
  db.close();
  process.stdout.write("{}");
}
main().catch(() => {
  process.stdout.write("{}");
});
