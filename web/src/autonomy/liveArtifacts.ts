import type { LiveImageMeta, LiveRunCurve, LiveRunFile, LiveRunProgress } from './client';
import type { TaskRow } from './types';

export function pickDistinctOutputRuns(tasks: TaskRow[]): TaskRow[] {
  const runs = tasks.filter(t => t.kind === 'run');
  if (!runs.length) return [];
  const activeRank = (t: TaskRow) => (t.state === 'running' || t.state === 'starting' ? 0 : t.state === 'done' ? 1 : 2);
  const sorted = [...runs].sort((a, b) => activeRank(a) - activeRank(b) || b.created - a.created);
  const seen = new Set<string>();
  const out: TaskRow[] = [];
  for (const run of sorted) {
    const dir = typeof run.request.output_dir === 'string' && run.request.output_dir.trim()
      ? run.request.output_dir.trim()
      : run.id;
    if (seen.has(dir)) continue;
    seen.add(dir);
    out.push(run);
  }
  return out;
}

export function runOutputLabel(task: TaskRow): string {
  const dir = typeof task.request.output_dir === 'string' ? task.request.output_dir.trim() : '';
  if (dir) {
    const parts = dir.split('/').filter(Boolean);
    return parts.length >= 2 ? parts.slice(-2).join('/') : dir;
  }
  return task.node || task.id;
}

export interface RunImageItem {
  file: LiveRunFile;
  folder: string;
  stem: string;
  caseId?: string;
  variant?: string;
  meta?: LiveImageMeta;
}

export interface ImageComparisonRow {
  caseId: string;
  family?: string;
  split?: string;
  prompt?: string;
  variants: Record<string, RunImageItem>;
  latestMtime: number;
}

export interface GroupedRunImages {
  folders: { key: string; label: string; count: number }[];
  mode: 'matrix' | 'gallery';
  variants: string[];
  rows: ImageComparisonRow[];
  unmatched: RunImageItem[];
  items: RunImageItem[];
}

const naturalCompare = new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare;

