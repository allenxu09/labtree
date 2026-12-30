import { metricName, parentValue, ratio } from './activity.ts';
import { buildNodeSummaries, downstreamReferencedIds, isSubShardNode, NODE_STATUS_CN, type NodeSummary } from './lineage.ts';
import { linkedIdeas } from './probe.ts';
import type { AutonomyNode, MissionSnapshot, ReviewKind, TaskRow } from './types';

const argumentLabels = {claim:'观点', challenge:'质疑', response:'回应', recheck:'复核', dissent:'异议', conclusion:'结论'};
type Note = { id:string; label:string; text:string; rebuttal:boolean };

function reading(key:string, value:number, parent:number | null | undefined, source:string,
                 higherIsBetter:boolean, unit?:string, label=metricName(key)) {
  // Score ratios are raw. Recorded table rows already use their configured display units.
  const percent = unit == null && ratio(key,value);
  const scale = percent ? 100 : 1;
  const suffix = unit ?? (percent ? '%' : '');
  const format = (n:number) => (n * scale).toLocaleString('en-US',{maximumSignificantDigits:6}) + suffix;
  const comparable = parent != null && Number.isFinite(parent) && (unit != null || ratio(key,parent) === percent);
  const delta = comparable ? value - parent : null;
  return {
    key, label, value:format(value), source,
    parent:comparable ? format(parent) : null,
    delta:delta == null ? null : (delta * scale).toLocaleString('en-US',{
      maximumSignificantDigits:4, signDisplay:'exceptZero',
    }) + suffix,
    improved:delta ? (delta > 0) === higherIsBetter : null,
  };
}

function primary(node:AutonomyNode) {
  const columns = (node.effective_metrics ?? node.metric_specs ?? []).filter(m=>m.in_table);
  return columns.find(m=>m.primary) ?? columns[0];
}

function comparison(summary:NodeSummary, parent:NodeSummary | undefined, snapshot:MissionSnapshot | null,
                    tasks:Map<string,TaskRow>) {
  const score = summary.scores.slice().reverse().find(s=>Object.values(s.body.values ?? {}).some(Number.isFinite))?.body;
  if (score) {
    const directions = snapshot?.comparisons?.[score.protocol]?.directions ?? {};
    const key = [...Object.keys(directions), ...Object.keys(score.values)].find(k=>Number.isFinite(score.values[k]))!;
    const previous = parentValue(score,key,parent?.scores ?? [],tasks);
    return reading(key,score.values[key],previous,
      score.protocol,directions[key] !== 'min');
  }
  const {node} = summary;
  const spec = primary(node);
  const rows = (node.metrics ?? []).filter(r=>spec ? Number.isFinite(r.values[spec.key])
    : Object.values(r.values).some(Number.isFinite));
  const row = rows.find(r=>r.is_ours) ?? rows[0];
  if (!row) return;
  const key = spec?.key ?? Object.keys(row.values).find(k=>Number.isFinite(row.values[k]))!;
  const base = parent?.node;
  const other = base && primary(base);
  let previous;
  if (base && node.benchmark === base.benchmark && node.model === base.model &&
      spec?.key === other?.key && spec?.unit === other?.unit && spec?.scale === other?.scale &&
      spec?.summary_key === other?.summary_key && spec?.higher_is_better === other?.higher_is_better) {
    const matches = base.metrics?.filter(r=>r.arm === row.arm && r.regime === row.regime);
    if (matches?.length === 1) previous = matches[0].values[key];
  }
  return reading(key,row.values[key]!,previous,[row.arm,row.regime].filter(Boolean).join(' · '),
    spec?.higher_is_better ?? true,spec?.unit,spec?.label);
}

export interface Iteration extends NodeSummary {
  metric: ReturnType<typeof comparison>;
  ideas: Set<string>;
  notes: Note[];
}

export function buildIterations(nodes:AutonomyNode[], snapshot:MissionSnapshot|null, visited:number) {
  const summaries = buildNodeSummaries(nodes,snapshot,visited);
  const referenced = downstreamReferencedIds(nodes);
  const tasks = new Map(snapshot?.tasks.map(t=>[t.id,t]));
  const iterations = new Map<string,Iteration>();
  for (const [id,summary] of summaries) {
    const {node, forkEvent} = summary;
    const parent = node.parent ? summaries.get(node.parent) : undefined;
    const metric = comparison(summary,parent,snapshot,tasks);
    const ideas = new Set<string>();
    if (forkEvent?.body.idea) ideas.add(forkEvent.body.idea);
    for (const task of summary.tasks) {
      if (typeof task.request?.idea === 'string') ideas.add(task.request.idea);
    }
    const notes = (node.debates ?? []).map(d=>({
      id:d.id, label:d.topic || d.by, text:[d.takeaway,d.dissent].filter(Boolean).join(' · '), rebuttal:!!d.dissent,
    }));
    const runningCount = Math.max(summary.runningCount,node.queue?.running ?? 0);
    const hasDoneTask = summary.tasks.some(t => t.state === 'done');
    const isMergedHelper = referenced.has(id) && (isSubShardNode(node) || hasDoneTask);
    const status = node.status === 'bet'
      ? runningCount || metric
        ? { label:'进行中',tone:'accent' as const }
        : isMergedHelper
          ? { label:'已合入',tone:'neutral' as const }
          : isSubShardNode(node) && hasDoneTask
            ? { label:'工程完成',tone:'neutral' as const }
            : { label:'待评测',tone:'neutral' as const }
      : { tone:NODE_STATUS_CN[node.status].tone, label:({kept:'保留',dead:'证伪',parked:'搁置'})[node.status] };
    iterations.set(id,{...summary,metric,ideas,notes,status,runningCount});
  }
  if (!snapshot) return iterations;
  for (const event of snapshot.events) {
    const id = event.body.node || tasks.get(event.source)?.node;
    const entry = id && iterations.get(id);
    if (!entry) continue;
    if (event.kind === 'idea') entry.ideas.add(event.id);
    if (event.kind === 'verification' || event.kind === 'argument') {
      for (const idea of linkedIdeas(snapshot,event)) entry.ideas.add(idea);
    }
  }
  for (const event of snapshot.events) {
    if (event.kind !== 'argument') continue;
    const {node, target, root, text, kind} = event.body;
    const id = node || tasks.get(event.source)?.node;
    for (const entry of iterations.values()) {
      if (id ? id !== entry.node.id : !entry.ideas.has(root) && !entry.ideas.has(target)) continue;
      entry.notes.push({id:event.id, text, label:argumentLabels[kind as ReviewKind] || '反驳',
        rebuttal:['challenge','dissent','rebut'].includes(kind)});
    }
  }
  return iterations;
}
