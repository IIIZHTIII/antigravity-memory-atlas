import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { MemoryDatabase, normalizeEntityType } from './db.js';
import {
  fetchEmbeddings,
  loadGateConfig,
  saveGateConfig,
  suggestRelationsWithGate,
  syncEntityNeuralEmbeddings,
  testGateConnection,
  toPublicGateConfig,
} from './gate.js';
import { seedIfEmpty, syncAntigravityAssets } from './sync.js';

const APP_URI = 'ui://memory-atlas/app.html';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseArgs(argv: string[]): { dataDir: string; htmlPath: string } {
  let dataDir =
    process.env.PLUGIN_DATA ||
    path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'memory-atlas');
  let htmlPath =
    process.env.MEMORY_ATLAS_HTML ||
    path.resolve(__dirname, '..', 'ui', 'app.html');

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--data-dir=')) {
      dataDir = a.slice('--data-dir='.length);
    } else if (a === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (a.startsWith('--html=')) {
      htmlPath = a.slice('--html='.length);
    } else if (a === '--html' && argv[i + 1]) {
      htmlPath = argv[++i];
    }
  }
  return { dataDir, htmlPath };
}

const { dataDir, htmlPath } = parseArgs(process.argv.slice(2));
const db = new MemoryDatabase(dataDir);
seedIfEmpty(db, process.cwd() ? [process.cwd()] : []);

function loadAppHtml(): string {
  const candidates = [
    htmlPath,
    path.resolve(__dirname, '..', 'ui', 'index.html'),
    path.resolve(__dirname, '..', 'dist', 'ui', 'index.html'),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) {
      return fs.readFileSync(p, 'utf-8');
    }
  }
  return `<!doctype html><html><body style="background:#070b14;color:#e2e8f0;font-family:system-ui;padding:24px;">
    <h2>Memory Atlas UI 未找到</h2>
    <p>期望路径: ${htmlPath}</p>
  </body></html>`;
}