export function fileStem(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export function folderOf(relpath: string): string {
  const idx = relpath.lastIndexOf('/');
  return idx > 0 ? relpath.slice(0, idx) : '';
}

export function topFolderOf(relpath: string): string {
  const idx = relpath.indexOf('/');
  return idx > 0 ? relpath.slice(0, idx) : '';
}

export function readableLabel(raw: string): string {
  return raw.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim() || raw;
}

function splitCandidateBoundaries(stem: string): { prefix: string; suffix: string }[] {
  const out: { prefix: string; suffix: string }[] = [];
  for (let i = 1; i < stem.length - 1; i++) {
    if (stem[i] === '_') {
      const prefix = stem.slice(0, i);
      const suffix = stem.slice(i + 1);
      if (prefix && suffix) out.push({ prefix, suffix });
    }
  }
  return out;
}

export function inferCaseVariantSplits(
  items: { file: LiveRunFile; stem: string; meta?: LiveImageMeta }[],
): Map<string, { caseId: string; variant: string }> {
  const assigned = new Map<string, { caseId: string; variant: string }>();
  const unresolved: typeof items = [];

  for (const item of items) {
    const cid = item.meta?.case_id;
    if (cid && item.stem.startsWith(cid)) {
      const rest = item.stem.slice(cid.length).replace(/^[_-]+/, '');
      if (rest) {
        assigned.set(item.file.path, { caseId: cid, variant: rest });
        continue;
      }
    }
    unresolved.push(item);
  }

  if (unresolved.length < 2) return assigned;

  // Count how many distinct prefixes share each candidate suffix across unresolved stems
  const suffixPrefixes = new Map<string, Set<string>>();
  const prefixSuffixes = new Map<string, Set<string>>();
  for (const item of unresolved) {
    for (const { prefix, suffix } of splitCandidateBoundaries(item.stem)) {
      if (!suffixPrefixes.has(suffix)) suffixPrefixes.set(suffix, new Set());
      suffixPrefixes.get(suffix)!.add(prefix);
      if (!prefixSuffixes.has(prefix)) prefixSuffixes.set(prefix, new Set());
      prefixSuffixes.get(prefix)!.add(suffix);
    }
  }

  // Also include variants already discovered via metadata so partial-meta sets align cleanly
  const knownVariants = new Set([...assigned.values()].map(v => v.variant));

  // Score each possible split for an item: require variants that are genuinely shared
  // across >= 2 cases (suffixSpread >= 2 or backed by metadata), so showcase galleries like
  // dragon_bird_01 / radar_truck_01 are never forced into a sparse bogus matrix.
  for (const item of unresolved) {
    let best: { prefix: string; suffix: string; score: number } | null = null;
    for (const { prefix, suffix } of splitCandidateBoundaries(item.stem)) {
      const suffixSpread = suffixPrefixes.get(suffix)?.size ?? 0;
      const prefixSpread = prefixSuffixes.get(prefix)?.size ?? 0;
      const bonus = knownVariants.has(suffix) ? 50 : 0;
      if (suffixSpread < 2 && !bonus) continue;
      // Avoid tiny 1-char suffixes like "1" or "a" unless backed by metadata
      if (suffix.length < 2 && !bonus) continue;
      // Avoid numeric-only suffixes (e.g., biplane_01, biplane_02) when prefixSpread is just index numbers
      if (/^\d+$/.test(suffix) && !bonus) continue;
      const matrixBonus = prefixSpread >= 2 && suffixSpread >= 2 ? 100 : 0;
      const score = bonus + matrixBonus + (prefixSpread >= 2 ? prefixSpread * 12 : 0) + suffixSpread * 16;
      if (!best || score > best.score || (score === best.score && prefix.length < best.prefix.length)) {
        best = { prefix, suffix, score };
      }
    }
    if (best) {
      assigned.set(item.file.path, { caseId: best.prefix, variant: best.suffix });
    }
  }

  return assigned;
}

export function groupRunImages(
  files: LiveRunFile[],
  imageMeta?: Record<string, LiveImageMeta>,
  folderFilter = '*',
): GroupedRunImages {
  const images = files.filter(f => f.kind === 'image');
  const folderCounts = new Map<string, number>();
  for (const img of images) {
    const folder = topFolderOf(img.relpath);
    folderCounts.set(folder, (folderCounts.get(folder) ?? 0) + 1);
  }
  const folders = [...folderCounts.entries()]
    .sort((a, b) => b[1] - a[1] || naturalCompare(a[0], b[0]))
    .map(([key, count]) => ({ key, label: key || '根目录', count }));

  const filtered = folderFilter === '*'
    ? images
    : images.filter(img => topFolderOf(img.relpath) === folderFilter);

  const baseItems: RunImageItem[] = filtered.map(file => ({
    file,
    folder: folderOf(file.relpath),
    stem: fileStem(file.name),
    meta: imageMeta?.[file.path],
  }));

  const splits = inferCaseVariantSplits(baseItems);
  const rowMap = new Map<string, ImageComparisonRow>();
  const variantCounts = new Map<string, number>();
  const unmatched: RunImageItem[] = [];

  for (const item of baseItems) {
    const match = splits.get(item.file.path);
    if (!match) {
      unmatched.push(item);
      continue;
    }
    item.caseId = match.caseId;
    item.variant = match.variant;
    variantCounts.set(match.variant, (variantCounts.get(match.variant) ?? 0) + 1);
    let row = rowMap.get(match.caseId);
    if (!row) {
      row = {
        caseId: match.caseId,
        family: item.meta?.family,
        split: item.meta?.split,
        prompt: item.meta?.prompt,
        variants: {},
        latestMtime: item.file.mtime,
      };
      rowMap.set(match.caseId, row);
    } else {
      if (!row.family && item.meta?.family) row.family = item.meta.family;
      if (!row.split && item.meta?.split) row.split = item.meta.split;
      if (!row.prompt && item.meta?.prompt) row.prompt = item.meta.prompt;
      row.latestMtime = Math.max(row.latestMtime, item.file.mtime);
    }
    // If duplicate variant in same case, keep newer file
    if (!row.variants[match.variant] || item.file.mtime > row.variants[match.variant].file.mtime) {
      row.variants[match.variant] = item;
    }
  }

  const rows = [...rowMap.values()].sort((a, b) => naturalCompare(a.caseId, b.caseId));
  const multiVariantRows = rows.filter(r => Object.keys(r.variants).length >= 2).length;
  const variants = [...variantCounts.keys()].sort((a, b) => naturalCompare(a, b));
  const filledCells = rows.reduce((sum, r) => sum + Object.keys(r.variants).length, 0);
  const density = rows.length && variants.length ? filledCells / (rows.length * variants.length) : 0;
  const isMatrix = variants.length >= 2 && variants.length <= 10 && multiVariantRows >= 1 && density >= 0.25;

  if (!isMatrix) {
    const sorted = [...baseItems].sort((a, b) => b.file.mtime - a.file.mtime || naturalCompare(a.file.name, b.file.name));
    return { folders, mode: 'gallery', variants: [], rows: [], unmatched: sorted, items: sorted };
  }

  return {
    folders,
    mode: 'matrix',
    variants,
    rows,
    unmatched: unmatched.sort((a, b) => b.file.mtime - a.file.mtime),
    items: baseItems,
  };
}

export function parseFallbackProgress(raw: unknown): LiveRunProgress | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  if (!('waves' in d || 'workers' in d || 'status' in d || 'eta' in d || 'step' in d)) return null;
  return d as LiveRunProgress;
}

