import { hcl, lab, rgb, type LabColor } from 'd3-color';

// One palette for the picker and the charts. The strokes contrast against both chart surfaces.
export const CHART_PALETTE = [
  '#2563EB', '#0C95F4', '#176EA9', '#0891B2', '#0D9488', '#16A34A',
  '#11A803', '#1F7504', '#4F6D47', '#7A9909', '#6B6800', '#94935F',
  '#B08B02', '#D77B0C', '#EA580C', '#A44A00', '#CC7B54', '#7E5F3A',
  '#DC2626', '#A64545', '#FE4D6A', '#DB2777', '#FD10B1', '#DB68A6',
  '#EF45E1', '#9E4388', '#9837B6', '#D05EFF', '#AC7DDA', '#7C3AED',
  '#886FFF', '#635BA4', '#7A88EC', '#64748B', '#937198', '#B6828C',
];

function separation(x: LabColor, y: LabColor) {
  // In Lab, give changes in chroma half the weight of hue or lightness.
  const chroma = Math.hypot(x.a, x.b) - Math.hypot(y.a, y.b);
  return Math.sqrt((x.l - y.l) ** 2 + (x.a - y.a) ** 2 + (x.b - y.b) ** 2 - 0.75 * chroma ** 2);
}

export function seriesColors(
  ids: string[], visible: string[], saved: Record<string, string>, custom: Record<string, string> = {},
) {
  const result = new Map<string, string>();
  const palette = new Set(CHART_PALETTE);
  // Give the last runs alternatives too, instead of forcing the last two hues together.
  const extra = Math.max(0, ids.length - palette.size);
  for (let i = 0; palette.size < CHART_PALETTE.length + 4 * extra; i++) {
    palette.add(hcl(i * 137.508, 36 + i % 24, 47 + i % 11).formatHex().toUpperCase());
  }
  const available = new Map([...palette].map(hex => [hex, { point: lab(hex), gap: Infinity }]));

  function assign(id: string, color: string) {
    result.set(id, color);
    const point = lab(color);
    if (!Number.isFinite(point.l)) return;
    available.delete(rgb(color).formatHex().toUpperCase());
    for (const candidate of available.values()) {
      candidate.gap = Math.min(candidate.gap, separation(point, candidate.point));
    }
  }

  function pick(id: string) {
    let best = '';
    let gap = -1;
    for (const [hex, candidate] of available) {
      if (candidate.gap > gap) {
        best = hex;
        gap = candidate.gap;
      }
    }
    // Keep a familiar color if it is distinct or close to the best remaining choice.
    const prior = saved[id]?.toUpperCase();
    const cached = available.get(prior);
    assign(id, cached && cached.gap >= Math.min(48, gap * 0.8) ? prior : best);
  }

  // Selection order keeps a newly checked run from displacing an existing one.
  for (const id of visible) if (custom[id]) assign(id, custom[id]);
  for (const id of visible) if (!result.has(id)) pick(id);

  // Hidden runs can keep their swatches, but never constrain the comparison.
  for (const id of ids) if (custom[id] && !result.has(id)) assign(id, custom[id]);
  for (const id of ids) {
    const prior = saved[id]?.toUpperCase();
    if (!result.has(id) && available.has(prior)) assign(id, prior);
  }
  for (const id of ids) if (!result.has(id)) pick(id);
  return result;
}
