import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Brain,
  Download,
  Filter,
  Moon,
  MoreHorizontal,
  Network,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Sun,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import {
  ENTITY_TYPE_META,
  canonicalRootProject,
  type EntityStatus,
  type EntityType,
  type GatePublicConfig,
  type GateTestResult,
  type GraphPayload,
  type MemoryEntity,
  type SearchHit,
  type UiPrefs,
} from '../shared/types';
import { mcpBridge, type HostCaps } from './mcpBridge';
import { Brain3DView } from './components/Brain3DView';
import { Graph2DView } from './components/Graph2DView';
import { AnalyticsView } from './components/AnalyticsView';
import { InspectorDrawer } from './components/InspectorDrawer';
import { GateConfigModal } from './components/GateConfigModal';
import { CleanSelect } from './components/CleanSelect';
import { PALETTE_DARK, PALETTE_LIGHT } from './theme';

type ViewMode = '3d' | '2d' | 'analytics';

const EMPTY_GRAPH: GraphPayload = {
  entities: [],
  relations: [],
  stats: {
    entityCount: 0,
    observationCount: 0,
    relationCount: 0,
    pinnedCount: 0,
    totalRecalls: 0,
    projects: [],
    typeCounts: {},
    heatmap: Array.from({ length: 7 }, () => new Array(24).fill(0)),
    dailyTrend: [],
    recentActivities: [],
  },
};

const FOCUS_PER_PROJECT_CAP = 8;
const FOCUS_SINGLE_PROJECT_CAP = 44;