export function parseFallbackCurve(name: string, path: string, raw: unknown): LiveRunCurve | null {
  if (!Array.isArray(raw) || raw.length < 3) return null;
  const rows = raw.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && !Array.isArray(r));
  if (rows.length < 3) return null;
  const xKeys = ['step', 'global_step', 'epoch', 'iter', 'iteration', 'round'];
  const skip = new Set([...xKeys, 'timestamp', 'time', 'created', 'updated_at']);
  const xKey = xKeys.find(k => typeof rows[0][k] === 'number');
  if (!xKey) return null;
  const yKeys = Object.keys(rows[0]).filter(k => !skip.has(k) && typeof rows[0][k] === 'number');
  const preferred = yKeys.filter(k => !k.endsWith('_bytes'));
  const metrics = (preferred.length ? preferred : yKeys).slice(0, 4);
  if (!metrics.length) return null;
  const stride = Math.max(1, Math.floor(rows.length / 120));
  const points: Record<string, number>[] = [];
  for (let i = 0; i < rows.length; i += stride) {
    const r = rows[i];
    if (typeof r[xKey] !== 'number') continue;
    const pt: Record<string, number> = { [xKey]: r[xKey] as number };
    for (const m of metrics) {
      if (typeof r[m] === 'number') pt[m] = r[m] as number;
    }
    points.push(pt);
  }
  return points.length >= 3 ? { name, path, x_key: xKey, metrics, points } : null;
}

export function parseFallbackImageMeta(raw: unknown): LiveImageMeta | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const c = (d.case && typeof d.case === 'object' ? d.case : {}) as Record<string, unknown>;
  const row = (d.row && typeof d.row === 'object' ? d.row : {}) as Record<string, unknown>;
  const metrics = (d.metrics && typeof d.metrics === 'object' ? d.metrics : {}) as Record<string, unknown>;
  const str = (...vals: unknown[]) => vals.find((v): v is string => typeof v === 'string' && v.trim().length > 0)?.replace(/\s+/g, ' ').trim().slice(0, 240);
  const meta: LiveImageMeta = {};
  const caseId = str(c.id, d.case_id, d.id);
  const family = str(c.family, c.category, d.family, d.category);
  const split = str(c.split, d.split);
  const prompt = str(c.prompt, d.prompt, d.title, d.caption, d.description);
  if (caseId) meta.case_id = caseId;
  if (family) meta.family = family;
  if (split) meta.split = split;
  if (prompt) meta.prompt = prompt;
  const badges: string[] = [];
  const pairs: [string, unknown][] = [
    ['parts', row.parts ?? d.parts],
    ['bricks', row.bricks ?? d.bricks],
    ['stop', row.stop_reason ?? d.stop_reason],
    ['valid', row.valid ?? d.valid],
    ['passes', row.passes ?? d.passes],
    ['score', metrics.score ?? row.score ?? d.score],
    ['loss', metrics.loss ?? row.loss ?? d.loss],
  ];
  for (const [label, val] of pairs) {
    if (val == null || typeof val === 'object') continue;
    if (typeof val === 'boolean') badges.push(`${label}: ${val ? 'yes' : 'no'}`);
    else if (typeof val === 'number') badges.push(`${label}: ${Number(val.toPrecision(3))}`);
    else if (String(val).trim().length <= 40) badges.push(`${label}: ${String(val).trim()}`);
    if (badges.length >= 5) break;
  }
  if (badges.length) meta.badges = badges;
  return Object.keys(meta).length ? meta : null;
}

export function progressSummary(progress?: LiveRunProgress | null): {
  percent: number | null;
  currentStep?: number;
  totalSteps?: number;
  activeLabel?: string;
  eta?: string;
} {
  if (!progress) return { percent: null };
  const worker = progress.workers?.find(w => typeof (w.eval_step ?? w.step) === 'number' && typeof w.total === 'number' && (w.total ?? 0) > 0);
  if (worker) {
    const cur = worker.eval_step ?? worker.step ?? 0;
    const tot = worker.total!;
    return {
      percent: Math.max(0, Math.min(100, Math.round((cur / tot) * 100))),
      currentStep: cur,
      totalSteps: tot,
      activeLabel: [worker.regime, worker.detail].filter(Boolean).join(' · '),
      eta: progress.eta,
    };
  }
  if (typeof progress.step === 'number' && typeof progress.total === 'number' && progress.total > 0) {
    return {
      percent: Math.max(0, Math.min(100, Math.round((progress.step / progress.total) * 100))),
      currentStep: progress.step,
      totalSteps: progress.total,
      activeLabel: progress.detail,
      eta: progress.eta,
    };
  }
  if (progress.waves?.length) {
    const done = progress.waves.filter(w => w.status === 'done' || w.status === 'completed').length;
    const running = progress.waves.find(w => w.status === 'running');
    return {
      percent: Math.round((done / progress.waves.length) * 100),
      currentStep: done,
      totalSteps: progress.waves.length,
      activeLabel: running?.name,
      eta: progress.eta,
    };
  }
  return { percent: null, eta: progress.eta };
}
