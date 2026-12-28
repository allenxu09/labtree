import { armLabel, regimeLabel } from './aliases.ts';
import type { AliasGlossary, CurvePoint, CurveResponse, CurveSeries, MetricSpec, ResearchNode } from '../types';
import type { Observation } from './observation';
import { configText, difference, differentConditions, differentSeeds, measurementSource, reading, seedName } from './observationValues.ts';

export function isMetricSmoothed(ch: MetricSpec): boolean {
  if (typeof ch.smooth === 'boolean') return ch.smooth;
  return !ch.group.toLowerCase().includes('eval');
}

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

// Rollout numbers and update positions are identifiers. A grouped average cannot establish either.
function updateContext(series: CurveSeries, metric: MetricSpec, step: number, members: CurveSeries[], grouped: boolean) {
  if (!metric.key.startsWith('train/') || !members.length) return '';
  const point = (trace: CurveSeries, key: string, at: number) => {
    const rows = trace.metrics[key]?.filter(p => p.step === at);
    return rows?.length === 1 && Number.isFinite(rows[0].value) ? rows[0] : undefined;
  };
  function value(key: string, at: number) {
    const p = point(series,key,at);
    if (!p || p.n !== members.length) return;
    const counter = key === 'rollout' || key === 'sub_step';
    if (counter && (!Number.isSafeInteger(p.value) || p.value < 0)) return;
    for (const trace of members) {
      const raw = point(trace,key,at);
      if (!raw || raw.n !== 1 || (counter && raw.value !== p.value)) return;
    }
    return p.value;
  }
  if (value(metric.key,step) == null) return '';
  const parts: string[] = [];
  const rollout = value('rollout',step);
  const update = value('sub_step',step);
  const stepKL = metric.key === 'train/kl' ? value('train/step_kl',step) : undefined;
  const source = grouped ? '同组未平滑均值' : '单 Seed 原始值';
  if (stepKL != null) parts.push(source + ' · 同点 train/step_kl ' + reading(stepKL));
  if (rollout != null && update != null) {
    parts.unshift('Step ' + step + ' rollout=' + rollout + '，sub_step=' + update + '（更新序号）');
    const next = value('rollout',step + 1);
    const first = value('sub_step',step + 1);
    if (next != null && next > rollout && first != null) {
      parts.push('Step ' + (step + 1) + ' 进入 rollout=' + next + '，sub_step=' + first);
    }
    // Match recorded coordinates, never a presumed fixed number of updates per rollout.
    const later = new Set(series.metrics.rollout.filter(p => p.step > step && p.value === rollout + 1).map(p => p.step));
    const matches = series.metrics.sub_step.filter(p => p.value === update && later.has(p.step));
    if (matches.length === 1) {
      const at = matches[0].step;
      const raw = value(metric.key,at);
      if (raw != null && value('rollout',at) === rollout + 1 && value('sub_step',at) === update) {
        parts.push('下一 rollout 同位置 Step ' + at + ' ' + metric.key + ' ' + reading(raw,metric.unit) + '（' + source + '）');
      }
    }
  }
  return parts.join(' · ');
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
  const contributors: Runs = [];
  const members: CurveSeries[] = [];
  const seeds = related.map(run => {
    const trace = runSeries?.find(s => s.id === run.id);
    const measured = trace?.metrics[key]?.filter(p => p.step >= start && p.step <= end).length ?? 0;
    if (measured || (!trace && related.length === 1 && slice.length)) contributors.push(run);
    if (trace && measured) members.push(trace);
    let detail = '';
    if (mode === 'grouped') {
      if (trace || runSeries) detail = measured ? range ? ' ×' + measured : '' : ' 缺测';
      else if (related.length > 1) detail = ' 未核实';
    }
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
    !range && first && updateContext(series, metric, start, mode === 'seeds' ? [series] : members, mode === 'grouped'),
  ].filter(Boolean).join(' · ');
  return { series, related, contributors, slice, seed, value, displayed, anomaly, trend, before, after,
    min: at(min), max: at(max), baseline: baseline ? reading(raw[0].value, unit) : '', label: label(series), facts };
}

export function inspectChart(view: Selection, pin: ChartPin, includeLatest = false) {
  const { node, metric, mode, smoothing, visible, source } = view;
  const { start, end } = pin;
  const range = start !== end;
  const where = 'Step ' + start + (range ? '–' + end : '');
  const readings = visible.map(s => localValues(s, pin, view));
  const focus = readings.find(r => r.series.id === pin.focus) ?? readings.find(r => r.slice.length) ?? readings[0];
  if (!focus || (pin.focus && focus.series.id !== pin.focus)) return;
  const neutral = !pin.focus && readings.length > 1;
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
        if (differentSeeds(focus.contributors, row.contributors)) delta += ' · 跨 Seed';
      }
    }
    return { ...row, focused: row === focus, delta };
  });
  // Keep the chosen trace and directly comparable controls first when the visible set is large.
  const rank = (row: typeof rows[number]) => row.focused ? 0 :
    !row.slice.length || row.delta === '条件不同' ? 3 : row.delta.includes('跨 Seed') ? 2 : 1;
  const ordered = [...rows].sort((a, b) => rank(a) - rank(b));
  const facts = [
    [node.title, node.model, node.benchmark, node.code_sha, view.logScale ? '对数轴' : '线性轴'].filter(Boolean).join(' · '),
    ['原始值取自未平滑曲线', metric.scale != null && metric.scale !== 1 && '已按 ×' + metric.scale + ' 换算',
      smoothing > 0.01 && 'EMA 系数 ' + smoothing, mode === 'grouped' && 'n 为该步记录数'].filter(Boolean).join(' · '),
  ];
  if (neutral) facts.push('未指定主曲线，差值以第一条有记录的曲线为基准。');
  const refs = [source || node.metrics_source || ''].filter(Boolean);
  const series: string[] = [];
  const observation: Observation = {
    kind: 'chart', node: node.id, metric: metric.key, mode, smoothing,
    title: (metric.label + ' · ' + where).slice(0,300),
    summary: neutral ? where + ' · 当前可见 ' + visible.length + ' 条曲线' :
      [focus.label, where, range ? '区间均值' : '原始值', focus.value, focus.anomaly].filter(Boolean).join(' '),
    steps: range ? [start, end] : [start], series, refs, facts,
    observedAt: new Date().toISOString(),
  };
  // A UTF-8 byte budget bounds the prompt without loading a tokenizer in the browser.
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  let remaining = 5550 - bytes(observation);
  let shortened = 0;
  for (const row of ordered) {
    const id = row.series.id;
    const last = row.slice.at(-1);
    const who = row.focused ? neutral ? '基准' : '选中' : '对照';
    const values = [
      who + ' ' + row.facts,
      row.delta && (range ? '共同步原始均差' : '原始差') + '（' + (neutral ? '基准' : '选中') + ' − 对照）' + row.delta,
      includeLatest && last && row.label + ' 最新 Step ' + last.step + ' 原始 ' + reading(last.value, metric.unit),
    ].filter((s): s is string => !!s);
    const config = row.related.map(run => [run.id, measurementSource(run), configText(run.config)].filter(Boolean).join(' · '));
    const ids = row.related.map(r => r.id);
    const full = bytes([id,values,config,ids]);
    if (full <= remaining && facts.length + values.length + config.length < 128 && refs.length + ids.length <= 64) {
      facts.push(...values,...config);
      refs.push(...ids);
      series.push(id);
      remaining -= full;
    } else {
      const brief = [who, row.label, range ? '原始均值' : '原始', row.value,
        row.displayed !== '—' && '平滑 ' + row.displayed, row.delta].filter(Boolean).join(' ');
      const kept = row.focused ? values : [brief];
      const cost = bytes([id,kept]);
      if (cost > remaining || facts.length + kept.length >= 128) break;
      facts.push(...kept);
      series.push(id);
      remaining -= cost;
      shortened++;
    }
  }
  if (shortened || series.length < visible.length) {
    const note = '已精简 ' + shortened + ' 条曲线的明细，另有 ' + (visible.length - series.length) + ' 条未列出。';
    facts.push(note);
    observation.summary += ' · ' + note;
  }
  return { observation, rows };
}

