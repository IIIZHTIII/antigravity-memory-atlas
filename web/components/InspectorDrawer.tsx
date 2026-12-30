import React, { useEffect, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  Crosshair,
  Edit3,
  ExternalLink,
  Link2,
  MessageSquarePlus,
  Pin,
  Plus,
  Save,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  ENTITY_TYPE_META,
  RELATION_TYPES,
  canonicalRootProject,
  type EntityStatus,
  type EntityType,
  type MemoryEntity,
  type MemoryRelation,
} from '../../shared/types';
import type { HostCaps } from '../mcpBridge';
import { CleanSelect } from './CleanSelect';

interface InspectorDrawerProps {
  entity: MemoryEntity;
  allEntities: MemoryEntity[];
  relations: MemoryRelation[];
  caps: HostCaps;
  canBack: boolean;
  canForward: boolean;
  activeProjectFilter?: string;
  onFocusProject?: (project: string) => void;
  onBack: () => void;
  onForward: () => void;
  onClose: () => void;
  onSelectEntity: (entity: MemoryEntity) => void;
  onUpdateEntity: (patch: Partial<MemoryEntity> & { id: string; name: string }) => Promise<void>;
  onDeleteEntity: (id: string) => Promise<void>;
  onAddObservation: (entityId: string, content: string) => Promise<void>;
  onDeleteObservation: (obsId: string) => Promise<void>;
  onCreateRelation: (from: string, to: string, relationType: string, weight: number) => Promise<void>;
  onDeleteRelation: (relId: string) => Promise<void>;
  onAttachContext: (entity: MemoryEntity) => Promise<void>;
  onDiscussEntity: (entity: MemoryEntity) => Promise<void>;
  onOpenSourceFile: (path: string) => Promise<void>;
}

