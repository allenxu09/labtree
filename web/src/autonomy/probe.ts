import type { IdeaBody, JournalEvent, MissionSnapshot } from './types';

export interface ProbeSelection { ideas: string[]; target?: string }

export function linkedIdeas(snapshot: MissionSnapshot, entry: JournalEvent): string[] {
  const { root, target, evidence = [], predictions = {} } = entry.body;
  const refs = new Set([root, target, ...evidence, ...Object.keys(predictions)]);
  return snapshot.ideas.filter(idea=>refs.has(idea.id)).map(idea=>idea.id);
}

export function probePlan(ideas: JournalEvent<IdeaBody>[], predictions: Record<string,string>, dispute?: JournalEvent) {
  const tests = [...new Set([dispute?.body.probe,...ideas.map(i=>i.body.probe)].filter(Boolean))];
  return [
    dispute && '待检验的分歧 · ' + dispute.body.text,
    '固定版本、评测条件和样本，优先用 CPU 和最小样本做一次共同观察。',
    ...ideas.map((idea,i)=>[
      (i+1) + '. ' + idea.body.text,
      idea.body.assumptions && '前提 · ' + idea.body.assumptions,
      '预测 · ' + (predictions[idea.id]?.trim() || '待补充可区分的结果'),
      idea.body.falsifier && '反证条件 · ' + idea.body.falsifier,
    ].filter(Boolean).join('\n')),
    tests.length ? '候选检验 · ' + tests.join(' / ') : '选择能区分上述预测的最小对照，记录原始结果和适用条件。',
    '选定同一观测口径后逐条判断。结果不能区分时保留分歧，执行失败单独记录。',
  ].filter(Boolean).join('\n');
}
