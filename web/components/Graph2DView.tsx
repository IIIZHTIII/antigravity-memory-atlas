import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as d3 from 'd3';
import { ArrowLeft, Maximize2, SlidersHorizontal, Tag, ZoomIn, ZoomOut } from 'lucide-react';
import {
  ENTITY_TYPE_META,
  canonicalRootProject,
  formatShortNodeLabel,
  type MemoryEntity,
  type MemoryRelation,
  type UiPrefs,
} from '../../shared/types';
import { PALETTE_DARK, PALETTE_LIGHT, getClusterTint, getSatinStops } from '../theme';

interface Graph2DViewProps {
  entities: MemoryEntity[];
  relations: MemoryRelation[];
  selectedId: string | null;
  highlightIds: Set<string>;
  appearance: 'dark' | 'light';
  initialShowEdgeLabels?: boolean;
  projectTotals?: Record<string, number>;
  focusSubsetActive?: boolean;
  fullDegreeMap?: Map<string, number>;
  activeProjectFilter?: string;
  onDrillProject?: (rootProject: string) => void;
  onClearProjectFilter?: () => void;
  onPrefsChange?: (patch: UiPrefs) => void;
  onSelect: (entity: MemoryEntity | null) => void;
}

interface SimNode extends d3.SimulationNodeDatum {
  id: string;
  entity: MemoryEntity;
  degree: number;
  radius: number;
  pinnedByDrag: boolean;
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
  initialShowEdgeLabels = false,
  projectTotals,
  focusSubsetActive = false,
  fullDegreeMap,
  activeProjectFilter = 'all',
  onDrillProject,
  onClearProjectFilter,
  onPrefsChange,
  onSelect,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [linkDistance, setLinkDistance] = useState(120);
  const [chargeStrength, setChargeStrength] = useState(-380);
  const [showEdgeLabels, setShowEdgeLabels] = useState(initialShowEdgeLabels);
  const [showPhysics, setShowPhysics] = useState(false);
  const [hovered, setHovered] = useState<HoverAnchor | null>(null);

  useEffect(() => { setShowEdgeLabels(initialShowEdgeLabels); }, [initialShowEdgeLabels]);

  const selectedIdRef = useRef<string | null>(selectedId);
  const highlightIdsRef = useRef<Set<string>>(highlightIds);
  const appearanceRef = useRef<'dark' | 'light'>(appearance);
  const showEdgeLabelsRef = useRef<boolean>(showEdgeLabels);
  const linkDistanceRef = useRef<number>(linkDistance);
  const chargeStrengthRef = useRef<number>(chargeStrength);
  const projectTotalsRef = useRef<Record<string, number> | undefined>(projectTotals);
  const focusSubsetRef = useRef<boolean>(focusSubsetActive);
  const fullDegreeMapRef = useRef<Map<string, number> | undefined>(fullDegreeMap);
  const onSelectRef = useRef(onSelect);
  const onDrillProjectRef = useRef(onDrillProject);

  selectedIdRef.current = selectedId;
  highlightIdsRef.current = highlightIds;
  appearanceRef.current = appearance;
  showEdgeLabelsRef.current = showEdgeLabels;
  linkDistanceRef.current = linkDistance;
  chargeStrengthRef.current = chargeStrength;
  projectTotalsRef.current = projectTotals;
  focusSubsetRef.current = focusSubsetActive;
  fullDegreeMapRef.current = fullDegreeMap;
  onSelectRef.current = onSelect;
  onDrillProjectRef.current = onDrillProject;

  const posCacheRef = useRef<Map<string, { x: number; y: number; fx?: number | null; fy?: number | null; pinnedByDrag?: boolean }>>(
    new Map()
  );
  const simRef = useRef<d3.Simulation<SimNode, SimLink> | null>(null);
  const nodesRef = useRef<SimNode[]>([]);
  const linksRef = useRef<SimLink[]>([]);
  const hoveredIdRef = useRef<string | null>(null);

  const camRef = useRef({
    panX: 0,
    panY: 0,
    zoom: 1,
    animTo: null as null | { panX: number; panY: number; zoom: number },
    initialized: false,
  });

  const wakeRenderRef = useRef<() => void>(() => {});
  const fitViewRef = useRef<(animate?: boolean) => void>(() => {});

