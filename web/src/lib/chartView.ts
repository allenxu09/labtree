import type { AliasGlossary, ChartSelection, ChartView, CurveResponse, CurveSeries, GpuProbeResponse, GpuWave } from '../types';
import { armLabel, workerLabel, workerSeedSuffix } from './aliases.ts';

function curveSeeds(series: CurveSeries, runs: CurveResponse['runs'], waves: GpuWave[]) {
  if (series.seed) return [series.seed];
  const records = runs.filter(r => r.arm === series.arm && r.regime === series.regime &&
    (series.seed === undefined || r.id === series.id));
  const seeds = records.map(r => r.seed || r.config?.seed).filter(v => v != null).map(String);
  if (seeds.length || records.length > 1) return seeds;

  // Flat imports can omit the seed from the log path but retain it in the wave.
  const plans = waves.filter(w => w.arm === series.arm && (!series.regime || w.regime === series.regime));
  const planned = plans.length === 1 && plans[0].total === 1 ? plans[0].hparams?.seed : null;
  return planned == null ? [] : [String(planned)];
}

export function chartActivity(
  nodeId: string, gpu: GpuProbeResponse | null, series: CurveSeries[],
  runs: CurveResponse['runs'] = [], aliases?: AliasGlossary,
) {
  if (!gpu?.ok || gpu.data?.node_id !== nodeId) return;
  const { workers, waves = [] } = gpu.data;
  return workers?.map(worker => {
    const label = workerLabel(worker.name, aliases);
    const suffix = worker.name.match(workerSeedSuffix);
    const seed = suffix?.[1];
    const candidates = series.filter(s => {
      if (worker.regime && s.regime !== worker.regime) return false;
      if (worker.arm) return s.arm === worker.arm;
      const name = s.regime && worker.name.startsWith(s.regime + '_')
        ? worker.name.slice(s.regime.length + 1) : worker.name;
      return s.arm === name || (suffix && s.arm === name.slice(0, -suffix[0].length));
    });

    // A new seed can already be running while only the old seed has synced.
    const exact = candidates.filter(s => s.arm === worker.name);
    const possible = exact.length ? exact : candidates;
    let previous;
    const matches = [];
    for (const s of possible) {
      if (!seed || s.arm === worker.name) {
        matches.push(s);
        continue;
      }
      const seeds = curveSeeds(s, runs, waves);
      if (seeds.includes(seed)) matches.push(s);
      else if (possible.length === 1 && seeds.length === 1 && !s.display_suffix) {
        previous = { id: s.id, seed: seeds[0] };
      }
    }
    return {
      worker, previous, seriesId: matches.length === 1 ? matches[0].id : undefined,
      title: worker.arm ? armLabel(worker.arm, aliases) : label.title, subtitle: label.subtitle,
    };
  });
}

export function mergeChartView(view: ChartView, patch: ChartView): ChartView {
  if (!patch.selections) return { ...view, ...patch };
  const selections = { ...view.selections };
  for (const [node, modes] of Object.entries(patch.selections)) {
    selections[node] = { ...selections[node], ...modes };
  }
  return { ...view, ...patch, selections };
}

export function visibleSeriesIds(ids: string[], choice?: ChartSelection, legacy?: Set<string> | null) {
  const available = new Set(ids);
  const normal = choice ? choice.visible.filter(id => available.has(id))
    : legacy ? ids.filter(id => !legacy.has(id))
    : ids.length > 8 ? ids.slice(0, 6) : ids;
  // A missing run can be temporarily unavailable during sync. Never erase its saved selection.
  const solo = choice?.solo?.filter(id => available.has(id)) ?? [];
  return { visible: normal, solo: solo.length ? solo : undefined };
}