export const InspectorDrawer: React.FC<InspectorDrawerProps> = ({
  entity,
  allEntities,
  relations,
  caps,
  canBack,
  canForward,
  activeProjectFilter = 'all',
  onFocusProject,
  onBack,
  onForward,
  onClose,
  onSelectEntity,
  onUpdateEntity,
  onDeleteEntity,
  onAddObservation,
  onDeleteObservation,
  onCreateRelation,
  onDeleteRelation,
  onAttachContext,
  onDiscussEntity,
  onOpenSourceFile,
}) => {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(entity.name);
  const [entityType, setEntityType] = useState<EntityType>(entity.entityType);
  const [project, setProject] = useState(entity.project);
  const [summary, setSummary] = useState(entity.summary);
  const [importance, setImportance] = useState(entity.importance);
  const [status, setStatus] = useState<EntityStatus>(entity.status);
  const [tagsInput, setTagsInput] = useState(entity.tags.join(', '));

  const [newObs, setNewObs] = useState('');
  const [newRelTarget, setNewRelTarget] = useState('');
  const [newRelType, setNewRelType] = useState<string>('RELATES_TO');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setEditing(false);
    setConfirmDelete(false);
    setName(entity.name);
    setEntityType(entity.entityType);
    setProject(entity.project);
    setSummary(entity.summary);
    setImportance(entity.importance);
    setStatus(entity.status);
    setTagsInput(entity.tags.join(', '));
    setNewObs('');
  }, [entity.id, entity.updatedAt]);

  useEffect(() => {
    if (!confirmDelete) return;
    const t = window.setTimeout(() => setConfirmDelete(false), 3200);
    return () => window.clearTimeout(t);
  }, [confirmDelete]);

  const meta = ENTITY_TYPE_META[entity.entityType] ?? ENTITY_TYPE_META.concept;
  const entityMap = new Map(allEntities.map((e) => [e.id, e]));
  const outRels = relations.filter((r) => r.fromId === entity.id);
  const inRels = relations.filter((r) => r.toId === entity.id);
  const otherEntities = allEntities.filter((e) => e.id !== entity.id);

  const handleSave = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onUpdateEntity({
        id: entity.id,
        name: name.trim(),
        entityType,
        project: project.trim() || '__global__',
        summary: summary.trim(),
        importance,
        status,
        tags: tagsInput
          .split(/[,，\s]+/)
          .map((t) => t.trim())
          .filter(Boolean),
      });
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  const handleQuickTogglePin = async () => {
    setBusy(true);
    try {
      await onUpdateEntity({
        id: entity.id,
        name: entity.name,
        status: entity.status === 'pinned' ? 'active' : 'pinned',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleQuickArchive = async () => {
    setBusy(true);
    try {
      await onUpdateEntity({
        id: entity.id,
        name: entity.name,
        status: entity.status === 'archived' ? 'active' : 'archived',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAddObs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newObs.trim()) return;
    setBusy(true);
    try {
      await onAddObservation(entity.id, newObs.trim());
      setNewObs('');
    } finally {
      setBusy(false);
    }
  };

  const handleAddRel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRelTarget) return;
    setBusy(true);
    try {
      await onCreateRelation(entity.id, newRelTarget, newRelType, 0.75);
      setNewRelTarget('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="ma-drawer">
      <div className="ma-drawer-head">
        <div className="ma-drawer-top">
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <button
              className="ma-btn ma-btn-icon"
              disabled={!canBack}
              onClick={onBack}
              title="后退到上一个查看的节点"
            >
              <ArrowLeft size={13} />
            </button>
            <button
              className="ma-btn ma-btn-icon"
              disabled={!canForward}
              onClick={onForward}
              title="前进"
            >
              <ArrowRight size={13} />
            </button>
            <span
              className="ma-badge"
              style={{
                color: meta.color,
                background: `${meta.color}1f`,
                borderColor: `${meta.color}48`,
              }}
            >
              {meta.label}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              className="ma-btn ma-btn-icon"
              onClick={handleQuickTogglePin}
              disabled={busy}
              title={entity.status === 'pinned' ? '取消置顶' : '置顶核心记忆'}
              style={{ color: entity.status === 'pinned' ? '#fbbf24' : undefined }}
            >
              <Pin size={13} />
            </button>
            <button
              className="ma-btn ma-btn-icon"
              onClick={() => setEditing((v) => !v)}
              title="编辑节点属性"
            >
              <Edit3 size={13} />
            </button>
            <button
              className="ma-btn ma-btn-icon"
              onClick={handleQuickArchive}
              disabled={busy}
              title={entity.status === 'archived' ? '恢复活跃' : '归档此记忆'}
            >
              <Archive size={13} />
            </button>
            {confirmDelete ? (
              <button
                className="ma-btn ma-btn-danger-solid"
                onClick={() => {
                  setConfirmDelete(false);
                  void onDeleteEntity(entity.id);
                }}
                disabled={busy}
                title="再次点击将永久删除此记忆节点"
              >
                <Trash2 size={12} />
                确认删除
              </button>
            ) : (
              <button
                className="ma-btn ma-btn-icon ma-btn-danger"
                onClick={() => setConfirmDelete(true)}
                disabled={busy}
                title="删除此记忆节点（需二次确认）"
              >
                <Trash2 size={13} />
              </button>
            )}
            <button className="ma-btn ma-btn-icon" onClick={onClose} title="关闭详情抽屉">
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="ma-drawer-title">{entity.name}</div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            fontSize: 11,
            color: 'var(--ma-text-muted)',
          }}
        >
          <span>项目: {entity.project === '__global__' ? '全局' : entity.project}</span>
          <span>· {'★'.repeat(entity.importance)}</span>
          <span>· {entity.accessCount} 次召回</span>
          <span>· {entity.status}</span>
        </div>

        {/* Antigravity Native Collaboration & Project Focus Bar */}
        {(caps.updateModelContext || caps.message || entity.sourcePath || onFocusProject) && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
            {onFocusProject && (
              <button
                className="ma-btn"
                style={{ fontSize: 11, height: 27 }}
                onClick={() => onFocusProject(entity.project)}
                title={
                  activeProjectFilter === canonicalRootProject(entity.project)
                    ? '返回全局星图'
                    : '聚焦展开该项目下的全部核心节点'
                }
              >
                <Crosshair size={12} />
                {activeProjectFilter === canonicalRootProject(entity.project) ? '返回全局' : '聚焦项目'}
              </button>
            )}
            {caps.updateModelContext && (
              <button
                className="ma-btn ma-btn-primary"
                style={{ flex: 1, fontSize: 11, height: 27 }}
                onClick={() => onAttachContext(entity)}
              >
                <Sparkles size={12} />
                注入下次提问
              </button>
            )}
            {caps.message && (
              <button
                className="ma-btn"
                style={{ flex: 1, fontSize: 11, height: 27 }}
                onClick={() => onDiscussEntity(entity)}
              >
                <MessageSquarePlus size={12} />
                讨论
              </button>
            )}
            {entity.sourcePath && caps.connected && (
              <button
                className="ma-btn"
                style={{ fontSize: 11, height: 27 }}
                onClick={() => onOpenSourceFile(entity.sourcePath!)}
                title={entity.sourcePath}
              >
                <ExternalLink size={12} />
                源文件
              </button>
            )}
          </div>
        )}
      </div>

      <div className="ma-drawer-body">
        {/* Edit Mode Form */}
        {editing ? (
          <div className="ma-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="ma-form-row">
              <label>节点名称</label>
              <input className="ma-input" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="ma-form-grid">
              <div className="ma-form-row">
                <label>类型</label>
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
                <label>重要度 (1-5)</label>
                <CleanSelect
                  value={String(importance)}
                  onChange={(v) => setImportance(Number(v))}
                  options={[5, 4, 3, 2, 1].map((n) => ({
                    value: String(n),
                    label: `${'★'.repeat(n)} (${n})`,
                  }))}
                />
              </div>
            </div>
            <div className="ma-form-grid">
              <div className="ma-form-row">
                <label>所属项目</label>
                <input
                  className="ma-input"
                  value={project}
                  onChange={(e) => setProject(e.target.value)}
                />
              </div>
              <div className="ma-form-row">
                <label>状态</label>
                <CleanSelect
                  value={status}
                  onChange={(v) => setStatus(v as EntityStatus)}
                  options={[
                    { value: 'pinned', label: '置顶 (pinned)', dot: '#fbbf24' },
                    { value: 'active', label: '活跃 (active)', dot: '#34d399' },
                    { value: 'archived', label: '归档 (archived)', dot: '#94a3b8' },
                  ]}
                />
              </div>
            </div>
            <div className="ma-form-row">
              <label>摘要说明</label>
              <textarea
                className="ma-textarea"
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
              />
            </div>
            <div className="ma-form-row">
              <label>标签（逗号分隔）</label>
              <input
                className="ma-input"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
              />
            </div>
            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
              <button className="ma-btn" onClick={() => setEditing(false)}>
                取消
              </button>
              <button className="ma-btn ma-btn-primary" disabled={busy} onClick={handleSave}>
                <Save size={12} />
                保存修改
              </button>
            </div>
          </div>
        ) : (
          <>
            {entity.summary && (
              <div className="ma-card" style={{ color: 'var(--ma-text-secondary)', fontSize: 12 }}>
                {entity.summary}
              </div>
            )}
            {entity.tags.length > 0 && (
              <div className="ma-tags-wrap">
                {entity.tags.map((t) => (
                  <span key={t} className="ma-tag">
                    #{t}
                  </span>
                ))}
              </div>
            )}
          </>
        )}

        {/* Observations CRUD */}
        <div>
          <div className="ma-section-title">
            <span>结构化观察记录 ({entity.observations.length || entity.observationCount || 0})</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {entity.observations.map((o) => (
              <div key={o.id} className="ma-obs-item">
                <span style={{ flex: 1 }}>{o.content}</span>
                <button
                  className="ma-search-clear"
                  style={{ position: 'static', transform: 'none' }}
                  onClick={() => onDeleteObservation(o.id)}
                  title="删除此观察"
                >
                  <X size={12} />
                </button>
              </div>
            ))}
            {entity.observations.length === 0 && (
              <div style={{ fontSize: 11, color: 'var(--ma-text-muted)' }}>暂无观察记录</div>
            )}
            <form onSubmit={handleAddObs} style={{ display: 'flex', gap: 5, marginTop: 4 }}>
              <input
                className="ma-input"
                placeholder="追加新的观察、参数或避坑事实…"
                value={newObs}
                onChange={(e) => setNewObs(e.target.value)}
              />
              <button className="ma-btn ma-btn-primary" type="submit" disabled={busy || !newObs.trim()}>
                <Plus size={13} />
              </button>
            </form>
          </div>
        </div>

        {/* Relations CRUD */}
        <div>
          <div className="ma-section-title">
            <span>突触关系连接 ({outRels.length + inRels.length})</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {outRels.map((r) => {
              const target = entityMap.get(r.toId);
              return (
                <div key={r.id} className="ma-rel-item">
                  <button
                    className="ma-rel-link"
                    onClick={() => target && onSelectEntity(target)}
                  >
                    <span className="ma-rel-tag">→ {r.relationType}</span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.toName}
                    </span>
                  </button>
                  <button
                    className="ma-search-clear"
                    style={{ position: 'static', transform: 'none' }}
                    onClick={() => onDeleteRelation(r.id)}
                    title="断开关系"
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}
            {inRels.map((r) => {
              const src = entityMap.get(r.fromId);
              return (
                <div key={r.id} className="ma-rel-item">
                  <button
                    className="ma-rel-link"
                    onClick={() => src && onSelectEntity(src)}
                  >
                    <span className="ma-rel-tag" style={{ opacity: 0.85 }}>
                      ← {r.relationType}
                    </span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.fromName}
                    </span>
                  </button>
                  <button
                    className="ma-search-clear"
                    style={{ position: 'static', transform: 'none' }}
                    onClick={() => onDeleteRelation(r.id)}
                    title="断开关系"
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}

            <form
              onSubmit={handleAddRel}
              style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}
              className="ma-card"
            >
              <div style={{ fontSize: 11, color: 'var(--ma-text-muted)', display: 'flex', alignItems: 'center', gap: 4 }}>
                <Link2 size={12} /> 建立新突触连线
              </div>
              <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                <CleanSelect
                  value={newRelType}
                  onChange={setNewRelType}
                  style={{ width: 118, flexShrink: 0 }}
                  minMenuWidth={150}
                  options={RELATION_TYPES.map((rt) => ({ value: rt, label: rt }))}
                />
                <CleanSelect
                  value={newRelTarget}
                  onChange={setNewRelTarget}
                  placeholder="选择目标记忆节点…"
                  style={{ flex: 1, minWidth: 0 }}
                  minMenuWidth={220}
                  options={otherEntities.map((e) => ({
                    value: e.id,
                    label: e.name,
                    dot: ENTITY_TYPE_META[e.entityType]?.color,
                  }))}
                />
                <button
                  className="ma-btn ma-btn-primary"
                  type="submit"
                  disabled={busy || !newRelTarget}
                >
                  <Plus size={13} />
                </button>
              </div>
            </form>
          </div>
        </div>

        {/* Metadata footer */}
        <div style={{ fontSize: 10, color: 'var(--ma-text-muted)', fontFamily: 'var(--ma-mono)', lineHeight: 1.7 }}>
          <div>ID: {entity.id}</div>
          <div>来源: {entity.source}</div>
          {entity.sourcePath && <div style={{ wordBreak: 'break-all' }}>路径: {entity.sourcePath}</div>}
          <div>更新: {new Date(entity.updatedAt).toLocaleString('zh-CN')}</div>
        </div>
      </div>
    </aside>
  );
};
