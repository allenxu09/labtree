import type { Observation } from '../lib/observation';
import {
  delta, formatDelta, measureText,
  type MatrixColumn, type MatrixRow, type ResultFile,
} from './evaluation.ts';
import type { SampleRow } from './samples';

export type Reference = (ids: string[], prompt: string, item?: Observation) => void;
export type SampleSource = { label: string; artifact: ResultFile; node?: string };

export function matrixObservation(row: MatrixRow, col: MatrixColumn, metric: string, base?: MatrixRow): Observation | undefined {
  const cell = row.cells.get(col.id);
  if (!cell || !row.node) return;
  const baseline = base && base.id !== row.id ? base : undefined;
  const change = delta(cell, baseline?.cells.get(col.id));
  const protocol = col.protocol.body;
  const facts = [[col.label, col.protocol.id, protocol.dataset, protocol.dataset_version,
    protocol.split, protocol.conditions, col.origin].filter(Boolean).join(' · ')];
  const refs = new Set([col.protocol.id]);
  for (const r of baseline ? [row,baseline] : [row]) {
    const data = r.cells.get(col.id);
    const label = [r === row ? '选中' : '基线', r.title, r.node, r.detail].filter(Boolean).join(' · ');
    if (!data) { facts.push(label + ' · 缺测'); continue; }
    facts.push([label, metric + ' ' + measureText(metric, data), data.count + '/' + data.expected + ' 已测',
      data.deviation != null && '± 样本标准差', !data.passed && '未过门槛'].filter(Boolean).join(' · '));
    for (const e of data.entries) {
      if (e.task) refs.add(e.task);
      if (e.score) refs.add(e.score.id);
      facts.push(['Seed ' + (e.seed ?? '未记录'), e.task, e.state, e.score?.id,
        metric + ' ' + (e.score?.body.values[metric] ?? '缺测'), e.score?.body.passes === false && '未过门槛',
      ].filter(Boolean).join(' · '));
    }
  }
  return {
    kind: baseline ? 'comparison' : 'experiment', node: row.node, metric,
    title: [row.title, col.label].join(' · ').slice(0,300),
    summary: [metric, measureText(metric,cell), baseline && (change == null
      ? '不满足同条件配对要求' : '较基线 ' + formatDelta(metric,change))].filter(Boolean).join(' '),
    facts, refs:[...refs], observedAt:new Date().toISOString(),
  };
}

// Sample contents remain in the explicitly opted-in, editable draft. Never duplicate them in the snapshot.
export function sampleObservation(
  left: SampleSource, right: SampleSource | undefined, ids: string[], included?: SampleRow[],
): Observation | undefined {
  const node = left.artifact.body.node || left.node || right?.artifact.body.node || right?.node;
  if (!node || !ids.length) return;
  const sources = right ? [left,right] : [left];
  const selected = new Set(ids);
  const facts = sources.map(({label,artifact,node},i) => [
    i ? 'B' : 'A', label, artifact.body.node || node, artifact.id, artifact.body.run, artifact.body.sha256,
  ].filter(Boolean).join(' · '));
  facts.push('样本 ID ' + JSON.stringify(ids));
  if (included) {
    const verdicts = included.filter(row => selected.has(row.id)).map(row => [row.id,row.group,row.reason].filter(Boolean));
    facts.push('所选样本判定 ' + JSON.stringify(verdicts));
  }
  return {
    kind:'sample', node, title:right ? '逐样本对照' : '评测样本',
    summary:ids.length + ' 条样本' + (included ? ' · 含判定' : ' · 仅引用 ID'),
    facts, refs:sources.map(s => s.artifact.id), observedAt:new Date().toISOString(),
  };
}
