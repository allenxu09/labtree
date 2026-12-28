import type { CurveResponse, CurveSeries, GpuWorker, MetricSpec, ResearchNode } from '../types';
import type { Observation } from './observation';
import { measuredTraces, metricLabel, probeColumns, type Evaluation, type experimentRows } from './experimentData.ts';
import { configText, difference, differentConditions, differentSeeds, measurementSource, reading, seedName } from './observationValues.ts';

export type RunState = 'running' | 'done' | 'queued' | 'curve' | 'pending' | 'failed';

export interface UnifiedRow {
  key: string;
  wave?: string;
  arm: string;
  regime: string;
  displayArm: string;
  displayRegime: string;
  stage: string;
  model: string;
  benchmark: string;
  extra: string;
  goal: string;
  hparams: Record<string, string | number | boolean>;
  command: string;
  dotColor: string;
  runState: RunState;
  doneSeeds: number;
  totalSeeds: number;
  worker?: GpuWorker | null;
  evalHistory: Evaluation[];
  eta: string;
  values: Record<string, number | null>;
  sems: Record<string, number | null>;
  seedRuns: CurveResponse['runs'];
  series?: CurveSeries;
  curveOnly?: boolean;
  source: ReturnType<typeof experimentRows>[number]['source'] | 'wave';
  waveMetrics?: string[];
}

export function liveMetric(row: UnifiedRow, column: MetricSpec, columns: MetricSpec[], step: number | null) {
  if (step != null || row.values[column.key] != null || !row.worker) return null;
  const { primary, secondary, auc } = probeColumns(columns);
  if (column === auc) return row.worker.eval_auc;
  if (column === primary) return row.worker.eval_clean;
  if (column === secondary) return row.worker.eval_hack;
  return null;
}

const states: Record<RunState,string> = {
  running: '运行中', done: '已完成', curve: '已记录', queued: '排队中', pending: '待评测', failed: '有运行失败',
};

function measure(row: UnifiedRow, col: MetricSpec, columns: MetricSpec[], step: number | null) {
  const live = liveMetric(row, col, columns, step);
  const value = row.values[col.key] ?? live;
  const sem = live == null ? row.sems[col.key] : null;
  const records = row.series?.metrics[col.key];
  const at = step ?? (live != null ? row.worker?.eval_step : row.source === 'trace' ? records?.at(-1)?.step : null);
  const point = at == null ? undefined : records?.find(p => p.step === at);
  const source = value == null ? '' : live != null ? '实时探针'
    : step != null || row.source === 'trace' ? point ? '曲线均值 n=' + point.n : '探针评测'
    : row.waveMetrics?.includes(col.key) ? '波次汇总' : '评测汇总';
  const text = [col.label + ' [' + col.key + ']', reading(value, col.unit),
    sem != null && '± ' + reading(sem, col.unit), source, at != null && 'Step ' + at].filter(Boolean).join(' ');
  return { value, at, text };
}

export function experimentObservation(
  node: ResearchNode, rows: UnifiedRow[], columns: MetricSpec[], curves: CurveResponse | null, step: number | null,
): Observation {
  const [a,b] = rows;
  const facts = [[node.title, node.code_sha].filter(Boolean).join(' · ')];
  const metrics = rows.map(row => columns.map(col => measure(row,col,columns,step)));
  rows.forEach((row,i) => {
    const name = [row.regime && row.displayRegime, row.displayArm].filter(Boolean).join(' · ');
    const info = [row.wave, row.stage, row.model, row.benchmark, row.extra, row.goal].filter(Boolean);
    const progress = row.worker ? 'Step ' + (row.worker.step ?? '?') + '/' + row.worker.total_steps :
      row.totalSeeds ? row.doneSeeds + '/' + row.totalSeeds + ' Seed 已完成' : '';
    facts.push([
      (i ? 'B ' : 'A ') + name + ' [' + [row.regime, row.arm].filter(Boolean).join('/') + ']',
      ...info, states[row.runState], progress,
    ].filter(Boolean).join(' · '));
    if (metrics[i].length) facts.push(metrics[i].map(m => m.text).join(' | '));
    if (row.series && (!columns.length || (row.curveOnly && step == null && !metrics[i].some(m => m.value != null)))) {
      const traces = measuredTraces(row.series, curves?.available_metrics ?? []);
      if (traces.length) facts.push('过程曲线最新值 · ' + traces.map(({spec,last}) =>
        spec.key + ' Step ' + last.step + ' ' + reading(last.value,spec.unit)).join(' | '));
    }
    if (Object.keys(row.hparams).length) facts.push('超参 ' + configText(row.hparams));
    for (const run of row.seedRuns) {
      const series = curves?.run_series?.find(s => s.id === run.id);
      const values = columns.map(col => {
        const trace = series?.metrics[col.key];
        const point = step == null ? trace?.at(-1) : trace?.find(p => p.step === step);
        const value = step == null ? run.values[col.key] : point?.value;
        return col.key + ' ' + reading(value, col.unit) + (point ? ' @' + point.step : '');
      });
      facts.push([seedName(run), run.id, run.status, run.updated_at, measurementSource(run),
        values.length && (step == null ? '各指标最新记录' : 'Step ' + step), ...values].filter(Boolean).join(' · '));
    }
  });
  const stamp = step == null ? '最新记录' : 'Step ' + step;
  const primary = columns.find(col => col.primary) ?? columns[0];
  const value = metrics[0][columns.indexOf(primary)]?.value;
  let summary = [states[a.runState], stamp, primary && metricLabel(primary.label) + ' ' + reading(value,primary.unit)]
    .filter(Boolean).join(' · ');
  if (b) {
    const runs = [...a.seedRuns, ...b.seedRuns];
    const finals = runs.filter(r => r.completed);
    const mismatch = a.model !== b.model || a.benchmark !== b.benchmark || differentConditions(a,b,runs) ||
      (step == null && (['final_step', 'samples', 'summary_source'] as const).some(key =>
        new Set(finals.map(r => r[key] ?? null)).size > 1));
    const deltas = columns.map((col,i) => {
      const left = metrics[0][i], right = metrics[1][i];
      const delta = left.value == null || right.value == null ? '缺测' : left.at !== right.at ? '评测点不同'
        : difference(right.value - left.value, col.unit);
      return metricLabel(col.label) + ' ' + delta;
    });
    summary = mismatch ? stamp + ' · 实验条件不同，分别展示' :
      deltas.length ? stamp + ' · B − A · ' + deltas.join(' · ') : stamp + ' · 暂无共同评测指标';
    if (differentSeeds(a.seedRuns, b.seedRuns)) summary += ' · 跨 Seed';
    const changes = [...new Set([...Object.keys(a.hparams), ...Object.keys(b.hparams)])]
      .filter(key => a.hparams[key] !== b.hparams[key])
      .map(key => key + ' ' + (a.hparams[key] ?? '未记录') + ' → ' + (b.hparams[key] ?? '未记录'));
    if (changes.length) facts.push('超参变化 A → B · ' + changes.join('，'));
  }
  return {
    kind: b ? 'comparison' : 'experiment', node: node.id,
    title: rows.map((row, i) => (b ? i ? 'B ' : 'A ' : '') + row.displayArm).join(' / ').slice(0,300),
    summary, facts, steps: step == null ? undefined : [step],
    refs: [...new Set([curves?.source || node.metrics_source || '', ...rows.flatMap(r => r.seedRuns.map(run => run.id))].filter(Boolean))],
    series: rows.flatMap(r => r.series ? [r.series.id] : []),
    observedAt: new Date().toISOString(),
  };
}
