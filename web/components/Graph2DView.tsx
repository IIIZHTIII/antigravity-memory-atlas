import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as d3 from 'd3';
import { Maximize2, SlidersHorizontal, Tag, ZoomIn, ZoomOut } from 'lucide-react';
import { ENTITY_TYPE_META, type MemoryEntity, type MemoryRelation, type UiPrefs } from '../../shared/types';

interface Graph2DViewProps {
  entities: MemoryEntity[];
  relations: MemoryRelation[];
  selectedId: string | null;
  highlightIds: Set<string>;
  appearance: 'dark' | 'light';
  initialShowEdgeLabels?: boolean;
  onPrefsChange?: (patch: UiPrefs) => void;
  onSelect: (entity: MemoryEntity | null) => void;
}

interface SimNode extends d3.SimulationNodeDatum {
  id: string;
  entity: MemoryEntity;
  degree: number;
  radius: number;
  pinnedByDrag: boolean;
  // Smooth animated visual states (decoupled from physics!)
  animAlpha: number;
  animScale: number;
}

interface SimLink extends d3.SimulationLinkDatum<SimNode> {
  id: string;
  source: SimNode | string;
  target: SimNode | string;
  relation: MemoryRelation;
  curveIndex: number;
  curveTotal: number;
}

interface HoverAnchor {
  entity: MemoryEntity;
  pinnedByDrag: boolean;
  anchorX: number;
  anchorTop: number;
  anchorBottom: number;
}

// Unified minimalist high-clarity palette matching Brain3DView
const NODE_COLORS_LIGHT: Record<string, string> = {
  project: '#d97706',
  decision: '#0284c7',
  pitfall: '#dc2626',
  preference: '#059669',
  paper: '#7c3aed',
  concept: '#4f46e5',
  tool: '#475569',
  rule: '#db2777',
  artifact: '#0d9488',
  person: '#ca8a04',
};

const NODE_COLORS_DARK: Record<string, string> = {
  project: '#f59e0b',
  decision: '#38bdf8',
  pitfall: '#f87171',
  preference: '#34d399',
  paper: '#a78bfa',
  concept: '#818cf8',
  tool: '#94a3b8',
  rule: '#f472b6',
  artifact: '#2dd4bf',
  person: '#facc15',
};

const GOLDEN = 2.399963229;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

