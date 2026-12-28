import type { CurveResponse } from '../types';

type Runs = CurveResponse['runs'];

export function seedName(run: Pick<Runs[number], 'seed' | 'config' | 'arm'>) {
  const seed = run.seed || run.config?.seed;
  if (seed != null && seed !== '') return 'Seed ' + seed;
  const suffix = run.arm.match(/_(?:s|seed)(\d+)$/i);
  return suffix ? 'Seed ' + suffix[1] + '（名称标记）' : 'Seed 未记录';
}

export function reading(value: number | null | undefined, unit = '') {
  return value == null || !Number.isFinite(value) ? '缺测' : Number(value.toPrecision(9)) + unit;
}

export function difference(delta: number, unit: string) {
  return (delta > 0 ? '+' : '') + reading(delta, unit === '%' ? ' 个百分点' : unit);
}

export function configText(config: Runs[number]['config']) {
  return Object.entries(config ?? {}).map(([k, v]) => k + '=' + v).join(', ');
}

// A shared empty regime is common in flat imports. Check recorded evaluation conditions too.
export function differentConditions(a: {regime: string}, b: {regime: string}, runs: Runs) {
  if (a.regime !== b.regime) return true;
  for (const key of ['model', 'benchmark', 'dataset', 'probe_layer', 'probe_fpr_key']) {
    const values = new Set(runs.flatMap(r => r.config?.[key] == null ? [] : [r.config[key]]));
    if (values.size > 1) return true;
  }
  return false;
}