  const topologyKey = useMemo(() => {
    const eKey = entities.map((e) => e.id).sort().join(',');
    const rKey = relations.map((r) => `${r.id}:${r.fromId}-${r.toId}`).sort().join(',');
    return `${eKey}||${rKey}`;
  }, [entities, relations]);

  useEffect(() => {
    const byId = new Map(entities.map((e) => [e.id, e]));
    for (const n of nodesRef.current) {
      const fresh = byId.get(n.id);
      if (fresh) n.entity = fresh;
    }
    wakeRenderRef.current();
  }, [entities]);

  // Refit cleanly when drilling into or leaving a project
  useEffect(() => {
    posCacheRef.current.clear();
    camRef.current.initialized = false;
  }, [activeProjectFilter]);

  useEffect(() => {
    if (selectedId) {
      const target = nodesRef.current.find((n) => n.id === selectedId);
      const wrap = wrapRef.current;
      if (target && wrap && typeof target.x === 'number' && typeof target.y === 'number') {
        const cam = camRef.current;
        const w = Math.max(wrap.clientWidth, 320);
        const h = Math.max(wrap.clientHeight, 320);
        const sx = w * 0.5 + cam.panX + target.x * cam.zoom;
        const sy = h * 0.5 + cam.panY + target.y * cam.zoom;
        const margin = 72;
        const offScreen = sx < margin || sx > w - margin || sy < margin || sy > h - margin;
        if (offScreen || cam.zoom < 0.65) {
          const nextZoom = Math.max(cam.zoom, 0.94);
          cam.animTo = {
            panX: -target.x * nextZoom,
            panY: -target.y * nextZoom,
            zoom: Math.min(1.5, nextZoom),
          };
        }
      }
    }
    wakeRenderRef.current();
  }, [selectedId, highlightIds, appearance, showEdgeLabels, projectTotals]);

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

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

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
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      drawFrame();
    };

    const degMap = new Map<string, number>();
    for (const r of relations) {
      degMap.set(r.fromId, (degMap.get(r.fromId) ?? 0) + 1);
      degMap.set(r.toId, (degMap.get(r.toId) ?? 0) + 1);
    }

    // Balanced cluster centers (major clusters evenly spaced, micro-projects on clean satellite arc)
    const countByProj = new Map<string, number>();
    for (const e of entities) {
      const rk = canonicalRootProject(e.project);
      countByProj.set(rk, (countByProj.get(rk) ?? 0) + 1);
    }
    const sortedProjs = Array.from(countByProj.entries()).sort((a, b) => b[1] - a[1]);
    const majorProjs = sortedProjs.filter(([, c]) => c >= 3);
    const microProjs = sortedProjs.filter(([, c]) => c < 3);

    const projCenters = new Map<string, { x: number; y: number }>();
    if (sortedProjs.length <= 1) {
      if (sortedProjs[0]) projCenters.set(sortedProjs[0][0], { x: 0, y: 0 });
    } else {
      const majorRing = Math.max(195, 145 + majorProjs.length * 32);
      majorProjs.forEach(([pk], i) => {
        const ang = (i / Math.max(majorProjs.length, 1)) * Math.PI * 2 - Math.PI * 0.5;
        projCenters.set(pk, {
          x: Math.cos(ang) * majorRing,
          y: Math.sin(ang) * majorRing * 0.84,
        });
      });
      const microRing = majorRing + 115;
      microProjs.forEach(([pk], i) => {
        const ang = ((i + 0.5) / Math.max(microProjs.length, 1)) * Math.PI * 0.7 + Math.PI * 0.65;
        projCenters.set(pk, {
          x: Math.cos(ang) * microRing,
          y: Math.sin(ang) * microRing * 0.78,
        });
      });
    }

    // Strictly ONE canonical hub per root project so sub-project nodes don't double-render as giant hubs
    const canonicalByCluster = new Map<string, MemoryEntity>();
    for (const e of entities) {
      if (e.entityType !== 'project') continue;
      const rk = canonicalRootProject(e.project);
      const isExact = e.name === rk || e.name === e.project;
      const prev = canonicalByCluster.get(rk);
      if (!prev || isExact) canonicalByCluster.set(rk, e);
    }
    const canonIds = new Set(Array.from(canonicalByCluster.values()).map((e) => e.id));

    let reusedCount = 0;
    const nodes: SimNode[] = entities.map((e, idx) => {
      const deg = degMap.get(e.id) ?? 0;
      const imp = Number.isFinite(e.importance) ? e.importance : 3;
      const isCanonHub = canonIds.has(e.id);
      const radius = isCanonHub
        ? 11.8 + Math.min(deg, 10) * 0.42
        : 6.2 + imp * 0.85 + Math.min(deg, 8) * 0.28;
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
      const center = projCenters.get(canonicalRootProject(e.project)) ?? { x: 0, y: 0 };
      const localAng = idx * GOLDEN;
      const localR = e.entityType === 'project' ? 4 : 44 + (idx % 5) * 20;
      return {
        id: e.id,
        entity: e,
        degree: deg,
        radius,
        x: center.x + Math.cos(localAng) * localR,
        y: center.y + Math.sin(localAng) * localR,
        pinnedByDrag: false,
        animAlpha: e.status === 'archived' ? 0.45 : 1,
        animScale: 1,
      };
    });

    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const hubByCluster = new Map<string, SimNode>();
    for (const n of nodes) {
      if (n.entity.entityType !== 'project') continue;
      const rk = canonicalRootProject(n.entity.project);
      const isCanonical = n.entity.name === rk || n.entity.name === n.entity.project;
      if (isCanonical || !hubByCluster.has(rk)) hubByCluster.set(rk, n);
    }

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

    const adaptiveCharge = Math.max(
      chargeStrengthRef.current,
      Math.round(chargeStrengthRef.current * Math.min(1, 80 / Math.max(nodes.length, 42)))
    );
    const clusterGravity = sortedProjs.length > 1 ? 0.14 : 0.065;
    const simulation = d3
      .forceSimulation<SimNode>(nodes)
      .force(
        'link',
        d3
          .forceLink<SimNode, SimLink>(links)
          .id((d) => d.id)
          .distance((l) => {
            const relType = l.relation.relationType;
            return relType === 'PART_OF' || relType === 'DOCUMENTS'
              ? linkDistanceRef.current * 0.88
              : linkDistanceRef.current * 0.68;
          })
      )
      .force('charge', d3.forceManyBody<SimNode>().strength(adaptiveCharge))
      .force(
        'x',
        d3.forceX<SimNode>((d) => projCenters.get(canonicalRootProject(d.entity.project))?.x ?? 0).strength(clusterGravity)
      )
      .force(
        'y',
        d3.forceY<SimNode>((d) => projCenters.get(canonicalRootProject(d.entity.project))?.y ?? 0).strength(clusterGravity)
      )
      .force('collide', d3.forceCollide<SimNode>().radius((d) => d.radius + 16).iterations(2))
      .velocityDecay(0.46)
      .alphaDecay(0.05)
      .stop();

    if (nodes.length > 0) {
      const preTicks = reusedCount === 0 ? 170 : reusedCount < nodes.length ? 65 : 0;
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
        minX = Math.min(minX, x - n.radius - 42);
        maxX = Math.max(maxX, x + n.radius + 42);
        minY = Math.min(minY, y - n.radius - 32);
        maxY = Math.max(maxY, y + n.radius + 48);
      }
      const bw = Math.max(maxX - minX, 160);
      const bh = Math.max(maxY - minY, 160);
      const pad = 42;
      const targetZoom = clamp(Math.min((width - pad * 2) / bw, (height - pad * 2) / bh), 0.38, 1.38);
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
      for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i];
        const dist = Math.hypot(wx - (n.x ?? 0), wy - (n.y ?? 0));
        if (dist <= n.radius + padWorld) return n;
      }
      return null;
    };

    function drawFrame() {
      rafId = 0;
      if (!ctx) return;
      let needNextFrame = false;

      if (simActive) {
        simulation.tick();
        if (simulation.alpha() < 0.008) {
          simulation.alpha(0);
          simActive = false;
        } else {
          needNextFrame = true;
        }
      }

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
      const totals = projectTotalsRef.current;
      const palette = isLight ? PALETTE_LIGHT : PALETTE_DARK;
      const accentColor = isLight ? '#2563eb' : '#60a5fa';

      const activeFocusId = selId ?? hovId;
      const connectedFocus = new Set<string>();
      if (activeFocusId) {
        connectedFocus.add(activeFocusId);
        for (const l of links) {
          if (l.relation.fromId === activeFocusId) connectedFocus.add(l.relation.toId);
          if (l.relation.toId === activeFocusId) connectedFocus.add(l.relation.fromId);
        }
      }

      // Studio drafting canvas backdrop
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const bgGrad = ctx.createRadialGradient(
        width * 0.5,
        height * 0.45,
        Math.min(width, height) * 0.08,
        width * 0.5,
        height * 0.5,
        Math.max(width, height) * 0.8
      );
      if (isLight) {
        bgGrad.addColorStop(0, '#fcfdfe');
        bgGrad.addColorStop(1, '#f2f4f8');
      } else {
        bgGrad.addColorStop(0, '#121722');
        bgGrad.addColorStop(1, '#090b10');
      }
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      // Subtle architectural dot grid
      const baseSpacing = 28;
      const scaledStep = baseSpacing * cam.zoom;
      if (Number.isFinite(scaledStep) && scaledStep >= 10) {
        const step = scaledStep < 16 ? scaledStep * 2 : scaledStep;
        const ox = (((width * 0.5 + cam.panX) % step) + step) % step;
        const oy = (((height * 0.5 + cam.panY) % step) + step) % step;
        if (Number.isFinite(ox) && Number.isFinite(oy) && step >= 10) {
          ctx.fillStyle = isLight ? 'rgba(100, 116, 139, 0.13)' : 'rgba(148, 163, 184, 0.085)';
          for (let x = ox; x < width; x += step) {
            for (let y = oy; y < height; y += step) {
              ctx.fillRect(x - 0.65, y - 0.65, 1.3, 1.3);
            }
          }
        }
      }

      // Smooth per-node visual transitions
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
            ? 0.17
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

      // Enter world space
      ctx.save();
      ctx.translate(width * 0.5 + cam.panX, height * 0.5 + cam.panY);
      ctx.scale(cam.zoom, cam.zoom);

      // 0) Soft organic cluster nebula washes (replaces harsh dashed circles!)
      if (sortedProjs.length > 1) {
        const grouped = new Map<string, SimNode[]>();
        for (const n of nodes) {
          const pk = canonicalRootProject(n.entity.project);
          const list = grouped.get(pk) ?? [];
          list.push(n);
          grouped.set(pk, list);
        }
        for (const [pk, grp] of grouped.entries()) {
          if (grp.length < 3) continue;
          let sumX = 0;
          let sumY = 0;
          for (const n of grp) {
            sumX += n.x ?? 0;
            sumY += n.y ?? 0;
          }
          const cx = sumX / grp.length;
          const cy = sumY / grp.length;
          let maxR = 64;
          for (const n of grp) {
            const d = Math.hypot((n.x ?? 0) - cx, (n.y ?? 0) - cy) + n.radius + 44;
            if (d > maxR) maxR = d;
          }
          const auraR = Math.min(maxR, 290);
          const grad = ctx.createRadialGradient(cx, cy, 8, cx, cy, auraR);
          grad.addColorStop(0, getClusterTint(pk, isLight));
          grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 0b) Whisper-soft virtual focus filaments for pruned intermediate paths
      if (focusSubsetRef.current && selId === null && hlIds.size === 0) {
        ctx.save();
        ctx.setLineDash([3, 4.5]);
        ctx.lineWidth = 0.85;
        ctx.strokeStyle = isLight ? 'rgba(100, 116, 139, 0.16)' : 'rgba(148, 163, 184, 0.13)';
        for (const n of nodes) {
          if (n.entity.entityType === 'project' || n.degree > 0) continue;
          if (fullDegreeMapRef.current && (fullDegreeMapRef.current.get(n.id) ?? 0) === 0) continue;
          const hub = hubByCluster.get(canonicalRootProject(n.entity.project));
          if (!hub || hub === n) continue;
          ctx.beginPath();
          ctx.moveTo(n.x ?? 0, n.y ?? 0);
          ctx.lineTo(hub.x ?? 0, hub.y ?? 0);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 1) Curved Hairline Directed Edges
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
        const tPad = t.radius * t.animScale + (isRelActive ? 7.5 : 5);
        const startX = sx + ux * sPad;
        const startY = sy + uy * sPad;
        const endX = tx - ux * tPad;
        const endY = ty - uy * tPad;

        const curveSign = l.curveIndex % 2 === 0 ? 1 : -1;
        const curveAmp = (l.curveTotal === 1 ? 14 : 20 + l.curveIndex * 16) * curveSign;
        const cx = (startX + endX) * 0.5 - uy * curveAmp;
        const cy = (startY + endY) * 0.5 + ux * curveAmp;

        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.quadraticCurveTo(cx, cy, endX, endY);

        if (isRelActive) {
          ctx.strokeStyle = isLight ? 'rgba(37, 99, 235, 0.84)' : 'rgba(96, 165, 250, 0.88)';
          ctx.lineWidth = 1.95;
        } else if (isSearchActive) {
          ctx.strokeStyle = isLight ? 'rgba(184, 107, 20, 0.72)' : 'rgba(229, 163, 73, 0.76)';
          ctx.lineWidth = 1.55;
        } else if (isDimmed) {
          ctx.strokeStyle = isLight ? 'rgba(100, 116, 139, 0.08)' : 'rgba(148, 163, 184, 0.07)';
          ctx.lineWidth = 0.8;
        } else {
          ctx.strokeStyle = isLight ? 'rgba(100, 116, 139, 0.25)' : 'rgba(148, 163, 184, 0.22)';
          ctx.lineWidth = 0.9 + l.relation.weight * 0.65;
        }
        ctx.stroke();

        if (!isDimmed) {
          const tanX = endX - cx;
          const tanY = endY - cy;
          const ang = Math.atan2(tanY, tanX);
          const headLen = isRelActive ? 6.8 : 4.8;
          ctx.beginPath();
          ctx.moveTo(endX, endY);
          ctx.lineTo(endX - headLen * Math.cos(ang - 0.42), endY - headLen * Math.sin(ang - 0.42));
          ctx.lineTo(endX - headLen * Math.cos(ang + 0.42), endY - headLen * Math.sin(ang + 0.42));
          ctx.closePath();
          ctx.fillStyle = isRelActive
            ? accentColor
            : isLight
              ? 'rgba(100, 116, 139, 0.42)'
              : 'rgba(148, 163, 184, 0.38)';
          ctx.fill();
        }

        if (isRelActive || (showEL && !isDimmed && cam.zoom >= 0.82)) {
          const lx = 0.25 * startX + 0.5 * cx + 0.25 * endX;
          const ly = 0.25 * startY + 0.5 * cy + 0.25 * endY;
          edgeLabelsToDraw.push({ x: lx, y: ly, text: l.relation.relationType, active: isRelActive });
        }
      }

      // 2) Edge Relation Labels (active pills always, passive only when toggled on + zoomed in)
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
            ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(19, 24, 35, 0.92)';
            ctx.fill();
            ctx.strokeStyle = isLight ? 'rgba(37, 99, 235, 0.3)' : 'rgba(96, 165, 250, 0.34)';
            ctx.lineWidth = 0.9;
            ctx.stroke();
            ctx.fillStyle = isLight ? '#1d4ed8' : '#93c5fd';
            ctx.fillText(el.text, el.x, el.y + 0.4);
          } else {
            ctx.lineJoin = 'round';
            ctx.lineWidth = 3;
            ctx.strokeStyle = isLight ? 'rgba(248, 250, 252, 0.92)' : 'rgba(12, 15, 22, 0.9)';
            ctx.strokeText(el.text, el.x, el.y);
            ctx.fillStyle = isLight ? 'rgba(100, 116, 139, 0.72)' : 'rgba(148, 163, 184, 0.62)';
            ctx.fillText(el.text, el.x, el.y);
          }
        }
      }

      // 3) Architectural Matte 2D Nodes
      const orderedNodes = [...nodes].sort((a, b) => {
        const pa = a.id === selId ? 3 : a.id === hovId ? 2 : canonIds.has(a.id) ? 1 : 0;
        const pb = b.id === selId ? 3 : b.id === hovId ? 2 : canonIds.has(b.id) ? 1 : 0;
        return pa - pb;
      });

      for (const n of orderedNodes) {
        const x = n.x ?? 0;
        const y = n.y ?? 0;
        const r = n.radius * n.animScale;
        const color = palette[n.entity.entityType] ?? ENTITY_TYPE_META[n.entity.entityType]?.color ?? accentColor;
        const stops = getSatinStops(color, isLight);
        const isSel = selId === n.id;
        const isHov = hovId === n.id;
        const isSearchHit = hlIds.size > 0 && hlIds.has(n.id);
        const isHub = canonIds.has(n.id);
        const isPinned = n.entity.status === 'pinned';

        ctx.save();
        ctx.globalAlpha = n.animAlpha;

        if (isHub && !isSel) {
          ctx.beginPath();
          ctx.arc(x, y, r + 4.8, 0, Math.PI * 2);
          ctx.strokeStyle = color;
          ctx.globalAlpha = n.animAlpha * 0.35;
          ctx.lineWidth = 1.1;
          ctx.stroke();
          ctx.globalAlpha = n.animAlpha;
        }

        if (isPinned && !isSel && !isHub) {
          ctx.beginPath();
          ctx.arc(x, y, r + 3.0, 0, Math.PI * 2);
          ctx.strokeStyle = isLight ? 'rgba(184, 107, 20, 0.36)' : 'rgba(229, 163, 73, 0.42)';
          ctx.lineWidth = 0.9;
          ctx.stroke();
        }

        if (isSel || isSearchHit || isHov) {
          const ringColor = isSel
            ? accentColor
            : isSearchHit
              ? (isLight ? '#b86b14' : '#e5a349')
              : (isLight ? '#334155' : '#e2e8f0');
          if (isSel) {
            ctx.beginPath();
            ctx.arc(x, y, r + 8.5, 0, Math.PI * 2);
            ctx.fillStyle = ringColor;
            ctx.globalAlpha = n.animAlpha * 0.12;
            ctx.fill();
            ctx.globalAlpha = n.animAlpha;
          }
          ctx.beginPath();
          ctx.arc(x, y, r + 4.2, 0, Math.PI * 2);
          ctx.strokeStyle = ringColor;
          ctx.lineWidth = isSel ? 1.85 : 1.4;
          ctx.stroke();
        }

        if (isLight && (isHub || isSel || isHov || n.animAlpha > 0.5)) {
          ctx.save();
          ctx.shadowColor = 'rgba(15, 23, 42, 0.12)';
          ctx.shadowBlur = isHub ? 7 : 4;
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = 1.6;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fillStyle = stops.mid;
          ctx.fill();
          ctx.restore();
        }

        const grad = ctx.createRadialGradient(x - r * 0.28, y - r * 0.28, r * 0.18, x, y, r * 1.08);
        grad.addColorStop(0, stops.hi);
        grad.addColorStop(0.62, stops.mid);
        grad.addColorStop(1, stops.lo);

        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.strokeStyle = isLight ? 'rgba(255, 255, 255, 0.88)' : 'rgba(10, 13, 20, 0.82)';
        ctx.lineWidth = 1.45;
        ctx.stroke();

        if (n.pinnedByDrag) {
          ctx.beginPath();
          ctx.arc(x + r * 0.72, y - r * 0.72, 2.6, 0, Math.PI * 2);
          ctx.fillStyle = isLight ? '#1e293b' : '#f1f5f9';
          ctx.fill();
          ctx.strokeStyle = isLight ? '#ffffff' : '#0b0e14';
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }

        ctx.restore();
      }

      // Exit world-space transform for razor-sharp screen-space labels
      ctx.restore();

      // 4) Screen-Space Editorial Anti-Overlap Labels
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const placedBoxes: { x1: number; y1: number; x2: number; y2: number }[] = [];

      const labelCandidates = [...nodes].sort((a, b) => {
        const prio = (n: SimNode) => {
          if (n.id === selId) return 1000;
          if (n.id === hovId) return 950;
          if (hlIds.size > 0 && hlIds.has(n.id)) return 850;
          if (canonIds.has(n.id)) {
            const rk = canonicalRootProject(n.entity.project);
            return 600 + Math.min(200, totals?.[rk] ?? countByProj.get(rk) ?? 0);
          }
          if (activeFocusId !== null && connectedFocus.has(n.id)) return 500;
          if (n.entity.status === 'pinned') return 350 + n.degree * 5;
          return n.entity.importance * 20 + n.degree * 8;
        };
        return prio(b) - prio(a);
      });
      for (const n of labelCandidates) {
        const wx = n.x ?? 0;
        const wy = n.y ?? 0;
        const sx = width * 0.5 + cam.panX + wx * cam.zoom;
        const sy = height * 0.5 + cam.panY + wy * cam.zoom;
        const sr = n.radius * n.animScale * cam.zoom;
        if (sx < -100 || sx > width + 100 || sy < -40 || sy > height - 38) continue;

        const isSel = selId === n.id;
        const isHov = hovId === n.id;
        const isSearchHit = hlIds.size > 0 && hlIds.has(n.id);
        const isHub = canonIds.has(n.id);
        const isConn = activeFocusId !== null && connectedFocus.has(n.id);
        const isPill = isHub || isSel || isHov;

        const raw = n.entity.name;
        const rk = canonicalRootProject(n.entity.project);
        const totalInProj = totals?.[rk] ?? 0;
        const visInProj = countByProj.get(rk) ?? 0;
        const countHint = isHub && totalInProj > visInProj ? ` · ${totalInProj}` : '';

        const baseText =
          isSel || isHov
            ? formatShortNodeLabel(raw, '', 26)
            : isHub
              ? rk === '__global__'
                ? '全局共享'
                : rk
              : formatShortNodeLabel(raw, n.entity.project, 16);
        const text = `${baseText}${countHint}`;

        const fs = isPill ? 11.5 : 11;
        const fw = isPill ? 600 : 500;
        ctx.font = `${fw} ${fs}px Inter, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
        const tw = ctx.measureText(text).width;
        const bw = tw + (isPill ? 16 : 6);
        const bh = fs + 7;
        const ly = sy + Math.max(8, sr) + 12;

        const box = {
          x1: sx - bw * 0.5 - 6,
          y1: ly - bh * 0.5 - 4,
          x2: sx + bw * 0.5 + 6,
          y2: ly + bh * 0.5 + 4,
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
          ctx.save();
          if (isLight) {
            ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
            ctx.shadowBlur = 8;
            ctx.shadowOffsetY = 2;
          }
          drawRoundedRect(ctx, sx - bw * 0.5, ly - bh * 0.5, bw, bh, 999);
          ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.93)' : 'rgba(20, 25, 36, 0.9)';
          ctx.fill();
          ctx.restore();

          drawRoundedRect(ctx, sx - bw * 0.5, ly - bh * 0.5, bw, bh, 999);
          ctx.strokeStyle = isSel
            ? accentColor
            : isLight
              ? 'rgba(15, 23, 42, 0.11)'
              : 'rgba(255, 255, 255, 0.12)';
          ctx.lineWidth = isSel ? 1.3 : 0.9;
          ctx.stroke();

          if (countHint) {
            const baseW = ctx.measureText(baseText).width;
            const hintW = ctx.measureText(countHint).width;
            const startX = sx - (baseW + hintW) / 2;
            ctx.textAlign = 'left';
            ctx.fillStyle = isLight ? '#0f172a' : '#f1f5f9';
            ctx.fillText(baseText, startX, ly + 0.4);
            ctx.fillStyle = isLight ? '#94a3b8' : '#64748b';
            ctx.fillText(countHint, startX + baseW, ly + 0.4);
            ctx.textAlign = 'center';
          } else {
            ctx.fillStyle = isLight ? '#0f172a' : '#f1f5f9';
            ctx.fillText(text, sx, ly + 0.4);
          }
        } else {
          ctx.lineJoin = 'round';
          ctx.lineWidth = 3.6;
          ctx.strokeStyle = isLight ? 'rgba(246, 248, 251, 0.94)' : 'rgba(11, 14, 21, 0.92)';
          ctx.strokeText(text, sx, ly);
          ctx.fillStyle = isLight ? '#334155' : '#cbd5e1';
          ctx.fillText(text, sx, ly);
        }
        ctx.restore();
      }

      if (needNextFrame) {
        rafId = requestAnimationFrame(drawFrame);
      }
    }

    simulation.restart = () => {
      simActive = true;
      wakeRender();
      return simulation;
    };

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
        if (mode === 'node' && node) {
          onSelectRef.current(node.entity);
        } else if (mode === 'pan') {
          onSelectRef.current(null);
        }
      } else if (mode === 'node') {
        simulation.alphaTarget(0);
      }

      const hitAfter = pickNodeAt(e.clientX, e.clientY);
      canvas.style.cursor = hitAfter ? 'pointer' : 'grab';
      wakeRender();
    };

    const onDoubleClick = (e: MouseEvent) => {
      const hit = pickNodeAt(e.clientX, e.clientY);
      if (!hit) return;
      if (hit.pinnedByDrag) {
        hit.fx = null;
        hit.fy = null;
        hit.pinnedByDrag = false;
        simActive = true;
        simulation.alpha(0.28).restart();
        updateTooltipForNode(hit);
        wakeRender();
      } else if (hit.entity.entityType === 'project' && onDrillProjectRef.current) {
        onDrillProjectRef.current(canonicalRootProject(hit.entity.project));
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

  const palette = appearance === 'light' ? PALETTE_LIGHT : PALETTE_DARK;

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

      {activeProjectFilter !== 'all' && onClearProjectFilter && (
        <div className="ma-canvas-crumb">
          <button type="button" className="ma-crumb-back" onClick={onClearProjectFilter}>
            <ArrowLeft size={12} />
            全部图谱
          </button>
          <span className="ma-crumb-sep">/</span>
          <span className="ma-crumb-cur">
            {activeProjectFilter === '__global__' ? '全局共享' : activeProjectFilter}
          </span>
        </div>
      )}

      {/* Centered Frosted Minimalist Dock */}
      <div className="ma-dock">
        <button className="ma-dock-btn" onClick={() => zoomBy(1.28)} title="放大">
          <ZoomIn size={13} />
        </button>
        <button className="ma-dock-btn" onClick={() => zoomBy(0.78)} title="缩小">
          <ZoomOut size={13} />
        </button>
        <button className="ma-dock-btn" onClick={resetZoom} title="适应画布">
          <Maximize2 size={13} />
        </button>
        <span className="ma-dock-sep" />
        <button
          className={`ma-dock-btn ${showEdgeLabels ? 'active' : ''}`}
          onClick={() => {
            const next = !showEdgeLabels;
            setShowEdgeLabels(next);
            onPrefsChange?.({ showEdgeLabels2d: next });
          }}
          title="常显 / 悬停显示关系标签"
        >
          <Tag size={13} />
          <span>关系</span>
        </button>
        <button
          className={`ma-dock-btn ${showPhysics ? 'active' : ''}`}
          onClick={() => setShowPhysics((v) => !v)}
          title="调整力学参数"
        >
          <SlidersHorizontal size={13} />
          <span>力学</span>
        </button>
      </div>

      {activeProjectFilter === 'all' && entities.length > 0 && (
        <div className="ma-canvas-hint">双击项目枢纽下钻</div>
      )}

      {showPhysics && (
        <div
          className="ma-card"
          style={{
            position: 'absolute',
            left: '50%',
            transform: 'translateX(-50%)',
            bottom: 56,
            width: 240,
            zIndex: 18,
            background: 'var(--ma-bg-panel)',
            boxShadow: 'var(--ma-shadow)',
          }}
        >
          <div className="ma-form-row" style={{ marginBottom: 8 }}>
            <label>连线距离 ({linkDistance}px)</label>
            <input
              type="range"
              min={70}
              max={300}
              value={linkDistance}
              onChange={(e) => setLinkDistance(Number(e.target.value))}
            />
          </div>
          <div className="ma-form-row">
            <label>节点斥力 ({Math.abs(chargeStrength)})</label>
            <input
              type="range"
              min={180}
              max={1000}
              value={Math.abs(chargeStrength)}
              onChange={(e) => setChargeStrength(-Number(e.target.value))}
            />
          </div>
        </div>
      )}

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
            <span>
              · {hovered.pinnedByDrag ? '已固定（双击释放）' : hovered.entity.entityType === 'project' ? '双击展开项目' : '拖拽可固定'}
            </span>
          </div>
          {hovered.entity.summary && <div className="ma-tooltip-desc">{hovered.entity.summary}</div>}
        </div>
      )}
    </div>
  );
};