export const Graph2DView: React.FC<Graph2DViewProps> = ({
  entities,
  relations,
  selectedId,
  highlightIds,
  appearance,
  initialShowEdgeLabels = true,
  onPrefsChange,
  onSelect,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [linkDistance, setLinkDistance] = useState(135);
  const [chargeStrength, setChargeStrength] = useState(-420);
  const [showEdgeLabels, setShowEdgeLabels] = useState(initialShowEdgeLabels);
  const [showPhysics, setShowPhysics] = useState(false);
  const [hovered, setHovered] = useState<HoverAnchor | null>(null);

  useEffect(() => { setShowEdgeLabels(initialShowEdgeLabels); }, [initialShowEdgeLabels]);

  // Refs for visual-only state so clicking/selecting/toggling NEVER restarts simulation!
  const selectedIdRef = useRef<string | null>(selectedId);
  const highlightIdsRef = useRef<Set<string>>(highlightIds);
  const appearanceRef = useRef<'dark' | 'light'>(appearance);
  const showEdgeLabelsRef = useRef<boolean>(showEdgeLabels);
  const linkDistanceRef = useRef<number>(linkDistance);
  const chargeStrengthRef = useRef<number>(chargeStrength);
  const onSelectRef = useRef(onSelect);

  selectedIdRef.current = selectedId;
  highlightIdsRef.current = highlightIds;
  appearanceRef.current = appearance;
  showEdgeLabelsRef.current = showEdgeLabels;
  linkDistanceRef.current = linkDistance;
  chargeStrengthRef.current = chargeStrength;
  onSelectRef.current = onSelect;

  // Persistent node coordinate cache across filter/data updates
  const posCacheRef = useRef<Map<string, { x: number; y: number; fx?: number | null; fy?: number | null; pinnedByDrag?: boolean }>>(
    new Map()
  );
  const simRef = useRef<d3.Simulation<SimNode, SimLink> | null>(null);
  const nodesRef = useRef<SimNode[]>([]);
  const linksRef = useRef<SimLink[]>([]);
  const hoveredIdRef = useRef<string | null>(null);

  // Camera state (pan relative to canvas center + smooth zoom animation)
  const camRef = useRef({
    panX: 0,
    panY: 0,
    zoom: 1,
    animTo: null as null | { panX: number; panY: number; zoom: number },
    initialized: false,
  });

  // Wake callback ref so visual state changes trigger smooth redraw without resetting physics
  const wakeRenderRef = useRef<() => void>(() => {});
  const fitViewRef = useRef<(animate?: boolean) => void>(() => {});

  // Structural key so simulation ONLY rebuilds when actual entity IDs or relation IDs change
  const topologyKey = useMemo(() => {
    const eKey = entities.map((e) => e.id).sort().join(',');
    const rKey = relations.map((r) => `${r.id}:${r.fromId}-${r.toId}`).sort().join(',');
    return `${eKey}||${rKey}`;
  }, [entities, relations]);

  // Keep entity metadata (name, summary, status, importance) fresh without restarting physics!
  useEffect(() => {
    const byId = new Map(entities.map((e) => [e.id, e]));
    for (const n of nodesRef.current) {
      const fresh = byId.get(n.id);
      if (fresh) n.entity = fresh;
    }
    wakeRenderRef.current();
  }, [entities]);

  // Visual-only state changes: NEVER touch physics, just smoothly re-render!
  useEffect(() => {
    wakeRenderRef.current();
  }, [selectedId, highlightIds, appearance, showEdgeLabels]);

  // Physics slider changes: smoothly update existing forces in place without scrambling layout!
  useEffect(() => {
    const sim = simRef.current;
    if (!sim) return;
    const linkForce = sim.force('link') as d3.ForceLink<SimNode, SimLink> | undefined;
    if (linkForce) linkForce.distance(linkDistance);
    const chargeForce = sim.force('charge') as d3.ForceManyBody<SimNode> | undefined;
    if (chargeForce) chargeForce.strength(chargeStrength);
    sim.alpha(0.32).restart();
    wakeRenderRef.current();
  }, [linkDistance, chargeStrength]);

  // Build / update topology ONLY when entity IDs or relation IDs actually change
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Save current node positions into cache before updating topology
    for (const old of nodesRef.current) {
      if (
        typeof old.x === 'number' &&
        typeof old.y === 'number' &&
        Number.isFinite(old.x) &&
        Number.isFinite(old.y)
      ) {
        posCacheRef.current.set(old.id, {
          x: old.x,
          y: old.y,
          fx: old.fx,
          fy: old.fy,
          pinnedByDrag: old.pinnedByDrag,
        });
      }
    }

    let width = Math.max(wrap.clientWidth, 320);
    let height = Math.max(wrap.clientHeight, 320);
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let rafId = 0;
    let simActive = false;

    const wakeRender = () => {
      if (rafId === 0) rafId = requestAnimationFrame(drawFrame);
    };
    wakeRenderRef.current = wakeRender;

    const resizeCanvas = () => {
      const nextW = Math.max(wrap.clientWidth, 120);
      const nextH = Math.max(wrap.clientHeight, 120);
      const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetBW = Math.round(nextW * nextDpr);
      const targetBH = Math.round(nextH * nextDpr);
      width = nextW;
      height = nextH;
      dpr = nextDpr;
      if (canvas.width !== targetBW || canvas.height !== targetBH) {
        canvas.width = targetBW;
        canvas.height = targetBH;
      }
      wakeRender();
    };

    const degMap = new Map<string, number>();
    for (const r of relations) {
      degMap.set(r.fromId, (degMap.get(r.fromId) ?? 0) + 1);
      degMap.set(r.toId, (degMap.get(r.toId) ?? 0) + 1);
    }

    // Group initial deterministic coordinates around project hubs so even fresh layouts settle calmly
    const projectIndices = Array.from(new Set(entities.map((e) => e.project))).sort();
    let reusedCount = 0;

    const nodes: SimNode[] = entities.map((e, idx) => {
      const deg = degMap.get(e.id) ?? 0;
      const imp = Number.isFinite(e.importance) ? e.importance : 3;
      const radius =
        e.entityType === 'project'
          ? 18 + Math.min(deg, 10) * 1.0
          : 9.5 + imp * 1.45 + Math.min(deg, 8) * 0.55;
      const cached = posCacheRef.current.get(e.id);
      if (cached) {
        reusedCount++;
        return {
          id: e.id,
          entity: e,
          degree: deg,
          radius,
          x: cached.x,
          y: cached.y,
          fx: cached.fx ?? null,
          fy: cached.fy ?? null,
          pinnedByDrag: !!cached.pinnedByDrag,
          animAlpha: e.status === 'archived' ? 0.45 : 1,
          animScale: 1,
        };
      }
      const pIdx = Math.max(0, projectIndices.indexOf(e.project));
      const pAng = (pIdx / Math.max(projectIndices.length, 1)) * Math.PI * 2;
      const pRing = projectIndices.length > 1 ? 150 : 0;
      const localAng = idx * GOLDEN;
      const localR = e.entityType === 'project' ? 12 : 42 + (idx % 5) * 20;
      return {
        id: e.id,
        entity: e,
        degree: deg,
        radius,
        x: Math.cos(pAng) * pRing + Math.cos(localAng) * localR,
        y: Math.sin(pAng) * pRing + Math.sin(localAng) * localR,
        pinnedByDrag: false,
        animAlpha: e.status === 'archived' ? 0.45 : 1,
        animScale: 1,
      };
    });

    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const pairTotals = new Map<string, number>();
    for (const r of relations) {
      if (!nodeById.has(r.fromId) || !nodeById.has(r.toId)) continue;
      const key = [r.fromId, r.toId].sort().join('::');
      pairTotals.set(key, (pairTotals.get(key) ?? 0) + 1);
    }

    const pairSeen = new Map<string, number>();
    const links: SimLink[] = [];
    for (const r of relations) {
      if (!nodeById.has(r.fromId) || !nodeById.has(r.toId)) continue;
      const key = [r.fromId, r.toId].sort().join('::');
      const idx = pairSeen.get(key) ?? 0;
      pairSeen.set(key, idx + 1);
      links.push({
        id: r.id,
        source: r.fromId,
        target: r.toId,
        relation: r,
        curveIndex: idx,
        curveTotal: pairTotals.get(key) ?? 1,
      });
    }

    // Create headless D3 force simulation (NO automatic flying on click!)
    const simulation = d3
      .forceSimulation<SimNode>(nodes)
      .force(
        'link',
        d3
          .forceLink<SimNode, SimLink>(links)
          .id((d) => d.id)
          .distance(linkDistanceRef.current)
      )
      .force('charge', d3.forceManyBody<SimNode>().strength(chargeStrengthRef.current))
      .force('x', d3.forceX<SimNode>(0).strength(0.045))
      .force('y', d3.forceY<SimNode>(0).strength(0.045))
      .force('collide', d3.forceCollide<SimNode>().radius((d) => d.radius + 18).iterations(2))
      .velocityDecay(0.45)
      .alphaDecay(0.045)
      .stop();

    // Synchronously pre-settle BEFORE first frame so the graph opens calm and balanced!
    if (nodes.length > 0) {
      const preTicks = reusedCount === 0 ? 180 : reusedCount < nodes.length ? 70 : 0;
      if (preTicks > 0) {
        simulation.alpha(reusedCount === 0 ? 1.0 : 0.4);
        for (let i = 0; i < preTicks; i++) simulation.tick();
        simulation.alpha(0);
      }
    }

    simRef.current = simulation;
    nodesRef.current = nodes;
    linksRef.current = links;

    const fitView = (animate = false) => {
      if (nodes.length === 0) return;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const n of nodes) {
        const x = n.x ?? 0;
        const y = n.y ?? 0;
        minX = Math.min(minX, x - n.radius - 36);
        maxX = Math.max(maxX, x + n.radius + 36);
        minY = Math.min(minY, y - n.radius - 28);
        maxY = Math.max(maxY, y + n.radius + 38);
      }
      const bw = Math.max(maxX - minX, 160);
      const bh = Math.max(maxY - minY, 160);
      const pad = 52;
      const targetZoom = clamp(Math.min((width - pad * 2) / bw, (height - pad * 2) / bh), 0.35, 1.35);
      const midX = (minX + maxX) * 0.5;
      const midY = (minY + maxY) * 0.5;
      const targetPanX = -midX * targetZoom;
      const targetPanY = -midY * targetZoom;
      if (!Number.isFinite(targetZoom) || !Number.isFinite(targetPanX) || !Number.isFinite(targetPanY)) return;

      if (animate) {
        camRef.current.animTo = { panX: targetPanX, panY: targetPanY, zoom: targetZoom };
      } else {
        camRef.current.panX = targetPanX;
        camRef.current.panY = targetPanY;
        camRef.current.zoom = targetZoom;
        camRef.current.animTo = null;
      }
      wakeRender();
    };
    fitViewRef.current = fitView;

    // Coordinate conversion helpers (world <-> screen)
    const worldToScreen = (wx: number, wy: number) => {
      const cam = camRef.current;
      return {
        sx: width * 0.5 + cam.panX + wx * cam.zoom,
        sy: height * 0.5 + cam.panY + wy * cam.zoom,
      };
    };

    const screenToWorld = (sx: number, sy: number) => {
      const cam = camRef.current;
      return {
        wx: (sx - width * 0.5 - cam.panX) / cam.zoom,
        wy: (sy - height * 0.5 - cam.panY) / cam.zoom,
      };
    };

    const pickNodeAt = (clientX: number, clientY: number): SimNode | null => {
      const rect = canvas.getBoundingClientRect();
      const mx = clientX - rect.left;
      const my = clientY - rect.top;
      const { wx, wy } = screenToWorld(mx, my);
      const padWorld = 6 / camRef.current.zoom;
      // Search top-to-bottom (selected/hubs checked first)
      for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i];
        const dist = Math.hypot(wx - (n.x ?? 0), wy - (n.y ?? 0));
        if (dist <= n.radius + padWorld) return n;
      }
      return null;
    };

    // Render loop — runs at silky 60/120fps ONLY while animating or dragging, 0% CPU when idle!
    function drawFrame() {
      rafId = 0;
      if (!ctx) return;
      let needNextFrame = false;

      // Step physics ONLY if actively awakened by drag or slider!
      if (simActive) {
        simulation.tick();
        if (simulation.alpha() < 0.008) {
          simulation.alpha(0);
          simActive = false;
        } else {
          needNextFrame = true;
        }
      }

      // Smooth camera transition (for zoom buttons / fit view)
      const cam = camRef.current;
      if (cam.animTo) {
        cam.panX += (cam.animTo.panX - cam.panX) * 0.16;
        cam.panY += (cam.animTo.panY - cam.panY) * 0.16;
        cam.zoom += (cam.animTo.zoom - cam.zoom) * 0.16;
        if (
          Math.abs(cam.animTo.panX - cam.panX) < 0.5 &&
          Math.abs(cam.animTo.panY - cam.panY) < 0.5 &&
          Math.abs(cam.animTo.zoom - cam.zoom) < 0.004
        ) {
          cam.panX = cam.animTo.panX;
          cam.panY = cam.animTo.panY;
          cam.zoom = cam.animTo.zoom;
          cam.animTo = null;
        } else {
          needNextFrame = true;
        }
      }

      const isLight = appearanceRef.current === 'light';
      const selId = selectedIdRef.current;
      const hlIds = highlightIdsRef.current;
      const hovId = hoveredIdRef.current;
      const showEL = showEdgeLabelsRef.current;
      const palette = isLight ? NODE_COLORS_LIGHT : NODE_COLORS_DARK;

      const activeFocusId = selId ?? hovId;
      const connectedFocus = new Set<string>();
      if (activeFocusId) {
        connectedFocus.add(activeFocusId);
        for (const l of links) {
          if (l.relation.fromId === activeFocusId) connectedFocus.add(l.relation.toId);
          if (l.relation.toId === activeFocusId) connectedFocus.add(l.relation.fromId);
        }
      }

      // Clear & fill HiDPI drafting canvas
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = isLight ? '#f8f9fb' : '#0c0e13';
      ctx.fillRect(0, 0, width, height);

      // Subtle Figma/Obsidian-style dot grid that pans & zooms with the camera
      const baseSpacing = 28;
      const scaledStep = baseSpacing * cam.zoom;
      if (Number.isFinite(scaledStep) && scaledStep >= 10) {
        const step = scaledStep < 16 ? scaledStep * 2 : scaledStep;
        const ox = (((width * 0.5 + cam.panX) % step) + step) % step;
        const oy = (((height * 0.5 + cam.panY) % step) + step) % step;
        if (Number.isFinite(ox) && Number.isFinite(oy) && step >= 10) {
          ctx.fillStyle = isLight ? 'rgba(100, 116, 139, 0.16)' : 'rgba(148, 163, 184, 0.11)';
          for (let x = ox; x < width; x += step) {
            for (let y = oy; y < height; y += step) {
              ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
            }
          }
        }
      }

      // Smoothly update per-node opacity & hover/select scale
      for (const n of nodes) {
        const isSel = selId === n.id;
        const isHov = hovId === n.id;
        const isSearchHit = hlIds.size > 0 && hlIds.has(n.id);
        const isDimmed =
          (selId !== null && !connectedFocus.has(n.id)) ||
          (hlIds.size > 0 && !isSearchHit);

        const targetAlpha = isSel || isHov || isSearchHit
          ? 1
          : isDimmed
            ? 0.18
            : n.entity.status === 'archived'
              ? 0.46
              : 1;
        const targetScale = isSel ? 1.14 : isHov ? 1.1 : isSearchHit ? 1.08 : 1.0;

        if (Math.abs(targetAlpha - n.animAlpha) > 0.004) {
          n.animAlpha += (targetAlpha - n.animAlpha) * 0.2;
          needNextFrame = true;
        } else {
          n.animAlpha = targetAlpha;
        }
        if (Math.abs(targetScale - n.animScale) > 0.003) {
          n.animScale += (targetScale - n.animScale) * 0.22;
          needNextFrame = true;
        } else {
          n.animScale = targetScale;
        }
      }

      // Enter world space transform for ultra-crisp pan & zoom
      ctx.save();
      ctx.translate(width * 0.5 + cam.panX, height * 0.5 + cam.panY);
      ctx.scale(cam.zoom, cam.zoom);

      // 1) Draw Curved Directed Edges (single pass per edge, zero redundant geometry math!)
      const edgeLabelsToDraw: { x: number; y: number; text: string; active: boolean }[] = [];
      ctx.lineCap = 'round';

      for (const l of links) {
        const s = l.source as SimNode;
        const t = l.target as SimNode;
        const sx = s.x ?? 0;
        const sy = s.y ?? 0;
        const tx = t.x ?? 0;
        const ty = t.y ?? 0;
        const dx = tx - sx;
        const dy = ty - sy;
        const dist = Math.hypot(dx, dy) || 1;
        const ux = dx / dist;
        const uy = dy / dist;

        const isRelActive =
          activeFocusId !== null &&
          (l.relation.fromId === activeFocusId || l.relation.toId === activeFocusId);
        const isSearchActive =
          hlIds.size > 0 && (hlIds.has(l.relation.fromId) || hlIds.has(l.relation.toId));
        const isDimmed = (selId !== null && !isRelActive) || (hlIds.size > 0 && !isSearchActive);

        const sPad = s.radius * s.animScale + 2.5;
        const tPad = t.radius * t.animScale + (isRelActive ? 7.5 : 5.5);
        const startX = sx + ux * sPad;
        const startY = sy + uy * sPad;
        const endX = tx - ux * tPad;
        const endY = ty - uy * tPad;

        const curveSign = l.curveIndex % 2 === 0 ? 1 : -1;
        const curveAmp = (l.curveTotal === 1 ? 16 : 22 + l.curveIndex * 18) * curveSign;
        const cx = (startX + endX) * 0.5 - uy * curveAmp;
        const cy = (startY + endY) * 0.5 + ux * curveAmp;

        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.quadraticCurveTo(cx, cy, endX, endY);

        if (isRelActive) {
          ctx.strokeStyle = isLight ? 'rgba(2, 132, 199, 0.88)' : 'rgba(56, 189, 248, 0.9)';
          ctx.lineWidth = 2.1;
        } else if (isSearchActive) {
          ctx.strokeStyle = isLight ? 'rgba(217, 119, 6, 0.72)' : 'rgba(251, 191, 36, 0.75)';
          ctx.lineWidth = 1.7;
        } else if (isDimmed) {
          ctx.strokeStyle = isLight ? 'rgba(100, 116, 139, 0.11)' : 'rgba(148, 163, 184, 0.09)';
          ctx.lineWidth = 0.9;
        } else {
          ctx.strokeStyle = isLight ? 'rgba(71, 85, 105, 0.32)' : 'rgba(148, 178, 214, 0.28)';
          ctx.lineWidth = 1.05 + l.relation.weight * 0.85;
        }
        ctx.stroke();

        // Crisp 2D arrowhead aligned with curve tangent at endpoint
        if (!isDimmed) {
          const tanX = endX - cx;
          const tanY = endY - cy;
          const ang = Math.atan2(tanY, tanX);
          const headLen = isRelActive ? 7.2 : 5.4;
          ctx.beginPath();
          ctx.moveTo(endX, endY);
          ctx.lineTo(endX - headLen * Math.cos(ang - 0.44), endY - headLen * Math.sin(ang - 0.44));
          ctx.lineTo(endX - headLen * Math.cos(ang + 0.44), endY - headLen * Math.sin(ang + 0.44));
          ctx.closePath();
          ctx.fillStyle = isRelActive
            ? isLight
              ? '#0284c7'
              : '#38bdf8'
            : isLight
              ? 'rgba(71, 85, 105, 0.5)'
              : 'rgba(148, 178, 214, 0.46)';
          ctx.fill();
        }

        if (showEL && (isRelActive || (!isDimmed && cam.zoom >= 0.72))) {
          const lx = 0.25 * startX + 0.5 * cx + 0.25 * endX;
          const ly = 0.25 * startY + 0.5 * cy + 0.25 * endY;
          edgeLabelsToDraw.push({ x: lx, y: ly, text: l.relation.relationType, active: isRelActive });
        }
      }

      // 2) Draw Edge Relation Labels (active pills + subtle non-active labels)
      if (edgeLabelsToDraw.length > 0) {
        ctx.font = '500 8.5px "JetBrains Mono", ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const el of edgeLabelsToDraw) {
          if (el.active) {
            const tw = ctx.measureText(el.text).width;
            const bw = tw + 9;
            const bh = 14.5;
            drawRoundedRect(ctx, el.x - bw * 0.5, el.y - bh * 0.5, bw, bh, 4);
            ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(18, 22, 31, 0.92)';
            ctx.fill();
            ctx.strokeStyle = isLight ? 'rgba(2, 132, 199, 0.34)' : 'rgba(56, 189, 248, 0.36)';
            ctx.lineWidth = 0.9;
            ctx.stroke();
            ctx.fillStyle = isLight ? '#0369a1' : '#7dd3fc';
            ctx.fillText(el.text, el.x, el.y + 0.4);
          } else {
            ctx.lineJoin = 'round';
            ctx.lineWidth = 3;
            ctx.strokeStyle = isLight ? 'rgba(248, 249, 251, 0.9)' : 'rgba(12, 14, 19, 0.88)';
            ctx.strokeText(el.text, el.x, el.y);
            ctx.fillStyle = isLight ? 'rgba(71, 85, 105, 0.72)' : 'rgba(148, 175, 208, 0.62)';
            ctx.fillText(el.text, el.x, el.y);
          }
        }
      }

      // 3) Pure Minimalist Crisp Flat Nodes (sorted so focused nodes render on top)
      const bgHex = isLight ? '#f8f9fb' : '#0c0e13';
      const orderedNodes = [...nodes].sort((a, b) => {
        const pa = a.id === selId ? 3 : a.id === hovId ? 2 : a.entity.entityType === 'project' ? 1 : 0;
        const pb = b.id === selId ? 3 : b.id === hovId ? 2 : b.entity.entityType === 'project' ? 1 : 0;
        return pa - pb;
      });

      for (const n of orderedNodes) {
        const x = n.x ?? 0;
        const y = n.y ?? 0;
        const r = n.radius * n.animScale;
        const color = palette[n.entity.entityType] ?? ENTITY_TYPE_META[n.entity.entityType]?.color ?? '#38bdf8';
        const isSel = selId === n.id;
        const isHov = hovId === n.id;
        const isSearchHit = hlIds.size > 0 && hlIds.has(n.id);
        const isHub = n.entity.entityType === 'project';
        const isPinned = n.entity.status === 'pinned';

        ctx.save();
        ctx.globalAlpha = n.animAlpha;

        // Project hub clean thin outer ring
        if (isHub && !isSel) {
          ctx.beginPath();
          ctx.arc(x, y, r + 4.2, 0, Math.PI * 2);
          ctx.strokeStyle = color;
          ctx.globalAlpha = n.animAlpha * 0.42;
          ctx.lineWidth = 1.25;
          ctx.stroke();
          ctx.globalAlpha = n.animAlpha;
        }

        // Pinned dashed orbital ring
        if (isPinned && !isSel) {
          ctx.save();
          ctx.beginPath();
          ctx.setLineDash([3, 3]);
          ctx.arc(x, y, r + 4.5, 0, Math.PI * 2);
          ctx.strokeStyle = isLight ? '#d97706' : '#fbbf24';
          ctx.globalAlpha = n.animAlpha * 0.75;
          ctx.lineWidth = 1.3;
          ctx.stroke();
          ctx.restore();
        }

        // Focus / hover / search ring
        if (isSel || isSearchHit || isHov) {
          const ringColor = isSel
            ? isLight
              ? '#0284c7'
              : '#38bdf8'
            : isSearchHit
              ? '#f59e0b'
              : isLight
                ? '#0f172a'
                : '#f8fafc';
          if (isSel) {
            ctx.beginPath();
            ctx.arc(x, y, r + 9, 0, Math.PI * 2);
            ctx.fillStyle = ringColor;
            ctx.globalAlpha = n.animAlpha * 0.14;
            ctx.fill();
            ctx.globalAlpha = n.animAlpha;
          }
          ctx.beginPath();
          ctx.arc(x, y, r + 4.8, 0, Math.PI * 2);
          ctx.strokeStyle = ringColor;
          ctx.lineWidth = isSel ? 2.1 : 1.65;
          ctx.stroke();
        }

        // Crisp flat solid disc with clean cut-out border
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = bgHex;
        ctx.lineWidth = 2.0;
        ctx.stroke();

        // Hub inner dot
        if (isHub) {
          ctx.beginPath();
          ctx.arc(x, y, Math.max(2.6, r * 0.24), 0, Math.PI * 2);
          ctx.fillStyle = isLight ? '#ffffff' : '#0c0e13';
          ctx.fill();
        }

        // Tiny pin dot if manually fixed by drag
        if (n.pinnedByDrag) {
          ctx.beginPath();
          ctx.arc(x + r * 0.74, y - r * 0.74, 3, 0, Math.PI * 2);
          ctx.fillStyle = isLight ? '#0f172a' : '#f8fafc';
          ctx.fill();
          ctx.strokeStyle = bgHex;
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }

        ctx.restore();
      }

      // 4) Crisp Anti-Overlap Node Labels (priority-sorted so labels never crowd into spaghetti!)
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const labelCandidates = [...orderedNodes].reverse();
      const placedBoxes: { x1: number; y1: number; x2: number; y2: number }[] = [];

      for (const n of labelCandidates) {
        const x = n.x ?? 0;
        const y = n.y ?? 0;
        const r = n.radius * n.animScale;
        const isSel = selId === n.id;
        const isHov = hovId === n.id;
        const isSearchHit = hlIds.size > 0 && hlIds.has(n.id);
        const isHub = n.entity.entityType === 'project';
        const isConn = activeFocusId !== null && connectedFocus.has(n.id);
        const raw = n.entity.name;
        const text = raw.length > 16 ? raw.slice(0, 15) + '…' : raw;

        const isPill = isHub || isSel || isHov;
        const fs = isPill ? 12 : 11.5;
        const fw = isPill ? 600 : 500;
        ctx.font = `${fw} ${fs}px Inter, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
        const tw = ctx.measureText(text).width;
        const bw = tw + (isPill ? 14 : 6);
        const bh = fs + 7;
        const ly = y + r + 13;

        const box = {
          x1: x - bw * 0.5 - 5,
          y1: ly - bh * 0.5 - 3,
          x2: x + bw * 0.5 + 5,
          y2: ly + bh * 0.5 + 3,
        };
        const forceShow = isSel || isHov || isSearchHit || isConn;
        const collides =
          !forceShow &&
          placedBoxes.some(
            (b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2)
          );
        if (collides) continue;
        placedBoxes.push(box);

        ctx.save();
        ctx.globalAlpha = n.animAlpha;
        if (isPill) {
          drawRoundedRect(ctx, x - bw * 0.5, ly - bh * 0.5, bw, bh, 999);
          ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(18, 22, 31, 0.92)';
          ctx.fill();
          ctx.strokeStyle = isSel
            ? isLight
              ? '#0284c7'
              : '#38bdf8'
            : isLight
              ? 'rgba(15, 23, 42, 0.14)'
              : 'rgba(255, 255, 255, 0.15)';
          ctx.lineWidth = isSel ? 1.35 : 0.95;
          ctx.stroke();
          ctx.fillStyle = isLight ? '#0f172a' : '#f8fafc';
          ctx.fillText(text, x, ly + 0.4);
        } else {
          ctx.lineJoin = 'round';
          ctx.lineWidth = 4;
          ctx.strokeStyle = isLight ? 'rgba(248, 249, 251, 0.95)' : 'rgba(12, 14, 19, 0.95)';
          ctx.strokeText(text, x, ly);
          ctx.fillStyle = isLight ? '#1e293b' : '#e2e8f0';
          ctx.fillText(text, x, ly);
        }
        ctx.restore();
      }

      ctx.restore();

      if (needNextFrame) {
        rafId = requestAnimationFrame(drawFrame);
      }
    }

    // Drive physics strictly inside our VSync RAF loop (keep D3's internal timer stopped!)
    simulation.restart = () => {
      simActive = true;
      wakeRender();
      return simulation;
    };

    // Pointer Interaction (strict click vs drag separation — clicking NEVER nudges physics!)
    let dragMode: 'none' | 'pan' | 'node' = 'none';
    let dragNode: SimNode | null = null;
    let didMoveBeyondThreshold = false;
    let downScreen = { x: 0, y: 0 };
    let lastScreen = { x: 0, y: 0 };

    const updateTooltipForNode = (node: SimNode | null) => {
      if (!node) {
        setHovered(null);
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const { sx, sy } = worldToScreen(node.x ?? 0, node.y ?? 0);
      const sr = node.radius * node.animScale * camRef.current.zoom;
      setHovered({
        entity: node.entity,
        pinnedByDrag: node.pinnedByDrag,
        anchorX: rect.left + sx,
        anchorTop: rect.top + sy - sr - 4,
        anchorBottom: rect.top + sy + sr + 4,
      });
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      camRef.current.animTo = null;
      downScreen = { x: e.clientX, y: e.clientY };
      lastScreen = { x: e.clientX, y: e.clientY };
      didMoveBeyondThreshold = false;

      const hit = pickNodeAt(e.clientX, e.clientY);
      if (hit) {
        dragMode = 'node';
        dragNode = hit;
        canvas.style.cursor = 'grabbing';
      } else {
        dragMode = 'pan';
        dragNode = null;
        canvas.style.cursor = 'grabbing';
      }
    };

    const onMouseMove = (e: MouseEvent) => {
      if (dragMode === 'pan') {
        const dx = e.clientX - lastScreen.x;
        const dy = e.clientY - lastScreen.y;
        lastScreen = { x: e.clientX, y: e.clientY };
        if (Math.hypot(e.clientX - downScreen.x, e.clientY - downScreen.y) > 4) {
          didMoveBeyondThreshold = true;
        }
        camRef.current.panX += dx;
        camRef.current.panY += dy;
        if (hoveredIdRef.current !== null) {
          hoveredIdRef.current = null;
          setHovered(null);
        }
        wakeRender();
        return;
      }

      if (dragMode === 'node' && dragNode) {
        const distMoved = Math.hypot(e.clientX - downScreen.x, e.clientY - downScreen.y);
        if (!didMoveBeyondThreshold && distMoved <= 4) return;
        if (!didMoveBeyondThreshold) {
          didMoveBeyondThreshold = true;
          hoveredIdRef.current = null;
          setHovered(null);
          // Wake simulation gently ONLY when user actually starts dragging!
          simActive = true;
          simulation.alphaTarget(0.2).restart();
        }
        const rect = canvas.getBoundingClientRect();
        const { wx, wy } = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
        dragNode.fx = wx;
        dragNode.fy = wy;
        dragNode.x = wx;
        dragNode.y = wy;
        dragNode.pinnedByDrag = true;
        wakeRender();
        return;
      }

      // Hover detection when idle
      const hit = pickNodeAt(e.clientX, e.clientY);
      const nextId = hit ? hit.id : null;
      canvas.style.cursor = hit ? 'pointer' : 'grab';
      if (nextId !== hoveredIdRef.current) {
        hoveredIdRef.current = nextId;
        updateTooltipForNode(hit);
        wakeRender();
      }
    };

    const onMouseUp = (e: MouseEvent) => {
      if (dragMode === 'none') return;
      const mode = dragMode;
      const node = dragNode;
      dragMode = 'none';
      dragNode = null;

      if (!didMoveBeyondThreshold) {
        // Pure click: NEVER wake physics! Simply select or deselect smoothly in place.
        if (mode === 'node' && node) {
          onSelectRef.current(node.entity);
        } else if (mode === 'pan') {
          onSelectRef.current(null);
        }
      } else if (mode === 'node') {
        // Finished dragging a node: let simulation settle smoothly back to rest
        simulation.alphaTarget(0);
      }

      const hitAfter = pickNodeAt(e.clientX, e.clientY);
      canvas.style.cursor = hitAfter ? 'pointer' : 'grab';
      wakeRender();
    };

    const onDoubleClick = (e: MouseEvent) => {
      const hit = pickNodeAt(e.clientX, e.clientY);
      if (hit && hit.pinnedByDrag) {
        hit.fx = null;
        hit.fy = null;
        hit.pinnedByDrag = false;
        simActive = true;
        simulation.alpha(0.28).restart();
        updateTooltipForNode(hit);
        wakeRender();
      }
    };

    const onMouseLeave = () => {
      if (dragMode === 'none') {
        hoveredIdRef.current = null;
        setHovered(null);
        wakeRender();
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const cam = camRef.current;
      cam.animTo = null;
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const { wx, wy } = screenToWorld(mx, my);
      const factor = e.deltaY > 0 ? 0.9 : 1.11;
      const nextZoom = clamp(cam.zoom * factor, 0.22, 3.6);
      cam.zoom = nextZoom;
      cam.panX = mx - width * 0.5 - wx * nextZoom;
      cam.panY = my - height * 0.5 - wy * nextZoom;
      if (hoveredIdRef.current) {
        const hn = nodes.find((n) => n.id === hoveredIdRef.current) ?? null;
        updateTooltipForNode(hn);
      }
      wakeRender();
    };

    resizeCanvas();
    // Fit viewport cleanly on very first load (called AFTER drawFrame/wakeRender & resize are ready)
    if (!camRef.current.initialized && nodes.length > 0) {
      camRef.current.initialized = true;
      fitView(false);
    }
    const ro = new ResizeObserver(resizeCanvas);
    ro.observe(wrap);

    canvas.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    canvas.addEventListener('dblclick', onDoubleClick);
    canvas.addEventListener('mouseleave', onMouseLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      simulation.stop();
      canvas.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      canvas.removeEventListener('dblclick', onDoubleClick);
      canvas.removeEventListener('mouseleave', onMouseLeave);
      canvas.removeEventListener('wheel', onWheel);
    };
  }, [topologyKey]);

  const zoomBy = (factor: number) => {
    const cam = camRef.current;
    const baseZoom = cam.animTo ? cam.animTo.zoom : cam.zoom;
    const basePanX = cam.animTo ? cam.animTo.panX : cam.panX;
    const basePanY = cam.animTo ? cam.animTo.panY : cam.panY;
    const nextZoom = clamp(baseZoom * factor, 0.22, 3.6);
    const ratio = nextZoom / baseZoom;
    cam.animTo = {
      zoom: nextZoom,
      panX: basePanX * ratio,
      panY: basePanY * ratio,
    };
    wakeRenderRef.current();
  };

  const resetZoom = () => {
    fitViewRef.current(true);
  };

  const palette = appearance === 'light' ? NODE_COLORS_LIGHT : NODE_COLORS_DARK;

  // Non-occluding anchored tooltip geometry
  const tipGeom = useMemo(() => {
    if (!hovered) return null;
    const W = 264;
    const GAP = 10;
    const place: 'top' | 'bottom' = hovered.anchorTop >= 112 ? 'top' : 'bottom';
    const left = clamp(hovered.anchorX - W / 2, 12, window.innerWidth - W - 12);
    const arrowLeft = clamp(hovered.anchorX - left, 16, W - 16);
    const top = place === 'top' ? hovered.anchorTop - GAP : hovered.anchorBottom + GAP;
    return { left, top, place, arrowLeft, width: W };
  }, [hovered]);

  return (
    <div ref={wrapRef} className="ma-canvas-host">
      <canvas ref={canvasRef} style={{ display: 'block', width: '100%', height: '100%', cursor: 'grab' }} />

      {/* Bottom Floating Controls */}
      <div className="ma-float-controls">
        <button className="ma-pill-btn" onClick={() => zoomBy(1.28)} title="放大">
          <ZoomIn size={13} />
        </button>
        <button className="ma-pill-btn" onClick={() => zoomBy(0.78)} title="缩小">
          <ZoomOut size={13} />
        </button>
        <button className="ma-pill-btn" onClick={resetZoom} title="适应画布">
          <Maximize2 size={13} />
          复位
        </button>
        <button
          className={`ma-pill-btn ${showEdgeLabels ? 'active' : ''}`}
          onClick={() => {
            const next = !showEdgeLabels;
            setShowEdgeLabels(next);
            onPrefsChange?.({ showEdgeLabels2d: next });
          }}
        >
          <Tag size={13} />
          关系标签
        </button>
        <button
          className={`ma-pill-btn ${showPhysics ? 'active' : ''}`}
          onClick={() => setShowPhysics((v) => !v)}
        >
          <SlidersHorizontal size={13} />
          力学参数
        </button>
      </div>

      {showPhysics && (
        <div
          className="ma-card"
          style={{
            position: 'absolute',
            left: 12,
            bottom: 48,
            width: 230,
            zIndex: 18,
            background: 'var(--ma-bg-panel)',
            boxShadow: 'var(--ma-shadow)',
          }}
        >
          <div className="ma-form-row" style={{ marginBottom: 8 }}>
            <label>连线距离 ({linkDistance}px)</label>
            <input
              type="range"
              min={80}
              max={340}
              value={linkDistance}
              onChange={(e) => setLinkDistance(Number(e.target.value))}
            />
          </div>
          <div className="ma-form-row">
            <label>节点斥力 ({Math.abs(chargeStrength)})</label>
            <input
              type="range"
              min={200}
              max={1200}
              value={Math.abs(chargeStrength)}
              onChange={(e) => setChargeStrength(-Number(e.target.value))}
            />
          </div>
        </div>
      )}

      {/* Non-Occluding Anchored Hover Tooltip */}
      {hovered && tipGeom && (
        <div
          className="ma-node-tip"
          style={{
            left: tipGeom.left,
            top: tipGeom.top,
            width: tipGeom.width,
            transform: tipGeom.place === 'top' ? 'translateY(-100%)' : 'none',
          }}
        >
          <span
            className={`ma-heat-tip-arrow ${tipGeom.place}`}
            style={{ left: tipGeom.arrowLeft }}
          />
          <div className="ma-tooltip-title">{hovered.entity.name}</div>
          <div className="ma-tooltip-meta">
            <span style={{ color: palette[hovered.entity.entityType] ?? ENTITY_TYPE_META[hovered.entity.entityType]?.color }}>
              ● {ENTITY_TYPE_META[hovered.entity.entityType]?.label}
            </span>
            <span>· ★{hovered.entity.importance}</span>
            <span>· {hovered.pinnedByDrag ? '已固定（双击释放）' : '拖拽可固定'}</span>
          </div>
          {hovered.entity.summary && <div className="ma-tooltip-desc">{hovered.entity.summary}</div>}
        </div>
      )}
    </div>
  );
};
