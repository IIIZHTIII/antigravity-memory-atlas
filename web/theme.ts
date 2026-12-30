// Unified low-glare editorial palette & color utilities for Memory Atlas (Light & Dark)

export const PALETTE_LIGHT: Record<string, string> = {
  project: '#b86b14',    // Warm amber bronze
  decision: '#2b6cb0',   // Calm editorial cobalt
  pitfall: '#c05652',    // Muted terracotta rose (no harsh traffic-light red)
  preference: '#238564', // Sage emerald
  paper: '#6b57bd',      // Soft iris violet
  concept: '#4c65b8',    // Steel periwinkle
  tool: '#5c6b7e',       // Cool slate
  rule: '#a34e7c',       // Dusty plum
  artifact: '#1e7b8c',   // Muted ocean teal
  person: '#9c7628',     // Ochre bronze
};

export const PALETTE_DARK: Record<string, string> = {
  project: '#e5a349',    // Soft gold amber
  decision: '#60a5fa',   // Clean sky cobalt
  pitfall: '#e07a74',    // Soft coral terracotta
  preference: '#4cc39b', // Mint sage
  paper: '#a78bfa',      // Luminous lavender
  concept: '#8198ec',    // Soft periwinkle
  tool: '#94a3b8',       // Cool silver slate
  rule: '#d682b0',       // Soft dusty rose
  artifact: '#50b5c7',   // Clear ocean cyan
  person: '#d6b462',     // Warm champagne gold
};

// Subtle soft cluster aura tints indexed deterministically per project
const CLUSTER_TINTS_LIGHT = [
  'rgba(43, 108, 176, 0.055)',
  'rgba(107, 87, 189, 0.052)',
  'rgba(30, 123, 140, 0.055)',
  'rgba(184, 107, 20, 0.055)',
  'rgba(35, 133, 100, 0.052)',
  'rgba(163, 78, 124, 0.048)',
];

const CLUSTER_TINTS_DARK = [
  'rgba(96, 165, 250, 0.075)',
  'rgba(167, 139, 250, 0.072)',
  'rgba(80, 181, 199, 0.075)',
  'rgba(229, 163, 73, 0.072)',
  'rgba(76, 195, 155, 0.072)',
  'rgba(214, 130, 176, 0.068)',
];

export function getClusterTint(projectKey: string, isLight: boolean): string {
  let h = 2166136261;
  for (let i = 0; i < projectKey.length; i++) {
    h ^= projectKey.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const arr = isLight ? CLUSTER_TINTS_LIGHT : CLUSTER_TINTS_DARK;
  return arr[Math.abs(h) % arr.length];
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return [100, 116, 139];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const shadeCache = new Map<string, { hi: string; mid: string; lo: string; glow: string }>();

/**
 * Precompute satin pearl gradient stops for any semantic node color.
 * Cached so Canvas draw loops do zero string allocation per frame.
 */
export function getSatinStops(hex: string, isLight: boolean): {
  hi: string;
  mid: string;
  lo: string;
  glow: string;
} {
  const key = `${hex}:${isLight ? 'L' : 'D'}`;
  const hit = shadeCache.get(key);
  if (hit) return hit;

  const [r, g, b] = hexToRgb(hex);
  const mix = (tr: number, tg: number, tb: number, t: number) =>
    `rgb(${Math.round(r + (tr - r) * t)}, ${Math.round(g + (tg - g) * t)}, ${Math.round(b + (tb - b) * t)})`;

  const result = isLight
    ? {
        hi: mix(255, 255, 255, 0.24),
        mid: hex,
        lo: mix(15, 23, 42, 0.14),
        glow: `rgba(${r}, ${g}, ${b}, 0.14)`,
      }
    : {
        hi: mix(255, 255, 255, 0.24),
        mid: hex,
        lo: mix(6, 10, 18, 0.26),
        glow: `rgba(${r}, ${g}, ${b}, 0.20)`,
      };
  shadeCache.set(key, result);
  return result;
}
