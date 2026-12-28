import type { AliasGlossary, CurveResponse, GpuProbeResponse, MetricSpec, ResearchNode, SeedComparison } from '../types';
import type { Observation } from './observation';
import { armLabel, regimeLabel } from './aliases.ts';
import { chartActivity } from './chartView.ts';
import { metricLabel } from './experimentData.ts';
import { reading as formatValue } from './observationValues.ts';

type Run = CurveResponse['runs'][number];
export type RunHistory = Record<string, string>;
export type ExperimentNotice = Omit<Observation, 'observedAt' | 'node'>;

export function runHistory(runs: Run[]) {
  // Exclude launch arguments and file timestamps. A re-sync alone isn't a new result.
  return Object.fromEntries(runs.map(r => [r.id, JSON.stringify([
    r.seed, r.status, r.last_step, r.summary, r.values, r.samples, r.eval_every,
  ])]));
}

function label(run: Run, aliases?: AliasGlossary) {
  return [run.regime && regimeLabel(run.regime, aliases), armLabel(run.arm, aliases)].filter(Boolean).join(' · ');
}

function reading(run: Run, metric?: MetricSpec) {
  const value = metric && run.summary?.[metric.key];
  return value == null ? '缺测' : String(value) + metric?.unit;
}

function finalFact(run: Run, metric?: MetricSpec) {
  return [
    run.id, run.seed && `Seed ${run.seed}`, run.final_step != null && `Step ${run.final_step}`,
    run.samples != null && `评测样本 n=${run.samples}`, run.eval_every != null && `每 ${run.eval_every} 步评测`,
    run.completed ? `${run.summary_source || metric?.key || '最终评测'} ${reading(run, metric)}` : '无最终结果',
  ].filter(Boolean).join(' · ');
}

function comparisonNotice(
  comparison: SeedComparison, runs: Run[], metric: MetricSpec, aliases?: AliasGlossary,
): ExperimentNotice {
  const { kind, fields } = comparison;
  const first = runs[0];
  const headline = {
    paired: '跨 Seed 对照', reversal: '排名翻转', conditions: '条件不同，未合并',
    incomplete: '最终结果不全', duplicate: 'Seed 重复，未合并',
  }[kind];
  const format = (r: Run) => formatValue(r.summary?.[metric.key], metric.unit);
  const method = (r: Run) => label(r, aliases).replace(/\s*\(s(?:eed)?\s*\d+\)/gi, '');
  let methods = method(first);
  let readings = runs.map(run => `Seed ${run.seed}  ${format(run)}`);
  if (kind === 'reversal') {
    const half = runs.length / 2;
    methods += ' 与 ' + method(runs[half]);
    readings = runs.slice(0, half).map((a, i) => {
      const b = runs[i + half];
      const delta = a.summary![metric.key] - b.summary![metric.key];
      const show = delta && format(a) === format(b) ? (r: Run) => reading(r, metric) : format;
      return `Seed ${a.seed}  ${show(a)} ${delta > 0 ? '>' : delta < 0 ? '<' : '='} ${show(b)}`;
    });
  }
  if (kind === 'conditions') methods = [...new Set(runs.map(method))].join(' 与 ');
  const differences = fields.filter(k => !['arm', 'method'].includes(k)).map(k => {
    if (k === 'eval_every') return '评测间隔 ' + [...new Set(runs.map(r => r.eval_every ?? '未知'))].join('/') + ' 步';
    if (k === 'samples') return '评测样本数';
    if (k === 'summary_source') return '汇总字段';
    return k;
  });
  const facts = runs.map(r => finalFact(r, metric));
  const stats = comparison.statistics;
  const spreadUnit = metric.unit === '%' ? ' 个百分点' : metric.unit;
  const varianceUnit = metric.unit === '%' ? ' (百分点)²' : metric.unit ? ` (${metric.unit})²` : '';
  const summary = [];
  if (stats?.length) {
    const averages = stats.map(s => formatValue(s.mean, metric.unit));
    const deviations = stats.map(s => Number(s.sample_stddev.toPrecision(4)));
    summary.push(`${stats.length > 1 ? '每组 ' : ''}Seed n=${stats[0].n}`, '均值 ' + averages.join(' / '),
      '样本标准差 ' + deviations.join(' / ') + spreadUnit);
    stats.forEach((s, i) => {
      facts.push([`${method(runs[i * s.n])} · Seed n=${s.n}，等权`, `均值 ${s.mean}${metric.unit}`,
        `样本标准差 ${s.sample_stddev}${spreadUnit}`, `样本方差 ${s.sample_variance}${varianceUnit}`].join(' · '));
    });
  } else if (kind === 'incomplete') {
    const valid = runs.filter(r => r.completed && r.summary?.[metric.key] != null).length;
    summary.push(`有效 Seed ${valid}/${runs.length}，不汇总`);
  }
  const details = [
    metricLabel(metric.label), ...summary, ...readings,
    first.final_step != null && runs.every(r => r.final_step === first.final_step) && `Step ${first.final_step}`,
    first.samples != null && runs.every(r => r.samples === first.samples) && `每次评测 n=${first.samples}`,
    differences.length && '差异项 ' + differences.join('、'),
  ].filter(Boolean);
  return {
    kind: 'comparison', title: headline + ' · ' + methods, summary: details.join('  ·  '),
    facts, refs: runs.map(r => r.id),
    metric: metric.key, mode: 'seeds',
  };
}

