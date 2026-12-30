import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Clock,
  Compass,
  EyeOff,
  Pause,
  Play,
  RotateCcw,
  Tag,
} from 'lucide-react';
import {
  ENTITY_TYPE_META,
  canonicalRootProject,
  formatShortNodeLabel,
  type MemoryEntity,
  type MemoryRelation,
  type UiPrefs,
} from '../../shared/types';
import { PALETTE_DARK, PALETTE_LIGHT, getClusterTint, getSatinStops } from '../theme';

interface Brain3DViewProps {
  entities: MemoryEntity[];
  relations: MemoryRelation[];
  selectedId: string | null;
  highlightIds: Set<string>;
  appearance: 'dark' | 'light';
  initialLayoutMode?: 'cluster' | 'timeline';
  initialShowLabels?: boolean;
  initialPlasticityMode?: boolean;
  projectTotals?: Record<string, number>;
  focusSubsetActive?: boolean;
  fullDegreeMap?: Map<string, number>;
  activeProjectFilter?: string;
  onDrillProject?: (rootProject: string) => void;
  onClearProjectFilter?: () => void;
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
  plasticity: number;
  animAlpha: number;
  animScale: number;
}

interface EdgeItem {
  rel: MemoryRelation;
  src: PositionedNode;
  tgt: PositionedNode;
  mid: Vec3;
}

interface VirtualTether {
  src: PositionedNode;
  tgt: PositionedNode;
}

interface ClusterAura {
  project: string;
  center: Vec3;
  worldRadius: number;
  count: number;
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
  const rx = 315 * S;
  const ry = 235 * S;
  const rz = 300 * S;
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
  projectTotals,
  focusSubsetActive = false,
  fullDegreeMap,
  activeProjectFilter = 'all',
  onDrillProject,
  onClearProjectFilter,
  onPrefsChange,
  onSelect,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [layoutMode, setLayoutMode] = useState<'cluster' | 'timeline'>(initialLayoutMode);
  const [showLabels, setShowLabels] = useState(initialShowLabels);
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
  const projectTotalsRef = useRef<Record<string, number> | undefined>(projectTotals);
  const onSelectRef = useRef(onSelect);
  const onDrillProjectRef = useRef(onDrillProject);
  const wakeRenderRef = useRef<() => void>(() => {});

  selectedIdRef.current = selectedId;
  highlightIdsRef.current = highlightIds;
  appearanceRef.current = appearance;
  showLabelsRef.current = showLabels;
  autoRotateRef.current = autoRotate;
  plasticityModeRef.current = plasticityMode;
  projectTotalsRef.current = projectTotals;
  onSelectRef.current = onSelect;
  onDrillProjectRef.current = onDrillProject;

  const sceneScale = useMemo(
    () => Math.max(1.0, Math.cbrt(Math.max(entities.length, 28) / 28)),
    [entities.length]
  );

  const camRef = useRef({
    yaw: 0.74,
    pitch: 0.35,
    dist: 480,
    targetDist: 480,
    velYaw: 0,
    velPitch: 0,
    target: { x: 0, y: 0, z: 0 },
    flyTo: null as null | { yaw: number; pitch: number; dist: number; target: Vec3 },
  });

  const nodeMapRef = useRef<Map<string, PositionedNode>>(new Map());
  const hoveredIdRef = useRef<string | null>(null);

  useEffect(() => {
    wakeRenderRef.current();
  }, [selectedId, highlightIds, appearance, showLabels, autoRotate, plasticityMode, projectTotals]);