type ChartContext = Omit<Selection, 'metric' | 'label'> & {
  metrics: MetricSpec[];
  aliases?: AliasGlossary;
  expandedChartKey?: string | null;
};

function mentions(question: string, name: string) {
  const token = name.trim().replace(/[↑↓]$/, '').trim().toLowerCase();
  if (token.length < 2) return false;
  if (/[\u3400-\u9fff]/.test(token)) return question.includes(token);
  // Avoid matching KL in StepKL, or an experiment name inside another run ID.
  for (let i = question.indexOf(token); i >= 0; i = question.indexOf(token, i + 1)) {
    if (!/[a-z0-9_]/.test(question[i-1] ?? '') && !/[a-z0-9_]/.test(question[i+token.length] ?? '')) return true;
  }
  return false;
}

// An unpinned question can refer to one visible metric, never a hidden run or an inferred checkpoint.
export function contextualChart(question: string, view: ChartContext, picked?: Observation): Observation | undefined {
  const { metrics, aliases, expandedChartKey, runs } = view;
  const q = question.trim().toLowerCase();
  const current = picked?.kind === 'chart' && picked.node === view.node.id &&
    picked.series?.every(id => view.visible.some(s => s.id === id)) ? picked : undefined;
  if (!q) return current;
  const keys = q.match(/\b(?:train|eval|validation|test)\/[\w.-]+(?:\/[\w.-]+)*/g);
  if (keys?.some(key => !metrics.some(m => m.key.toLowerCase() === key.replace(/\.$/, '')))) return;
  const exact = metrics.filter(m => mentions(q, m.key));
  const matches = exact.length ? exact : metrics.filter(m => m.label.split('·').some(name => mentions(q, name)));
  const metric = matches.length === 1 ? matches[0] : !matches.length && metrics.find(m => m.key === (current?.metric ?? expandedChartKey));
  if (!metric) return;
  const version = view.node.id.match(/^v(\d+)(?!\d)/i)?.[1];
  if (version && [...q.matchAll(/(?:^|[^a-z0-9])v(\d+)(?![a-z0-9])/g)].some(m => m[1] !== version)) return;

  // Never present a grouped mean as one named seed, or substitute a visible run for a hidden one.
  const requested = new Set([...q.matchAll(/(?:^|[^a-z0-9])(?:s|seed|种子)\s*[:=：#]?\s*(\d+)(?![a-z0-9])/g)].map(m => m[1]));
  const mode = view.mode === 'seeds' && view.visible.some(s => s.seed !== undefined) ? 'seeds' : 'grouped';
  const found = new Set<string>();
  const visible = !requested.size ? view.visible : view.visible.filter(s => {
    const seeds = mode === 'seeds' ? [s.seed] : runs.filter(r => r.arm === s.arm && r.regime === s.regime).map(r => r.seed);
    if (seeds.length !== 1 || !seeds[0] || !requested.has(seeds[0])) return false;
    found.add(seeds[0]);
    return true;
  });
  if (found.size !== requested.size) return;
  const step = q.match(/\bsteps?\s*[:#：]?\s*(\d+)(?:\s*(?:-|–|—|~|至|到)\s*(?:steps?)?\s*(\d+))?/) ??
    q.match(/第\s*(\d+)(?:\s*步?\s*(?:-|–|—|~|至|到)\s*第?\s*(\d+))?\s*步/);
  const explicit = runs.filter(r => mentions(q,r.id) || mentions(q,r.arm) || mentions(q,armLabel(r.arm,aliases)));
  const named = explicit.length ? visible.filter(s => explicit.some(r => mode === 'seeds'
    ? s.id === r.id : s.arm === r.arm && s.regime === r.regime))
    : visible.filter(s => mentions(q, s.id) || mentions(q, armLabel(s.arm, aliases).split('·').at(-1)!));
  if (explicit.length && !named.length) return;
  const prior = current?.metric === metric.key && current.mode === mode ? current : undefined;
  const previousFocus = prior?.series?.[0];
  const points = visible.flatMap(s => s.metrics[metric.key] ?? []);
  const a = step ? Number(step[1]) : prior?.steps?.[0] ?? points.reduce((lo,p) => Math.min(lo,p.step), Infinity);
  const b = step ? Number(step[2] ?? a) : prior?.steps?.at(-1) ?? points.reduce((hi,p) => Math.max(hi,p.step), -Infinity);
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return;
  if (prior && visible.length === view.visible.length && (!named.length || (named.length === 1 && named[0].id === previousFocus))
      && prior.steps?.[0] === Math.min(a,b) && prior.steps?.at(-1) === Math.max(a,b)) return prior;
  if (!points.length) return;
  const focus = named.length === 1 ? named[0].id :
    !named.length && visible.some(s => s.id === previousFocus) ? previousFocus : undefined;
  return inspectChart({
    ...view, metric, smoothing: isMetricSmoothed(metric) ? view.smoothing : 0,
    mode, visible,
    label: s => [s.regime && regimeLabel(s.regime, aliases), armLabel(s.arm, aliases) + (s.display_suffix || '')]
      .filter(Boolean).join(' · '),
  }, { start: Math.min(a,b), end: Math.max(a,b), focus }, !step && !prior)?.observation;
}
