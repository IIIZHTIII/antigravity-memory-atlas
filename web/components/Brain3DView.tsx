import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Clock,
  Compass,
  EyeOff,
  Pause,
  Play,
  RotateCcw,
  Tag,
} from 'lucide-react';
import { ENTITY_TYPE_META, type MemoryEntity, type MemoryRelation, type UiPrefs } from '../../shared/types';

interface Brain3DViewProps {
  entities: MemoryEntity[];
  relations: MemoryRelation[];
  selectedId: string | null;
  highlightIds: Set<string>;
  appearance: 'dark' | 'light';
  initialLayoutMode?: 'cluster' | 'timeline';
  initialShowLabels?: boolean;
  initialPlasticityMode?: boolean;
  onPrefsChange?: (patch: UiPrefs) => void;
  onSelect: (entity: MemoryEntity | null) => void;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface PositionedNode {
  entity: MemoryEntity;
  x: number;
  y: number;
  z: number;
  degree: number;
  baseRadius: number;
  plasticity: number; // 0.55..1.35
  // Smooth animated states (zero flicker, zero sudden jumps)
  animAlpha: number;
  animScale: number;
}

interface EdgeItem {
  rel: MemoryRelation;
  src: PositionedNode;
  tgt: PositionedNode;
  mid: Vec3;
}

interface ProjectedNode {
  node: PositionedNode;
  sx: number;
  sy: number;
  rz: number;
  scale: number;
  radius: number;
  depth01: number;
}

interface HoverAnchor {
  entity: MemoryEntity;
  anchorX: number;
  anchorTop: number;
  anchorBottom: number;
}

const GOLDEN = 2.399963229;

// Clean, high-clarity minimalist palette calibrated for Light (#f8f9fb) & Dark (#0c0e13)
const PALETTE_LIGHT: Record<string, string> = {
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

const PALETTE_DARK: Record<string, string> = {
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

function computePlasticity(entity: MemoryEntity): number {
  const ltp = Math.min(1.0, Math.log2((entity.accessCount || 0) + 1) / 3.2);
  const refTime = new Date(entity.lastAccessedAt || entity.updatedAt).getTime() || Date.now();
  const ageDays = Math.max(0, (Date.now() - refTime) / 86400000);
  const recency = Math.exp(-ageDays / 24);
  const pinBonus = entity.status === 'pinned' ? 0.14 : 0;
  const impBonus = (entity.importance - 3) * 0.05;
  const hubBonus = entity.entityType === 'project' ? 0.1 : 0;
  return Math.max(0.58, Math.min(1.32, 0.62 + 0.3 * ltp + 0.2 * recency + pinBonus + impBonus + hubBonus));
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function normalizeAngleDelta(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function clampToVolume(x: number, y: number, z: number, S: number): Vec3 {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return { x: 0, y: 0, z: 0 };
  }
  const rx = 248 * S;
  const ry = 172 * S;
  const rz = 228 * S;
  const d = (x / rx) ** 2 + (y / ry) ** 2 + (z / rz) ** 2;
  if (!Number.isFinite(d) || d <= 1) return { x, y, z };
  const k = 0.96 / Math.sqrt(d);
  return { x: x * k, y: y * k, z: z * k };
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

export const Brain3DView: React.FC<Brain3DViewProps> = ({
  entities,
  relations,
  selectedId,
  highlightIds,
  appearance,
  initialLayoutMode = 'cluster',
  initialShowLabels = true,
  initialPlasticityMode = true,
  onPrefsChange,
  onSelect,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [layoutMode, setLayoutMode] = useState<'cluster' | 'timeline'>(initialLayoutMode);
  const [showLabels, setShowLabels] = useState(initialShowLabels);
  // Default STILL so labels & hierarchy are immediately razor-clear; user can drag or toggle spin anytime
  const [autoRotate, setAutoRotate] = useState(false);
  const [plasticityMode, setPlasticityMode] = useState(initialPlasticityMode);
  const [hovered, setHovered] = useState<HoverAnchor | null>(null);

  useEffect(() => { setLayoutMode(initialLayoutMode); }, [initialLayoutMode]);
  useEffect(() => { setShowLabels(initialShowLabels); }, [initialShowLabels]);
  useEffect(() => { setPlasticityMode(initialPlasticityMode); }, [initialPlasticityMode]);

  const selectedIdRef = useRef<string | null>(selectedId);
  const highlightIdsRef = useRef<Set<string>>(highlightIds);
  const appearanceRef = useRef<'dark' | 'light'>(appearance);
  const showLabelsRef = useRef<boolean>(showLabels);
  const autoRotateRef = useRef<boolean>(autoRotate);
  const plasticityModeRef = useRef<boolean>(plasticityMode);
  const onSelectRef = useRef(onSelect);
  const wakeRenderRef = useRef<() => void>(() => {});

  selectedIdRef.current = selectedId;
  highlightIdsRef.current = highlightIds;
  appearanceRef.current = appearance;
  showLabelsRef.current = showLabels;
  autoRotateRef.current = autoRotate;
  plasticityModeRef.current = plasticityMode;
  onSelectRef.current = onSelect;

  const sceneScale = useMemo(
    () => Math.max(1.0, Math.sqrt(Math.max(entities.length, 18) / 52)),
    [entities.length]
  );

  const camRef = useRef({
    yaw: 0.44,
    pitch: 0.2,
    dist: 690,
    targetDist: 690,
    velYaw: 0,
    velPitch: 0,
    target: { x: 0, y: 0, z: 0 },
    flyTo: null as null | { yaw: number; pitch: number; dist: number; target: Vec3 },
  });

  const nodeMapRef = useRef<Map<string, PositionedNode>>(new Map());
  const hoveredIdRef = useRef<string | null>(null);

  // Trigger smooth on-demand render when visual props change (0% idle CPU!)
  useEffect(() => {
    wakeRenderRef.current();
  }, [selectedId, highlightIds, appearance, showLabels, autoRotate, plasticityMode]);

  // Compute spacious, cleanly separated 3D constellation layout
  const { positioned, edges, timelineBands } = useMemo(() => {
    const S = sceneScale;
    const degMap = new Map<string, number>();
    for (const r of relations) {
      degMap.set(r.fromId, (degMap.get(r.fromId) ?? 0) + 1);
      degMap.set(r.toId, (degMap.get(r.toId) ?? 0) + 1);
    }

    const nodes: PositionedNode[] = entities.map((entity) => {
      const degree = degMap.get(entity.id) ?? 0;
      const isHub = entity.entityType === 'project';
      const plasticity = computePlasticity(entity);
      const imp = Number.isFinite(entity.importance) ? entity.importance : 3;
      const baseRadius = isHub
        ? 11.8 + Math.min(degree, 10) * 0.42
        : 6.2 + imp * 0.65 + Math.min(degree, 8) * 0.24;
      return {
        entity,
        x: 0,
        y: 0,
        z: 0,
        degree,
        baseRadius,
        plasticity,
        animAlpha: entity.status === 'archived' ? 0.42 : 1,
        animScale: 1,
      };
    });

    const nMap = new Map(nodes.map((n) => [n.entity.id, n]));
    const projKeys = Array.from(new Set(nodes.map((n) => n.entity.project))).sort();
    const bands: { project: string; z: number }[] = [];

    if (layoutMode === 'cluster') {
      const hubs = nodes.filter((n) => n.entity.entityType === 'project');
      const hubByProj = new Map<string, PositionedNode>();

      // Space project hubs widely apart so clusters have generous whitespace
      hubs.forEach((hub, hi) => {
        const ang = (hi / Math.max(hubs.length, 1)) * Math.PI * 2 + 0.35;
        const radX = hubs.length <= 1 ? 0 : 154 * S;
        const radZ = hubs.length <= 1 ? 0 : 134 * S;
        const p = clampToVolume(
          Math.cos(ang) * radX,
          Math.sin(hi * 1.85 + 0.4) * 58 * S,
          Math.sin(ang) * radZ,
          S
        );
        hub.x = p.x;
        hub.y = p.y;
        hub.z = p.z;
        hubByProj.set(hub.entity.project, hub);
        hubByProj.set(hub.entity.name, hub);
      });

      const byProject = new Map<string, PositionedNode[]>();
      for (const n of nodes) {
        if (n.entity.entityType === 'project') continue;
        const key = n.entity.project || '__global__';
        const list = byProject.get(key) ?? [];
        list.push(n);
        byProject.set(key, list);
      }

      const orphanNodes: PositionedNode[] = [];
      for (const [proj, group] of byProject.entries()) {
        const rootProj = proj.includes('/') ? proj.split('/')[0] : proj;
        const hub = hubByProj.get(proj) ?? hubByProj.get(rootProj);
        if (hub) {
          group.forEach((c, ci) => {
            const ct = (ci + 0.5) / Math.max(group.length, 1);
            const inc = Math.acos(clamp(1 - 2 * ct, -1, 1));
            const az = ci * GOLDEN + 0.9;
            const dr = (80 + (ci % 4) * 22) * S;
            const p = clampToVolume(
              hub.x + Math.sin(inc) * Math.cos(az) * dr,
              hub.y + Math.cos(inc) * dr * 0.78,
              hub.z + Math.sin(inc) * Math.sin(az) * dr,
              S
            );
            c.x = p.x;
            c.y = p.y;
            c.z = p.z;
          });
        } else {
          orphanNodes.push(...group);
        }
      }

      const orphanTotal = Math.max(orphanNodes.length, 1);
      orphanNodes.forEach((c, oi) => {
        const t = (oi + 0.5) / orphanTotal;
        const inc = Math.acos(clamp(1 - 2 * t, -1, 1));
        const az = oi * GOLDEN;
        const rr = (96 + (oi % 3) * 32) * S;
        const p = clampToVolume(
          Math.sin(inc) * Math.cos(az) * rr,
          Math.cos(inc) * rr * 0.74,
          Math.sin(inc) * Math.sin(az) * rr,
          S
        );
        c.x = p.x;
        c.y = p.y;
        c.z = p.z;
      });

      // Strong 3D repulsion relaxation so every sphere sits well apart with clean breathing room
      const minSep = 82 * S;
      for (let iter = 0; iter < 68; iter++) {
        for (let i = 0; i < nodes.length; i++) {
          const a = nodes[i];
          for (let j = i + 1; j < nodes.length; j++) {
            const b = nodes[j];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const dz = b.z - a.z;
            const rawDist = Math.hypot(dx, dy, dz);
            if (!Number.isFinite(rawDist)) continue;
            const dist = rawDist > 0.01 ? rawDist : 0.01;
            const targetSep = minSep + (a.baseRadius + b.baseRadius) * 1.65;
            if (dist < targetSep) {
              const push = ((targetSep - dist) / targetSep) * 4.0;
              const ux = dx / dist;
              const uy = dy / dist;
              const uz = dz / dist;
              const aW = a.entity.entityType === 'project' ? 0.3 : 0.5;
              const bW = b.entity.entityType === 'project' ? 0.3 : 0.5;
              a.x -= ux * push * aW;
              a.y -= uy * push * aW;
              a.z -= uz * push * aW;
              b.x += ux * push * bW;
              b.y += uy * push * bW;
              b.z += uz * push * bW;
            }
          }
        }
        for (const r of relations) {
          const a = nMap.get(r.fromId);
          const b = nMap.get(r.toId);
          if (!a || !b) continue;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dz = b.z - a.z;
          const rawDist = Math.hypot(dx, dy, dz);
          if (!Number.isFinite(rawDist) || rawDist <= 0) continue;
          const dist = rawDist;
          const ideal = 118 * S;
          if (dist > ideal) {
            const pull = (dist - ideal) * 0.012;
            const ux = dx / dist;
            const uy = dy / dist;
            const uz = dz / dist;
            a.x += ux * pull;
            a.y += uy * pull;
            a.z += uz * pull;
            b.x -= ux * pull;
            b.y -= uy * pull;
            b.z -= uz * pull;
          }
        }
        for (const n of nodes) {
          const p = clampToVolume(n.x, n.y, n.z, S);
          n.x = p.x;
          n.y = p.y;
          n.z = p.z;
        }
      }
    } else {
      // 3D Timeline strata
      const times = nodes.map((n) => new Date(n.entity.updatedAt).getTime() || Date.now());
      const minT = Math.min(...times);
      const maxT = Math.max(...times);
      const span = Math.max(maxT - minT, 1);

      projKeys.forEach((pk, pi) => {
        bands.push({ project: pk, z: (pi - (projKeys.length - 1) / 2) * 90 * S });
      });

      nodes.forEach((n, idx) => {
        const pi = projKeys.indexOf(n.entity.project);
        const bandZ = (pi - (projKeys.length - 1) / 2) * 90 * S;
        const ts = new Date(n.entity.updatedAt).getTime() || minT;
        const frac = span > 1000 ? (ts - minT) / span : idx / Math.max(nodes.length - 1, 1);
        n.x = (frac - 0.5) * 370 * S;
        n.y = ((n.entity.importance - 3) * 30 + Math.sin(idx * 1.9) * 20) * S;
        n.z = bandZ + Math.cos(idx * 2.3) * 16 * S;
      });
    }

    const pairCount = new Map<string, number>();
    const edgeList: EdgeItem[] = [];
    for (const rel of relations) {
      const src = nMap.get(rel.fromId);
      const tgt = nMap.get(rel.toId);
      if (!src || !tgt) continue;
      const dist = Math.hypot(tgt.x - src.x, tgt.y - src.y, tgt.z - src.z);
      if (dist < 1) continue;
      const pKey = [rel.fromId, rel.toId].sort().join('::');
      const pIdx = pairCount.get(pKey) ?? 0;
      pairCount.set(pKey, pIdx + 1);

      const mx = (src.x + tgt.x) / 2;
      const my = (src.y + tgt.y) / 2;
      const mz = (src.z + tgt.z) / 2;
      const norm = Math.hypot(mx, my, mz) || 1;
      const bow = dist * (0.12 + pIdx * 0.06) * (pIdx % 2 === 0 ? 1 : -1);
      edgeList.push({
        rel,
        src,
        tgt,
        mid: {
          x: mx - (mx / norm) * bow,
          y: my - (my / norm) * bow + (pIdx > 0 ? pIdx * 8 : 0),
          z: mz - (mz / norm) * bow,
        },
      });
    }

    nodeMapRef.current = nMap;
    return {
      positioned: nodes,
      edges: edgeList,
      timelineBands: bands,
    };
  }, [entities, relations, layoutMode, sceneScale]);

  // Smooth fly-to camera when selectedId changes
  useEffect(() => {
    if (!selectedId) return;
    const node = nodeMapRef.current.get(selectedId);
    if (!node) return;
    const targetYaw = Math.atan2(node.x, node.z) + 0.28;
    const targetPitch = clamp(node.y / (280 * sceneScale), -0.45, 0.45);
    camRef.current.flyTo = {
      yaw: targetYaw,
      pitch: targetPitch,
      dist: 430 * sceneScale,
      target: { x: node.x * 0.42, y: node.y * 0.42, z: node.z * 0.42 },
    };
    setAutoRotate(false);
    wakeRenderRef.current();
  }, [selectedId, sceneScale]);

  useEffect(() => {
    const baseDist = 690 * sceneScale;
    camRef.current.dist = baseDist;
    camRef.current.targetDist = baseDist;
    wakeRenderRef.current();
  }, [sceneScale]);

  // Main HiDPI On-Demand Minimalist 3D Renderer (0% CPU when still, silky 60/120fps on interact)
  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = Math.max(host.clientWidth, 320);
    let height = Math.max(host.clientHeight, 320);
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let rafId = 0;

    const wakeRender = () => {
      if (rafId === 0) rafId = requestAnimationFrame(drawFrame);
    };
    wakeRenderRef.current = wakeRender;

    const resize = () => {
      const nextW = Math.max(host.clientWidth, 120);
      const nextH = Math.max(host.clientHeight, 120);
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

    let latestProjected: ProjectedNode[] = [];
    let isDragging = false;
    let pointerDown = { x: 0, y: 0 };
    let lastPointer = { x: 0, y: 0 };
    let frame = 0;
    const S = sceneScale;
    const depthSpan = 265 * S;

    const pickNodeAt = (clientX: number, clientY: number): ProjectedNode | null => {
      const rect = canvas.getBoundingClientRect();
      const mx = clientX - rect.left;
      const my = clientY - rect.top;
      for (let i = latestProjected.length - 1; i >= 0; i--) {
        const p = latestProjected[i];
        const hitR = Math.max(p.radius + 5, 12);
        if (Math.hypot(mx - p.sx, my - p.sy) <= hitR) return p;
      }
      return null;
    };

    function drawFrame() {
      rafId = 0;
      if (!ctx || !canvas) return;
      frame++;
      let needNext = false;

      const cam = camRef.current;
      const isLight = appearanceRef.current === 'light';
      const selId = selectedIdRef.current;
      const hlIds = highlightIdsRef.current;
      const hovId = hoveredIdRef.current;
      const usePlasticity = plasticityModeRef.current;
      const drawLabels = showLabelsRef.current;

      // Camera motion (fly-to, drag inertia, zoom easing, or optional slow auto-rotate)
      if (cam.flyTo) {
        cam.yaw += normalizeAngleDelta(cam.flyTo.yaw - cam.yaw) * 0.11;
        cam.pitch += (cam.flyTo.pitch - cam.pitch) * 0.11;
        cam.targetDist += (cam.flyTo.dist - cam.targetDist) * 0.12;
        cam.target.x += (cam.flyTo.target.x - cam.target.x) * 0.11;
        cam.target.y += (cam.flyTo.target.y - cam.target.y) * 0.11;
        cam.target.z += (cam.flyTo.target.z - cam.target.z) * 0.11;
        const done =
          Math.abs(normalizeAngleDelta(cam.flyTo.yaw - cam.yaw)) < 0.006 &&
          Math.abs(cam.flyTo.pitch - cam.pitch) < 0.006 &&
          Math.abs(cam.flyTo.dist - cam.dist) < 1.8 &&
          Math.hypot(
            cam.flyTo.target.x - cam.target.x,
            cam.flyTo.target.y - cam.target.y,
            cam.flyTo.target.z - cam.target.z
          ) < 1.0;
        if (done) cam.flyTo = null;
        else needNext = true;
      } else if (!isDragging) {
        if (Math.abs(cam.velYaw) > 0.00015 || Math.abs(cam.velPitch) > 0.00015) {
          cam.yaw += cam.velYaw;
          cam.pitch = clamp(cam.pitch + cam.velPitch, -1.16, 1.16);
          cam.velYaw *= 0.9;
          cam.velPitch *= 0.9;
          needNext = true;
        } else if (autoRotateRef.current) {
          cam.yaw += 0.0018;
          needNext = true;
        }
      }

      if (Math.abs(cam.targetDist - cam.dist) > 0.4) {
        cam.dist += (cam.targetDist - cam.dist) * 0.16;
        needNext = true;
      } else {
        cam.dist = cam.targetDist;
      }

      const cosY = Math.cos(cam.yaw);
      const sinY = Math.sin(cam.yaw);
      const cosP = Math.cos(cam.pitch);
      const sinP = Math.sin(cam.pitch);
      const cx = width * 0.5;
      const cy = height * 0.5;
      const focal = Math.min(width, height) * 0.98;

      const project = (p: Vec3) => {
        const dx = p.x - cam.target.x;
        const dy = p.y - cam.target.y;
        const dz = p.z - cam.target.z;
        const rx = dx * cosY - dz * sinY;
        const rz1 = dx * sinY + dz * cosY;
        const ry = dy * cosP - rz1 * sinP;
        const rz = dy * sinP + rz1 * cosP;
        const camZ = Math.max(45, cam.dist - rz);
        const scale = focal / camZ;
        return {
          sx: cx + rx * scale,
          sy: cy - ry * scale,
          rz,
          scale,
          depth01: clamp((rz + depthSpan) / (depthSpan * 2), 0, 1),
        };
      };

      // 1) Pure minimalist canvas (zero visual noise, matches Obsidian Slate / Paper Mist)
      const bgHex = isLight ? '#f8f9fb' : '#0c0e13';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = bgHex;
      ctx.fillRect(0, 0, width, height);

      const accentColor = isLight ? '#0284c7' : '#38bdf8';

      // Timeline subtle dashed rails (only in timeline mode)
      if (layoutMode === 'timeline') {
        ctx.save();
        ctx.lineCap = 'round';
        for (const band of timelineBands) {
          const lPt = project({ x: -145 * S, y: -64 * S, z: band.z });
          const rPt = project({ x: 145 * S, y: -64 * S, z: band.z });
          ctx.beginPath();
          ctx.setLineDash([4, 6]);
          ctx.moveTo(lPt.sx, lPt.sy);
          ctx.lineTo(rPt.sx, rPt.sy);
          ctx.strokeStyle = isLight ? 'rgba(100, 116, 139, 0.22)' : 'rgba(148, 163, 184, 0.18)';
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.setLineDash([]);
          ctx.font = '500 11px Inter, "PingFang SC", "Microsoft YaHei", sans-serif';
          ctx.fillStyle = isLight ? '#64748b' : '#94a3b8';
          ctx.textAlign = 'right';
          ctx.fillText(band.project === '__global__' ? '全局共享' : band.project, lPt.sx - 10, lPt.sy + 3.5);
        }
        ctx.restore();
      }

      // Active focus 1-hop neighbor set
      const activeFocusId = selId ?? hovId;
      const connectedFocus = new Set<string>();
      if (activeFocusId) {
        connectedFocus.add(activeFocusId);
        for (const ec of edges) {
          if (ec.rel.fromId === activeFocusId) connectedFocus.add(ec.rel.toId);
          if (ec.rel.toId === activeFocusId) connectedFocus.add(ec.rel.fromId);
        }
      }

      // 2) Project all nodes & interpolate hover/selection transitions smoothly
      const activePalette = isLight ? PALETTE_LIGHT : PALETTE_DARK;
      const projMap = new Map<string, ProjectedNode>();
      const projectedNodes: ProjectedNode[] = positioned.map((node) => {
        const pr = project(node);
        const isSel = selId === node.entity.id;
        const isHov = hovId === node.entity.id;
        const isSearchHit = hlIds.size > 0 && hlIds.has(node.entity.id);
        const isDimmed =
          (selId !== null && !connectedFocus.has(node.entity.id)) ||
          (hlIds.size > 0 && !isSearchHit);

        const targetAlpha = isSel || isHov || isSearchHit
          ? 1
          : isDimmed
            ? 0.15
            : node.entity.status === 'archived'
              ? 0.45
              : 1;
        const plasticityMul = usePlasticity ? 0.86 + node.plasticity * 0.2 : 1.0;
        const targetScale = isSel ? 1.18 : isHov ? 1.12 : isSearchHit ? 1.1 : 1.0;

        if (Math.abs(targetAlpha - node.animAlpha) > 0.004) {
          node.animAlpha += (targetAlpha - node.animAlpha) * 0.2;
          needNext = true;
        } else {
          node.animAlpha = targetAlpha;
        }
        if (Math.abs(targetScale - node.animScale) > 0.003) {
          node.animScale += (targetScale - node.animScale) * 0.22;
          needNext = true;
        } else {
          node.animScale = targetScale;
        }

        const radius = clamp(node.baseRadius * pr.scale * plasticityMul * node.animScale, 4, 30);
        const item: ProjectedNode = {
          node,
          sx: pr.sx,
          sy: pr.sy,
          rz: pr.rz,
          scale: pr.scale,
          radius,
          depth01: pr.depth01,
        };
        projMap.set(node.entity.id, item);
        return item;
      });

      projectedNodes.sort((a, b) => a.rz - b.rz);
      latestProjected = projectedNodes;

      if (hovId && needNext && frame % 2 === 0) {
        const hp = projMap.get(hovId);
        if (hp) {
          const rect = canvas.getBoundingClientRect();
          setHovered({
            entity: hp.node.entity,
            anchorX: rect.left + hp.sx,
            anchorTop: rect.top + hp.sy - hp.radius - 5,
            anchorBottom: rect.top + hp.sy + hp.radius + 5,
          });
        }
      }

      // 3) Quiet, Ultra-Clean Curved Connections (zero hairball; focused subgraph pops immediately)
      const projectedEdges = edges
        .map((edge) => {
          const ps = projMap.get(edge.src.entity.id);
          const pt = projMap.get(edge.tgt.entity.id);
          if (!ps || !pt) return null;
          const pm = project(edge.mid);
          return { edge, ps, pt, pm, avgRz: (ps.rz + pt.rz) * 0.5, avgD: (ps.depth01 + pt.depth01) * 0.5 };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => a.avgRz - b.avgRz);

      const activeEdgeBadges: { x: number; y: number; text: string }[] = [];

      ctx.save();
      ctx.lineCap = 'round';
      for (const item of projectedEdges) {
        const { edge, ps, pt, pm, avgD } = item;
        const isRelActive =
          activeFocusId !== null &&
          (edge.rel.fromId === activeFocusId || edge.rel.toId === activeFocusId);
        const isSearchActive =
          hlIds.size > 0 && (hlIds.has(edge.rel.fromId) || hlIds.has(edge.rel.toId));
        const isDimmed = (selId !== null && !isRelActive) || (hlIds.size > 0 && !isSearchActive);

        const sDx = pm.sx - ps.sx;
        const sDy = pm.sy - ps.sy;
        const sLen = Math.hypot(sDx, sDy) || 1;
        const startX = ps.sx + (sDx / sLen) * (ps.radius + 2.5);
        const startY = ps.sy + (sDy / sLen) * (ps.radius + 2.5);

        const eDx = pt.sx - pm.sx;
        const eDy = pt.sy - pm.sy;
        const eLen = Math.hypot(eDx, eDy) || 1;
        const endPad = isRelActive ? pt.radius + 7.5 : pt.radius + 2.5;
        const endX = pt.sx - (eDx / eLen) * endPad;
        const endY = pt.sy - (eDy / eLen) * endPad;

        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.quadraticCurveTo(pm.sx, pm.sy, endX, endY);

        if (isRelActive) {
          ctx.strokeStyle = isLight ? 'rgba(2, 132, 199, 0.88)' : 'rgba(56, 189, 248, 0.9)';
          ctx.lineWidth = 2.0;
        } else if (isSearchActive) {
          ctx.strokeStyle = isLight ? 'rgba(217, 119, 6, 0.78)' : 'rgba(251, 191, 36, 0.8)';
          ctx.lineWidth = 1.65;
        } else if (isDimmed) {
          ctx.strokeStyle = isLight ? 'rgba(100, 116, 139, 0.08)' : 'rgba(148, 163, 184, 0.07)';
          ctx.lineWidth = 0.75;
        } else {
          const alpha = 0.11 + avgD * 0.2;
          ctx.strokeStyle = isLight
            ? `rgba(100, 116, 139, ${alpha.toFixed(3)})`
            : `rgba(148, 163, 184, ${alpha.toFixed(3)})`;
          const edgeWeight = Number.isFinite(edge.rel.weight) ? edge.rel.weight : 0.6;
          ctx.lineWidth = clamp((0.8 + edgeWeight * 0.55) * ((ps.scale + pt.scale) * 0.5), 0.75, 1.5);
        }
        ctx.stroke();

        if (isRelActive) {
          const ang = Math.atan2(eDy, eDx);
          const headLen = 6.5;
          ctx.beginPath();
          ctx.moveTo(endX, endY);
          ctx.lineTo(endX - headLen * Math.cos(ang - 0.44), endY - headLen * Math.sin(ang - 0.44));
          ctx.lineTo(endX - headLen * Math.cos(ang + 0.44), endY - headLen * Math.sin(ang + 0.44));
          ctx.closePath();
          ctx.fillStyle = accentColor;
          ctx.fill();

          const bx = 0.25 * startX + 0.5 * pm.sx + 0.25 * endX;
          const by = 0.25 * startY + 0.5 * pm.sy + 0.25 * endY;
          activeEdgeBadges.push({ x: bx, y: by, text: edge.rel.relationType });
        }
      }
      ctx.restore();

      // 4) Pure Minimalist Flat Crisp Nodes (depth-scaled, crisp background cut-out border, zero clutter)
      for (const pn of projectedNodes) {
        const { node, sx, sy, radius: r, depth01 } = pn;
        const nodeColor = activePalette[node.entity.entityType] ?? ENTITY_TYPE_META[node.entity.entityType]?.color ?? accentColor;
        const isSel = selId === node.entity.id;
        const isHov = hovId === node.entity.id;
        const isSearchHit = hlIds.size > 0 && hlIds.has(node.entity.id);
        const isHub = node.entity.entityType === 'project';
        const isPinned = node.entity.status === 'pinned';

        // Clear depth hierarchy while keeping back nodes comfortably legible
        const depthAlpha = isSel || isHov || isSearchHit ? 1 : 0.48 + depth01 * 0.52;
        const finalAlpha = clamp(node.animAlpha * depthAlpha, 0.08, 1);

        ctx.save();
        ctx.globalAlpha = finalAlpha;

        // Project hub clean outer ring
        if (isHub && !isSel) {
          ctx.beginPath();
          ctx.arc(sx, sy, r + 4.2, 0, Math.PI * 2);
          ctx.strokeStyle = nodeColor;
          ctx.globalAlpha = finalAlpha * 0.42;
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.globalAlpha = finalAlpha;
        }

        // Pinned crisp dashed ring
        if (isPinned && !isSel) {
          ctx.save();
          ctx.beginPath();
          ctx.setLineDash([3, 3]);
          ctx.arc(sx, sy, r + 4.4, 0, Math.PI * 2);
          ctx.strokeStyle = isLight ? '#d97706' : '#fbbf24';
          ctx.globalAlpha = finalAlpha * 0.72;
          ctx.lineWidth = 1.25;
          ctx.stroke();
          ctx.restore();
        }

        // Active focus / hover / search ring
        if (isSel || isSearchHit || isHov) {
          const ringColor = isSel
            ? accentColor
            : isSearchHit
              ? '#f59e0b'
              : isLight
                ? '#0f172a'
                : '#f8fafc';
          if (isSel) {
            ctx.beginPath();
            ctx.arc(sx, sy, r + 9, 0, Math.PI * 2);
            ctx.fillStyle = ringColor;
            ctx.globalAlpha = finalAlpha * 0.14;
            ctx.fill();
            ctx.globalAlpha = finalAlpha;
          }
          ctx.beginPath();
          ctx.arc(sx, sy, r + 4.6, 0, Math.PI * 2);
          ctx.strokeStyle = ringColor;
          ctx.lineWidth = isSel ? 2.0 : 1.6;
          ctx.stroke();
        }

        // Crisp flat solid circle + background cut-out stroke (keeps overlapping nodes razor-clean)
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fillStyle = nodeColor;
        ctx.fill();
        ctx.strokeStyle = bgHex;
        ctx.lineWidth = clamp(r * 0.2, 1.6, 2.4);
        ctx.stroke();

        // Clean inner center dot for project hubs
        if (isHub && r >= 7.5) {
          ctx.beginPath();
          ctx.arc(sx, sy, Math.max(2.4, r * 0.24), 0, Math.PI * 2);
          ctx.fillStyle = isLight ? '#ffffff' : '#0c0e13';
          ctx.fill();
        }

        ctx.restore();
      }

      // 5) Active Edge Relation Pills (only on hover/select so canvas stays serene)
      if (activeEdgeBadges.length > 0 && activeEdgeBadges.length <= 12) {
        ctx.save();
        ctx.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const b of activeEdgeBadges) {
          const tw = ctx.measureText(b.text).width;
          const bw = tw + 10;
          const bh = 16;
          drawRoundedRect(ctx, b.x - bw / 2, b.y - bh / 2, bw, bh, 5);
          ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.96)' : 'rgba(18, 22, 31, 0.94)';
          ctx.fill();
          ctx.strokeStyle = isLight ? 'rgba(2, 132, 199, 0.35)' : 'rgba(56, 189, 248, 0.38)';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = isLight ? '#0369a1' : '#7dd3fc';
          ctx.fillText(b.text, b.x, b.y + 0.5);
        }
        ctx.restore();
      }

      // 6) High-Clarity Anti-Overlap Typography (crisp 12px text with generous spacing so labels NEVER collide)
      if (drawLabels) {
        const candidates = projectedNodes
          .map((pn) => {
            const id = pn.node.entity.id;
            const isSel = selId === id;
            const isHov = hovId === id;
            const isSearchHit = hlIds.size > 0 && hlIds.has(id);
            const isHub = pn.node.entity.entityType === 'project';
            const isPinned = pn.node.entity.status === 'pinned';
            const isConn = activeFocusId !== null && connectedFocus.has(id);
            let prio = pn.depth01 * 180;
            if (isSel) prio = 1000;
            else if (isHov) prio = 950;
            else if (isSearchHit) prio = 850;
            else if (isHub) prio = 700 + pn.depth01 * 50;
            else if (isConn) prio = 580 + pn.depth01 * 50;
            else if (isPinned) prio = 460 + pn.depth01 * 50;
            return { pn, prio, isSel, isHov, isSearchHit, isHub, isConn };
          })
          .filter(({ pn, isSel, isHov, isSearchHit, isHub, isConn }) => {
            if (pn.sx < 28 || pn.sx > width - 28 || pn.sy < 22 || pn.sy > height - 28) return false;
            if (isSel || isHov || isSearchHit || isHub || isConn) return true;
            if (selId !== null && !isConn) return false;
            return pn.depth01 > 0.3;
          })
          .sort((a, b) => b.prio - a.prio);

        const placed: { x1: number; y1: number; x2: number; y2: number }[] = [];
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        for (const c of candidates) {
          const { pn, isSel, isHov, isSearchHit, isHub } = c;
          const rawName = pn.node.entity.name;
          const text = rawName.length > 15 ? rawName.slice(0, 14) + '…' : rawName;
          const isPill = isSel || isHov || isHub;
          const fontSize = isPill ? 12.5 : 11.5;
          const fontWeight = isPill ? 600 : 500;
          ctx.font = `${fontWeight} ${fontSize}px Inter, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;

          const tw = ctx.measureText(text).width;
          const padX = isPill ? 9 : 4;
          const boxW = tw + padX * 2;
          const boxH = fontSize + 7;
          const lx = pn.sx;
          const ly = pn.sy + pn.radius + 13;

          // Generous breathing margin around every label so text never crowds
          const box = {
            x1: lx - boxW / 2 - 7,
            y1: ly - boxH / 2 - 4,
            x2: lx + boxW / 2 + 7,
            y2: ly + boxH / 2 + 4,
          };
          const collides =
            !isSel &&
            !isHov &&
            placed.some(
              (b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2)
            );
          if (collides) continue;
          placed.push(box);

          const alpha = isSel || isHov || isSearchHit ? 1 : clamp(0.55 + pn.depth01 * 0.45, 0.48, 1);
          ctx.globalAlpha = alpha * pn.node.animAlpha;

          if (isPill) {
            drawRoundedRect(ctx, lx - boxW / 2, ly - boxH / 2, boxW, boxH, 999);
            ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(18, 22, 31, 0.92)';
            ctx.fill();
            ctx.strokeStyle = isSel
              ? accentColor
              : isLight
                ? 'rgba(15, 23, 42, 0.14)'
                : 'rgba(255, 255, 255, 0.15)';
            ctx.lineWidth = isSel ? 1.4 : 1;
            ctx.stroke();

            ctx.fillStyle = isLight ? '#0f172a' : '#f8fafc';
            ctx.fillText(text, lx, ly + 0.5);
          } else {
            ctx.lineJoin = 'round';
            ctx.lineWidth = 4;
            ctx.strokeStyle = isLight ? 'rgba(248, 249, 251, 0.95)' : 'rgba(12, 14, 19, 0.95)';
            ctx.strokeText(text, lx, ly);
            ctx.fillStyle = isLight ? '#1e293b' : '#e2e8f0';
            ctx.fillText(text, lx, ly);
          }
        }
        ctx.restore();
      }

      if (needNext) {
        rafId = requestAnimationFrame(drawFrame);
      }
    }

    const onPointerDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      isDragging = true;
      pointerDown = { x: e.clientX, y: e.clientY };
      lastPointer = { x: e.clientX, y: e.clientY };
      camRef.current.flyTo = null;
      canvas.style.cursor = 'grabbing';
    };

    const onPointerMove = (e: MouseEvent) => {
      if (isDragging) {
        const dx = e.clientX - lastPointer.x;
        const dy = e.clientY - lastPointer.y;
        lastPointer = { x: e.clientX, y: e.clientY };
        const cam = camRef.current;
        cam.yaw -= dx * 0.006;
        cam.pitch = clamp(cam.pitch + dy * 0.0052, -1.16, 1.16);
        cam.velYaw = -dx * 0.004;
        cam.velPitch = dy * 0.0034;
        if (hoveredIdRef.current !== null) {
          hoveredIdRef.current = null;
          setHovered(null);
        }
        wakeRender();
        return;
      }

      const hit = pickNodeAt(e.clientX, e.clientY);
      const nextId = hit ? hit.node.entity.id : null;
      canvas.style.cursor = hit ? 'pointer' : 'grab';
      if (nextId !== hoveredIdRef.current) {
        hoveredIdRef.current = nextId;
        if (hit) {
          const rect = canvas.getBoundingClientRect();
          setHovered({
            entity: hit.node.entity,
            anchorX: rect.left + hit.sx,
            anchorTop: rect.top + hit.sy - hit.radius - 5,
            anchorBottom: rect.top + hit.sy + hit.radius + 5,
          });
        } else {
          setHovered(null);
        }
        wakeRender();
      }
    };

    const onPointerUp = (e: MouseEvent) => {
      if (!isDragging) return;
      isDragging = false;
      const moved = Math.hypot(e.clientX - pointerDown.x, e.clientY - pointerDown.y);
      if (moved <= 5) {
        const hit = pickNodeAt(e.clientX, e.clientY);
        onSelectRef.current(hit ? hit.node.entity : null);
      }
      const hitAfter = pickNodeAt(e.clientX, e.clientY);
      canvas.style.cursor = hitAfter ? 'pointer' : 'grab';
      wakeRender();
    };

    const onPointerLeave = () => {
      if (!isDragging) {
        hoveredIdRef.current = null;
        setHovered(null);
        canvas.style.cursor = 'grab';
        wakeRender();
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const cam = camRef.current;
      cam.flyTo = null;
      const factor = e.deltaY > 0 ? 1.09 : 0.92;
      cam.targetDist = clamp(cam.targetDist * factor, 210 * sceneScale, 1480 * sceneScale);
      wakeRender();
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(host);

    canvas.addEventListener('mousedown', onPointerDown);
    window.addEventListener('mousemove', onPointerMove);
    window.addEventListener('mouseup', onPointerUp);
    canvas.addEventListener('mouseleave', onPointerLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      canvas.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('mousemove', onPointerMove);
      window.removeEventListener('mouseup', onPointerUp);
      canvas.removeEventListener('mouseleave', onPointerLeave);
      canvas.removeEventListener('wheel', onWheel);
    };
  }, [positioned, edges, timelineBands, layoutMode, sceneScale]);

  const resetCamera = () => {
    camRef.current.flyTo = {
      yaw: 0.44,
      pitch: 0.2,
      dist: 690 * sceneScale,
      target: { x: 0, y: 0, z: 0 },
    };
    wakeRenderRef.current();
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
    <div ref={hostRef} className="ma-canvas-host">
      <canvas ref={canvasRef} style={{ display: 'block', width: '100%', height: '100%', cursor: 'grab' }} />

      {/* Minimalist Bottom Controls */}
      <div className="ma-float-controls">
        <button
          className={`ma-pill-btn ${layoutMode === 'cluster' ? 'active' : ''}`}
          onClick={() => {
            const next = layoutMode === 'cluster' ? 'timeline' : 'cluster';
            setLayoutMode(next);
            onPrefsChange?.({ layoutMode3d: next });
          }}
          title="切换星图聚类 / 3D 时间分层布局"
        >
          {layoutMode === 'cluster' ? <Compass size={13} /> : <Clock size={13} />}
          {layoutMode === 'cluster' ? '聚类' : '时间轴'}
        </button>
        <button
          className={`ma-pill-btn ${plasticityMode ? 'active' : ''}`}
          onClick={() => {
            const next = !plasticityMode;
            setPlasticityMode(next);
            onPrefsChange?.({ plasticityMode: next });
          }}
          title="按召回频率与近期活跃度缩放节点权重"
        >
          <Activity size={13} />
          {plasticityMode ? '热度权重' : '等大显示'}
        </button>
        <button
          className={`ma-pill-btn ${showLabels ? 'active' : ''}`}
          onClick={() => {
            const next = !showLabels;
            setShowLabels(next);
            onPrefsChange?.({ showLabels3d: next });
          }}
          title="显示/隐藏防重叠节点标签"
        >
          <Tag size={13} />
          {showLabels ? '标签: 开' : '标签: 关'}
        </button>
        <button
          className={`ma-pill-btn ${autoRotate ? 'active' : ''}`}
          onClick={() => setAutoRotate((v) => !v)}
          title="开启/暂停缓慢自动旋转"
        >
          {autoRotate ? <Pause size={13} /> : <Play size={13} />}
          {autoRotate ? '停止旋转' : '自动旋转'}
        </button>
        <button className="ma-pill-btn" onClick={resetCamera} title="重置 3D 视角">
          <RotateCcw size={13} />
          复位
        </button>
      </div>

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
            <span>· {hovered.entity.project === '__global__' ? '全局' : hovered.entity.project}</span>
            <span>· ★{hovered.entity.importance}</span>
            <span>· {hovered.entity.observations.length} 观察</span>
          </div>
          {hovered.entity.summary && <div className="ma-tooltip-desc">{hovered.entity.summary}</div>}
        </div>
      )}

      {entities.length === 0 && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--ma-text-muted)',
            pointerEvents: 'none',
          }}
        >
          <EyeOff size={18} style={{ marginRight: 8 }} /> 当前筛选条件下暂无匹配的记忆节点
        </div>
      )}
    </div>
  );
};
