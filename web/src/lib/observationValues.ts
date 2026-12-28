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
  // Probe metadata can come directly from a launcher. Never include arbitrary strings or commands.
  return Object.entries(config ?? {}).filter(([key,value])=>{
    if (/secret|passw|auth|token$|api.?key|access.?key|private|credential|cookie|cmd|command|path|dir$/i.test(key))return false;
    return typeof value==='number'||typeof value==='boolean'||
      (typeof value==='string'&&/^[\w.+:%-]{1,64}$/.test(value));
  }).map(([k, v]) => k + '=' + v).join(', ');
}

export function measurementSource(run: Runs[number]) {
  return [
    run.eval_every != null && '每 ' + run.eval_every + ' 步评测',
    run.final_step != null && '最终评测 Step ' + run.final_step,
    run.samples != null && '最终样本数 ' + run.samples,
    run.summary_source && '主指标汇总字段 ' + run.summary_source,
  ].filter(Boolean).join(' · ');
}

export function differentSeeds(a: Runs, b: Runs) {
  const seeds = (runs: Runs) => [...new Set(runs.map(r => r.seed).filter(Boolean))].sort();
  const left = seeds(a), right = seeds(b);
  return left.length > 0 && right.length > 0 && left.join(',') !== right.join(',');
}

// A shared empty regime is common in flat imports. Check recorded evaluation conditions too.
export function differentConditions(a: {regime: string}, b: {regime: string}, runs: Runs) {
  if (a.regime !== b.regime) return true;
  for (const key of ['model', 'benchmark', 'dataset', 'probe_layer', 'probe_fpr_key', 'probe_low_fpr_key']) {
    const values = new Set(runs.flatMap(r => r.config?.[key] == null ? [] : [r.config[key]]));
    if (values.size > 1) return true;
  }
  return false;
}
