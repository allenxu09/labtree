/* Perceptually separated categorical palette (inspired by Glasbey / Tableau / Okabe-Ito).
 * Every pair in the first 12 sits in a distinct hue/luminance region — zero emerald-vs-lime clashes. */
export const CHART_PALETTE = [
  '#16A34A', // 0  emerald
  '#2563EB', // 1  royal blue
  '#DC2626', // 2  crimson
  '#EA580C', // 3  orange
  '#7C3AED', // 4  violet
  '#0891B2', // 5  cyan
  '#DB2777', // 6  magenta
  '#CA8A04', // 7  gold
  '#334155', // 8  charcoal slate
  '#92400E', // 9  brown
  '#1E3A8A', // 10 deep navy
  '#F43F5E', // 11 coral rose
  '#A21CAF', // 12 plum fuchsia
  '#0D9488', // 13 teal
  '#D97706', // 14 amber
  '#4F46E5', // 15 indigo
  '#BE123C', // 16 burgundy
  '#0284C7', // 17 azure
  '#64748B', // 18 cool gray
  '#854D0E', // 19 bronze
];

export const SWATCH_PALETTE = CHART_PALETTE.slice(0, 16);

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function parseColor(color: string): Rgb | null {
  const hex = color.trim();
  if (hex.startsWith('#') && (hex.length === 7 || hex.length === 4)) {
    const full =
      hex.length === 4
        ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
        : hex;
    const n = parseInt(full.slice(1), 16);
    if (!Number.isFinite(n)) return null;
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  const m = hex.match(/^hsl\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)$/i);
  if (m) {
    const h = (parseFloat(m[1]) % 360) / 360;
    const s = parseFloat(m[2]) / 100;
    const l = parseFloat(m[3]) / 100;
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue2rgb = (t: number) => {
      let tt = t;
      if (tt < 0) tt += 1;
      if (tt > 1) tt -= 1;
      if (tt < 1 / 6) return p + (q - p) * 6 * tt;
      if (tt < 1 / 2) return q;
      if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
      return p;
    };
    return {
      r: Math.round(hue2rgb(h + 1 / 3) * 255),
      g: Math.round(hue2rgb(h) * 255),
      b: Math.round(hue2rgb(h - 1 / 3) * 255),
    };
  }
  return null;
}

/** Redmean weighted perceptual color distance (0..~765). */
export function colorDistance(a: string, b: string): number {
  const ca = parseColor(a);
  const cb = parseColor(b);
  if (!ca || !cb) return a === b ? 0 : 300;
  const rMean = (ca.r + cb.r) / 2;
  const dr = ca.r - cb.r;
  const dg = ca.g - cb.g;
  const db = ca.b - cb.b;
  return Math.sqrt(
    (2 + rMean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rMean) / 256) * db * db,
  );
}

function candidatePool(extraCount: number): string[] {
  const pool = [...CHART_PALETTE];
  for (let i = 0; i < extraCount; i++) {
    const hue = Math.round((i * 137.508 + 19) % 360);
    const sat = i % 2 === 0 ? 72 : 58;
    const light = i % 3 === 0 ? 40 : i % 3 === 1 ? 52 : 30;
    pool.push(`hsl(${hue}, ${sat}%, ${light}%)`);
  }
  return pool;
}

/**
 * Pick the unused color with maximum perceptual separation from:
 * 1) adjacent runs in the sidebar list (so sibling variants never clash)
 * 2) currently visible runs
 * 3) all other already-assigned runs
 */
export function pickDistinctColor(
  usedAll: Set<string>,
  priorityNeighbors: string[],
  visibleColors: string[],
): string {
  // Prefer the 10 primary distinct hue families first, then the remaining 10 curated colors,
  // and only generate HSL colors after all 20 curated colors are exhausted.
  const unusedPrimary = CHART_PALETTE.slice(0, 10).filter((c) => !usedAll.has(c));
  const unusedCurated = CHART_PALETTE.filter((c) => !usedAll.has(c));
  let candidates: string[];
  if (unusedPrimary.length > 0) {
    candidates = unusedPrimary;
  } else if (unusedCurated.length > 0) {
    candidates = unusedCurated;
  } else {
    const extra = candidatePool(Math.max(8, usedAll.size - CHART_PALETTE.length + 12));
    const unusedExtra = extra.filter((c) => !usedAll.has(c));
    candidates = unusedExtra.length > 0 ? unusedExtra : extra;
  }

  if (usedAll.size === 0 && priorityNeighbors.length === 0 && visibleColors.length === 0) {
    return candidates[0];
  }

  let best = candidates[0];
  let bestScore = -1;
  const allArr = Array.from(usedAll);

  for (let idx = 0; idx < candidates.length; idx++) {
    const c = candidates[idx];
    const minNeighbor =
      priorityNeighbors.length > 0
        ? Math.min(...priorityNeighbors.map((n) => colorDistance(c, n)))
        : 600;
    const minVisible =
      visibleColors.length > 0
        ? Math.min(...visibleColors.map((v) => colorDistance(c, v)))
        : 600;
    const minAny = allArr.length > 0 ? Math.min(...allArr.map((u) => colorDistance(c, u))) : 600;
    const score = minNeighbor * 2.2 + minVisible * 1.4 + minAny * 0.6;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}
