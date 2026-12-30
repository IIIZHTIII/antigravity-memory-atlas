import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const dataDir =
  process.argv[2] ||
  process.env.PLUGIN_DATA ||
  path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'memory-atlas');
const dbPath = path.join(dataDir, 'memory_atlas.db');
const embedUrl = process.env.MEMORY_ATLAS_EMBED_URL || 'http://127.0.0.1:8788/v1/embeddings';
const healthUrl = new URL(embedUrl);
healthUrl.pathname = '/health';

async function main() {
  const hr = await fetch(healthUrl.toString(), { signal: AbortSignal.timeout(3000) });
  if (!hr.ok) throw new Error(`Health check failed: HTTP ${hr.status}`);
  const h = await hr.json();
  if (!h.embed_ready) throw new Error(`Local ONNX server reports embed_ready=false: ${JSON.stringify(h)}`);
  const modelName = String(h.embed_model || 'bge-small-zh-v1.5-int8');

  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS entity_neural_vectors (
      entity_id TEXT PRIMARY KEY REFERENCES entities(id) ON DELETE CASCADE,
      model TEXT NOT NULL,
      vector_blob BLOB NOT NULL,
      text_hash TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_entity_neural_model ON entity_neural_vectors(model);
  `);

  const entities = db
    .prepare("SELECT id, name, entity_type, project, summary, tags_json FROM entities WHERE status != 'archived'")
    .all();
  const obsStmt = db.prepare('SELECT content FROM observations WHERE entity_id = ? ORDER BY created_at DESC LIMIT 4');
  const existingRows = db.prepare('SELECT entity_id, model, text_hash FROM entity_neural_vectors').all();
  const existing = new Map(existingRows.map((r) => [r.entity_id, r]));

  const todo = [];
  for (const e of entities) {
    const obs = obsStmt.all(e.id).map((o) => String(o.content || '').trim()).filter(Boolean).join('；').slice(0, 360);
    let tags = [];
    try { tags = JSON.parse(e.tags_json || '[]'); } catch { tags = []; }
    const tagsStr = tags.length > 0 ? ` [${tags.slice(0, 8).join(', ')}]` : '';
    const head = `[${e.entity_type}|${e.project}] ${e.name}${tagsStr}`;
    const body = [String(e.summary || '').trim(), obs].filter(Boolean).join('\n');
    const text = `${head}\n${body}`.trim().slice(0, 720);
    const textHash = crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
    const prev = existing.get(e.id);
    if (!prev || prev.model !== modelName || prev.text_hash !== textHash) {
      todo.push({ id: e.id, text, textHash });
    }
  }

  console.log(`[backfill] DB=${dbPath} | active=${entities.length} | need_embed=${todo.length} | model=${modelName}`);
  const t0 = Date.now();
  const upsert = db.prepare(
    `INSERT INTO entity_neural_vectors (entity_id, model, vector_blob, text_hash, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(entity_id) DO UPDATE SET
       model = excluded.model,
       vector_blob = excluded.vector_blob,
       text_hash = excluded.text_hash,
       updated_at = excluded.updated_at`
  );

  let done = 0;
  const batchSize = 32;
  for (let i = 0; i < todo.length; i += batchSize) {
    const slice = todo.slice(i, i + batchSize);
    const resp = await fetch(embedUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ input: slice.map((x) => x.text) }),
    });
    if (!resp.ok) throw new Error(`Embedding HTTP ${resp.status}`);
    const data = await resp.json();
    const sorted = [...data.data].sort((a, b) => a.index - b.index);
    const now = new Date().toISOString();
    for (let j = 0; j < slice.length; j++) {
      const vec = new Float32Array(sorted[j].embedding);
      const buf = Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
      upsert.run(slice[j].id, data.model || modelName, buf, slice[j].textHash, now);
      done += 1;
    }
  }
  const totalEmbedded = db.prepare('SELECT COUNT(*) AS c FROM entity_neural_vectors').get().c;
  db.close();
  console.log(`[backfill] DONE embedded=${done} in ${Date.now() - t0} ms | total_stored=${totalEmbedded}`);
}

main().catch((err) => {
  console.error('[backfill] FAILED:', err);
  process.exit(1);
});