  // Compute balanced, sculpted 3D constellation layout
  const { positioned, edges, virtualTethers, clusterAuras, visiblePerCluster, canonicalHubIds, sceneRadius, timelineBands } = useMemo(() => {
    const S = sceneScale;
    const degMap = new Map<string, number>();
    for (const r of relations) {
      degMap.set(r.fromId, (degMap.get(r.fromId) ?? 0) + 1);
      degMap.set(r.toId, (degMap.get(r.toId) ?? 0) + 1);
    }

    // Identify strictly ONE canonical hub per root project so sub-project items don't stack giant brown spheres
    const canonicalByCluster = new Map<string, MemoryEntity>();
    for (const e of entities) {
      if (e.entityType !== 'project') continue;
      const ck = canonicalRootProject(e.project);
      const isExact = e.name === ck || e.name === e.project;
      const prev = canonicalByCluster.get(ck);
      if (!prev || isExact) {
        canonicalByCluster.set(ck, e);
      }
    }
    const canonIds = new Set(Array.from(canonicalByCluster.values()).map((e) => e.id));

    const nodes: PositionedNode[] = entities.map((entity) => {
      const degree = degMap.get(entity.id) ?? 0;
      const isCanonHub = canonIds.has(entity.id);
      const plasticity = computePlasticity(entity);
      const imp = Number.isFinite(entity.importance) ? entity.importance : 3;
      const baseRadius = isCanonHub
        ? 9.4 + Math.min(degree, 10) * 0.25
        : 4.6 + imp * 0.48 + Math.min(degree, 8) * 0.16;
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
    const projKeys = Array.from(new Set(nodes.map((n) => canonicalRootProject(n.entity.project)))).sort();
    const bands: { project: string; z: number }[] = [];
    const auras: ClusterAura[] = [];
    const visCounts = new Map<string, number>();
    for (const n of nodes) {
      const rk = canonicalRootProject(n.entity.project);
      visCounts.set(rk, (visCounts.get(rk) ?? 0) + 1);
    }

    const hubByCluster = new Map<string, PositionedNode>();
    for (const [ck, ent] of canonicalByCluster.entries()) {
      const node = nMap.get(ent.id);
      if (node) hubByCluster.set(ck, node);
    }

    if (layoutMode === 'cluster') {
      const grouped = new Map<string, PositionedNode[]>();
      for (const n of nodes) {
        const ck = canonicalRootProject(n.entity.project);
        const list = grouped.get(ck) ?? [];
        list.push(n);
        grouped.set(ck, list);
      }

      const sortedClusters = Array.from(grouped.entries()).sort((a, b) => {
        if (b[1].length !== a[1].length) return b[1].length - a[1].length;
        return a[0].localeCompare(b[0]);
      });

      const clusterCenters = new Map<string, Vec3>();

      if (sortedClusters.length === 1) {
        const [ck, grp] = sortedClusters[0];
        clusterCenters.set(ck, { x: 0, y: 0, z: 0 });
        const hub = hubByCluster.get(ck);
        if (hub) {
          hub.x = 0;
          hub.y = 0;
          hub.z = 0;
        }
        const others = grp
          .filter((n) => n !== hub)
          .sort((a, b) => {
            const sa = (a.entity.status === 'pinned' ? 30 : 0) + a.entity.importance * 4 + a.degree * 2;
            const sb = (b.entity.status === 'pinned' ? 30 : 0) + b.entity.importance * 4 + b.degree * 2;
            return sb - sa;
          });
        const maxR = Math.min(215 * S, 108 + Math.cbrt(others.length) * 38);
        others.forEach((c, ci) => {
          const frac = (ci + 0.5) / Math.max(others.length, 1);
          const inc = Math.acos(clamp(1 - 2 * frac, -1, 1));
          const az = ci * GOLDEN + 0.6;
          const dr = maxR * (0.4 + 0.58 * Math.sqrt(frac));
          const p = clampToVolume(
            Math.sin(inc) * Math.cos(az) * dr,
            Math.cos(inc) * dr * 0.8,
            Math.sin(inc) * Math.sin(az) * dr,
            S
          );
          c.x = p.x;
          c.y = p.y;
          c.z = p.z;
        });
      } else {
        // True 3D Fibonacci spherical distribution for cluster centers (real vertical depth, zero flat pancake!)
        const major = sortedClusters.filter(([, g]) => g.length >= 3);
        const micro = sortedClusters.filter(([, g]) => g.length < 3);

        const orderedMajor: typeof major = [];
        let lo = 0;
        let hi = major.length - 1;
        while (lo <= hi) {
          orderedMajor.push(major[lo++]);
          if (lo <= hi) orderedMajor.push(major[hi--]);
        }

        const sphereR = 178 * S;
        orderedMajor.forEach(([ck], idx) => {
          const t = (idx + 0.5) / Math.max(orderedMajor.length, 1);
          const yNorm = 1 - 2 * t; // spans -0.83 .. +0.83 vertically!
          const radial = Math.sqrt(Math.max(0.16, 1 - yNorm * yNorm));
          const az = idx * GOLDEN + 0.45;
          const center = clampToVolume(
            Math.cos(az) * radial * sphereR * 1.12,
            yNorm * sphereR * 0.72,
            Math.sin(az) * radial * sphereR * 1.05,
            S
          );
          clusterCenters.set(ck, center);
        });

        micro.forEach(([ck], idx) => {
          const az = idx * 2.1 + 3.65;
          const center = clampToVolume(
            Math.cos(az) * (205 * S),
            (idx % 2 === 0 ? -1 : 1) * 92 * S,
            Math.sin(az) * (185 * S),
            S
          );
          clusterCenters.set(ck, center);
        });

        for (const [ck, grp] of sortedClusters) {
          const center = clusterCenters.get(ck) ?? { x: 0, y: 0, z: 0 };
          const hub = hubByCluster.get(ck);
          if (hub) {
            hub.x = center.x;
            hub.y = center.y;
            hub.z = center.z;
          }
          const members = grp.filter((n) => n !== hub);
          const clusterRad = Math.min(110 * S, 62 + Math.cbrt(members.length) * 26);
          members.forEach((c, ci) => {
            const ct = (ci + 0.5) / Math.max(members.length, 1);
            const inc = Math.acos(clamp(1 - 2 * ct, -1, 1));
            const az = ci * GOLDEN + 0.8;
            const dr = clusterRad * (0.64 + ((ci % 3) / 3) * 0.36);
            const p = clampToVolume(
              center.x + Math.sin(inc) * Math.cos(az) * dr,
              center.y + Math.cos(inc) * dr * 0.85,
              center.z + Math.sin(inc) * Math.sin(az) * dr,
              S
            );
            c.x = p.x;
            c.y = p.y;
            c.z = p.z;
          });
        }
      }

      // Generous cohesive relaxation so nodes NEVER clump like grapes
      const minSep = 48 + Math.min(14, S * 5);
      const iters = nodes.length > 200 ? 36 : 56;
      for (let iter = 0; iter < iters; iter++) {
        for (let i = 0; i < nodes.length; i++) {
          const a = nodes[i];
          const ca = canonicalRootProject(a.entity.project);
          for (let j = i + 1; j < nodes.length; j++) {
            const b = nodes[j];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const dz = b.z - a.z;
            const rawDist = Math.hypot(dx, dy, dz);
            if (!Number.isFinite(rawDist)) continue;
            const dist = rawDist > 0.01 ? rawDist : 0.01;
            const sameCluster = ca === canonicalRootProject(b.entity.project);
            const targetSep = (sameCluster ? minSep : minSep * 1.85) + (a.baseRadius + b.baseRadius) * 1.5;
            if (dist < targetSep) {
              const push = ((targetSep - dist) / targetSep) * (sameCluster ? 2.1 : 3.0);
              const ux = dx / dist;
              const uy = dy / dist;
              const uz = dz / dist;
              const aW = canonIds.has(a.entity.id) ? 0.14 : 0.5;
              const bW = canonIds.has(b.entity.id) ? 0.14 : 0.5;
              a.x -= ux * push * aW;
              a.y -= uy * push * aW;
              a.z -= uz * push * aW;
              b.x += ux * push * bW;
              b.y += uy * push * bW;
              b.z += uz * push * bW;
            }
          }
        }
        for (const n of nodes) {
          if (canonIds.has(n.entity.id)) continue;
          const center = clusterCenters.get(canonicalRootProject(n.entity.project));
          if (!center) continue;
          n.x += (center.x - n.x) * 0.024;
          n.y += (center.y - n.y) * 0.024;
          n.z += (center.z - n.z) * 0.024;
        }
        for (const r of relations) {
          const a = nMap.get(r.fromId);
          const b = nMap.get(r.toId);
          if (!a || !b) continue;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dz = b.z - a.z;
          const dist = Math.hypot(dx, dy, dz);
          if (!Number.isFinite(dist) || dist <= 0) continue;
          const isPeer = !canonIds.has(a.entity.id) && !canonIds.has(b.entity.id);
          const ideal = isPeer ? 68 : 92;
          if (dist > ideal) {
            const pull = (dist - ideal) * (isPeer ? 0.022 : 0.018);
            const ux = dx / dist;
            const uy = dy / dist;
            const uz = dz / dist;
            const aW = canonIds.has(a.entity.id) ? 0.14 : 0.5;
            const bW = canonIds.has(b.entity.id) ? 0.14 : 0.5;
            a.x += ux * pull * aW;
            a.y += uy * pull * aW;
            a.z += uz * pull * aW;
            b.x -= ux * pull * bW;
            b.y -= uy * pull * bW;
            b.z -= uz * pull * bW;
          }
        }
        for (const n of nodes) {
          const p = clampToVolume(n.x, n.y, n.z, S);
          n.x = p.x;
          n.y = p.y;
          n.z = p.z;
        }
      }

      if (sortedClusters.length > 1) {
        for (const [ck, grp] of sortedClusters) {
          if (grp.length < 3) continue;
          let sx = 0;
          let sy = 0;
          let sz = 0;
          for (const n of grp) {
            sx += n.x;
            sy += n.y;
            sz += n.z;
          }
          const cx = sx / grp.length;
          const cy = sy / grp.length;
          const cz = sz / grp.length;
          let maxR = 54;
          for (const n of grp) {
            const d = Math.hypot(n.x - cx, n.y - cy, n.z - cz);
            if (d > maxR) maxR = d;
          }
          auras.push({
            project: ck,
            center: { x: cx, y: cy, z: cz },
            worldRadius: Math.min(maxR + 36, 165 * S),
            count: grp.length,
          });
        }
      }
    } else {
      const times = nodes.map((n) => new Date(n.entity.updatedAt).getTime() || Date.now());
      const minT = Math.min(...times);
      const maxT = Math.max(...times);
      const span = Math.max(maxT - minT, 1);

      projKeys.forEach((pk, pi) => {
        bands.push({ project: pk, z: (pi - (projKeys.length - 1) / 2) * 84 * S });
      });

      nodes.forEach((n, idx) => {
        const pi = projKeys.indexOf(canonicalRootProject(n.entity.project));
        const bandZ = (pi - (projKeys.length - 1) / 2) * 84 * S;
        const ts = new Date(n.entity.updatedAt).getTime() || minT;
        const frac = span > 1000 ? (ts - minT) / span : idx / Math.max(nodes.length - 1, 1);
        n.x = (frac - 0.5) * 360 * S;
        n.y = ((n.entity.importance - 3) * 28 + Math.sin(idx * 1.9) * 18) * S;
        n.z = bandZ + Math.cos(idx * 2.3) * 14 * S;
      });
    }

    // Center constellation mass cleanly around origin & compute true bounding radius for auto-framing
    let meanX = 0;
    let meanY = 0;
    let meanZ = 0;
    if (nodes.length > 0 && layoutMode === 'cluster') {
      for (const n of nodes) {
        meanX += n.x;
        meanY += n.y;
        meanZ += n.z;
      }
      meanX /= nodes.length;
      meanY /= nodes.length;
      meanZ /= nodes.length;
      for (const n of nodes) {
        n.x -= meanX;
        n.y -= meanY;
        n.z -= meanZ;
      }
      for (const a of auras) {
        a.center.x -= meanX;
        a.center.y -= meanY;
        a.center.z -= meanZ;
      }
    }
    let maxExtent = 160;
    for (const n of nodes) {
      const d = Math.hypot(n.x, n.y, n.z);
      if (d > maxExtent) maxExtent = d;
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
      const bow = dist * (0.09 + pIdx * 0.05) * (pIdx % 2 === 0 ? 1 : -1);
      edgeList.push({
        rel,
        src,
        tgt,
        mid: {
          x: mx - (mx / norm) * bow,
          y: my - (my / norm) * bow + (pIdx > 0 ? pIdx * 7 : 0),
          z: mz - (mz / norm) * bow,
        },
      });
    }

    const tethers: VirtualTether[] = [];
    if (focusSubsetActive) {
      for (const n of nodes) {
        if (canonIds.has(n.entity.id)) continue;
        if (n.degree > 0) continue;
        if (fullDegreeMap && (fullDegreeMap.get(n.entity.id) ?? 0) === 0) continue;
        const hub = hubByCluster.get(canonicalRootProject(n.entity.project));
        if (hub && hub !== n) {
          tethers.push({ src: n, tgt: hub });
        }
      }
    }

    nodeMapRef.current = nMap;
    return {
      positioned: nodes,
      edges: edgeList,
      virtualTethers: tethers,
      clusterAuras: auras,
      visiblePerCluster: visCounts,
      canonicalHubIds: canonIds,
      sceneRadius: maxExtent,
      timelineBands: bands,
    };
  }, [entities, relations, layoutMode, sceneScale, focusSubsetActive, fullDegreeMap]);

  const defaultDist = useMemo(
    () => clamp(sceneRadius * 2.15, 360, 1080),
    [sceneRadius]
  );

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
      dist: defaultDist * 0.68,
      target: { x: node.x * 0.42, y: node.y * 0.42, z: node.z * 0.42 },
    };
    setAutoRotate(false);
    wakeRenderRef.current();
  }, [selectedId, sceneScale, defaultDist]);

  useEffect(() => {
    camRef.current.dist = defaultDist;
    camRef.current.targetDist = defaultDist;
    camRef.current.target = { x: 0, y: 0, z: 0 };
    wakeRenderRef.current();
  }, [defaultDist, activeProjectFilter]);

  // Main HiDPI On-Demand Minimalist 3D Renderer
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
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      drawFrame();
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
      const totals = projectTotalsRef.current;

      // Camera motion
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
          cam.yaw += 0.0016;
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

      // 1) Calm Gallery Studio Backdrop (subtle radial luminance, never flat dead white/black)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const bgGrad = ctx.createRadialGradient(
        cx,
        cy * 0.88,
        Math.min(width, height) * 0.06,
        cx,
        cy,
        Math.max(width, height) * 0.78
      );
      if (isLight) {
        bgGrad.addColorStop(0, '#fcfdfe');
        bgGrad.addColorStop(1, '#f1f4f8');
      } else {
        bgGrad.addColorStop(0, '#131823');
        bgGrad.addColorStop(1, '#090b10');
      }
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      const bgHex = isLight ? '#f6f8fb' : '#0d1018';
      const accentColor = isLight ? '#2563eb' : '#60a5fa';

      // 1b) Whisper-quiet 3D orbital reference rings & soft project nebula washes
      if (layoutMode === 'cluster' && positioned.length > 0) {
        const ringR = sceneRadius * 0.96;
        const drawOrbitRing = (tiltX: number, alpha: number) => {
          const steps = 72;
          ctx.save();
          ctx.beginPath();
          for (let i = 0; i <= steps; i++) {
            const a = (i / steps) * Math.PI * 2;
            const px = Math.cos(a) * ringR;
            const py = Math.sin(a) * ringR * Math.sin(tiltX);
            const pz = Math.sin(a) * ringR * Math.cos(tiltX);
            const pr = project({ x: px, y: py, z: pz });
            if (i === 0) ctx.moveTo(pr.sx, pr.sy);
            else ctx.lineTo(pr.sx, pr.sy);
          }
          ctx.strokeStyle = isLight
            ? `rgba(100, 116, 139, ${alpha})`
            : `rgba(148, 163, 184, ${alpha})`;
          ctx.lineWidth = 0.85;
          ctx.stroke();
          ctx.restore();
        };
        drawOrbitRing(0, isLight ? 0.08 : 0.07);
        drawOrbitRing(0.58, isLight ? 0.048 : 0.045);

        // Soft volumetric cluster washes
        for (const aura of clusterAuras) {
          const pr = project(aura.center);
          const sr = clamp(aura.worldRadius * pr.scale, 42, 220);
          const wash = ctx.createRadialGradient(pr.sx, pr.sy, 4, pr.sx, pr.sy, sr);
          wash.addColorStop(0, getClusterTint(aura.project, isLight));
          wash.addColorStop(1, 'rgba(0, 0, 0, 0)');
          ctx.fillStyle = wash;
          ctx.beginPath();
          ctx.arc(pr.sx, pr.sy, sr, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Timeline rails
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
          ctx.strokeStyle = isLight ? 'rgba(100, 116, 139, 0.2)' : 'rgba(148, 163, 184, 0.16)';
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

      // Active focus 1-hop neighborhood
      const activeFocusId = selId ?? hovId;
      const connectedFocus = new Set<string>();
      if (activeFocusId) {
        connectedFocus.add(activeFocusId);
        for (const ec of edges) {
          if (ec.rel.fromId === activeFocusId) connectedFocus.add(ec.rel.toId);
          if (ec.rel.toId === activeFocusId) connectedFocus.add(ec.rel.fromId);
        }
      }

      // 2) Project all nodes & smooth visual transitions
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
            ? 0.16
            : node.entity.status === 'archived'
              ? 0.45
              : 1;
        const plasticityMul = usePlasticity ? 0.88 + node.plasticity * 0.18 : 1.0;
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

        const radius = clamp(node.baseRadius * pr.scale * plasticityMul * node.animScale, 4.2, 26);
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

      // 3a) Whisper-soft Focus Bridge Filaments (for pruned intermediate paths only)
      if (virtualTethers.length > 0 && selId === null && hlIds.size === 0) {
        ctx.save();
        ctx.setLineDash([2.5, 4]);
        ctx.lineWidth = 0.7;
        ctx.strokeStyle = isLight ? 'rgba(100, 116, 139, 0.16)' : 'rgba(148, 163, 184, 0.13)';
        for (const t of virtualTethers) {
          const ps = projMap.get(t.src.entity.id);
          const pt = projMap.get(t.tgt.entity.id);
          if (!ps || !pt) continue;
          ctx.beginPath();
          ctx.moveTo(ps.sx, ps.sy);
          ctx.lineTo(pt.sx, pt.sy);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 3b) Refined Curved Hairline Synapses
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
        const endPad = isRelActive ? pt.radius + 7 : pt.radius + 2.5;
        const endX = pt.sx - (eDx / eLen) * endPad;
        const endY = pt.sy - (eDy / eLen) * endPad;

        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.quadraticCurveTo(pm.sx, pm.sy, endX, endY);

        if (isRelActive) {
          ctx.strokeStyle = isLight ? 'rgba(37, 99, 235, 0.82)' : 'rgba(96, 165, 250, 0.88)';
          ctx.lineWidth = 1.85;
        } else if (isSearchActive) {
          ctx.strokeStyle = isLight ? 'rgba(184, 107, 20, 0.72)' : 'rgba(229, 163, 73, 0.78)';
          ctx.lineWidth = 1.5;
        } else if (isDimmed) {
          ctx.strokeStyle = isLight ? 'rgba(100, 116, 139, 0.065)' : 'rgba(148, 163, 184, 0.055)';
          ctx.lineWidth = 0.65;
        } else {
          const alpha = 0.16 + avgD * 0.24;
          ctx.strokeStyle = isLight
            ? `rgba(100, 116, 139, ${alpha.toFixed(3)})`
            : `rgba(148, 163, 184, ${alpha.toFixed(3)})`;
          const edgeWeight = Number.isFinite(edge.rel.weight) ? edge.rel.weight : 0.6;
          ctx.lineWidth = clamp((0.8 + edgeWeight * 0.5) * ((ps.scale + pt.scale) * 0.5), 0.8, 1.45);
        }
        ctx.stroke();

        if (isRelActive) {
          const ang = Math.atan2(eDy, eDx);
          const headLen = 6;
          ctx.beginPath();
          ctx.moveTo(endX, endY);
          ctx.lineTo(endX - headLen * Math.cos(ang - 0.42), endY - headLen * Math.sin(ang - 0.42));
          ctx.lineTo(endX - headLen * Math.cos(ang + 0.42), endY - headLen * Math.sin(ang + 0.42));
          ctx.closePath();
          ctx.fillStyle = accentColor;
          ctx.fill();

          const bx = 0.25 * startX + 0.5 * pm.sx + 0.25 * endX;
          const by = 0.25 * startY + 0.5 * pm.sy + 0.25 * endY;
          activeEdgeBadges.push({ x: bx, y: by, text: edge.rel.relationType });
        }
      }
      ctx.restore();

      // 4) Architectural Matte 3D Nodes (calm dimensional shading, crisp precision — no plastic shine)
      for (const pn of projectedNodes) {
        const { node, sx, sy, radius: r, depth01 } = pn;
        const nodeColor = activePalette[node.entity.entityType] ?? ENTITY_TYPE_META[node.entity.entityType]?.color ?? accentColor;
        const stops = getSatinStops(nodeColor, isLight);
        const isSel = selId === node.entity.id;
        const isHov = hovId === node.entity.id;
        const isSearchHit = hlIds.size > 0 && hlIds.has(node.entity.id);
        const isHub = canonicalHubIds.has(node.entity.id);
        const isPinned = node.entity.status === 'pinned';

        const depthAlpha = isSel || isHov || isSearchHit ? 1 : 0.44 + depth01 * 0.56;
        const finalAlpha = clamp(node.animAlpha * depthAlpha, 0.08, 1);

        ctx.save();
        ctx.globalAlpha = finalAlpha;

        // Canonical project hub delicate concentric orbit ring
        if (isHub && !isSel) {
          ctx.beginPath();
          ctx.arc(sx, sy, r + 4.8, 0, Math.PI * 2);
          ctx.strokeStyle = nodeColor;
          ctx.globalAlpha = finalAlpha * 0.34;
          ctx.lineWidth = 1.05;
          ctx.stroke();
          ctx.globalAlpha = finalAlpha;
        }

        // Pinned whisper-subtle gold hairline ring
        if (isPinned && !isSel && !isHub) {
          ctx.beginPath();
          ctx.arc(sx, sy, r + 3.0, 0, Math.PI * 2);
          ctx.strokeStyle = isLight ? 'rgba(184, 107, 20, 0.36)' : 'rgba(229, 163, 73, 0.42)';
          ctx.lineWidth = 0.9;
          ctx.stroke();
        }

        // Active focus / hover / search halo
        if (isSel || isSearchHit || isHov) {
          const ringColor = isSel
            ? accentColor
            : isSearchHit
              ? (isLight ? '#b86b14' : '#e5a349')
              : (isLight ? '#334155' : '#e2e8f0');
          if (isSel) {
            ctx.beginPath();
            ctx.arc(sx, sy, r + 8.5, 0, Math.PI * 2);
            ctx.fillStyle = ringColor;
            ctx.globalAlpha = finalAlpha * 0.12;
            ctx.fill();
            ctx.globalAlpha = finalAlpha;
          }
          ctx.beginPath();
          ctx.arc(sx, sy, r + 4.0, 0, Math.PI * 2);
          ctx.strokeStyle = ringColor;
          ctx.lineWidth = isSel ? 1.8 : 1.35;
          ctx.stroke();
        }

        // Subtle physical elevation shadow on light gallery canvas
        if (isLight && (depth01 > 0.45 || isHub || isSel || isHov)) {
          ctx.save();
          ctx.shadowColor = 'rgba(15, 23, 42, 0.12)';
          ctx.shadowBlur = isHub ? 7 : 4;
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = isHub ? 2 : 1.4;
          ctx.beginPath();
          ctx.arc(sx, sy, r, 0, Math.PI * 2);
          ctx.fillStyle = stops.mid;
          ctx.fill();
          ctx.restore();
        }

        // Soft matte spherical shading (subtle volume without glossy marble glare)
        const grad = ctx.createRadialGradient(
          sx - r * 0.28,
          sy - r * 0.28,
          r * 0.18,
          sx,
          sy,
          r * 1.08
        );
        grad.addColorStop(0, stops.hi);
        grad.addColorStop(0.62, stops.mid);
        grad.addColorStop(1, stops.lo);

        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill();

        // Crisp subtle rim cutout
        ctx.strokeStyle = isLight ? 'rgba(255, 255, 255, 0.86)' : 'rgba(10, 13, 20, 0.78)';
        ctx.lineWidth = clamp(r * 0.14, 1.0, 1.6);
        ctx.stroke();

        ctx.restore();
      }

      // 5) Frosted Active Edge Relation Pills
      if (activeEdgeBadges.length > 0 && activeEdgeBadges.length <= 10) {
        ctx.save();
        ctx.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const b of activeEdgeBadges) {
          const tw = ctx.measureText(b.text).width;
          const bw = tw + 10;
          const bh = 16;
          drawRoundedRect(ctx, b.x - bw / 2, b.y - bh / 2, bw, bh, 5);
          ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.95)' : 'rgba(19, 24, 35, 0.92)';
          ctx.fill();
          ctx.strokeStyle = isLight ? 'rgba(37, 99, 235, 0.28)' : 'rgba(96, 165, 250, 0.34)';
          ctx.lineWidth = 0.95;
          ctx.stroke();
          ctx.fillStyle = isLight ? '#1d4ed8' : '#93c5fd';
          ctx.fillText(b.text, b.x, b.y + 0.4);
        }
        ctx.restore();
      }

      // 6) Editorial Anti-Overlap Typography
      if (drawLabels) {
        const candidates = projectedNodes
          .map((pn) => {
            const id = pn.node.entity.id;
            const isSel = selId === id;
            const isHov = hovId === id;
            const isSearchHit = hlIds.size > 0 && hlIds.has(id);
            const isHub = canonicalHubIds.has(id);
            const isPinned = pn.node.entity.status === 'pinned';
            const isConn = activeFocusId !== null && connectedFocus.has(id);
            let prio = pn.depth01 * 180;
            if (isSel) prio = 1000;
            else if (isHov) prio = 950;
            else if (isSearchHit) prio = 850;
            else if (isHub) prio = 720 + pn.depth01 * 50;
            else if (isConn) prio = 580 + pn.depth01 * 50;
            else if (isPinned) prio = 460 + pn.depth01 * 50;
            return { pn, prio, isSel, isHov, isSearchHit, isHub, isConn };
          })
          .filter(({ pn, isSel, isHov, isSearchHit, isHub, isConn }) => {
            if (pn.sx < 28 || pn.sx > width - 28 || pn.sy < 22 || pn.sy > height - 48) return false;
            if (isSel || isHov || isSearchHit || isHub || isConn) return true;
            if (selId !== null && !isConn) return false;
            return pn.depth01 > 0.25;
          })
          .sort((a, b) => b.prio - a.prio);

        const placed: { x1: number; y1: number; x2: number; y2: number }[] = [];
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        for (const c of candidates) {
          const { pn, isSel, isHov, isSearchHit, isHub } = c;
          const rawName = pn.node.entity.name;
          const rk = canonicalRootProject(pn.node.entity.project);
          const totalInProj = totals?.[rk] ?? 0;
          const visInProj = visiblePerCluster.get(rk) ?? 0;
          const countHint =
            isHub && totalInProj > visInProj ? ` · ${totalInProj}` : '';

          const baseText =
            isSel || isHov
              ? formatShortNodeLabel(rawName, '', 26)
              : isHub
                ? rk === '__global__'
                  ? '全局共享'
                  : rk
                : formatShortNodeLabel(rawName, pn.node.entity.project, 16);
          const text = `${baseText}${countHint}`;

          const isPill = isSel || isHov || isHub;
          const fontSize = isPill ? 11.5 : 11;
          const fontWeight = isPill ? 600 : 500;
          ctx.font = `${fontWeight} ${fontSize}px Inter, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;

          const tw = ctx.measureText(text).width;
          const padX = isPill ? 9 : 4;
          const boxW = tw + padX * 2;
          const boxH = fontSize + 7;
          const lx = pn.sx;
          const ly = pn.sy + pn.radius + 13;

          const box = {
            x1: lx - boxW / 2 - 8,
            y1: ly - boxH / 2 - 5,
            x2: lx + boxW / 2 + 8,
            y2: ly + boxH / 2 + 5,
          };
          const collides =
            !isSel &&
            !isHov &&
            placed.some(
              (b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2)
            );
          if (collides) continue;
          placed.push(box);

          const alpha = isSel || isHov || isSearchHit ? 1 : clamp(0.56 + pn.depth01 * 0.44, 0.5, 1);
          ctx.globalAlpha = alpha * pn.node.animAlpha;

          if (isPill) {
            ctx.save();
            if (isLight) {
              ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
              ctx.shadowBlur = 8;
              ctx.shadowOffsetY = 2;
            }
            drawRoundedRect(ctx, lx - boxW / 2, ly - boxH / 2, boxW, boxH, 999);
            ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(20, 25, 36, 0.9)';
            ctx.fill();
            ctx.restore();

            drawRoundedRect(ctx, lx - boxW / 2, ly - boxH / 2, boxW, boxH, 999);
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
              const startX = lx - (baseW + hintW) / 2;
              ctx.textAlign = 'left';
              ctx.fillStyle = isLight ? '#0f172a' : '#f1f5f9';
              ctx.fillText(baseText, startX, ly + 0.4);
              ctx.fillStyle = isLight ? '#94a3b8' : '#64748b';
              ctx.fillText(countHint, startX + baseW, ly + 0.4);
              ctx.textAlign = 'center';
            } else {
              ctx.fillStyle = isLight ? '#0f172a' : '#f1f5f9';
              ctx.fillText(text, lx, ly + 0.4);
            }
          } else {
            ctx.lineJoin = 'round';
            ctx.lineWidth = 3.6;
            ctx.strokeStyle = isLight ? 'rgba(246, 248, 251, 0.94)' : 'rgba(11, 14, 21, 0.92)';
            ctx.strokeText(text, lx, ly);
            ctx.fillStyle = isLight ? '#334155' : '#cbd5e1';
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

    const onDoubleClick = (e: MouseEvent) => {
      const hit = pickNodeAt(e.clientX, e.clientY);
      if (hit && hit.node.entity.entityType === 'project' && onDrillProjectRef.current) {
        onDrillProjectRef.current(canonicalRootProject(hit.node.entity.project));
      }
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
      cam.targetDist = clamp(cam.targetDist * factor, 200 * sceneScale, 1480 * sceneScale);
      wakeRender();
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(host);

    canvas.addEventListener('mousedown', onPointerDown);
    window.addEventListener('mousemove', onPointerMove);
    window.addEventListener('mouseup', onPointerUp);
    canvas.addEventListener('dblclick', onDoubleClick);
    canvas.addEventListener('mouseleave', onPointerLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      canvas.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('mousemove', onPointerMove);
      window.removeEventListener('mouseup', onPointerUp);
      canvas.removeEventListener('dblclick', onDoubleClick);
      canvas.removeEventListener('mouseleave', onPointerLeave);
      canvas.removeEventListener('wheel', onWheel);
    };
  }, [positioned, edges, virtualTethers, clusterAuras, visiblePerCluster, canonicalHubIds, sceneRadius, timelineBands, layoutMode, sceneScale]);

  const resetCamera = () => {
    camRef.current.flyTo = {
      yaw: 0.74,
      pitch: 0.35,
      dist: defaultDist,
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

  const hoveredObsCount = hovered
    ? (hovered.entity.observationCount ?? hovered.entity.observations.length)
    : 0;

  return (
    <div ref={hostRef} className="ma-canvas-host">
      <canvas ref={canvasRef} style={{ display: 'block', width: '100%', height: '100%', cursor: 'grab' }} />

      {/* Top-Left Drilldown Breadcrumb (only when zoomed into a single project) */}
      {activeProjectFilter !== 'all' && onClearProjectFilter && (
        <div className="ma-canvas-crumb">
          <button type="button" className="ma-crumb-back" onClick={onClearProjectFilter}>
            <ArrowLeft size={12} />
            全部星图
          </button>
          <span className="ma-crumb-sep">/</span>
          <span className="ma-crumb-cur">
            {activeProjectFilter === '__global__' ? '全局共享' : activeProjectFilter}
          </span>
        </div>
      )}

      {/* Centered Frosted Minimalist Dock */}
      <div className="ma-dock">
        <button
          className={`ma-dock-btn ${layoutMode === 'cluster' ? 'active' : ''}`}
          onClick={() => {
            const next = layoutMode === 'cluster' ? 'timeline' : 'cluster';
            setLayoutMode(next);
            onPrefsChange?.({ layoutMode3d: next });
          }}
          title="切换星图聚类 / 3D 时间分层布局"
        >
          {layoutMode === 'cluster' ? <Compass size={13} /> : <Clock size={13} />}
          <span>{layoutMode === 'cluster' ? '聚类' : '时间轴'}</span>
        </button>
        <button
          className={`ma-dock-btn ${plasticityMode ? 'active' : ''}`}
          onClick={() => {
            const next = !plasticityMode;
            setPlasticityMode(next);
            onPrefsChange?.({ plasticityMode: next });
          }}
          title="按召回热度与重要度微调节点尺寸"
        >
          <Activity size={13} />
          <span>热度</span>
        </button>
        <button
          className={`ma-dock-btn ${showLabels ? 'active' : ''}`}
          onClick={() => {
            const next = !showLabels;
            setShowLabels(next);
            onPrefsChange?.({ showLabels3d: next });
          }}
          title="显示 / 隐藏防重叠标签"
        >
          <Tag size={13} />
          <span>标签</span>
        </button>
        <span className="ma-dock-sep" />
        <button
          className={`ma-dock-btn ${autoRotate ? 'active' : ''}`}
          onClick={() => setAutoRotate((v) => !v)}
          title={autoRotate ? '暂停旋转' : '缓慢自动旋转'}
        >
          {autoRotate ? <Pause size={13} /> : <Play size={13} />}
        </button>
        <button className="ma-dock-btn" onClick={resetCamera} title="重置视角">
          <RotateCcw size={13} />
        </button>
      </div>

      {/* Subtle Bottom-Right Gesture Hint */}
      {activeProjectFilter === 'all' && entities.length > 0 && (
        <div className="ma-canvas-hint">双击项目枢纽下钻</div>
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
            <span>· {hovered.entity.project === '__global__' ? '全局' : hovered.entity.project}</span>
            <span>· ★{hovered.entity.importance}</span>
            {hovered.entity.entityType === 'project' ? (
              <span>· 双击展开项目</span>
            ) : (
              <span>· {hoveredObsCount} 观察</span>
            )}
          </div>
          {hovered.entity.summary && <div className="ma-tooltip-desc">{hovered.entity.summary}</div>}
        </div>
      )}

      {entities.length === 0 && (
        <div className="ma-empty-stage">
          <EyeOff size={16} />
          <span>当前筛选条件下暂无匹配的记忆节点</span>
        </div>
      )}
    </div>
  );
};
