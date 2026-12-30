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
  observationCount?: number;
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
  viaGraph?: boolean;
  viaGraphFrom?: string;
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
  project: { label: '项目枢纽', color: '#b86b14', short: 'PROJECT' },
  decision: { label: '核心决策', color: '#2b6cb0', short: 'DECISION' },
  pitfall: { label: '踩坑避坑', color: '#c05652', short: 'PITFALL' },
  preference: { label: '个人偏好', color: '#238564', short: 'PREF' },
  paper: { label: '科研论文', color: '#6b57bd', short: 'PAPER' },
  concept: { label: '方法概念', color: '#4c65b8', short: 'CONCEPT' },
  tool: { label: '工具插件', color: '#5c6b7e', short: 'TOOL' },
  rule: { label: '全局规则', color: '#a34e7c', short: 'RULE' },
  artifact: { label: '交接摘要', color: '#1e7b8c', short: 'ARTIFACT' },
  person: { label: '人物角色', color: '#9c7628', short: 'PERSON' },
};

export function canonicalRootProject(project?: string | null): string {
  const p = (project || '__global__').trim();
  if (!p) return '__global__';
  return p.includes('/') ? p.split('/')[0].trim() : p;
}

export interface UiPrefs {
  view?: '3d' | '2d' | 'analytics';
  appearance?: 'dark' | 'light' | 'auto';
  showLabels3d?: boolean;
  plasticityMode?: boolean;
  layoutMode3d?: 'cluster' | 'timeline';
  showEdgeLabels2d?: boolean;
  viewLayer?: 'backbone' | 'all';
  timeWindow?: 'all' | '7d' | '30d';
}

/**
 * Measure approximate visual width in Latin-character units (CJK ≈ 1.75).
 */
function truncateVisual(s: string, maxUnits: number): string {
  let units = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    const w = code > 0x2e80 ? 1.72 : 1.0;
    if (units + w > maxUnits) {
      return `${s.slice(0, Math.max(3, i - 1)).trimEnd()}…`;
    }
    units += w;
  }
  return s;
}

/**
 * Strip redundant project prefixes and boilerplate suffixes so long titles
 * remain clean and distinguishable on canvas without awkward fragments.
 */
export function formatShortNodeLabel(rawName: string, project = '', maxUnits = 18): string {
  let s = (rawName || '').trim();
  if (!s) return '';

  // Remove trailing boilerplate
  s = s
    .replace(/[_\s—-]+(?:精简)?交接摘要(?:\.md)?$/i, '')
    .replace(/\.md$/i, '')
    .trim();

  // Remove redundant leading project / plugin prefix if clean meaningful text remains
  const prefixes: string[] = [];
  if (project && project !== '__global__') {
    prefixes.push(project);
    if (project.includes('/')) prefixes.push(project.split('/')[0]);
  }
  prefixes.push('插件:', '插件：', 'Antigravity_');

  for (const p of prefixes) {
    const cleanP = p.trim();
    if (!cleanP) continue;
    if (s.toLowerCase().startsWith(cleanP.toLowerCase()) && s.length > cleanP.length + 3) {
      const rest = s.slice(cleanP.length).replace(/^[\s_\-:：—/]+/, '').trim();
      // Never leave an orphan parenthetical fragment like "(v2)..."
      if (rest.length >= 3 && !/^[（(【\[]/.test(rest)) {
        s = rest;
        break;
      }
    }
  }

  return truncateVisual(s, maxUnits);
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