export function experimentChanges(
  node: ResearchNode, curves: CurveResponse, gpu: GpuProbeResponse | null,
  previous: RunHistory, aliases?: AliasGlossary, recent = new Set<string>(),
) {
  const { runs, comparisons = [] } = curves;
  const index = new Map(runs.map(r => [r.id, r]));
  const metrics = [...(node.effective_metrics ?? []), ...curves.available_metrics];
  const primary = metrics.find(m => m.in_table && m.primary) || metrics.find(m => m.in_table);
  const current = runHistory(runs);
  const activity = chartActivity(node.id, gpu, runs.map(r => ({ ...r, is_ours: false, metrics: {} })), runs, aliases);
  const notices: ExperimentNotice[] = [];
  let added = 0, changed = 0, unfinished = 0, missing = 0;
  for (const run of runs) {
    const fresh = !Object.hasOwn(previous, run.id);
    const updated = !fresh && current[run.id] !== previous[run.id];
    const gap = run.completed && primary && run.summary && run.summary[primary.key] == null;
    const finished = recent.has(run.id);
    if (!fresh && !updated && !finished && !gap && run.completed) continue;
    if (gap) missing++;
    if (fresh && !finished) added++;
    if (updated && !finished) changed++;
    if (!run.completed) unfinished++;
    const worker = activity?.find(a => a.seriesId === run.id)?.worker;
    const status = run.completed ? '已完成' : run.status === 'failed' ? '运行失败'
      : worker ? '运行中' : run.status === 'pending' ? '等待首条记录' : '暂无最终结果';
    const step = worker?.step ?? (run.last_step || Object.keys(run.values).length ? run.last_step : null);
    const summary = [
      run.seed && `Seed ${run.seed}`, status, step != null && `Step ${step}`,
      run.completed && primary && `${metricLabel(primary.label)} ${reading(run, primary)}`, run.updated_at,
    ].filter(Boolean).join(' · ');
    notices.push({
      kind: 'experiment', title: (finished ? '新完成 · ' : fresh ? '新增 · ' : updated ? '更新 · ' : '') + label(run, aliases),
      summary, facts: [finalFact(run, primary)], refs: [run.id], metric: primary?.key,
    });
  }
  for (const kind of ['reversal', 'conditions', 'duplicate', 'incomplete', 'paired']) {
    for (const comparison of comparisons.filter(c => c.kind === kind)) {
      const group = comparison.runs.map(id => index.get(id)).filter((r): r is Run => !!r);
      const metric = metrics.find(m => m.key === comparison.metric);
      if (metric && group.length === comparison.runs.length && group.length > 1) {
        notices.push(comparisonNotice(comparison, group, metric, aliases));
      }
    }
  }
  const reversals = comparisons.filter(c => c.kind === 'reversal').length;
  const pairs = comparisons.filter(c => c.kind === 'paired').length;
  const skipped = comparisons.length - pairs - reversals;
  const headline = [
    recent.size && `新完成 ${recent.size} 项`, reversals && `${reversals} 处排名翻转`,
    missing && `${missing} 项主指标缺测`, unfinished && `${unfinished} 项未完成`,
    added && `新增 ${added} 项`, changed && `${changed} 项更新`,
    pairs && `${pairs} 组跨 Seed 对照`, skipped && `${skipped} 组未合并`,
  ].filter(Boolean).join(' · ');
  return { notices, headline, current, unread: added + changed + recent.size };
}
