import React, { useEffect, useMemo, useState } from 'react';
import { ENTITY_TYPE_META, type GraphStats, type MemoryEntity, type MemoryRelation } from '../../shared/types';

interface AnalyticsViewProps {
  entities: MemoryEntity[];
  relations: MemoryRelation[];
  stats: GraphStats;
  appearance: 'dark' | 'light';
  onJumpToEntity: (entityId: string) => void;
  onJumpToType: (type: string) => void;
  onJumpToProject: (project: string) => void;
}

const DAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const DAYS_SHORT = ['日', '一', '二', '三', '四', '五', '六'];

const HEAT_COLORS = {
  dark: ['#171c26', '#13384a', '#165e7e', '#1f8fc0', '#4cc3f7'],
  light: ['#eff2f6', '#cde7f9', '#82c5f2', '#2d8bd4', '#165fa1'],
};

interface HeatHover {
  day: number;
  hour: number;
  count: number;
  anchorX: number;
  anchorTop: number;
  anchorBottom: number;
}

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  entities,
  relations,
  stats,
  appearance,
  onJumpToEntity,
  onJumpToType,
  onJumpToProject,
}) => {
  const [heatHover, setHeatHover] = useState<HeatHover | null>(null);
  const [hoverLevel, setHoverLevel] = useState<number | null>(null);

  useEffect(() => {
    const clear = () => setHeatHover(null);
    window.addEventListener('scroll', clear, true);
    return () => window.removeEventListener('scroll', clear, true);
  }, []);

  const heatPalette = HEAT_COLORS[appearance];

  const { maxHeat, getHeatLevel, totalHeatEvents } = useMemo(() => {
    let maxV = 0;
    let total = 0;
    for (const row of stats.heatmap) {
      for (const v of row) {
        if (v > maxV) maxV = v;
        total += v;
      }
    }
    const scale = Math.max(maxV, 1);
    const fn = (v: number): 0 | 1 | 2 | 3 | 4 => {
      if (v <= 0) return 0;
      const r = Math.sqrt(v / scale);
      if (r >= 0.82) return 4;
      if (r >= 0.56) return 3;
      if (r >= 0.32) return 2;
      return 1;
    };
    return { maxHeat: maxV, getHeatLevel: fn, totalHeatEvents: total };
  }, [stats.heatmap]);

  const degMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of relations) {
      m.set(r.fromId, (m.get(r.fromId) ?? 0) + 1);
      m.set(r.toId, (m.get(r.toId) ?? 0) + 1);
    }
    return m;
  }, [relations]);

  const topHubs = useMemo(
    () =>
      [...entities]
        .sort((a, b) => {
          const sa = (degMap.get(a.id) ?? 0) * 2 + a.importance * 3 + a.accessCount;
          const sb = (degMap.get(b.id) ?? 0) * 2 + b.importance * 3 + b.accessCount;
          return sb - sa;
        })
        .slice(0, 8),
    [entities, degMap]
  );

  const typeRows = useMemo(
    () => Object.entries(stats.typeCounts).sort((a, b) => b[1] - a[1]),
    [stats.typeCounts]
  );
  const maxType = Math.max(...typeRows.map((x) => x[1]), 1);
  const maxProj = Math.max(...stats.projects.map((x) => x.count), 1);

  // Non-occluding tooltip geometry for heatmap cells
  const heatTipPos = useMemo(() => {
    if (!heatHover) return null;
    const W = 154;
    const GAP = 10;
    const place: 'top' | 'bottom' = heatHover.anchorTop >= 70 ? 'top' : 'bottom';
    const left = Math.max(10, Math.min(heatHover.anchorX - W / 2, window.innerWidth - W - 10));
    const arrowLeft = Math.max(12, Math.min(W - 12, heatHover.anchorX - left));
    const top = place === 'top' ? heatHover.anchorTop - GAP : heatHover.anchorBottom + GAP;
    return { left, top, place, arrowLeft };
  }, [heatHover]);

  return (
    <div className="ma-analytics">
      <div className="ma-kpi-grid">
        <div className="ma-kpi-card">
          <span className="ma-kpi-label">记忆神经元总数</span>
          <span className="ma-kpi-val">{stats.entityCount}</span>
        </div>
        <div className="ma-kpi-card">
          <span className="ma-kpi-label">结构化观察条目</span>
          <span className="ma-kpi-val">{stats.observationCount}</span>
        </div>
        <div className="ma-kpi-card">
          <span className="ma-kpi-label">突触关系连接</span>
          <span className="ma-kpi-val">{stats.relationCount}</span>
        </div>
        <div className="ma-kpi-card">
          <span className="ma-kpi-label">置顶核心记忆</span>
          <span className="ma-kpi-val" style={{ color: '#d97706' }}>
            {stats.pinnedCount}
          </span>
        </div>
        <div className="ma-kpi-card">
          <span className="ma-kpi-label">累计检索与召回</span>
          <span className="ma-kpi-val" style={{ color: 'var(--ma-accent)' }}>
            {stats.totalRecalls}
          </span>
        </div>
      </div>

      {/* Crisp Non-Stretched 7x24 Activity Heatmap Card */}
      <div className="ma-card ma-heat-card">
        <div className="ma-section-title" style={{ marginBottom: 12 }}>
          <span>记忆活跃时段热力图（7 × 24h）</span>
          <span style={{ fontWeight: 400, letterSpacing: 0, textTransform: 'none', fontSize: 11 }}>
            共记录 {totalHeatEvents} 次写入、同步与召回事件
          </span>
        </div>

        <div className="ma-heat-wrap">
          <div className="ma-heat-grid-outer">
            <div className="ma-heat-hour-axis">
              <span />
              {Array.from({ length: 24 }, (_, hr) => (
                <span key={hr} className="ma-heat-hour-lbl">
                  {hr % 3 === 0 ? `${hr}h` : ''}
                </span>
              ))}
            </div>

            {DAYS_SHORT.map((dayLbl, dIdx) => (
              <div key={dayLbl} className="ma-heat-row">
                <span className="ma-heat-day-lbl">{dayLbl}</span>
                {Array.from({ length: 24 }, (_, hr) => {
                  const val = stats.heatmap[dIdx]?.[hr] ?? 0;
                  const lvl = getHeatLevel(val);
                  const dimmed = hoverLevel !== null && hoverLevel !== lvl;
                  return (
                    <button
                      key={hr}
                      type="button"
                      className={`ma-heat-cell ${dimmed ? 'dimmed' : ''}`}
                      style={{ background: heatPalette[lvl] }}
                      onMouseEnter={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        setHeatHover({
                          day: dIdx,
                          hour: hr,
                          count: val,
                          anchorX: rect.left + rect.width / 2,
                          anchorTop: rect.top,
                          anchorBottom: rect.bottom,
                        });
                      }}
                      onMouseLeave={() => setHeatHover(null)}
                      aria-label={`${DAYS_ZH[dIdx]} ${hr}:00 ${val}次`}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </div>

        <div className="ma-heat-footer">
          <span>峰值时段：{maxHeat} 次 / 小时</span>
          <div className="ma-heat-legend">
            <span>少</span>
            {heatPalette.map((col, i) => (
              <button
                key={i}
                type="button"
                className={`ma-heat-leg-sq ${hoverLevel === i ? 'active' : ''}`}
                style={{ background: col }}
                onMouseEnter={() => setHoverLevel(i)}
                onMouseLeave={() => setHoverLevel(null)}
              />
            ))}
            <span>多</span>
          </div>
        </div>
      </div>

      <div className="ma-analytics-grid">
        {/* Entity Type Distribution */}
        <div className="ma-card">
          <div className="ma-section-title" style={{ marginBottom: 10 }}>
            <span>记忆类型分布</span>
            <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>点击联动筛图</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
            {typeRows.map(([type, count]) => {
              const meta = ENTITY_TYPE_META[type as keyof typeof ENTITY_TYPE_META] ?? ENTITY_TYPE_META.concept;
              return (
                <div
                  key={type}
                  onClick={() => onJumpToType(type)}
                  className="ma-bar-item"
                >
                  <span style={{ width: 68, fontSize: 12, color: 'var(--ma-text-secondary)' }}>
                    {meta.label}
                  </span>
                  <div className="ma-bar-track">
                    <div
                      className="ma-bar-fill"
                      style={{
                        width: `${Math.max(4, (count / maxType) * 100)}%`,
                        background: meta.color,
                      }}
                    />
                  </div>
                  <span className="ma-bar-num">{count}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Project Coverage */}
        <div className="ma-card">
          <div className="ma-section-title" style={{ marginBottom: 10 }}>
            <span>项目记忆覆盖</span>
            <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>点击过滤项目</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
            {stats.projects.map((p) => (
              <div
                key={p.name}
                onClick={() => onJumpToProject(p.name)}
                className="ma-bar-item"
              >
                <span
                  style={{
                    width: 112,
                    fontSize: 12,
                    color: 'var(--ma-text-secondary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {p.name === '__global__' ? '全局共享记忆' : p.name}
                </span>
                <div className="ma-bar-track">
                  <div
                    className="ma-bar-fill"
                    style={{
                      width: `${Math.max(4, (p.count / maxProj) * 100)}%`,
                      background: heatPalette[3],
                    }}
                  />
                </div>
                <span className="ma-bar-num">{p.count}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="ma-analytics-grid">
        {/* Top Core Hubs */}
        <div className="ma-card">
          <div className="ma-section-title" style={{ marginBottom: 10 }}>
            <span>核心记忆枢纽 Top 8</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {topHubs.map((e) => {
              const meta = ENTITY_TYPE_META[e.entityType];
              const deg = degMap.get(e.id) ?? 0;
              return (
                <button
                  key={e.id}
                  className="ma-rel-item ma-row-hover"
                  onClick={() => onJumpToEntity(e.id)}
                  style={{ cursor: 'pointer', width: '100%', textAlign: 'left', color: 'var(--ma-text)' }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flex: 1 }}>
                    <span className="ma-chip-dot" style={{ background: meta?.color }} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {e.name}
                    </span>
                  </span>
                  <span style={{ fontFamily: 'var(--ma-mono)', fontSize: 11, color: 'var(--ma-text-muted)', flexShrink: 0 }}>
                    ★{e.importance} · {deg}连 · {e.accessCount}召回
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Recent Timeline Stream */}
        <div className="ma-card">
          <div className="ma-section-title" style={{ marginBottom: 10 }}>
            <span>记忆沉淀与召回时间流</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 310, overflowY: 'auto' }}>
            {stats.recentActivities.slice(0, 18).map((a) => (
              <div
                key={a.id}
                className={`ma-rel-item ${a.entityId ? 'ma-row-hover' : ''}`}
                style={{ cursor: a.entityId ? 'pointer' : 'default' }}
                onClick={() => a.entityId && onJumpToEntity(a.entityId)}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                  <span className="ma-rel-tag">{a.action}</span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {a.entityName ? `${a.entityName} — ` : ''}
                    {a.detail}
                  </span>
                </span>
                <span style={{ fontFamily: 'var(--ma-mono)', fontSize: 10, color: 'var(--ma-text-muted)', flexShrink: 0 }}>
                  {new Date(a.createdAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Non-Occluding Anchored Heatmap Tooltip */}
      {heatHover && heatTipPos && (
        <div
          className="ma-heat-tip"
          style={{
            left: heatTipPos.left,
            top: heatTipPos.top,
            transform: heatTipPos.place === 'top' ? 'translateY(-100%)' : 'none',
          }}
        >
          <span
            className={`ma-heat-tip-arrow ${heatTipPos.place}`}
            style={{ left: heatTipPos.arrowLeft }}
          />
          <div style={{ fontSize: 11, color: 'var(--ma-text-muted)' }}>
            {DAYS_ZH[heatHover.day]} · {String(heatHover.hour).padStart(2, '0')}:00
          </div>
          <div style={{ fontSize: 13, fontWeight: 600, fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>
            {heatHover.count > 0 ? `${heatHover.count} 次活跃记录` : '该时段无活跃'}
          </div>
        </div>
      )}
    </div>
  );
};