export const AppRoot: React.FC = () => {
  const [graph, setGraph] = useState<GraphPayload>(EMPTY_GRAPH);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [view, setView] = useState<ViewMode>('3d');
  const [appearance, setAppearance] = useState<'dark' | 'light'>('dark');
  const [caps, setCaps] = useState<HostCaps>({
    connected: false,
    serverTools: false,
    message: false,
    updateModelContext: false,
    theme: 'dark',
  });

  // Filters & search
  const [searchText, setSearchText] = useState('');
  const [searchHitIds, setSearchHitIds] = useState<Set<string>>(new Set());
  const [searchResults, setSearchResults] = useState<{ entity: MemoryEntity; snippet?: string }[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeHitIdx, setActiveHitIdx] = useState(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);

  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('active_pinned');
  const [viewLayer, setViewLayer] = useState<'backbone' | 'all'>('backbone');
  const [timeWindow, setTimeWindow] = useState<'all' | '7d' | '30d'>('all');
  const [onlyOrphans, setOnlyOrphans] = useState<boolean>(false);

  // Popovers & persisted preferences
  const [showFilterPop, setShowFilterPop] = useState(false);
  const filterPopRef = useRef<HTMLDivElement | null>(null);
  const [uiPrefs, setUiPrefs] = useState<UiPrefs>({});
  const manualThemeRef = useRef(false);

  // Selection history stack
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);

  // Modals, overflow menu & toast
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showGateModal, setShowGateModal] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const [consolidatePairs, setConsolidatePairs] = useState<
    { entityA: MemoryEntity; entityB: MemoryEntity; similarity: number }[] | null
  >(null);
  const [consolidating, setConsolidating] = useState(false);
  const [gateConfig, setGateConfig] = useState<GatePublicConfig>({
    provider: 'off',
    baseUrl: 'http://127.0.0.1:8788/v1/rerank',
    model: 'bge-reranker-base-int8',
    hasApiKey: false,
    apiKeyMasked: '',
    timeoutMs: 1500,
    rerankThreshold: 0.55,
    skipRuleNodes: true,
    cooldownTurns: 4,
    autoLinkOnWrite: true,
    disabledProjects: [],
  });
  const [exportContent, setExportContent] = useState('');
  const [exportFormat, setExportFormat] = useState<'jsonl' | 'json'>('jsonl');
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const selectedId = historyIdx >= 0 ? history[historyIdx] ?? null : null;

  const selectEntityById = useCallback((id: string | null) => {
    if (!id) {
      setHistoryIdx(-1);
      return;
    }
    setHistory((prev) => {
      const next = prev.slice(0, historyIdx + 1);
      if (next[next.length - 1] !== id) next.push(id);
      setHistoryIdx(next.length - 1);
      return next;
    });
  }, [historyIdx]);

  const applyIncomingGraph = useCallback((payload: GraphPayload) => {
    setGraph(payload);
    setLoading(false);
    if (payload.initialView) setView(payload.initialView);
    if (payload.initialQuery) setSearchText(payload.initialQuery);
    if (payload.initialFocus) {
      const target = payload.entities.find(
        (e) =>
          e.id === payload.initialFocus ||
          e.name.toLowerCase() === payload.initialFocus!.toLowerCase() ||
          e.name.toLowerCase().includes(payload.initialFocus!.toLowerCase())
      );
      if (target) {
        setHistory([target.id]);
        setHistoryIdx(0);
      }
    }
  }, []);

  const persistPrefs = useCallback((patch: UiPrefs) => {
    setUiPrefs((prev) => ({ ...prev, ...patch }));
    void mcpBridge.callTool('app_save_ui_prefs', patch as Record<string, unknown>).catch(() => null);
  }, []);

  // Connect to Antigravity MCP App host
  useEffect(() => {
    let mounted = true;
    void mcpBridge
      .connect({
        onGraphData: (payload) => {
          if (mounted) applyIncomingGraph(payload);
        },
        onThemeChange: (t) => {
          if (mounted && !manualThemeRef.current) setAppearance(t);
        },
        onCapabilities: (c) => {
          if (mounted) setCaps(c);
        },
      })
      .then(async (connectedCaps) => {
        if (!mounted) return;
        if (connectedCaps.connected) {
          const [fresh, gateRes, prefsRes] = await Promise.all([
            mcpBridge.fetchGraph(),
            mcpBridge.callTool<{ config: GatePublicConfig }>('app_get_gate_config', {}).catch(() => null),
            mcpBridge.callTool<{ prefs: UiPrefs }>('app_get_ui_prefs', {}).catch(() => null),
          ]);
          if (mounted && prefsRes?.prefs) {
            const p = prefsRes.prefs;
            setUiPrefs(p);
            if (p.appearance === 'dark' || p.appearance === 'light') {
              manualThemeRef.current = true;
              setAppearance(p.appearance);
            }
            if (!fresh?.initialView && p.view) {
              setView(p.view);
            }
            if (p.viewLayer === 'backbone' || p.viewLayer === 'all') {
              setViewLayer(p.viewLayer);
            }
            if (p.timeWindow === 'all' || p.timeWindow === '7d' || p.timeWindow === '30d') {
              setTimeWindow(p.timeWindow);
            }
          }
          if (mounted && fresh) applyIncomingGraph(fresh);
          if (mounted && gateRes?.config) setGateConfig(gateRes.config);
        } else {
          setLoading(false);
        }
      });
    return () => {
      mounted = false;
    };
  }, [applyIncomingGraph]);

  useEffect(() => {
    document.documentElement.setAttribute('data-appearance', appearance);
  }, [appearance]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditable =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        setSearchOpen(true);
        return;
      }
      if (e.key === '/' && !inEditable && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        searchInputRef.current?.focus();
        setSearchOpen(true);
        return;
      }
      if (e.key === 'Escape') {
        if (searchOpen) {
          setSearchOpen(false);
          searchInputRef.current?.blur();
        } else if (showFilterPop) {
          setShowFilterPop(false);
        } else if (showMoreMenu) {
          setShowMoreMenu(false);
        } else if (consolidatePairs !== null) {
          setConsolidatePairs(null);
        } else if (showGateModal) {
          setShowGateModal(false);
        } else if (showCreateModal) {
          setShowCreateModal(false);
        } else if (showImportModal) {
          setShowImportModal(false);
        } else if (showExportModal) {
          setShowExportModal(false);
        } else if (searchText) {
          setSearchText('');
        } else if (selectedId) {
          selectEntityById(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    searchOpen,
    showFilterPop,
    showMoreMenu,
    consolidatePairs,
    showGateModal,
    showCreateModal,
    showImportModal,
    showExportModal,
    searchText,
    selectedId,
    selectEntityById,
  ]);

  // Outside-click dismiss
  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (searchOpen && searchWrapRef.current && !searchWrapRef.current.contains(t)) {
        setSearchOpen(false);
      }
      if (showMoreMenu && moreMenuRef.current && !moreMenuRef.current.contains(t)) {
        setShowMoreMenu(false);
      }
      if (showFilterPop && filterPopRef.current && !filterPopRef.current.contains(t)) {
        setShowFilterPop(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [searchOpen, showMoreMenu, showFilterPop]);

  // Debounced hybrid search
  useEffect(() => {
    const q = searchText.trim();
    if (!q) {
      setSearchHitIds(new Set());
      setSearchResults([]);
      setActiveHitIdx(0);
      return;
    }
    const timer = window.setTimeout(async () => {
      if (caps.connected) {
        try {
          const hits: SearchHit[] = await mcpBridge.hybridSearch(q);
          setSearchHitIds(new Set(hits.map((h) => h.entity.id)));
          setSearchResults(
            hits.slice(0, 8).map((h) => ({
              entity: h.entity,
              snippet: h.matchedObservations?.[0] || h.entity.summary,
            }))
          );
          setActiveHitIdx(0);
          return;
        } catch {
          // fallback to local filter
        }
      }
      const lower = q.toLowerCase();
      const matched = graph.entities.filter(
        (e) =>
          e.name.toLowerCase().includes(lower) ||
          e.summary.toLowerCase().includes(lower) ||
          e.tags.some((t) => t.toLowerCase().includes(lower)) ||
          e.observations.some((o) => o.content.toLowerCase().includes(lower))
      );
      setSearchHitIds(new Set(matched.map((e) => e.id)));
      setSearchResults(
        matched.slice(0, 8).map((e) => ({
          entity: e,
          snippet: e.observations.find((o) => o.content.toLowerCase().includes(lower))?.content || e.summary,
        }))
      );
      setActiveHitIdx(0);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [searchText, caps.connected, graph.entities]);

  // Full active degree map
  const activeDegreeMap = useMemo(() => {
    const activeIds = new Set(graph.entities.filter((e) => e.status !== 'archived').map((e) => e.id));
    const deg = new Map<string, number>();
    for (const r of graph.relations) {
      if (!activeIds.has(r.fromId) || !activeIds.has(r.toId)) continue;
      deg.set(r.fromId, (deg.get(r.fromId) ?? 0) + 1);
      deg.set(r.toId, (deg.get(r.toId) ?? 0) + 1);
    }
    return deg;
  }, [graph.entities, graph.relations]);

  // 1-hop neighbors of the currently selected node so Focus mode never hides selected context
  const selectedNeighborIds = useMemo(() => {
    const set = new Set<string>();
    if (!selectedId) return set;
    set.add(selectedId);
    for (const r of graph.relations) {
      if (r.fromId === selectedId) set.add(r.toId);
      else if (r.toId === selectedId) set.add(r.fromId);
    }
    return set;
  }, [graph.relations, selectedId]);

  const orphanCount = useMemo(
    () =>
      graph.entities.filter(
        (e) => e.status !== 'archived' && e.entityType !== 'project' && (activeDegreeMap.get(e.id) ?? 0) === 0
      ).length,
    [graph.entities, activeDegreeMap]
  );

  // Active total counts per canonical root project (for hub badges & sorted project selector)
  const projectTotals = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const e of graph.entities) {
      if (e.status === 'archived') continue;
      const rk = canonicalRootProject(e.project);
      counts[rk] = (counts[rk] ?? 0) + 1;
    }
    return counts;
  }, [graph.entities]);

  // Canonical root project list sorted by active volume descending
  const projectList = useMemo(() => {
    const allRoots = new Set(graph.entities.map((e) => canonicalRootProject(e.project)));
    return Array.from(allRoots).sort((a, b) => {
      const diff = (projectTotals[b] ?? 0) - (projectTotals[a] ?? 0);
      return diff !== 0 ? diff : a.localeCompare(b);
    });
  }, [graph.entities, projectTotals]);

  // Base scope before Focus cap & Type chip (matches status, project, time window, orphan toggle)
  const baseScopedEntities = useMemo(() => {
    const nowMs = Date.now();
    const windowMs =
      timeWindow === '7d' ? 7 * 86400_000 : timeWindow === '30d' ? 30 * 86400_000 : 0;
    return graph.entities.filter((e) => {
      if (statusFilter === 'active_pinned' && e.status === 'archived') return false;
      if (statusFilter === 'pinned' && e.status !== 'pinned') return false;
      if (statusFilter === 'archived' && e.status !== 'archived') return false;
      if (projectFilter !== 'all') {
        const rk = canonicalRootProject(e.project);
        if (e.project !== projectFilter && rk !== projectFilter) return false;
      }
      if (windowMs > 0 && e.entityType !== 'project' && e.id !== selectedId && !searchHitIds.has(e.id)) {
        const ts = new Date(e.updatedAt).getTime();
        if (Number.isFinite(ts) && nowMs - ts > windowMs) return false;
      }
      if (onlyOrphans) {
        return e.entityType !== 'project' && (activeDegreeMap.get(e.id) ?? 0) === 0;
      }
      return true;
    });
  }, [graph.entities, statusFilter, projectFilter, timeWindow, onlyOrphans, activeDegreeMap, selectedId, searchHitIds]);

  // Balanced Focus Layer: per-project top-K salient memories so global overview stays serene (~45-55 nodes)
  const focusSubsetActive =
    viewLayer === 'backbone' && statusFilter !== 'archived' && typeFilter === 'all' && !onlyOrphans;

  const scopedEntities = useMemo(() => {
    if (!focusSubsetActive) return baseScopedEntities;

    const nowMs = Date.now();
    const salience = (e: MemoryEntity): number => {
      let sc = 0;
      if (e.status === 'pinned') sc += 80;
      if (e.source === 'manual') sc += 45;
      else if (e.source === 'agent') sc += 32;
      else if (e.source === 'import') sc += 20;
      if (e.entityType === 'decision' || e.entityType === 'paper' || e.entityType === 'preference') sc += 14;
      if (e.entityType === 'rule' || e.entityType === 'tool') sc -= 28;
      if (e.entityType === 'pitfall' && e.source === 'sync') sc -= 24;
      sc += (e.importance || 3) * 9;
      sc += Math.min(e.accessCount || 0, 12) * 3;
      sc += Math.min(activeDegreeMap.get(e.id) ?? 0, 8) * 2.5;
      const ts = new Date(e.updatedAt).getTime();
      if (Number.isFinite(ts)) {
        const ageDays = Math.max(0, (nowMs - ts) / 86400_000);
        sc += Math.exp(-ageDays / 21) * 14;
      }
      return sc;
    };

    const keptIds = new Set<string>();
    const byRoot = new Map<string, MemoryEntity[]>();
    for (const e of baseScopedEntities) {
      if (
        e.entityType === 'project' ||
        e.id === selectedId ||
        selectedNeighborIds.has(e.id) ||
        searchHitIds.has(e.id)
      ) {
        keptIds.add(e.id);
      }
      const rk = canonicalRootProject(e.project);
      const list = byRoot.get(rk) ?? [];
      list.push(e);
      byRoot.set(rk, list);
    }

    const cap = projectFilter === 'all' ? FOCUS_PER_PROJECT_CAP : FOCUS_SINGLE_PROJECT_CAP;
    for (const list of byRoot.values()) {
      const nonHubs = list
        .filter((e) => e.entityType !== 'project')
        .sort((a, b) => salience(b) - salience(a));
      for (const item of nonHubs.slice(0, cap)) {
        keptIds.add(item.id);
      }
    }

    return baseScopedEntities.filter((e) => keptIds.has(e.id));
  }, [baseScopedEntities, focusSubsetActive, activeDegreeMap, selectedId, selectedNeighborIds, searchHitIds, projectFilter]);

  // Type counts reflect the full base scope so users can pick ANY type (including tools/rules/pitfalls) cleanly
  const baseTypeCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const e of baseScopedEntities) {
      counts[e.entityType] = (counts[e.entityType] ?? 0) + 1;
    }
    return counts;
  }, [baseScopedEntities]);

  const filteredEntities = useMemo(() => {
    if (typeFilter === 'all') return scopedEntities;
    return baseScopedEntities.filter((e) => e.entityType === typeFilter);
  }, [scopedEntities, baseScopedEntities, typeFilter]);

  const filteredEntityIdSet = useMemo(
    () => new Set(filteredEntities.map((e) => e.id)),
    [filteredEntities]
  );

  const filteredRelations = useMemo(
    () =>
      graph.relations.filter(
        (r) => filteredEntityIdSet.has(r.fromId) && filteredEntityIdSet.has(r.toId)
      ),
    [graph.relations, filteredEntityIdSet]
  );

  const selectedEntity = useMemo(
    () => graph.entities.find((e) => e.id === selectedId) ?? null,
    [graph.entities, selectedId]
  );

  const activeFilterCount =
    (typeFilter !== 'all' ? 1 : 0) +
    (statusFilter !== 'active_pinned' ? 1 : 0) +
    (timeWindow !== 'all' ? 1 : 0) +
    (onlyOrphans ? 1 : 0);

  // Lazy-hydrate full observations for selected entity
  useEffect(() => {
    if (!caps.connected || !selectedId || !selectedEntity) return;
    if (selectedEntity.observations.length > 0 || (selectedEntity.observationCount ?? 0) === 0) return;
    let cancelled = false;
    void mcpBridge
      .callTool<{ entity?: MemoryEntity | null }>('app_get_graph', { entityId: selectedId })
      .then((res) => {
        if (cancelled || !res?.entity) return;
        const full = res.entity;
        setGraph((prev) => ({
          ...prev,
          entities: prev.entities.map((e) =>
            e.id === full.id ? { ...full, observationCount: full.observations.length } : e
          ),
        }));
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [caps.connected, selectedId, selectedEntity]);

  const applyGraphWithHydratedEntity = useCallback((nextGraph?: GraphPayload, hydrated?: MemoryEntity | null) => {
    if (!nextGraph) return;
    if (!hydrated) {
      setGraph(nextGraph);
      return;
    }
    setGraph({
      ...nextGraph,
      entities: nextGraph.entities.map((e) =>
        e.id === hydrated.id ? { ...hydrated, observationCount: hydrated.observations.length } : e
      ),
    });
  }, []);

  // Server mutations
  const handleSync = async () => {
    if (!caps.connected) {
      showToast('当前为离线预览模式，请在 Antigravity 中打开');
      return;
    }
    setSyncing(true);
    try {
      const res = await mcpBridge.callTool<{
        report: { pluginsSynced: number; rulesSynced: number; artifactsSynced: number };
        graph: GraphPayload;
      }>('app_sync_antigravity', {});
      if (res?.graph) setGraph(res.graph);
      if (res?.report) {
        showToast(
          `同步完成：${res.report.pluginsSynced} 插件 · ${res.report.rulesSynced} 规则 · ${res.report.artifactsSynced} 文档`
        );
      }
    } catch (e) {
      showToast(`同步失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSyncing(false);
    }
  };

  const handleUpdateEntity = async (patch: Partial<MemoryEntity> & { id: string; name: string }) => {
    const res = await mcpBridge.callTool<{ entity?: MemoryEntity; graph: GraphPayload }>('app_upsert_entity', {
      id: patch.id,
      name: patch.name,
      entityType: patch.entityType,
      project: patch.project,
      summary: patch.summary,
      importance: patch.importance,
      status: patch.status,
      tags: patch.tags,
    });
    applyGraphWithHydratedEntity(res?.graph, res?.entity);
    showToast(`已保存「${patch.name}」`);
  };

  const handleDeleteEntity = async (id: string) => {
    const target = graph.entities.find((e) => e.id === id);
    const res = await mcpBridge.callTool<{ graph: GraphPayload }>('app_delete_entity', { id });
    if (res?.graph) setGraph(res.graph);
    setHistoryIdx(-1);
    showToast(`已删除「${target?.name ?? id}」`);
  };

  const handleAddObservation = async (entityId: string, content: string) => {
    const res = await mcpBridge.callTool<{ entity?: MemoryEntity; graph: GraphPayload }>('app_add_observation', {
      entityId,
      content,
    });
    applyGraphWithHydratedEntity(res?.graph, res?.entity);
    showToast('已追加观察记录并重建检索索引');
  };

  const handleDeleteObservation = async (observationId: string) => {
    const res = await mcpBridge.callTool<{ entity?: MemoryEntity; graph: GraphPayload }>('app_delete_observation', {
      observationId,
      entityId: selectedId ?? undefined,
    });
    applyGraphWithHydratedEntity(res?.graph, res?.entity);
  };

  const handleCreateRelation = async (from: string, to: string, relationType: string, weight: number) => {
    const res = await mcpBridge.callTool<{ graph: GraphPayload }>('app_upsert_relation', {
      from,
      to,
      relationType,
      weight,
    });
    if (res?.graph) setGraph(res.graph);
    showToast(`已建立突触连接 [${relationType}]`);
  };

  const handleDeleteRelation = async (relationId: string) => {
    const res = await mcpBridge.callTool<{ graph: GraphPayload }>('app_delete_relation', {
      relationId,
    });
    if (res?.graph) setGraph(res.graph);
  };

  const buildEntityContextText = (ent: MemoryEntity) => {
    const rels = graph.relations
      .filter((r) => r.fromId === ent.id || r.toId === ent.id)
      .slice(0, 8)
      .map((r) =>
        r.fromId === ent.id
          ? `- ${ent.name} —[${r.relationType}]→ ${r.toName}`
          : `- ${r.fromName} —[${r.relationType}]→ ${ent.name}`
      );
    return [
      `【来自 Memory Atlas 的记忆上下文】`,
      `节点：${ent.name}（类型：${ENTITY_TYPE_META[ent.entityType]?.label} | 项目：${ent.project} | 重要度：★${ent.importance}）`,
      ent.summary ? `摘要：${ent.summary}` : '',
      ent.observations.length > 0
        ? `观察记录：\n${ent.observations.map((o) => `- ${o.content}`).join('\n')}`
        : '',
      rels.length > 0 ? `关联关系：\n${rels.join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  };

  const handleAttachContext = async (ent: MemoryEntity) => {
    const ok = await mcpBridge.attachToModelContext(buildEntityContextText(ent));
    showToast(ok ? `已将「${ent.name}」附加到下次提问上下文` : '当前视图不支持上下文附加');
  };

  const handleDiscussEntity = async (ent: MemoryEntity) => {
    const ok = await mcpBridge.sendMessageToChat(
      `请结合以下记忆节点帮我深入梳理或推进下一步工作：\n\n${buildEntityContextText(ent)}`
    );
    showToast(ok ? `已发送到当前对话` : '当前全局视图无关联对话');
  };

  const handleOpenSourceFile = async (filePath: string) => {
    const ok = await mcpBridge.openWorkspaceFileInAuxPane(filePath);
    if (!ok) {
      try {
        await navigator.clipboard.writeText(filePath);
        showToast('已在剪贴板复制路径（全局视图无侧栏预览）');
      } catch {
        showToast(`源路径：${filePath}`);
      }
    }
  };

  const handleOpenExport = async (fmt: 'jsonl' | 'json') => {
    setExportFormat(fmt);
    setShowExportModal(true);
    if (caps.connected) {
      const res = await mcpBridge.callTool<{ content: string }>('app_export_data', { format: fmt });
      setExportContent(res?.content ?? '');
    } else {
      setExportContent(JSON.stringify(graph, null, 2));
    }
  };

  const handleOpenConsolidate = async () => {
    setShowMoreMenu(false);
    if (!caps.connected) {
      showToast('当前为离线预览模式');
      return;
    }
    setConsolidating(true);
    try {
      const res = await mcpBridge.callTool<{
        pairs: { entityA: MemoryEntity; entityB: MemoryEntity; similarity: number }[];
      }>('app_consolidate', { action: 'inspect', threshold: 0.62 });
      const pairs = res?.pairs ?? [];
      setConsolidatePairs(pairs);
      if (pairs.length === 0) {
        showToast('未发现高相似重复碎片，可点「一键织网」收容孤岛与补全语义边');
      }
    } catch (e) {
      showToast(`查重失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setConsolidating(false);
    }
  };

  const handleWeaveGraph = async () => {
    setShowMoreMenu(false);
    if (!caps.connected) {
      showToast('当前为离线预览模式');
      return;
    }
    setConsolidating(true);
    try {
      const res = await mcpBridge.callTool<{
        ok: boolean;
        weave?: { anchoredOrphans: number; peerEdgesCreated: number; remainingOrphans: number };
        pairs?: { entityA: MemoryEntity; entityB: MemoryEntity; similarity: number }[];
        graph?: GraphPayload;
      }>('app_consolidate', { action: 'weave', threshold: 0.42 });
      if (res?.graph) setGraph(res.graph);
      if (res?.pairs && consolidatePairs !== null) setConsolidatePairs(res.pairs);
      const w = res?.weave;
      if (w) {
        showToast(`织网完成：收容孤岛 ${w.anchoredOrphans} 个 · 补全语义边 ${w.peerEdgesCreated} 条`);
      }
    } catch (e) {
      showToast(`织网失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setConsolidating(false);
    }
  };

  const handleMergePair = async (keepId: string, dropId: string, keepName: string) => {
    setConsolidating(true);
    try {
      const res = await mcpBridge.callTool<{
        ok: boolean;
        pairs?: { entityA: MemoryEntity; entityB: MemoryEntity; similarity: number }[];
        graph?: GraphPayload;
      }>('app_consolidate', { action: 'merge', keep: keepId, drop: dropId, threshold: 0.62 });
      if (res?.graph) setGraph(res.graph);
      const nextPairs = res?.pairs ?? [];
      setConsolidatePairs(nextPairs.length > 0 ? nextPairs : null);
      showToast(`已无损合并到「${keepName}」`);
    } catch (e) {
      showToast(`合并失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setConsolidating(false);
    }
  };

  const handleSupersedePair = async (newerId: string, olderId: string, newerName: string) => {
    setConsolidating(true);
    try {
      const res = await mcpBridge.callTool<{
        ok: boolean;
        pairs?: { entityA: MemoryEntity; entityB: MemoryEntity; similarity: number }[];
        graph?: GraphPayload;
      }>('app_consolidate', { action: 'supersede', newer: newerId, older: olderId, threshold: 0.62 });
      if (res?.graph) setGraph(res.graph);
      const nextPairs = res?.pairs ?? [];
      setConsolidatePairs(nextPairs.length > 0 ? nextPairs : null);
      showToast(`已建立 SUPERSEDES 演化边并归档旧版，保留「${newerName}」`);
    } catch (e) {
      showToast(`取代操作失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setConsolidating(false);
    }
  };

  const handleDrillProject = useCallback((rootProject: string) => {
    setProjectFilter(rootProject);
    setOnlyOrphans(false);
    setTypeFilter('all');
    selectEntityById(null);
    showToast(`已进入项目「${rootProject === '__global__' ? '全局共享' : rootProject}」`);
  }, [selectEntityById, showToast]);

  const handleJumpSearchResult = (entity: MemoryEntity) => {
    if (entity.status === 'archived' && statusFilter !== 'all' && statusFilter !== 'archived') {
      setStatusFilter('all');
    }
    if (onlyOrphans) setOnlyOrphans(false);
    if (typeFilter !== 'all' && entity.entityType !== typeFilter) setTypeFilter('all');
    if (projectFilter !== 'all' && canonicalRootProject(entity.project) !== projectFilter) {
      setProjectFilter('all');
    }
    if (view === 'analytics') {
      setView('3d');
      persistPrefs({ view: '3d' });
    }
    selectEntityById(entity.id);
    setSearchOpen(false);
    searchInputRef.current?.blur();
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (searchResults.length > 0) {
        setSearchOpen(true);
        setActiveHitIdx((i) => (i + 1) % searchResults.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (searchResults.length > 0) {
        setSearchOpen(true);
        setActiveHitIdx((i) => (i - 1 + searchResults.length) % searchResults.length);
      }
    } else if (e.key === 'Enter') {
      if (searchResults.length > 0) {
        const picked = searchResults[activeHitIdx] ?? searchResults[0];
        if (picked) handleJumpSearchResult(picked.entity);
      } else if (searchHitIds.size > 0) {
        const firstId = Array.from(searchHitIds)[0];
        selectEntityById(firstId);
        setSearchOpen(false);
      }
    }
  };

  const handleSwitchView = (next: ViewMode) => {
    setView(next);
    persistPrefs({ view: next });
  };

  const handleToggleAppearance = () => {
    manualThemeRef.current = true;
    const next = appearance === 'dark' ? 'light' : 'dark';
    setAppearance(next);
    persistPrefs({ appearance: next });
  };

  const handleSwitchLayer = (next: 'backbone' | 'all') => {
    setOnlyOrphans(false);
    setViewLayer(next);
    persistPrefs({ viewLayer: next });
  };

  const resetSubFilters = () => {
    setTypeFilter('all');
    setStatusFilter('active_pinned');
    setTimeWindow('all');
    setOnlyOrphans(false);
    persistPrefs({ timeWindow: 'all' });
  };

  const activePalette = appearance === 'light' ? PALETTE_LIGHT : PALETTE_DARK;

  return (
    <div className="ma-shell">
      {/* Row 1: Ultra-Clean Command Bar */}
      <header className="ma-topbar">
        <div className="ma-brand" title="Memory Atlas 记忆星图">
          <span className="ma-brand-mark" />
          <span className="ma-brand-text">记忆星图</span>
        </div>

        <div className="ma-segmented">
          <button
            className={`ma-seg-btn ${view === '3d' ? 'active' : ''}`}
            onClick={() => handleSwitchView('3d')}
            title="3D 星图视图"
          >
            <Brain size={13} />
            <span>3D</span>
          </button>
          <button
            className={`ma-seg-btn ${view === '2d' ? 'active' : ''}`}
            onClick={() => handleSwitchView('2d')}
            title="2D 知识图谱"
          >
            <Network size={13} />
            <span>2D</span>
          </button>
          <button
            className={`ma-seg-btn ${view === 'analytics' ? 'active' : ''}`}
            onClick={() => handleSwitchView('analytics')}
            title="记忆统计仪表盘"
          >
            <BarChart3 size={13} />
            <span>统计</span>
          </button>
        </div>

        <div ref={searchWrapRef} className="ma-search-wrap">
          <Search size={13} className="ma-search-icon" />
          <input
            ref={searchInputRef}
            className="ma-search-input"
            placeholder="搜索记忆…"
            value={searchText}
            onFocus={() => setSearchOpen(true)}
            onChange={(e) => {
              setSearchText(e.target.value);
              setSearchOpen(true);
            }}
            onKeyDown={handleSearchKeyDown}
          />
          {searchText ? (
            <button
              className="ma-search-clear"
              onClick={() => {
                setSearchText('');
                setSearchOpen(false);
              }}
              title="清空搜索"
            >
              <X size={12} />
            </button>
          ) : (
            <span className="ma-kbd-hint">⌘K</span>
          )}

          {searchOpen && searchText.trim() && (
            <div className="ma-search-dropdown" role="listbox">
              {searchResults.length === 0 ? (
                <div className="ma-search-empty">未找到与「{searchText.trim()}」相关的记忆</div>
              ) : (
                searchResults.map((item, idx) => {
                  const dotCol = activePalette[item.entity.entityType] ?? ENTITY_TYPE_META.concept.color;
                  return (
                    <button
                      key={item.entity.id}
                      type="button"
                      className={`ma-search-item ${idx === activeHitIdx ? 'active' : ''}`}
                      onMouseEnter={() => setActiveHitIdx(idx)}
                      onClick={() => handleJumpSearchResult(item.entity)}
                    >
                      <div className="ma-search-item-top">
                        <span className="ma-chip-dot" style={{ background: dotCol }} />
                        <span className="ma-search-item-name">{item.entity.name}</span>
                        <span className="ma-search-item-proj">
                          {item.entity.project === '__global__' ? '全局' : item.entity.project}
                        </span>
                      </div>
                      {item.snippet && <div className="ma-search-item-sub">{item.snippet}</div>}
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>

        <div className="ma-actions">
          <button
            className={`ma-btn ma-gate-btn ${gateConfig.provider !== 'off' ? 'on' : ''}`}
            onClick={() => setShowGateModal(true)}
            title="配置 BGE / Rerank / Jev 记忆门控引擎"
          >
            <Zap size={12} />
            <span className="ma-hide-xs">
              {gateConfig.provider === 'off'
                ? '本地'
                : gateConfig.provider === 'rerank'
                  ? gateConfig.baseUrl.includes('127.0.0.1') || gateConfig.baseUrl.includes('localhost')
                    ? 'BGE'
                    : 'Rerank'
                  : gateConfig.provider === 'systemone'
                    ? 'Jev'
                    : 'JSON'}
            </span>
          </button>
          <button
            className="ma-btn ma-btn-primary"
            onClick={() => setShowCreateModal(true)}
            title="新建长期记忆节点"
          >
            <Plus size={13} />
            <span className="ma-hide-xs">新建</span>
          </button>
          <button
            className="ma-btn ma-btn-icon"
            onClick={handleSync}
            disabled={syncing}
            title="增量同步 Antigravity 插件、规则与交接摘要"
          >
            <RefreshCw size={13} className={syncing ? 'ma-spin' : ''} />
          </button>
          <button
            className="ma-btn ma-btn-icon"
            onClick={handleToggleAppearance}
            title="切换浅色 / 暗色界面"
          >
            {appearance === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
          </button>

          <div ref={moreMenuRef} style={{ position: 'relative' }}>
            <button
              className={`ma-btn ma-btn-icon ${showMoreMenu ? 'active' : ''}`}
              onClick={() => setShowMoreMenu((v) => !v)}
              title="更多工具（织网 / 查重 / 导入 / 导出）"
            >
              <MoreHorizontal size={14} />
            </button>
            {showMoreMenu && (
              <div className="ma-more-menu" role="menu">
                <button
                  type="button"
                  className="ma-cselect-item"
                  disabled={consolidating}
                  onClick={() => void handleWeaveGraph()}
                >
                  <span className="ma-cselect-item-main">
                    <Network size={13} style={{ color: activePalette.artifact }} />
                    <span>一键织网（收孤岛 + 补边）</span>
                  </span>
                </button>
                <button
                  type="button"
                  className="ma-cselect-item"
                  disabled={consolidating}
                  onClick={() => void handleOpenConsolidate()}
                >
                  <span className="ma-cselect-item-main">
                    <Sparkles size={13} style={{ color: 'var(--ma-accent)' }} />
                    <span>查重整合碎片</span>
                  </span>
                </button>
                <button
                  type="button"
                  className="ma-cselect-item"
                  onClick={() => {
                    setShowMoreMenu(false);
                    setShowImportModal(true);
                  }}
                >
                  <span className="ma-cselect-item-main">
                    <Upload size={13} />
                    <span>导入记忆 (JSONL)</span>
                  </span>
                </button>
                <button
                  type="button"
                  className="ma-cselect-item"
                  onClick={() => {
                    setShowMoreMenu(false);
                    void handleOpenExport('jsonl');
                  }}
                >
                  <span className="ma-cselect-item-main">
                    <Download size={13} />
                    <span>导出图谱</span>
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Row 2: Serene Slim Context Strip (Graph views only — zero chip clutter!) */}
      {view !== 'analytics' && (
        <div className="ma-contextbar">
          <div className="ma-mini-seg" role="group" aria-label="视图层级">
            <button
              type="button"
              className={`ma-mini-seg-btn ${viewLayer === 'backbone' && !onlyOrphans ? 'active' : ''}`}
              onClick={() => handleSwitchLayer('backbone')}
              title="焦点视图：每个项目精选核心枢纽与高价值记忆（双击项目可下钻展开）"
            >
              焦点
            </button>
            <button
              type="button"
              className={`ma-mini-seg-btn ${viewLayer === 'all' && !onlyOrphans ? 'active' : ''}`}
              onClick={() => handleSwitchLayer('all')}
              title="全量视图：展开所有活跃记忆与自动同步节点"
            >
              全量
            </button>
          </div>

          <CleanSelect
            size="sm"
            value={projectFilter}
            onChange={(v) => {
              setProjectFilter(v);
              setOnlyOrphans(false);
            }}
            minMenuWidth={185}
            options={[
              { value: 'all', label: '所有项目', hint: String(graph.entities.filter((e) => e.status !== 'archived').length) },
              ...projectList.map((p) => ({
                value: p,
                label: p === '__global__' ? '全局共享' : p,
                hint: projectTotals[p] ? String(projectTotals[p]) : undefined,
              })),
            ]}
          />

          <div ref={filterPopRef} style={{ position: 'relative' }}>
            <button
              type="button"
              className={`ma-ctx-btn ${showFilterPop || activeFilterCount > 0 ? 'active' : ''}`}
              onClick={() => setShowFilterPop((v) => !v)}
              title="按类型、状态、时间窗口筛选"
            >
              <Filter size={11.5} />
              <span>筛选</span>
              {activeFilterCount > 0 && <span className="ma-ctx-badge">{activeFilterCount}</span>}
            </button>

            {showFilterPop && (
              <div className="ma-filter-popover">
                <div className="ma-filter-section">
                  <div className="ma-filter-sec-head">
                    <span>记忆类型</span>
                    {typeFilter !== 'all' && (
                      <button
                        type="button"
                        className="ma-link-reset"
                        onClick={() => setTypeFilter('all')}
                      >
                        全部
                      </button>
                    )}
                  </div>
                  <div className="ma-filter-grid">
                    {Object.entries(ENTITY_TYPE_META).map(([k, m]) => {
                      const cnt = baseTypeCounts[k] ?? 0;
                      if (cnt === 0) return null;
                      const dotCol = activePalette[k] ?? m.color;
                      const isOn = typeFilter === k;
                      return (
                        <button
                          key={k}
                          type="button"
                          className={`ma-filter-pill ${isOn ? 'active' : ''}`}
                          onClick={() => {
                            setOnlyOrphans(false);
                            setTypeFilter(isOn ? 'all' : k);
                          }}
                        >
                          <span className="ma-chip-dot" style={{ background: dotCol }} />
                          <span className="ma-filter-pill-lbl">{m.label}</span>
                          <span className="ma-chip-cnt">{cnt}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="ma-filter-section">
                  <div className="ma-filter-sec-head">
                    <span>节点状态</span>
                  </div>
                  <div className="ma-filter-inline">
                    {[
                      { v: 'active_pinned', l: '活跃' },
                      { v: 'pinned', l: '仅置顶' },
                      { v: 'all', l: '含归档' },
                      { v: 'archived', l: '已归档' },
                    ].map((opt) => (
                      <button
                        key={opt.v}
                        type="button"
                        className={`ma-filter-chip ${statusFilter === opt.v ? 'active' : ''}`}
                        onClick={() => setStatusFilter(opt.v)}
                      >
                        {opt.l}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="ma-filter-section">
                  <div className="ma-filter-sec-head">
                    <span>更新时间</span>
                  </div>
                  <div className="ma-filter-inline">
                    {[
                      { v: 'all', l: '全部时间' },
                      { v: '7d', l: '近 7 天' },
                      { v: '30d', l: '近 30 天' },
                    ].map((opt) => (
                      <button
                        key={opt.v}
                        type="button"
                        className={`ma-filter-chip ${timeWindow === opt.v ? 'active' : ''}`}
                        onClick={() => {
                          const next = opt.v as 'all' | '7d' | '30d';
                          setTimeWindow(next);
                          persistPrefs({ timeWindow: next });
                        }}
                      >
                        {opt.l}
                      </button>
                    ))}
                  </div>
                </div>

                {orphanCount > 0 && (
                  <div className="ma-filter-section">
                    <button
                      type="button"
                      className={`ma-filter-pill ${onlyOrphans ? 'active' : ''}`}
                      style={{ width: '100%' }}
                      onClick={() => {
                        setOnlyOrphans((v) => !v);
                        setTypeFilter('all');
                      }}
                    >
                      <span className="ma-chip-dot" style={{ background: '#d97706' }} />
                      <span className="ma-filter-pill-lbl">仅查看零连边孤岛</span>
                      <span className="ma-chip-cnt">{orphanCount}</span>
                    </button>
                  </div>
                )}

                {activeFilterCount > 0 && (
                  <div className="ma-filter-foot">
                    <button type="button" className="ma-link-reset" onClick={resetSubFilters}>
                      清空全部筛选
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Transparent removable pills for currently applied sub-filters */}
          {typeFilter !== 'all' && (
            <button
              type="button"
              className="ma-active-tag"
              onClick={() => setTypeFilter('all')}
              title="点击清除类型筛选"
            >
              <span
                className="ma-chip-dot"
                style={{ background: activePalette[typeFilter] ?? ENTITY_TYPE_META.concept.color }}
              />
              <span>{ENTITY_TYPE_META[typeFilter as EntityType]?.label ?? typeFilter}</span>
              <X size={10} />
            </button>
          )}
          {statusFilter !== 'active_pinned' && (
            <button
              type="button"
              className="ma-active-tag"
              onClick={() => setStatusFilter('active_pinned')}
              title="点击恢复默认状态"
            >
              <span>
                {statusFilter === 'pinned' ? '仅置顶' : statusFilter === 'archived' ? '已归档' : '含归档'}
              </span>
              <X size={10} />
            </button>
          )}
          {timeWindow !== 'all' && (
            <button
              type="button"
              className="ma-active-tag"
              onClick={() => {
                setTimeWindow('all');
                persistPrefs({ timeWindow: 'all' });
              }}
              title="点击清除时间筛选"
            >
              <span>{timeWindow === '7d' ? '近 7 天' : '近 30 天'}</span>
              <X size={10} />
            </button>
          )}
          {onlyOrphans && (
            <button
              type="button"
              className="ma-active-tag"
              onClick={() => setOnlyOrphans(false)}
              title="点击退出孤岛筛选"
            >
              <span>孤岛</span>
              <X size={10} />
            </button>
          )}

          <button
            type="button"
            className="ma-hud-stats"
            onClick={() => handleSwitchLayer(viewLayer === 'backbone' ? 'all' : 'backbone')}
            title={
              focusSubsetActive
                ? `当前为焦点精选（展示 ${filteredEntities.length} / 总计 ${baseScopedEntities.length} 节点），点击切换全量视图`
                : '当前为全量视图，点击收拢至焦点视图'
            }
          >
            <span>
              <strong>{filteredEntities.length}</strong>
              {focusSubsetActive && baseScopedEntities.length > filteredEntities.length
                ? `/${baseScopedEntities.length}`
                : ''}{' '}
              节点
            </span>
            <span className="ma-hud-dot">·</span>
            <span>
              <strong>{filteredRelations.length}</strong> 边
            </span>
            {searchText.trim() && (
              <>
                <span className="ma-hud-dot">·</span>
                <span style={{ color: activePalette.project }}>
                  命中 <strong>{searchHitIds.size}</strong>
                </span>
              </>
            )}
          </button>
        </div>
      )}

      {/* Main Workspace Stage */}
      <main className="ma-stage">
        {loading ? (
          <div className="ma-empty-stage">
            <RefreshCw size={15} className="ma-spin" />
            <span>正在唤醒记忆星图…</span>
          </div>
        ) : (
          <>
            {view === '3d' && (
              <Brain3DView
                entities={filteredEntities}
                relations={filteredRelations}
                selectedId={selectedId}
                highlightIds={searchHitIds}
                appearance={appearance}
                initialLayoutMode={uiPrefs.layoutMode3d ?? 'cluster'}
                initialShowLabels={uiPrefs.showLabels3d ?? true}
                initialPlasticityMode={uiPrefs.plasticityMode ?? true}
                projectTotals={projectTotals}
                focusSubsetActive={focusSubsetActive}
                fullDegreeMap={activeDegreeMap}
                activeProjectFilter={projectFilter}
                onDrillProject={handleDrillProject}
                onClearProjectFilter={() => setProjectFilter('all')}
                onPrefsChange={persistPrefs}
                onSelect={(e) => selectEntityById(e?.id ?? null)}
              />
            )}
            {view === '2d' && (
              <Graph2DView
                entities={filteredEntities}
                relations={filteredRelations}
                selectedId={selectedId}
                highlightIds={searchHitIds}
                appearance={appearance}
                initialShowEdgeLabels={uiPrefs.showEdgeLabels2d ?? false}
                projectTotals={projectTotals}
                focusSubsetActive={focusSubsetActive}
                fullDegreeMap={activeDegreeMap}
                activeProjectFilter={projectFilter}
                onDrillProject={handleDrillProject}
                onClearProjectFilter={() => setProjectFilter('all')}
                onPrefsChange={persistPrefs}
                onSelect={(e) => selectEntityById(e?.id ?? null)}
              />
            )}
            {view === 'analytics' && (
              <AnalyticsView
                entities={graph.entities}
                relations={graph.relations}
                stats={graph.stats}
                appearance={appearance}
                onJumpToEntity={(id) => {
                  setOnlyOrphans(false);
                  setTypeFilter('all');
                  setProjectFilter('all');
                  const target = graph.entities.find((e) => e.id === id);
                  if (target?.status === 'archived') setStatusFilter('all');
                  setViewLayer('backbone');
                  setView('3d');
                  selectEntityById(id);
                }}
                onJumpToType={(t) => {
                  setOnlyOrphans(false);
                  setTypeFilter(t);
                  setView('2d');
                }}
                onJumpToProject={(p) => {
                  setOnlyOrphans(false);
                  setTypeFilter('all');
                  setProjectFilter(canonicalRootProject(p));
                  setView('3d');
                }}
              />
            )}

            {selectedEntity && view !== 'analytics' && (
              <InspectorDrawer
                entity={selectedEntity}
                allEntities={graph.entities}
                relations={graph.relations}
                caps={caps}
                canBack={historyIdx > 0}
                canForward={historyIdx >= 0 && historyIdx < history.length - 1}
                activeProjectFilter={projectFilter}
                onFocusProject={(proj) => {
                  const rk = canonicalRootProject(proj);
                  if (projectFilter === rk) {
                    setProjectFilter('all');
                  } else {
                    setProjectFilter(rk);
                    setOnlyOrphans(false);
                    setTypeFilter('all');
                  }
                }}
                onBack={() => setHistoryIdx((i) => Math.max(0, i - 1))}
                onForward={() => setHistoryIdx((i) => Math.min(history.length - 1, i + 1))}
                onClose={() => selectEntityById(null)}
                onSelectEntity={(e) => selectEntityById(e.id)}
                onUpdateEntity={handleUpdateEntity}
                onDeleteEntity={handleDeleteEntity}
                onAddObservation={handleAddObservation}
                onDeleteObservation={handleDeleteObservation}
                onCreateRelation={handleCreateRelation}
                onDeleteRelation={handleDeleteRelation}
                onAttachContext={handleAttachContext}
                onDiscussEntity={handleDiscussEntity}
                onOpenSourceFile={handleOpenSourceFile}
              />
            )}
          </>
        )}
      </main>

      {/* Create Entity Modal */}
      {showCreateModal && (
        <CreateEntityModal
          projects={projectList}
          onClose={() => setShowCreateModal(false)}
          onCreate={async (payload) => {
            const res = await mcpBridge.callTool<{ entity: MemoryEntity; graph: GraphPayload }>(
              'app_upsert_entity',
              payload
            );
            if (res?.graph) setGraph(res.graph);
            if (res?.entity) selectEntityById(res.entity.id);
            setShowCreateModal(false);
            showToast(`已创建记忆节点「${payload.name}」`);
          }}
        />
      )}

      {/* Import Modal */}
      {showImportModal && (
        <ImportModal
          onClose={() => setShowImportModal(false)}
          onImport={async (content) => {
            const res = await mcpBridge.callTool<{
              result: { entitiesImported: number; relationsImported: number };
              graph: GraphPayload;
            }>('app_import_memory', { content });
            if (res?.graph) setGraph(res.graph);
            setShowImportModal(false);
            if (res?.result) {
              showToast(
                `导入成功：${res.result.entitiesImported} 个节点，${res.result.relationsImported} 条关系`
              );
            }
          }}
        />
      )}

      {/* Export Modal */}
      {showExportModal && (
        <div className="ma-modal-backdrop" onClick={() => setShowExportModal(false)}>
          <div className="ma-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>导出记忆图谱</strong>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  className={`ma-btn ${exportFormat === 'jsonl' ? 'ma-btn-primary' : ''}`}
                  onClick={() => void handleOpenExport('jsonl')}
                >
                  MCP JSONL
                </button>
                <button
                  className={`ma-btn ${exportFormat === 'json' ? 'ma-btn-primary' : ''}`}
                  onClick={() => void handleOpenExport('json')}
                >
                  完整 JSON
                </button>
                <button className="ma-btn ma-btn-icon" onClick={() => setShowExportModal(false)}>
                  <X size={14} />
                </button>
              </div>
            </div>
            <textarea
              className="ma-textarea"
              readOnly
              value={exportContent}
              style={{ minHeight: 260, fontFamily: 'var(--ma-mono)', fontSize: 11 }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                className="ma-btn ma-btn-primary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(exportContent);
                    showToast('已复制到剪贴板');
                  } catch {
                    showToast('请手动全选文本框内容复制');
                  }
                }}
              >
                复制全部
              </button>
            </div>
          </div>
        </div>
      )}

      {consolidatePairs !== null && (
        <div className="ma-modal-backdrop" onClick={() => setConsolidatePairs(null)}>
          <div className="ma-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>图谱健康与查重整理（{consolidatePairs.length} 组重复 · {orphanCount} 个孤岛）</strong>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button
                  className="ma-btn ma-btn-primary"
                  disabled={consolidating}
                  onClick={() => void handleWeaveGraph()}
                >
                  <Network size={12} />
                  一键织网修复
                </button>
                <button className="ma-btn ma-btn-icon" onClick={() => setConsolidatePairs(null)}>
                  <X size={14} />
                </button>
              </div>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--ma-text-muted)' }}>
              合并会无损迁入冗余节点的全部观察条目与关联关系；「一键织网」会自动把孤岛归属到项目枢纽并补全同项目高置信语义连边。
            </div>
            {consolidatePairs.length === 0 ? (
              <div className="ma-card" style={{ fontSize: 12, color: 'var(--ma-text-muted)', textAlign: 'center', padding: 16 }}>
                当前未发现高相似重复节点，图谱很干净
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 340, overflowY: 'auto' }}>
                {consolidatePairs.map((pair, idx) => {
                  const tA = new Date(pair.entityA.updatedAt || 0).getTime();
                  const tB = new Date(pair.entityB.updatedAt || 0).getTime();
                  const newer = tB > tA ? pair.entityB : pair.entityA;
                  const older = tB > tA ? pair.entityA : pair.entityB;
                  const dA = (pair.entityA.updatedAt || '').slice(0, 10);
                  const dB = (pair.entityB.updatedAt || '').slice(0, 10);
                  return (
                    <div key={`${pair.entityA.id}-${pair.entityB.id}-${idx}`} className="ma-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, fontSize: 12 }}>
                        <span style={{ fontWeight: 600, lineHeight: 1.4 }}>
                          「{pair.entityA.name}」{dA ? ` (${dA})` : ''} ↔ 「{pair.entityB.name}」{dB ? ` (${dB})` : ''}
                        </span>
                        <span className="ma-rel-tag" style={{ flexShrink: 0 }}>相似度 {Math.round(pair.similarity * 100)}%</span>
                      </div>
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                        <button
                          className="ma-btn ma-btn-primary"
                          disabled={consolidating}
                          title={`保留较新的「${newer.name}」，归档旧版「${older.name}」并建立 SUPERSEDES 演化边`}
                          onClick={() => void handleSupersedePair(newer.id, older.id, newer.name)}
                        >
                          保留较新 · 归档旧版 (SUPERSEDES)
                        </button>
                        <button
                          className="ma-btn"
                          disabled={consolidating}
                          onClick={() => void handleMergePair(pair.entityA.id, pair.entityB.id, pair.entityA.name)}
                        >
                          合并到前者
                        </button>
                        <button
                          className="ma-btn"
                          disabled={consolidating}
                          onClick={() => void handleMergePair(pair.entityB.id, pair.entityA.id, pair.entityB.name)}
                        >
                          合并到后者
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {showGateModal && (
        <GateConfigModal
          config={gateConfig}
          projects={projectList}
          onClose={() => setShowGateModal(false)}
          onSave={async (patch) => {
            const res = await mcpBridge.callTool<{ config: GatePublicConfig }>(
              'app_save_gate_config',
              patch
            );
            if (res?.config) setGateConfig(res.config);
            showToast('记忆门控引擎配置已保存并立即生效');
          }}
          onTest={async (draft) => {
            const res = await mcpBridge.callTool<{ result: GateTestResult }>(
              'app_test_gate',
              draft
            );
            return res?.result ?? null;
          }}
        />
      )}

      {toast && <div className="ma-toast">{toast}</div>}
    </div>
  );
};

const CreateEntityModal: React.FC<{
  projects: string[];
  onClose: () => void;
  onCreate: (payload: Record<string, unknown>) => Promise<void>;
}> = ({ projects, onClose, onCreate }) => {
  const [name, setName] = useState('');
  const [entityType, setEntityType] = useState<EntityType>('decision');
  const [project, setProject] = useState(projects[0] || '__global__');
  const [summary, setSummary] = useState('');
  const [importance, setImportance] = useState(4);
  const [status, setStatus] = useState<EntityStatus>('active');
  const [tags, setTags] = useState('');
  const [obsText, setObsText] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onCreate({
        name: name.trim(),
        entityType,
        project: project.trim() || '__global__',
        summary: summary.trim(),
        importance,
        status,
        tags: tags
          .split(/[,，\s]+/)
          .map((t) => t.trim())
          .filter(Boolean),
        observations: obsText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ma-modal-backdrop" onClick={onClose}>
      <form className="ma-modal" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong>新建长期记忆节点</strong>
          <button type="button" className="ma-btn ma-btn-icon" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <div className="ma-form-row">
          <label>实体名称 *</label>
          <input
            className="ma-input"
            required
            placeholder="例如：数据库批量插入调优决策"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="ma-form-grid">
          <div className="ma-form-row">
            <label>记忆类型</label>
            <CleanSelect
              value={entityType}
              onChange={(v) => setEntityType(v as EntityType)}
              options={Object.entries(ENTITY_TYPE_META).map(([k, v]) => ({
                value: k,
                label: v.label,
                dot: v.color,
              }))}
            />
          </div>
          <div className="ma-form-row">
            <label>所属项目</label>
            <input
              className="ma-input"
              list="ma-project-list"
              value={project}
              onChange={(e) => setProject(e.target.value)}
            />
            <datalist id="ma-project-list">
              <option value="__global__" />
              {projects.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </div>
        </div>
        <div className="ma-form-grid">
          <div className="ma-form-row">
            <label>重要度</label>
            <CleanSelect
              value={String(importance)}
              onChange={(v) => setImportance(Number(v))}
              options={[5, 4, 3, 2, 1].map((n) => ({
                value: String(n),
                label: `${'★'.repeat(n)} (${n})`,
              }))}
            />
          </div>
          <div className="ma-form-row">
            <label>初始状态</label>
            <CleanSelect
              value={status}
              onChange={(v) => setStatus(v as EntityStatus)}
              options={[
                { value: 'active', label: '活跃 (active)', dot: '#238564' },
                { value: 'pinned', label: '置顶核心 (pinned)', dot: '#b86b14' },
              ]}
            />
          </div>
        </div>
        <div className="ma-form-row">
          <label>核心摘要</label>
          <input
            className="ma-input"
            placeholder="一句话概括这条记忆的价值…"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
          />
        </div>
        <div className="ma-form-row">
          <label>初始观察记录（每行一条）</label>
          <textarea
            className="ma-textarea"
            placeholder="逐行写入事实、参数、踩坑原因或结论…"
            value={obsText}
            onChange={(e) => setObsText(e.target.value)}
          />
        </div>
        <div className="ma-form-row">
          <label>标签（逗号分隔）</label>
          <input
            className="ma-input"
            placeholder="fastapi, 性能, 避坑"
            value={tags}
            onChange={(e) => setTags(e.target.value)}
          />
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="ma-btn" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="ma-btn ma-btn-primary" disabled={busy || !name.trim()}>
            创建并写入图谱
          </button>
        </div>
      </form>
    </div>
  );
};

const ImportModal: React.FC<{
  onClose: () => void;
  onImport: (content: string) => Promise<void>;
}> = ({ onClose, onImport }) => {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setText(String(reader.result ?? ''));
    reader.readAsText(file);
  };

  return (
    <div className="ma-modal-backdrop" onClick={onClose}>
      <div className="ma-modal" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong>导入标准 MCP memory.json (JSONL) 或备份 JSON</strong>
          <button className="ma-btn ma-btn-icon" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <input type="file" accept=".json,.jsonl,.txt" onChange={handleFile} />
        <textarea
          className="ma-textarea"
          style={{ minHeight: 200, fontFamily: 'var(--ma-mono)', fontSize: 11 }}
          placeholder='粘贴 Anthropic server-memory 的 memory.json JSONL 内容，或 Memory Atlas 导出的完整 JSON…'
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="ma-btn" onClick={onClose}>
            取消
          </button>
          <button
            className="ma-btn ma-btn-primary"
            disabled={busy || !text.trim()}
            onClick={async () => {
              setBusy(true);
              try {
                await onImport(text);
              } finally {
                setBusy(false);
              }
            }}
          >
            导入并合并入图
          </button>
        </div>
      </div>
    </div>
  );
};