const server = new Server(
  {
    name: 'memory-atlas',
    version: '1.0.0',
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

const TOOLS = [
  {
    name: 'open_memory_atlas',
    title: '记忆星图',
    description:
      '打开交互式 Memory Atlas 记忆星图面板（支持 3D 玻璃神经脑图、2D 精密知识图谱、认知热力图仪表盘与双向记忆编辑）。支持无参调用打开完整视图，或指定 view / focusEntity / query 定位焦点。',
    inputSchema: {
      type: 'object',
      properties: {
        view: {
          type: 'string',
          enum: ['3d', '2d', 'analytics'],
          description: '初始视图：3d（3D神经脑图）、2d（D3知识图谱）或 analytics（认知分析仪表盘）',
        },
        focusEntity: {
          type: 'string',
          description: '可选：打开后自动飞镜聚焦并检视的实体名称或 ID',
        },
        query: {
          type: 'string',
          description: '可选：打开时预填的检索过滤词',
        },
      },
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: '记忆星图' },
          { type: 'global', title: '记忆星图' },
        ],
      },
    },
  },
  {
    name: 'memory_remember',
    title: '写入或更新长期记忆',
    description:
      '将高价值项目决策、踩坑避坑、用户偏好、科研思路或概念实体持久化到知识图谱，并可选同时写入观察条目与关联关系。',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', description: '实体唯一名称，简洁明确' },
        entityType: {
          type: 'string',
          enum: ['project', 'decision', 'pitfall', 'preference', 'paper', 'concept', 'tool', 'rule', 'artifact', 'person'],
          description: '记忆类型',
        },
        project: { type: 'string', description: '所属项目名（默认 __global__）' },
        summary: { type: 'string', description: '一句话核心总结' },
        importance: { type: 'number', minimum: 1, maximum: 5, description: '重要度 1~5（4-5 为高优）' },
        status: { type: 'string', enum: ['active', 'pinned', 'archived'] },
        tags: { type: 'array', items: { type: 'string' } },
        observations: {
          type: 'array',
          items: { type: 'string' },
          description: '具体事实、参数、踩坑原因或决策细节列表',
        },
        supersedes: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：本条新记忆取代的旧记忆名称或 ID 列表（自动将旧节点归档并建立 SUPERSEDES 演化边）',
        },
        mergeSimilar: {
          type: 'boolean',
          description: '可选：当存在高相似非同名老节点（>=0.78）时是否自动将新观察合并进老节点，避免碎片重复',
        },
        relations: {
          type: 'array',
          description: '可选：同时建立的有向关系',
          items: {
            type: 'object',
            required: ['to', 'relationType'],
            properties: {
              to: { type: 'string', description: '目标实体名或 ID（若不存在会自动创建占位节点）' },
              relationType: { type: 'string', description: '关系类型，如 USES / SOLVES / PART_OF / CAUSES' },
              weight: { type: 'number', minimum: 0.1, maximum: 1.0 },
              description: { type: 'string' },
            },
          },
        },
      },
    },
  },
  {
    name: 'memory_recall',
    title: '混合检索长期记忆',
    description:
      '使用中英双语 FTS5 BM25 + 本地语义向量 + 1-hop 知识图谱扩散联合检索历史记忆，返回匹配实体、观察与关联拓扑。',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: '检索问题或关键词' },
        limit: { type: 'number', minimum: 1, maximum: 20, description: '返回条数（默认 6）' },
        project: { type: 'string', description: '可选：限定项目范围' },
        includeArchived: { type: 'boolean', description: '是否包含已归档记忆' },
      },
    },
  },
  {
    name: 'memory_relate',
    title: '建立记忆实体关系',
    description: '在两个记忆实体之间建立或更新带权重的有向突触关系边。',
    inputSchema: {
      type: 'object',
      required: ['from', 'to', 'relationType'],
      properties: {
        from: { type: 'string', description: '源实体名称或 ID' },
        to: { type: 'string', description: '目标实体名称或 ID' },
        relationType: { type: 'string', description: '关系类型（如 PART_OF / USES / SOLVES / CAUSES / RELATES_TO）' },
        weight: { type: 'number', minimum: 0.1, maximum: 1.0 },
        description: { type: 'string' },
      },
    },
  },
  {
    name: 'memory_forget',
    title: '删除或归档记忆',
    description: '删除实体、单条观察或关系边，或将实体标记为 archived（安全归档）。',
    inputSchema: {
      type: 'object',
      properties: {
        entity: { type: 'string', description: '实体名称或 ID' },
        archiveOnly: { type: 'boolean', description: '为 true 时仅归档不物理删除' },
        observationId: { type: 'string', description: '删除指定单条观察 ID' },
        relationId: { type: 'string', description: '删除指定关系 ID' },
      },
    },
  },
  {
    name: 'memory_sync_workspace',
    title: '同步本地 Antigravity 资产到记忆图谱',
    description: '增量扫描 ~/.gemini/config/plugins、brain Artifacts 与工作区交接摘要 Markdown，刷新记忆星图。',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePaths: {
          type: 'array',
          items: { type: 'string' },
          description: '额外要扫描的工作区绝对路径列表',
        },
      },
    },
  },
  {
    name: 'memory_export',
    title: '导出记忆图谱',
    description: '将知识图谱导出为标准 MCP memory.json (JSONL) 或 Obsidian 兼容的 Markdown ([[wikilinks]]) 文件夹。',
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['jsonl', 'obsidian_vault'], description: '导出格式' },
        targetDir: { type: 'string', description: 'obsidian_vault 导出目标目录绝对路径' },
      },
    },
  },
  {
    name: 'memory_consolidate',
    title: '检查或合并重复碎片记忆',
    description:
      '扫描知识图谱中的潜在重复/高相似记忆对（action=inspect），或将两个重复节点无损合并（action=merge，保留 keep 并迁入 drop 的全部观察与关系）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['inspect', 'merge'], description: '默认 inspect' },
        threshold: { type: 'number', minimum: 0.4, maximum: 0.95, description: '相似度阈值（默认 0.68）' },
        keep: { type: 'string', description: 'action=merge 时要保留的目标节点名称或 ID' },
        drop: { type: 'string', description: 'action=merge 时要被并入并删除的冗余节点名称或 ID' },
      },
    },
  },

  // ── App-Only Tools (hidden from model, zero context overhead) ──────────────
  {
    name: 'app_get_graph',
    description: 'App-only: get lightweight graph skeleton, or pass entityId to lazy-load full entity observations.',
    inputSchema: {
      type: 'object',
      properties: {
        entityId: { type: 'string' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_hybrid_search',
    description: 'App-only: run hybrid semantic + FTS5 search.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string' },
        limit: { type: 'number' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_upsert_entity',
    description: 'App-only: create or update an entity from UI.',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        entityType: { type: 'string' },
        project: { type: 'string' },
        summary: { type: 'string' },
        importance: { type: 'number' },
        status: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        observations: { type: 'array', items: { type: 'string' } },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_delete_entity',
    description: 'App-only: delete an entity from UI.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string' } },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_add_observation',
    description: 'App-only: append an observation to an entity.',
    inputSchema: {
      type: 'object',
      required: ['entityId', 'content'],
      properties: {
        entityId: { type: 'string' },
        content: { type: 'string' },
        category: { type: 'string' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_delete_observation',
    description: 'App-only: remove an observation.',
    inputSchema: {
      type: 'object',
      required: ['observationId'],
      properties: {
        observationId: { type: 'string' },
        entityId: { type: 'string' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_upsert_relation',
    description: 'App-only: create or update a directed relation.',
    inputSchema: {
      type: 'object',
      required: ['from', 'to', 'relationType'],
      properties: {
        from: { type: 'string' },
        to: { type: 'string' },
        relationType: { type: 'string' },
        weight: { type: 'number' },
        description: { type: 'string' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_delete_relation',
    description: 'App-only: delete a relation.',
    inputSchema: {
      type: 'object',
      required: ['relationId'],
      properties: { relationId: { type: 'string' } },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_sync_antigravity',
    description: 'App-only: trigger local Antigravity asset scan & sync.',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePaths: { type: 'array', items: { type: 'string' } },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_import_memory',
    description: 'App-only: import standard MCP memory.json (JSONL) or JSON backup.',
    inputSchema: {
      type: 'object',
      required: ['content'],
      properties: {
        content: { type: 'string' },
        defaultProject: { type: 'string' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_export_data',
    description: 'App-only: export full graph as JSONL or JSON text.',
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['jsonl', 'json'] },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_get_gate_config',
    description: 'App-only: get masked System-One / Jev / Laya gate configuration.',
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_save_gate_config',
    description: 'App-only: save Rerank / System-One / Jev gate configuration to PLUGIN_DATA.',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', enum: ['off', 'rerank', 'systemone', 'openai_json'] },
        baseUrl: { type: 'string' },
        model: { type: 'string' },
        apiKey: { type: 'string' },
        timeoutMs: { type: 'number' },
        rerankThreshold: { type: 'number' },
        skipRuleNodes: { type: 'boolean' },
        cooldownTurns: { type: 'number' },
        autoLinkOnWrite: { type: 'boolean' },
        disabledProjects: { type: 'array', items: { type: 'string' } },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_test_gate',
    description: 'App-only: run live latency & Chinese relevance gating test.',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', enum: ['off', 'rerank', 'systemone', 'openai_json'] },
        baseUrl: { type: 'string' },
        model: { type: 'string' },
        apiKey: { type: 'string' },
        timeoutMs: { type: 'number' },
        rerankThreshold: { type: 'number' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_get_ui_prefs',
    description: 'App-only: load persisted UI preferences from PLUGIN_DATA.',
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_save_ui_prefs',
    description: 'App-only: persist UI preferences (view, theme, toggle states) in PLUGIN_DATA.',
    inputSchema: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: ['3d', '2d', 'analytics'] },
        appearance: { type: 'string', enum: ['dark', 'light', 'auto'] },
        showLabels3d: { type: 'boolean' },
        plasticityMode: { type: 'boolean' },
        layoutMode3d: { type: 'string', enum: ['cluster', 'timeline'] },
        showEdgeLabels2d: { type: 'boolean' },
        viewLayer: { type: 'string', enum: ['backbone', 'all'] },
        timeWindow: { type: 'string', enum: ['all', '7d', '30d'] },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_consolidate',
    description: 'App-only: inspect near-duplicate memories, weave orphans/edges, supersede old versions, or merge a pair.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['inspect', 'merge', 'weave', 'supersede'] },
        threshold: { type: 'number' },
        keep: { type: 'string' },
        drop: { type: 'string' },
        newer: { type: 'string' },
        older: { type: 'string' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
];

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS,
}));

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Memory Atlas 记忆星图',
      description: 'Interactive 3D Neural Brain & 2D Knowledge Graph Memory Visualizer for Antigravity',
      mimeType: 'text/html;profile=mcp-app',
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
  if (req.params.uri === APP_URI) {
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: loadAppHtml(),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    };
  }
  throw new Error(`Unknown resource URI: ${req.params.uri}`);
});

function jsonOk(text: string, structured?: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text }],
    ...(structured ? { structuredContent: structured } : {}),
  };
}

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const name = req.params.name;
  const args = (req.params.arguments ?? {}) as Record<string, unknown>;

  try {
    switch (name) {
      case 'open_memory_atlas': {
        const view = (args.view as '3d' | '2d' | 'analytics' | undefined) ?? '3d';
        const focusEntity = typeof args.focusEntity === 'string' ? args.focusEntity : undefined;
        const query = typeof args.query === 'string' ? args.query : undefined;
        const payload = db.getGraphPayload({
          initialView: view,
          initialFocus: focusEntity,
          initialQuery: query,
          lightweight: true,
        });
        const s = payload.stats;
        // Keep trajectory result compact (< 1 MiB); full graph is also fetchable via app_get_graph
        const serializedSize = Buffer.byteLength(JSON.stringify(payload), 'utf-8');
        const structured =
          serializedSize < 750_000
            ? (payload as unknown as Record<string, unknown>)
            : {
                deferredFetch: true,
                initialView: view,
                initialFocus: focusEntity,
                initialQuery: query,
                stats: s,
              };
        return jsonOk(
          `Memory Atlas 已就绪：当前共有 ${s.entityCount} 个记忆节点、${s.observationCount} 条观察记录、${s.relationCount} 条突触关系（覆盖 ${s.projects.length} 个项目）。`,
          structured
        );
      }

      case 'memory_remember': {
        const cleanName = String(args.name ?? '').trim();
        const summaryStr = args.summary !== undefined ? String(args.summary) : '';
        const existingExact = db.getEntityByName(cleanName);
        const similarBefore = existingExact
          ? []
          : db.findSimilarEntities(cleanName, summaryStr, {
              entityType: args.entityType ? normalizeEntityType(String(args.entityType)) : undefined,
              project: args.project ? String(args.project) : undefined,
              threshold: 0.65,
              limit: 3,
            });

        let ent;
        let mergedIntoExisting = false;
        if (args.mergeSimilar && similarBefore.length > 0 && similarBefore[0].similarity >= 0.68) {
          const target = similarBefore[0].entity;
          ent = db.upsertEntity({
            id: target.id,
            name: target.name,
            importance: args.importance !== undefined ? Math.max(target.importance, Number(args.importance)) : undefined,
            tags: Array.isArray(args.tags) ? [...target.tags, ...args.tags.map(String)] : undefined,
            observations: Array.isArray(args.observations)
              ? [summaryStr, ...args.observations.map(String)].filter(Boolean)
              : summaryStr
                ? [summaryStr]
                : undefined,
            source: 'agent',
          });
          mergedIntoExisting = true;
        } else {
          ent = db.upsertEntity({
            name: cleanName,
            entityType: args.entityType ? String(args.entityType) : undefined,
            project: args.project ? String(args.project) : undefined,
            summary: args.summary !== undefined ? String(args.summary) : undefined,
            importance: args.importance !== undefined ? Number(args.importance) : undefined,
            status: args.status as 'active' | 'pinned' | 'archived' | undefined,
            source: 'agent',
            tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
            observations: Array.isArray(args.observations) ? args.observations.map(String) : undefined,
          });
        }

        const supersededList: string[] = [];
        if (Array.isArray(args.supersedes)) {
          for (const oldKey of args.supersedes.map(String)) {
            if (!oldKey.trim()) continue;
            try {
              const sup = db.supersedeEntity(ent.id, oldKey.trim());
              supersededList.push(sup.oldEntity.name);
            } catch {
              // ignore missing target
            }
          }
        }

        const relsCreated: string[] = [];
        if (Array.isArray(args.relations) && args.relations.length > 0) {
          for (const r of args.relations as Record<string, unknown>[]) {
            const toName = String(r.to ?? '').trim();
            if (!toName) continue;
            if (!db.resolveEntityId(toName)) {
              db.upsertEntity({
                name: toName,
                entityType: 'concept',
                project: ent.project,
                source: 'agent',
              });
            }
            const rel = db.upsertRelation({
              from: ent.id,
              to: toName,
              relationType: String(r.relationType || 'RELATES_TO'),
              weight: r.weight !== undefined ? Number(r.weight) : 0.75,
              description: r.description ? String(r.description) : '',
            });
            relsCreated.push(`${rel.fromName} —[${rel.relationType}]→ ${rel.toName}`);
          }
        } else {
          // Optional Rerank / System-One auto-linking on write when external gate is enabled
          const gateCfg = loadGateConfig(dataDir);
          if (gateCfg.provider !== 'off' && gateCfg.autoLinkOnWrite) {
            const nearby = db
              .hybridSearch(`${ent.name} ${ent.summary}`, { limit: 6, includeArchived: false })
              .map((h) => h.entity)
              .filter((e) => e.id !== ent.id && e.entityType !== 'rule');
            const suggested = await suggestRelationsWithGate(ent, nearby, gateCfg);
            for (const s of suggested) {
              try {
                const rel = db.upsertRelation({
                  from: ent.id,
                  to: s.toId,
                  relationType: s.relationType,
                  weight: s.weight,
                  description: `门控引擎 (${gateCfg.provider}) 自动建边`,
                });
                relsCreated.push(`${rel.fromName} —[${rel.relationType}]→ ${rel.toName}`);
              } catch {
                // ignore
              }
            }
          }
        }

        // Always anchor non-project entities to their canonical project hub so no orphans drift loose
        if (db.ensureProjectAnchor(ent.id)) {
          relsCreated.push(`${ent.name} —[PART_OF]→ ${ent.project}`);
        }

        // Best-effort neural vector sync for the newly written/updated entity (no-op if local ONNX offline)
        const writeGateCfg = loadGateConfig(dataDir);
        await syncEntityNeuralEmbeddings(db, writeGateCfg, { entityIds: [ent.id], timeoutMs: 1500 }).catch(() => {});

        const similarHint =
          !mergedIntoExisting && similarBefore.length > 0 && supersededList.length === 0
            ? `\n提示：检测到相似既有节点 ${similarBefore.map((s) => `「${s.entity.name}」(${s.similarity})`).join('、')}，如为演进替代可传 supersedes 或调 memory_consolidate 合并。`
            : '';

        return jsonOk(
          `${mergedIntoExisting ? '已自动去重合并至既有节点' : '已写入记忆节点'}「${ent.name}」[${ent.entityType} | 项目:${ent.project} | 重要度:${ent.importance}★]，含 ${ent.observations.length} 条观察${supersededList.length ? `，已归档并取代：${supersededList.join('、')}` : ''}${relsCreated.length ? `，新增关系：${relsCreated.join('；')}` : ''}。${similarHint}`,
          { entity: ent, mergedIntoExisting, superseded: supersededList, relationsCreated: relsCreated, similarCandidates: similarBefore.map((s) => ({ id: s.entity.id, name: s.entity.name, similarity: s.similarity })) }
        );
      }

      case 'memory_recall': {
        const query = String(args.query ?? '');
        const recallCfg = loadGateConfig(dataDir);
        const embedRes = await fetchEmbeddings(recallCfg, [query.slice(0, 260)], Math.min(800, recallCfg.timeoutMs));
        const hits = db.hybridSearch(query, {
          limit: args.limit !== undefined ? Number(args.limit) : 6,
          project: args.project ? String(args.project) : undefined,
          includeArchived: Boolean(args.includeArchived),
          recordAccess: true,
          queryNeuralVec: embedRes?.vectors[0] ?? null,
          neuralModel: embedRes?.model ?? null,
        });

        if (hits.length === 0) {
          return jsonOk(`未检索到与 "${query}" 相关的长期记忆。`, { hits: [] });
        }

        const lines = hits.map((h, i) => {
          const e = h.entity;
          const obsPreview = (h.matchedObservations.length > 0
            ? h.matchedObservations
            : e.observations.slice(0, 3).map((o) => o.content)
          )
            .map((c) => `  - ${c}`)
            .join('\n');
          const relPreview = h.neighbors
            .slice(0, 4)
            .map((n) => (n.direction === 'out' ? `→[${n.relationType}] ${n.entityName}` : `←[${n.relationType}] ${n.entityName}`))
            .join(' | ');
          return [
            `${i + 1}. **${e.name}** [${e.entityType} | ${e.project} | ★${e.importance} | 得分 ${h.score.toFixed(2)}]`,
            e.summary ? `   摘要：${e.summary}` : '',
            obsPreview,
            relPreview ? `   关联：${relPreview}` : '',
          ]
            .filter(Boolean)
            .join('\n');
        });

        return jsonOk(lines.join('\n\n'), { hits });
      }

      case 'memory_relate': {
        const from = String(args.from ?? '');
        const to = String(args.to ?? '');
        if (!db.resolveEntityId(from)) {
          db.upsertEntity({ name: from, entityType: 'concept', source: 'agent' });
        }
        if (!db.resolveEntityId(to)) {
          db.upsertEntity({ name: to, entityType: 'concept', source: 'agent' });
        }
        const rel = db.upsertRelation({
          from,
          to,
          relationType: String(args.relationType ?? 'RELATES_TO'),
          weight: args.weight !== undefined ? Number(args.weight) : 0.75,
          description: args.description ? String(args.description) : '',
        });
        return jsonOk(`已建立突触关系：${rel.fromName} —[${rel.relationType}]→ ${rel.toName} (weight=${rel.weight})`, {
          relation: rel,
        });
      }

      case 'memory_forget': {
        if (args.observationId) {
          const ok = db.deleteObservation(String(args.observationId));
          return jsonOk(ok ? '已删除该观察条目。' : '未找到该观察条目。', { ok });
        }
        if (args.relationId) {
          const ok = db.deleteRelation(String(args.relationId));
          return jsonOk(ok ? '已删除该关系边。' : '未找到该关系边。', { ok });
        }
        if (args.entity) {
          const key = String(args.entity);
          if (args.archiveOnly) {
            const id = db.resolveEntityId(key);
            if (!id) return jsonOk(`未找到实体：${key}`, { ok: false });
            const existing = db.getEntityById(id)!;
            const updated = db.upsertEntity({ id, name: existing.name, status: 'archived', source: 'agent' });
            return jsonOk(`已将「${updated.name}」安全归档。`, { ok: true, entity: updated });
          }
          const ok = db.deleteEntity(key);
          return jsonOk(ok ? `已删除记忆实体「${key}」。` : `未找到记忆实体「${key}」。`, { ok });
        }
        return jsonOk('请提供 entity、observationId 或 relationId。', { ok: false });
      }

      case 'memory_sync_workspace': {
        const paths = Array.isArray(args.workspacePaths) ? args.workspacePaths.map(String) : [];
        const rep = syncAntigravityAssets(db, paths);
        const syncCfg = loadGateConfig(dataDir);
        const embRep = await syncEntityNeuralEmbeddings(db, syncCfg, { maxBatch: 128, timeoutMs: 4000 }).catch(
          () => ({ embedded: 0, model: null })
        );
        const embNote = embRep.embedded > 0 ? `，补齐语义向量 ${embRep.embedded} 条` : '';
        return jsonOk(
          `同步完成：插件 ${rep.pluginsSynced} 个，全局规则 ${rep.rulesSynced} 条，文档/摘要 ${rep.artifactsSynced} 份，更新关联 ${rep.relationsCreated} 条${embNote}。`,
          { report: rep, neuralEmbedded: embRep.embedded, neuralModel: embRep.model }
        );
      }

      case 'memory_export': {
        const format = String(args.format ?? 'jsonl');
        if (format === 'obsidian_vault') {
          const target = args.targetDir
            ? String(args.targetDir)
            : path.join(dataDir, 'obsidian-vault');
          const res = db.exportMarkdownVault(target);
          return jsonOk(`已导出 ${res.filesWritten} 篇 Obsidian 兼容 Markdown 笔记到：${res.vaultDir}`, res);
        }
        const jsonl = db.exportJsonl();
        const outPath = path.join(dataDir, 'memory_export.jsonl');
        fs.writeFileSync(outPath, jsonl, 'utf-8');
        return jsonOk(`已导出标准 MCP JSONL 到 ${outPath}（共 ${jsonl.split('\n').filter(Boolean).length} 行）。`, {
          path: outPath,
          lineCount: jsonl.split('\n').filter(Boolean).length,
        });
      }

      case 'memory_consolidate': {
        const action = String(args.action ?? 'inspect');
        if (action === 'weave') {
          const weave = db.weaveGraph({
            semanticThreshold: args.threshold !== undefined ? Number(args.threshold) : 0.42,
          });
          return jsonOk(
            `图谱自动织网完成：收容孤岛节点 ${weave.anchoredOrphans} 个、织入语义边 ${weave.peerEdgesCreated} 条（剩余孤岛 ${weave.remainingOrphans} 个）。`,
            { ok: true, weave }
          );
        }
        if (action === 'merge') {
          const keep = String(args.keep ?? '').trim();
          const drop = String(args.drop ?? '').trim();
          if (!keep || !drop) return jsonOk('合并操作需要同时提供 keep 和 drop 参数。', { ok: false });
          const res = db.mergeEntities(keep, drop);
          return jsonOk(
            `已将冗余节点无损并入「${res.kept.name}」（迁入 ${res.observationsMoved} 条观察、${res.relationsMoved} 条关系）。`,
            { ok: true, ...res }
          );
        }
        const threshold = args.threshold !== undefined ? Number(args.threshold) : 0.62;
        const pairs = db.findConsolidationCandidates(threshold);
        if (pairs.length === 0) {
          return jsonOk(`全库扫描完成（阈值 ${threshold}）：暂无发现明显重复碎片节点，图谱很干净。`, { pairs: [] });
        }
        const text = pairs
          .map((p, i) => `${i + 1}. 「${p.entityA.name}」 ↔ 「${p.entityB.name}」 [${p.entityA.entityType} | 相似度 ${p.similarity}]`)
          .join('\n');
        return jsonOk(`发现 ${pairs.length} 组高相似潜在重复记忆对：\n${text}`, { pairs });
      }

      // ── App-Only Handlers ──────────────────────────────────────────────────
      case 'app_get_graph': {
        // Optional single-entity lazy hydration for InspectorDrawer (avoids >1MB full-graph observation transfers)
        if (typeof args.entityId === 'string' && args.entityId.trim()) {
          const entity = db.getEntityById(args.entityId.trim());
          return jsonOk('ok', { entity });
        }
        const payload = db.getGraphPayload({ lightweight: true });
        return jsonOk('ok', payload as unknown as Record<string, unknown>);
      }

      case 'app_hybrid_search': {
        const q = String(args.query ?? '');
        const appCfg = loadGateConfig(dataDir);
        const embRes = await fetchEmbeddings(appCfg, [q.slice(0, 260)], Math.min(800, appCfg.timeoutMs));
        const hits = db.hybridSearch(q, {
          limit: args.limit !== undefined ? Number(args.limit) : 15,
          includeArchived: true,
          recordAccess: false,
          queryNeuralVec: embRes?.vectors[0] ?? null,
          neuralModel: embRes?.model ?? null,
        });
        return jsonOk('ok', { hits });
      }

      case 'app_upsert_entity': {
        const entity = db.upsertEntity({
          id: args.id ? String(args.id) : undefined,
          name: String(args.name ?? ''),
          entityType: args.entityType ? normalizeEntityType(String(args.entityType)) : undefined,
          project: args.project !== undefined ? String(args.project) : undefined,
          summary: args.summary !== undefined ? String(args.summary) : undefined,
          importance: args.importance !== undefined ? Number(args.importance) : undefined,
          status: args.status as 'active' | 'pinned' | 'archived' | undefined,
          source: 'manual',
          tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
          observations: Array.isArray(args.observations) ? args.observations.map(String) : undefined,
        });
        db.ensureProjectAnchor(entity.id);
        return jsonOk('ok', { entity, graph: db.getGraphPayload({ lightweight: true }) });
      }

      case 'app_delete_entity': {
        const ok = db.deleteEntity(String(args.id ?? ''));
        return jsonOk('ok', { ok, graph: db.getGraphPayload({ lightweight: true }) });
      }

      case 'app_add_observation': {
        const entityId = String(args.entityId ?? '');
        const observation = db.addObservation(
          entityId,
          String(args.content ?? ''),
          args.category ? String(args.category) : 'general'
        );
        const entity = db.getEntityById(entityId);
        return jsonOk('ok', { observation, entity, graph: db.getGraphPayload({ lightweight: true }) });
      }

      case 'app_delete_observation': {
        const obsId = String(args.observationId ?? '');
        const ok = db.deleteObservation(obsId);
        const entity = typeof args.entityId === 'string' && args.entityId ? db.getEntityById(args.entityId) : null;
        return jsonOk('ok', { ok, entity, graph: db.getGraphPayload({ lightweight: true }) });
      }

      case 'app_upsert_relation': {
        const relation = db.upsertRelation({
          from: String(args.from ?? ''),
          to: String(args.to ?? ''),
          relationType: String(args.relationType ?? 'RELATES_TO'),
          weight: args.weight !== undefined ? Number(args.weight) : 0.7,
          description: args.description ? String(args.description) : '',
        });
        return jsonOk('ok', { relation, graph: db.getGraphPayload({ lightweight: true }) });
      }

      case 'app_delete_relation': {
        const ok = db.deleteRelation(String(args.relationId ?? ''));
        return jsonOk('ok', { ok, graph: db.getGraphPayload({ lightweight: true }) });
      }

      case 'app_sync_antigravity': {
        const paths = Array.isArray(args.workspacePaths) ? args.workspacePaths.map(String) : [];
        const report = syncAntigravityAssets(db, paths);
        return jsonOk('ok', { report, graph: db.getGraphPayload({ lightweight: true }) });
      }

      case 'app_import_memory': {
        const result = db.importMemoryText(
          String(args.content ?? ''),
          args.defaultProject ? String(args.defaultProject) : '__global__'
        );
        return jsonOk('ok', { result, graph: db.getGraphPayload({ lightweight: true }) });
      }

      case 'app_export_data': {
        const format = String(args.format ?? 'jsonl');
        const content =
          format === 'json'
            ? JSON.stringify(db.getGraphPayload(), null, 2)
            : db.exportJsonl();
        return jsonOk('ok', { format, content });
      }

      case 'app_get_gate_config': {
        const cfg = loadGateConfig(dataDir);
        return jsonOk('ok', { config: toPublicGateConfig(cfg) });
      }

      case 'app_save_gate_config': {
        const saved = saveGateConfig(dataDir, {
          provider: args.provider as 'off' | 'rerank' | 'systemone' | 'openai_json' | undefined,
          baseUrl: args.baseUrl !== undefined ? String(args.baseUrl) : undefined,
          model: args.model !== undefined ? String(args.model) : undefined,
          apiKey: args.apiKey !== undefined ? String(args.apiKey) : undefined,
          timeoutMs: args.timeoutMs !== undefined ? Number(args.timeoutMs) : undefined,
          rerankThreshold: args.rerankThreshold !== undefined ? Number(args.rerankThreshold) : undefined,
          skipRuleNodes: args.skipRuleNodes !== undefined ? Boolean(args.skipRuleNodes) : undefined,
          cooldownTurns: args.cooldownTurns !== undefined ? Number(args.cooldownTurns) : undefined,
          autoLinkOnWrite: args.autoLinkOnWrite !== undefined ? Boolean(args.autoLinkOnWrite) : undefined,
          disabledProjects: Array.isArray(args.disabledProjects)
            ? args.disabledProjects.map(String)
            : undefined,
        });
        return jsonOk('ok', { config: toPublicGateConfig(saved) });
      }

      case 'app_test_gate': {
        const current = loadGateConfig(dataDir);
        const testCfg = {
          ...current,
          provider: (args.provider as 'off' | 'rerank' | 'systemone' | 'openai_json' | undefined) ?? current.provider,
          baseUrl: args.baseUrl !== undefined ? String(args.baseUrl) : current.baseUrl,
          model: args.model !== undefined ? String(args.model) : current.model,
          apiKey:
            args.apiKey === undefined || args.apiKey === '__KEEP__'
              ? current.apiKey
              : String(args.apiKey).trim(),
          timeoutMs: args.timeoutMs !== undefined ? Number(args.timeoutMs) : current.timeoutMs,
          rerankThreshold:
            args.rerankThreshold !== undefined ? Number(args.rerankThreshold) : current.rerankThreshold,
        };
        const result = await testGateConnection(testCfg);
        return jsonOk('ok', { result });
      }

      case 'app_get_ui_prefs': {
        return jsonOk('ok', { prefs: loadUiPrefs(dataDir) });
      }

      case 'app_save_ui_prefs': {
        const saved = saveUiPrefs(dataDir, {
          view: args.view as '3d' | '2d' | 'analytics' | undefined,
          appearance: args.appearance as 'dark' | 'light' | 'auto' | undefined,
          showLabels3d: args.showLabels3d !== undefined ? Boolean(args.showLabels3d) : undefined,
          plasticityMode: args.plasticityMode !== undefined ? Boolean(args.plasticityMode) : undefined,
          layoutMode3d: args.layoutMode3d as 'cluster' | 'timeline' | undefined,
          showEdgeLabels2d: args.showEdgeLabels2d !== undefined ? Boolean(args.showEdgeLabels2d) : undefined,
          viewLayer: args.viewLayer as 'backbone' | 'all' | undefined,
          timeWindow: args.timeWindow as 'all' | '7d' | '30d' | undefined,
        });
        return jsonOk('ok', { prefs: saved });
      }

      case 'app_consolidate': {
        const action = String(args.action ?? 'inspect');
        if (action === 'weave') {
          const weave = db.weaveGraph({
            semanticThreshold: args.threshold !== undefined ? Number(args.threshold) : 0.42,
          });
          const pairs = db.findConsolidationCandidates(0.62);
          return jsonOk('ok', { ok: true, weave, pairs, graph: db.getGraphPayload({ lightweight: true }) });
        }
        if (action === 'supersede') {
          const newer = String(args.newer ?? '').trim();
          const older = String(args.older ?? '').trim();
          if (!newer || !older) return jsonOk('missing newer/older', { ok: false });
          const sup = db.supersedeEntity(newer, older, '查重整理：保留较新版并归档旧版');
          const pairs = db.findConsolidationCandidates(
            args.threshold !== undefined ? Number(args.threshold) : 0.62
          );
          return jsonOk('ok', { ok: true, superseded: sup, pairs, graph: db.getGraphPayload({ lightweight: true }) });
        }
        if (action === 'merge') {
          const keep = String(args.keep ?? '').trim();
          const drop = String(args.drop ?? '').trim();
          if (!keep || !drop) return jsonOk('missing keep/drop', { ok: false });
          const res = db.mergeEntities(keep, drop);
          const pairs = db.findConsolidationCandidates(
            args.threshold !== undefined ? Number(args.threshold) : 0.62
          );
          return jsonOk('ok', { ok: true, merged: res, pairs, graph: db.getGraphPayload({ lightweight: true }) });
        }
        const threshold = args.threshold !== undefined ? Number(args.threshold) : 0.62;
        const pairs = db.findConsolidationCandidates(threshold);
        return jsonOk('ok', { pairs });
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      isError: true,
      content: [{ type: 'text' as const, text: `Error: ${msg}` }],
    };
  }
});

interface StoredUiPrefs {
  view?: '3d' | '2d' | 'analytics';
  appearance?: 'dark' | 'light' | 'auto';
  showLabels3d?: boolean;
  plasticityMode?: boolean;
  layoutMode3d?: 'cluster' | 'timeline';
  showEdgeLabels2d?: boolean;
  viewLayer?: 'backbone' | 'all';
  timeWindow?: 'all' | '7d' | '30d';
}

function loadUiPrefs(dir: string): StoredUiPrefs {
  try {
    const p = path.join(dir, 'ui_prefs.json');
    if (!fs.existsSync(p)) return {};
    const parsed = JSON.parse(fs.readFileSync(p, 'utf-8'));
    return parsed && typeof parsed === 'object' ? (parsed as StoredUiPrefs) : {};
  } catch {
    return {};
  }
}

function saveUiPrefs(dir: string, patch: StoredUiPrefs): StoredUiPrefs {
  const cur = loadUiPrefs(dir);
  const next: StoredUiPrefs = { ...cur };
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) (next as Record<string, unknown>)[k] = v;
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ui_prefs.json'), JSON.stringify(next, null, 2), 'utf-8');
  } catch {
    // Non-fatal
  }
  return next;
}

async function ensureLocalRerankerRunning(): Promise<void> {
  try {
    const cfg = loadGateConfig(dataDir);
    if (cfg.provider !== 'rerank' || !cfg.baseUrl.includes('127.0.0.1:8788')) return;
    const ok = await fetch('http://127.0.0.1:8788/health', { signal: AbortSignal.timeout(300) })
      .then((r) => r.ok)
      .catch(() => false);
    if (ok) return;
    const launcher = process.env.MEMORY_ATLAS_RERANKER_LAUNCHER || '';
    if (process.platform === 'win32' && fs.existsSync(launcher)) {
      const child = spawn('wscript.exe', [launcher], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    }
  } catch {
    // Non-fatal: Hook falls back gracefully to local hybrid search
  }
}

async function main() {
  void ensureLocalRerankerRunning();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('memory-atlas server fatal error:', err);
  process.exit(1);
});
