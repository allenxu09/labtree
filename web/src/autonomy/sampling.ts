import type { Observation } from '../lib/observation';
import type { AutonomyCommand, ContextMode, DrawRoute, JournalEvent, MissionSnapshot, Provider } from './types';

export const contexts: Record<Exclude<ContextMode,'full'>, string> = {
  fresh: '独立思考', informed: '参考项目历史', focused: '聚焦当前路线', review: '只读评审',
};

export interface DrawMaterial {
  item: Observation;
  source?: string;
  sourceName: string;
  localId?: string;
}

function sameFacts(a: Observation, b: Observation) {
  const fields = (value: Observation) => JSON.stringify(value, Object.keys(value).sort());
  return fields(a) === fields(b);
}

export function observationMaterial(item: Observation, sourceId: string | undefined,
  origin: MissionSnapshot | null, target: MissionSnapshot): DrawMaterial {
  const history = [...(origin?.earlier ?? []), ...(origin?.events ?? [])].reverse();
  const original = history.find(e=>e.kind==='observation' && (sourceId ? e.id===sourceId : sameFacts(e.body,item)));
  const source = sourceId || original?.id;
  const local = target.events.find(e=>e.kind==='observation' && (
    source ? e.id===source || (e.body.refs?.includes(source) &&
      sameFacts(e.body,{...item,refs:[...new Set([...(item.refs||[]),source])]})) : sameFacts(e.body,item)
  ));
  const sourceName = !original ? '工作台 · '+item.node : original.mission===origin?.mission.id ?
    origin.thread?.title || origin.mission.spec.goal : '历史对话 · '+original.mission;
  return {item,source,sourceName,localId:local?.id};
}

export function neutralQuestion(subject: string, observable: string) {
  const measure = observable.trim() ? '以「' + observable.trim() + '」作为观察指标。' : '';
  return subject.trim() ? '研究对象或现象 · ' + subject.trim() + '\n' + measure +
    '哪些机制可以解释或改变这一现象？提出一个可检验的想法，列出成立条件、预测、可能推翻它的结果和最小验证方法。' : '';
}

export const perspectiveOptions = [
  {label: '资源约束', value: '在给定条件下，怎样减少所需的时间、材料或算力？提出最小可行的验证方案。'},
  {label: '跨领域类比', value: '从另一领域借用一种机制，说明对应关系、迁移条件和类比失效的边界。'},
  {label: '挑战问题定义', value: '检查问题的前提和成功标准，提出另一种问题定义，并给出区分两种定义的观察。'},
];

export const approaches = {
  independent: { name: '独立抽卡', context: 'fresh', instruction: '' },
  inherit: { name: '继承已有思路', context: 'informed',
    instruction: '沿用已有证据，指出仍未解决的问题，提出可检验的新想法。' },
  challenge: { name: '定向反例', context: 'review',
    instruction: '找出引用观点最可能失效的条件。给出具体反例、能区分两种解释的预测和低成本验证。用 argument 关联被质疑的原文，并用 idea 记录替代解释。' },
  mutate: { name: '变异', context: 'focused',
    instruction: '只改变原想法中的一个关键假设，说明保留和改变的部分，预测结果如何变化。' },
  fuse: { name: '融合', context: 'focused',
    instruction: '组合所选想法，说明各自贡献、冲突和失效条件，给出能区别于各个原想法的预测。' },
  group: { name: '语义归类建议', context: 'review',
    instruction: '比较所选想法背后的因果机制。区分措辞相近与机制相同，说明关键假设、反证条件和建议依据。' },
  gap: { name: '定向补采样', context: 'focused',
    instruction: '针对当前证据缺口，提出不同机制和能区分解释的最小观察，保留尚未被证据排除的可能。' },
} as const;

export type Approach = keyof typeof approaches;
export type SampleCommand = Extract<AutonomyCommand, {op:'sample'}>;

export function materialLabel(event: JournalEvent) {
  const { body, kind } = event;
  const names: Record<string, string> = {
    idea: '想法', argument: '观点', verification: '验证', artifact: '成果', score: '评分', observation: '观察',
    verdict: '结论', memory: '记忆', feedback: '反馈', message: '留言', checkpoint: '检查点', protocol: '基准',
  };
  if (!names[kind] || body.assignment || (kind === 'message' && body.targets?.length)) return '';
  const text = body.text || body.reason || body.label || body.name || body.title || body.note || JSON.stringify(body.values);
  return names[kind] + ' · ' + String(text || body.node || event.id);
}

export function sampleCommand(approach: Approach, data: {
  instruction: string; method: string; constraints: string; count: number;
  routes: DrawRoute[]; context: ContextMode; inputs: string[]; node: string;
}): SampleCommand {
  const fresh = approach === 'independent';
  const grouping = approach === 'group';
  const inputs = fresh ? [] : data.inputs;
  return {
    op: 'sample', role: grouping ? 'review' : approach === 'challenge' ? 'rebut' : 'explore',
    grouping_review: grouping || undefined,
    method: data.method.trim() || approaches[approach].name,
    instruction: data.instruction.trim(), count: data.count,
    constraints: data.constraints.split('\n').map(line => line.trim()).filter(Boolean),
    context: fresh ? 'fresh' : grouping ? 'review' : data.context, inputs,
    node: fresh || grouping ? null : data.node || null,
    routes: data.routes.map(({inputs:subset, ...route}) => {
      if (fresh || grouping || !subset) return route;
      return {...route, inputs:subset.filter(id=>inputs.includes(id))};
    }),
  };
}

export function sampleIssue(approach: Approach, count: number, providers: (Provider | '')[], selected: JournalEvent[]) {
  if (providers.some(provider => !provider)) return '请为每组视角选择模型工具。';
  if (providers.length > count) return '尝试次数少于视角组数，请增加次数或减少分组。';
  const ideas = selected.filter(e => e.kind === 'idea');
  if (approach === 'group' && (ideas.length<2 || ideas.length>128 || ideas.length!==selected.length)) {
    return '请选取 2 至 128 个想法，让评审比较机制。';
  }
  if (approach === 'mutate' && !ideas.length) return '变异需要引用一个原想法。';
  if (approach === 'fuse' && ideas.length < 2) return '融合需要引用至少两个不同的想法。';
  if (approach === 'challenge' && !selected.some(e => ['idea','argument','verification'].includes(e.kind))) {
    return '请选择要质疑的想法、观点或验证结论。';
  }
  return '';
}
