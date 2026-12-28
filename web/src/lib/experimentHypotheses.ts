import type { AutonomyNode, JournalEvent, MissionSnapshot } from '../autonomy/types';
import type { PaperClaim } from '../types';
import type { ExperimentNotice } from './experimentChanges';

export type HypothesisSources = {
  snapshot?: MissionSnapshot | null;
  claims?: PaperClaim[];
  ideas?: JournalEvent[];
};

type Link = { label: string; text: string; refs: string[] };

// Only follow explicit version links. A similar title or a shared parent isn't evidence.
export function experimentHypotheses(
  node: Pick<AutonomyNode, 'id' | 'bet' | 'pass_criteria'>, {snapshot, claims, ideas}: HypothesisSources,
) {
  const linked: Link[] = [];
  if (node.bet?.trim()) linked.push({ label: '版本假设', text: node.bet, refs: [node.id] });
  if (node.pass_criteria?.trim()) linked.push({ label: '通过条件', text: node.pass_criteria, refs: [node.id] });

  const sources = new Map<string, string[]>();
  function idea(id: unknown, ...refs: string[]) {
    if (typeof id === 'string' && id) sources.set(id, [...(sources.get(id) ?? []), ...refs]);
  }
  for (const task of snapshot?.tasks ?? []) {
    if (task.node === node.id) idea(task.request.idea, task.id);
  }
  for (const { id, kind, body } of snapshot?.events ?? []) {
    if (body.node !== node.id) continue;
    if (kind === 'fork') idea(body.idea, id);
    if (kind === 'verification') {
      for (const key of Object.keys(body.predictions ?? {})) idea(key, id, ...(body.evidence ?? []));
    }
    if (kind === 'argument' && body.kind === 'claim') {
      linked.push({label: '记录的论点', text: body.text, refs: [id, ...(body.evidence ?? [])]});
    }
  }
  const pool = new Map([...(ideas ?? []), ...(snapshot?.ideas ?? [])].map(e => [e.id, e.body]));
  for (const [id, refs] of sources) {
    const body = pool.get(id);
    linked.push({
      label: body?.prediction ? '想法预测' : '关联想法',
      text: body?.prediction || body?.text || '当前记录没有这条想法的原文。',
      refs: [...new Set([id, ...refs])],
    });
  }
  for (const claim of claims ?? []) {
    if (claim.node_ids.includes(node.id)) {
      linked.push({label: '论文主张', text: claim.title, refs: [claim.id, ...(claim.wave_refs ?? [])]});
    }
  }
  return linked;
}

export function attachHypotheses(notice: ExperimentNotice, links: Link[]): ExperimentNotice {
  const context = links.slice(0, 4);
  const facts = context.map(link => link.label + ' · ' + link.text.slice(0, 300));
  return {
    ...notice,
    facts: [...notice.facts, ...facts, links.length
      ? '以上记录按版本关联，需核对实验条件后再判断是否支持假设。'
      : '该版本暂无明确关联的假设。'],
    refs: [...new Set([...(notice.refs ?? []), ...context.flatMap(link => link.refs)])],
  };
}
