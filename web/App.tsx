import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Brain,
  Download,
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

  // Persisted UI preferences
  const [uiPrefs, setUiPrefs] = useState<UiPrefs>({});
  const manualThemeRef = useRef(false);

  // Selection history stack (inspired by mjherich/memory-visualizer)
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

  // Apply appearance attribute to root document
  useEffect(() => {
    document.documentElement.setAttribute('data-appearance', appearance);
  }, [appearance]);

  // Global keyboard shortcuts: Ctrl+K / / focuses search, Esc cleanly dismisses overlays & drawer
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

  // Outside-click dismiss for search dropdown & overflow menu
  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (searchOpen && searchWrapRef.current && !searchWrapRef.current.contains(t)) {
        setSearchOpen(false);
      }
      if (showMoreMenu && moreMenuRef.current && !moreMenuRef.current.contains(t)) {
        setShowMoreMenu(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [searchOpen, showMoreMenu]);

  // Debounced hybrid search with structured dropdown results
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

  // Filtered entities & relations
  const filteredEntities = useMemo(() => {
    return graph.entities.filter((e) => {
      if (statusFilter === 'active_pinned' && e.status === 'archived') return false;
      if (statusFilter === 'pinned' && e.status !== 'pinned') return false;
      if (statusFilter === 'archived' && e.status !== 'archived') return false;
      if (typeFilter !== 'all' && e.entityType !== typeFilter) return false;
      if (projectFilter !== 'all' && e.project !== projectFilter) return false;
      return true;
    });
  }, [graph.entities, statusFilter, typeFilter, projectFilter]);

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
    const res = await mcpBridge.callTool<{ graph: GraphPayload }>('app_upsert_entity', {
      id: patch.id,
      name: patch.name,
      entityType: patch.entityType,
      project: patch.project,
      summary: patch.summary,
      importance: patch.importance,
      status: patch.status,
      tags: patch.tags,
    });
    if (res?.graph) setGraph(res.graph);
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
    const res = await mcpBridge.callTool<{ graph: GraphPayload }>('app_add_observation', {
      entityId,
      content,
    });
    if (res?.graph) setGraph(res.graph);
    showToast('已追加观察记录并重建检索索引');
  };

  const handleDeleteObservation = async (observationId: string) => {
    const res = await mcpBridge.callTool<{ graph: GraphPayload }>('app_delete_observation', {
      observationId,
    });
    if (res?.graph) setGraph(res.graph);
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
      }>('app_consolidate', { action: 'inspect', threshold: 0.68 });
      const pairs = res?.pairs ?? [];
      if (pairs.length === 0) {
        showToast('图谱很干净，未发现高相似重复碎片');
      } else {
        setConsolidatePairs(pairs);
      }
    } catch (e) {
      showToast(`查重失败：${e instanceof Error ? e.message : String(e)}`);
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
      }>('app_consolidate', { action: 'merge', keep: keepId, drop: dropId, threshold: 0.68 });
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

  const handleJumpSearchResult = (entity: MemoryEntity) => {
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

  const projectList = useMemo(() => {
    return Array.from(new Set(graph.entities.map((e) => e.project))).sort();
  }, [graph.entities]);

  return (
    <div className="ma-shell">
      {/* Top Command Bar */}
      <header className="ma-topbar">
        <div className="ma-brand">
          <span className="ma-brand-dot" />
          <span>记忆星图</span>
        </div>

        <div className="ma-segmented">
          <button
            className={`ma-seg-btn ${view === '3d' ? 'active' : ''}`}
            onClick={() => handleSwitchView('3d')}
          >
            <Brain size={13} />
            3D 星图
          </button>
          <button
            className={`ma-seg-btn ${view === '2d' ? 'active' : ''}`}
            onClick={() => handleSwitchView('2d')}
          >
            <Network size={13} />
            2D 图谱
          </button>
          <button
            className={`ma-seg-btn ${view === 'analytics' ? 'active' : ''}`}
            onClick={() => handleSwitchView('analytics')}
          >
            <BarChart3 size={13} />
            仪表盘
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
            <span className="ma-kbd-hint">Ctrl K</span>
          )}

          {searchOpen && searchText.trim() && (
            <div className="ma-search-dropdown" role="listbox">
              {searchResults.length === 0 ? (
                <div className="ma-search-empty">未找到与「{searchText.trim()}」相关的记忆</div>
              ) : (
                searchResults.map((item, idx) => {
                  const meta = ENTITY_TYPE_META[item.entity.entityType] ?? ENTITY_TYPE_META.concept;
                  return (
                    <button
                      key={item.entity.id}
                      type="button"
                      className={`ma-search-item ${idx === activeHitIdx ? 'active' : ''}`}
                      onMouseEnter={() => setActiveHitIdx(idx)}
                      onClick={() => handleJumpSearchResult(item.entity)}
                    >
                      <div className="ma-search-item-top">
                        <span className="ma-chip-dot" style={{ background: meta.color }} />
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
            className="ma-btn"
            onClick={() => setShowGateModal(true)}
            title="配置 BGE / Rerank / Jev 记忆门控引擎"
            style={{
              borderColor:
                gateConfig.provider !== 'off' ? 'var(--ma-success)' : undefined,
              color: gateConfig.provider !== 'off' ? 'var(--ma-success)' : undefined,
            }}
          >
            <Zap size={12} />
            {gateConfig.provider === 'off'
              ? '本地'
              : gateConfig.provider === 'rerank'
                ? gateConfig.baseUrl.includes('127.0.0.1') || gateConfig.baseUrl.includes('localhost')
                  ? 'BGE本地'
                  : 'Rerank'
                : gateConfig.provider === 'systemone'
                  ? 'Jev'
                  : 'JSON'}
          </button>
          <button
            className="ma-btn ma-btn-primary"
            onClick={() => setShowCreateModal(true)}
            title="新建长期记忆节点"
          >
            <Plus size={13} />
            新建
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
            title="切换暗色 / 浅色界面（自动记住）"
          >
            {appearance === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
          </button>

          <div ref={moreMenuRef} style={{ position: 'relative' }}>
            <button
              className={`ma-btn ma-btn-icon ${showMoreMenu ? 'active' : ''}`}
              onClick={() => setShowMoreMenu((v) => !v)}
              title="更多工具（查重整合 / 导入 / 导出）"
            >
              <MoreHorizontal size={14} />
            </button>
            {showMoreMenu && (
              <div className="ma-more-menu" role="menu">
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

      {/* Filter & Telemetry Row */}
      <div className="ma-filterbar">
        <div className="ma-chip-row">
          <button
            className={`ma-chip ${typeFilter === 'all' ? 'active' : ''}`}
            onClick={() => setTypeFilter('all')}
          >
            全部
          </button>
          {Object.entries(ENTITY_TYPE_META).map(([k, m]) => {
            const cnt = graph.stats.typeCounts[k] ?? 0;
            if (cnt === 0) return null;
            return (
              <button
                key={k}
                className={`ma-chip ${typeFilter === k ? 'active' : ''}`}
                onClick={() => setTypeFilter(typeFilter === k ? 'all' : k)}
              >
                <span className="ma-chip-dot" style={{ background: m.color }} />
                <span>{m.label}</span>
                <span className="ma-chip-cnt">{cnt}</span>
              </button>
            );
          })}
        </div>

        <CleanSelect
          size="sm"
          value={projectFilter}
          onChange={setProjectFilter}
          options={[
            { value: 'all', label: '所有项目' },
            ...projectList.map((p) => ({
              value: p,
              label: p === '__global__' ? '全局共享' : p,
            })),
          ]}
        />

        <CleanSelect
          size="sm"
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { value: 'active_pinned', label: '活跃与置顶' },
            { value: 'pinned', label: '仅置顶', dot: '#fbbf24' },
            { value: 'all', label: '含已归档' },
            { value: 'archived', label: '仅已归档', dot: '#94a3b8' },
          ]}
        />

        <div className="ma-hud-stats">
          <span>
            <strong>{filteredEntities.length}</strong> 节点
          </span>
          <span>
            <strong>{filteredRelations.length}</strong> 突触
          </span>
          {searchText.trim() && (
            <span style={{ color: '#fbbf24' }}>
              命中 <strong>{searchHitIds.size}</strong>
            </span>
          )}
        </div>
      </div>

      {/* Main Workspace Stage */}
      <main className="ma-stage">
        {loading ? (
          <div
            style={{
              flex: 1,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--ma-text-muted)',
              gap: 8,
            }}
          >
            <RefreshCw size={16} className="ma-spin" />
            正在唤醒记忆星图神经网络…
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
                initialShowEdgeLabels={uiPrefs.showEdgeLabels2d ?? true}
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
                  setView('3d');
                  selectEntityById(id);
                }}
                onJumpToType={(t) => {
                  setTypeFilter(t);
                  setView('2d');
                }}
                onJumpToProject={(p) => {
                  setProjectFilter(p);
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
              <strong>发现 {consolidatePairs.length} 组高相似重复记忆</strong>
              <button className="ma-btn ma-btn-icon" onClick={() => setConsolidatePairs(null)}>
                <X size={14} />
              </button>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--ma-text-muted)' }}>
              合并会无损迁入冗余节点的全部观察条目与关联关系，再删除多余节点。
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 320, overflowY: 'auto' }}>
              {consolidatePairs.map((pair, idx) => (
                <div key={`${pair.entityA.id}-${pair.entityB.id}-${idx}`} className="ma-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                    <span style={{ fontWeight: 600 }}>
                      「{pair.entityA.name}」 ↔ 「{pair.entityB.name}」
                    </span>
                    <span className="ma-rel-tag">相似度 {Math.round(pair.similarity * 100)}%</span>
                  </div>
                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                    <button
                      className="ma-btn"
                      disabled={consolidating}
                      onClick={() => void handleMergePair(pair.entityA.id, pair.entityB.id, pair.entityA.name)}
                    >
                      保留前者并合并
                    </button>
                    <button
                      className="ma-btn"
                      disabled={consolidating}
                      onClick={() => void handleMergePair(pair.entityB.id, pair.entityA.id, pair.entityB.name)}
                    >
                      保留后者并合并
                    </button>
                  </div>
                </div>
              ))}
            </div>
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
            placeholder="例如：PostgreSQL 批量写入调优决策"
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
                { value: 'active', label: '活跃 (active)', dot: '#34d399' },
                { value: 'pinned', label: '置顶核心 (pinned)', dot: '#fbbf24' },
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
