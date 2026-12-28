import type { CurvePoint, CurveResponse, CurveSeries, MetricSpec, ResearchNode } from '../types';
import type { Observation } from './observation';
import { configText, difference, differentConditions, reading, seedName } from './observationValues.ts';

export function emaSmooth(points: CurvePoint[], alpha: number): CurvePoint[] {
  if (alpha <= 0.01 || points.length <= 2) return points;
  let prev = points[0].value;
  return points.map((p, i) => {
    if (i === 0) return p;
    prev = alpha * prev + (1 - alpha) * p.value;
    return { ...p, value: prev };
  });
}

type Runs = CurveResponse['runs'];

export type ChartPin = { start: number; end: number; focus?: string };

type Selection = {
  node: ResearchNode;
  source?: string | null;
  metric: MetricSpec;
  mode: 'seeds' | 'grouped';
  smoothing: number;
  logScale: boolean;
  visible: CurveSeries[];
  label: (s: CurveSeries) => string;
  runs: Runs;
  runSeries?: CurveSeries[];
};

function mean(points: CurvePoint[]) {
  return points.length ? points.reduce((sum, p) => sum + p.value, 0) / points.length : null;
}

function localValues(series: CurveSeries, { start, end }: ChartPin, view: Selection) {
  const { metric, smoothing, mode, runs, runSeries, label } = view;
  const { key, unit } = metric;
  const raw = series.metrics[key] ?? [];
  // Match the plotted rows when a log repeats a step. EMA follows the original log order.
  const smooth = emaSmooth(raw, smoothing);
  const byStep = new Map(raw.map((p, i) => [p.step, { ...p, smooth: smooth[i].value }]));
  const points = [...byStep.values()].sort((a, b) => a.step - b.step);
  const slice = points.filter(p => p.step >= start && p.step <= end);
  const first = byStep.get(start);
  const last = byStep.get(end);
  const prev = points.filter(p => p.step < start).at(-1);
  const next = points.find(p => p.step > end);
  const min = slice.reduce((m, p) => p.value < m.value ? p : m, slice[0]);
  const max = slice.reduce((m, p) => p.value > m.value ? p : m, slice[0]);
  const range = start !== end;
  const baseline = raw.length === 1 && raw[0].step === 0 && start > 0;
  const related = runs.filter(r => mode === 'seeds' ? r.id === series.id :
    r.arm === series.arm && r.regime === series.regime);
  const seeds = related.map(run => {
    const trace = runSeries?.find(s => s.id === run.id);
    const measured = trace?.metrics[key]?.filter(p => p.step >= start && p.step <= end).length ?? 0;
    const detail = mode === 'seeds' ? '' : trace ? measured ? range ? ' ×' + measured : '' : ' 缺测'
      : related.length > 1 ? ' 未核实' : '';
    return seedName(run) + detail;
  });
  const lo = slice.reduce((n,p) => Math.min(n,p.n), Infinity);
  const hi = slice.reduce((n,p) => Math.max(n,p.n), 0);
  const count = !slice.length ? '' : lo === hi ? String(lo) : lo + '–' + hi;
  const seed = [mode === 'grouped' && count ? '均值 n=' + count : '',
    seeds.join('、') || seedName({ seed: series.seed || '', arm: series.arm })].filter(Boolean).join(' · ');
  const at = (p?: CurvePoint) => p ? 'Step ' + p.step + ' ' + reading(p.value, unit) : '无记录';
  const value = reading(mean(slice), unit);
  const displayed = smooth === raw ? '—' : reading(mean(slice.map(p => ({ ...p, value: p.smooth }))), unit);
  const before = at(prev) + (prev && first ? ' → ' + difference(first.value - prev.value, unit) : '');
  const after = at(next) + (next && last ? ' (' + difference(next.value - last.value, unit) + ')' : '');
  const anomaly = !range && prev && first && next
    ? first.value > Math.max(prev.value, next.value) ? '局部峰值'
      : first.value < Math.min(prev.value, next.value) ? '局部低点' : '' : '';
  const trend = first && last ? difference(last.value - first.value, unit) : '端点缺测';
  const facts = [
    label(series) + ' [' + series.id + '] · ' + seed,
    (range ? '区间原始均值 ' : '原始 ') + value + (displayed === '—' ? '' : ' · 平滑 ' + displayed),
    baseline && '仅有 Step 0 基线 ' + reading(raw[0].value, unit),
    range && [slice.length + ' 个实测点', '起点 ' + reading(first?.value, unit),
      '终点 ' + reading(last?.value, unit), '变化 ' + trend, '最低 ' + at(min), '最高 ' + at(max)].join(' · '),
    anomaly, view.logScale && slice.some(p => p.value <= 0) && '对数轴不显示非正原始值',
    '前一记录 ' + before + ' · 后一记录 ' + after,
  ].filter(Boolean).join(' · ');
  return { series, related, slice, seed, value, displayed, anomaly, trend, before, after,
    min: at(min), max: at(max), baseline: baseline ? reading(raw[0].value, unit) : '', label: label(series), facts };
}

export function inspectChart(view: Selection, pin: ChartPin) {
  const { node, metric, mode, smoothing, visible, source } = view;
  const { start, end } = pin;
  const range = start !== end;
  const where = 'Step ' + start + (range ? '–' + end : '');
  const readings = visible.map(s => localValues(s, pin, view));
  const focus = readings.find(r => r.series.id === pin.focus) ?? readings.find(r => r.slice.length) ?? readings[0];
  if (!focus) return;
  const selected = new Map(focus.slice.map(p => [p.step, p.value]));
  const rows = readings.map(row => {
    let delta = '';
    if (row !== focus) {
      const common = row.slice.filter(p => selected.has(p.step));
      if (differentConditions(focus.series, row.series, [...focus.related, ...row.related])) delta = '条件不同';
      else if (!common.length) delta = '无共同点';
      else {
        const diff = common.reduce((sum, p) => sum + (selected.get(p.step)! - p.value), 0) / common.length;
        delta = difference(diff, metric.unit) + (range ? ' · ' + common.length + ' 步' : '');
      }
    }
    return { ...row, focused: row === focus, delta };
  });
  const ordered = [...rows].sort((a, b) => Number(b.focused) - Number(a.focused));
  const observation: Observation = {
    kind: 'chart', node: node.id, metric: metric.key, mode, smoothing,
    title: metric.label + ' · ' + where,
    summary: [focus.label, where, range ? '区间均值' : '原始值', focus.value, focus.anomaly].filter(Boolean).join(' '),
    steps: range ? [start, end] : [start], series: ordered.map(r => r.series.id),
    refs: [...new Set([source || node.metrics_source || '', ...ordered.flatMap(r => r.related.map(run => run.id))].filter(Boolean))],
    facts: [
      [node.title, node.model, node.benchmark, node.code_sha, view.logScale ? '对数轴' : '线性轴'].filter(Boolean).join(' · '),
      ...ordered.flatMap(r => [
        (r.focused ? '选中 ' : '对照 ') + r.facts,
        r.delta && (range ? '共同步原始均差' : '原始差') + '（选中 − 对照）' + r.delta,
        ...r.related.filter(run => run.config).map(run => run.id + ' · ' + configText(run.config)),
      ]).filter(Boolean),
    ],
    observedAt: new Date().toISOString(),
  };
  return { observation, rows };
}
