import type { CurveSeries, GpuEvalSnapshot, GpuWorker, MetricSpec } from '../types';

type Method = { arm: string; regime: string };
export type Evaluation = { step: number; values: Record<string, number> };

// Compare all experiments with recorded parameters, independent of sorting or collapsed groups.
export function differingParams(rows: { hparams: Record<string, string | number | boolean> }[]) {
  const params = rows.map((r) => r.hparams).filter((p) => Object.keys(p).length > 0);
  const differing = new Set<string>();
  if (params.length < 2) return differing;
  for (const key of new Set(params.flatMap((p) => Object.keys(p)))) {
    const values = new Set(params.map((p) => Object.hasOwn(p, key) ? String(p[key]) : undefined));
    if (values.size > 1) differing.add(key);
  }
  return differing;
}

// Legacy logs can omit the regime. Resolve it only when the whole node has one possible match.
export function methodMatcher(methods: Method[]) {
  const regimes = new Map<string, Set<string>>();
  for (const { arm, regime } of methods) {
    if (!regimes.has(arm)) regimes.set(arm, new Set());
    if (regime) regimes.get(arm)!.add(regime);
  }
  return function matches(a: Method, b: Method) {
    if (a.arm !== b.arm) return false;
    if (a.regime && b.regime) return a.regime === b.regime;
    return (regimes.get(a.arm)?.size ?? 0) <= 1;
  };
}

export function probeColumns(columns: MetricSpec[]) {
  const primary = columns.find((c) => c.primary) || columns[0];
  // An AUC sample is not a measurement for whichever metric happens to be third.
  const auc = columns.find((c) => /auc/i.test(c.key) || /auc/i.test(c.label));
  const secondary = columns.find((c) => c !== primary && c !== auc);
  return { primary, secondary, auc };
}

export function evaluations(
  columns: MetricSpec[],
  series?: CurveSeries,
  wave: GpuEvalSnapshot[] = [],
  worker?: GpuWorker | null,
): Evaluation[] {
  const byStep = new Map<number, Record<string, number>>();
  function put(step: number, key?: string, value?: number | null) {
    if (!key || !Number.isFinite(step) || value == null || !Number.isFinite(value)) return;
    const values = byStep.get(step) ?? {};
    values[key] = value;
    byStep.set(step, values);
  }
  const { primary, secondary, auc } = probeColumns(columns);
  const snapshots = [...(wave || []), ...(worker?.eval_history || [])];
  if (worker?.eval_step != null) {
    snapshots.push({
      step: worker.eval_step,
      clean: worker.eval_clean,
      hack: worker.eval_hack,
      auc: worker.eval_auc,
    });
  }
  for (const ev of snapshots) {
    if (primary !== auc) put(ev.step, primary?.key, ev.clean);
    put(ev.step, secondary?.key, ev.hack);
    put(ev.step, auc?.key, ev.auc);
  }
  // Prefer the grouped measurements over individual probe samples at the same step.
  for (const col of columns) {
    for (const point of series?.metrics[col.key] || []) put(point.step, col.key, point.value);
  }
  return Array.from(byStep, ([step, values]) => ({ step, values })).sort((a, b) => a.step - b.step);
}
