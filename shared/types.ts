export type EntityType =
  | 'project'
  | 'decision'
  | 'pitfall'
  | 'preference'
  | 'paper'
  | 'concept'
  | 'tool'
  | 'rule'
  | 'artifact'
  | 'person';

export type EntityStatus = 'active' | 'pinned' | 'archived';
export type MemorySource = 'manual' | 'agent' | 'sync' | 'import';

export interface MemoryObservation {
  id: string;
  entityId: string;
  content: string;
  category: string;
  createdAt: string;
}

export interface MemoryEntity {
  id: string;
  name: string;
  entityType: EntityType;
  project: string;
  summary: string;
  importance: number; // 1..5
  status: EntityStatus;
  source: MemorySource;
  sourcePath?: string | null;
  tags: string[];
  accessCount: number;
  createdAt: string;
  updatedAt: string;
  lastAccessedAt?: string | null;
  observations: MemoryObservation[];
}

export interface MemoryRelation {
  id: string;
  fromId: string;
  toId: string;
  fromName: string;
  toName: string;
  relationType: string;
  weight: number; // 0.1..1.0
  description: string;
  createdAt: string;
}

export interface ActivityItem {
  id: string;
  action: string;
  entityId?: string | null;
  entityName?: string | null;
  detail: string;
  createdAt: string;
}

export interface GraphStats {
  entityCount: number;
  observationCount: number;
  relationCount: number;
  pinnedCount: number;
  totalRecalls: number;
  projects: { name: string; count: number }[];
  typeCounts: Record<string, number>;
  heatmap: number[][]; // 7 days x 24 hours
  dailyTrend: { date: string; count: number }[];
  recentActivities: ActivityItem[];
}

export interface GraphPayload {
  entities: MemoryEntity[];
  relations: MemoryRelation[];
  stats: GraphStats;
  initialFocus?: string;
  initialView?: '3d' | '2d' | 'analytics';
  initialQuery?: string;
}

export interface SearchHit {
  entity: MemoryEntity;
  score: number;
  ftsScore: number;
  semanticScore: number;
  matchedObservations: string[];
  neighbors: {
    entityId: string;
    entityName: string;
    entityType: EntityType;
    relationType: string;
    direction: 'out' | 'in';
    weight: number;
  }[];
}

export const ENTITY_TYPE_META: Record<
  EntityType,
  { label: string; color: string; short: string }
> = {
  project: { label: '项目枢纽', color: '#d97706', short: 'PROJECT' },
  decision: { label: '核心决策', color: '#0284c7', short: 'DECISION' },
  pitfall: { label: '踩坑避坑', color: '#dc2626', short: 'PITFALL' },
  preference: { label: '个人偏好', color: '#059669', short: 'PREF' },
  paper: { label: '科研论文', color: '#7c3aed', short: 'PAPER' },
  concept: { label: '方法概念', color: '#4f46e5', short: 'CONCEPT' },
  tool: { label: '工具插件', color: '#475569', short: 'TOOL' },
  rule: { label: '全局规则', color: '#db2777', short: 'RULE' },
  artifact: { label: '交接摘要', color: '#0d9488', short: 'ARTIFACT' },
  person: { label: '人物角色', color: '#ca8a04', short: 'PERSON' },
};

export interface UiPrefs {
  view?: '3d' | '2d' | 'analytics';
  appearance?: 'dark' | 'light' | 'auto';
  showLabels3d?: boolean;
  plasticityMode?: boolean;
  layoutMode3d?: 'cluster' | 'timeline';
  showEdgeLabels2d?: boolean;
}

export const RELATION_TYPES = [
  'PART_OF',
  'USES',
  'SOLVES',
  'CAUSES',
  'DEPENDS_ON',
  'DOCUMENTS',
  'GOVERNS',
  'PREFERS',
  'EXTENDS',
  'SUPERSEDES',
  'RELATES_TO',
] as const;

export type GateProvider = 'off' | 'rerank' | 'systemone' | 'openai_json';

export interface GateConfig {
  provider: GateProvider;
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
  rerankThreshold: number;
  skipRuleNodes: boolean;
  cooldownTurns: number;
  autoLinkOnWrite: boolean;
  disabledProjects: string[];
}

export interface GatePublicConfig {
  provider: GateProvider;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  timeoutMs: number;
  rerankThreshold: number;
  skipRuleNodes: boolean;
  cooldownTurns: number;
  autoLinkOnWrite: boolean;
  disabledProjects: string[];
}

export interface GateTestResult {
  ok: boolean;
  provider: GateProvider;
  elapsedMs: number;
  needMemory?: boolean;
  keptIndices?: number[];
  scores?: number[];
  summary: string;
  error?: string;
}

