import type { Observation } from '../lib/observation';
import {
  delta, formatDelta, measureText,
  type MatrixColumn, type MatrixRow, type ResultFile,
} from './evaluation.ts';
import { metricValue } from './activity.ts';
import { runStatus, type RunRecord } from './runs.ts';
import type { ArtifactBody, AutonomyNode, JournalEvent, ScoreBody } from './types';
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

export interface CompareCandidate {
  id: string;
  nodeId: string | null;
  title: string;
  seed?: unknown;
  artifact: JournalEvent<ArtifactBody> | null;
  latestScore: JournalEvent<ScoreBody> | null;
}

function scoreLine(score: JournalEvent<ScoreBody>) {
  const { protocol, origin, values, passes } = score.body;
  const metrics = Object.entries(values).map(([key,value]) => key + ' ' + metricValue(key,value));
  return [score.id, protocol, origin ?? score.source, ...metrics, passes === false && '未过门槛'].filter(Boolean).join(' · ');
}

export function runObservation({ task, version, scores, params, files, group }: RunRecord): Observation | undefined {
  if (!task.node) return;
  const status = runStatus(task.state);
  const facts = [[task.id, task.final_revision ?? task.revision, group?.body.name, params.benchmark,
    'Seed ' + (params.seed ?? '未记录'), task.exit_code != null && '退出码 ' + task.exit_code].filter(Boolean).join(' · ')];
  if (!scores.length) facts.push('未登记评分');
  return {
    kind:'experiment', node:task.node, title:(version?.title || task.node).slice(0,300),
    summary:status + ' · ' + scores.length + ' 条评分 · ' + files.length + ' 份成果',
    refs:[task.id], facts:[...facts,...scores.map(scoreLine),
      ...files.map(file => [file.id,file.body.name,file.body.sha256].filter(Boolean).join(' · '))],
    observedAt:new Date().toISOString(),
  };
}

export function versionObservation(
  left: CompareCandidate, right: CompareCandidate, nodes: AutonomyNode[], comparable: boolean,
): Observation | undefined {
  const node = left.nodeId || right.nodeId;
  if (!node) return;
  const refs = new Set<string>();
  const facts: string[] = [];
  for (const c of [left,right]) {
    const version = nodes.find(n => n.id === c.nodeId);
    const file = c.artifact?.body;
    refs.add(c.id);
    facts.push([c === left ? '左' : '右', c.nodeId, version?.title, file && c.title,
      file?.name, file?.run, file?.sha256, 'Seed ' + (c.seed ?? '未记录')].filter(Boolean).join(' · '));
    if (!file) {
      const notes = [version?.bet, version?.pass_criteria, version?.verdict].filter(Boolean).join(' · ');
      if (notes) facts.push(notes);
    }
    if (c.latestScore) { refs.add(c.latestScore.id); facts.push(scoreLine(c.latestScore)); }
  }
  const a = left.latestScore?.body, b = right.latestScore?.body;
  const paired = comparable && left.seed != null && a?.origin && a.passes !== false && b?.passes !== false;
  const deltas = paired && a && b ? Object.keys(a.values).filter(k => b.values[k] != null)
    .map(k => k + ' ' + formatDelta(k, b.values[k] - a.values[k])) : [];
  return {
    kind:'version', node, title:(left.title + ' / ' + right.title).slice(0,300),
    summary:deltas.length ? '右 − 左 · ' + deltas.join(' · ') : '缺少同条件、通过门槛的配对分数，分别列出两侧记录。',
    facts, refs:[...refs], observedAt:new Date().toISOString(),
  };
}
