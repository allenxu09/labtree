import type { JournalEvent, MissionSnapshot, ScoreBody, TaskRow } from './types';

export const metricName = (key: string) => ({
  roc_auc: 'ROC-AUC', specificity:'特异度', fnr:'漏报率', fpr:'误报率', mae:'MAE', mse:'MSE', rmse:'RMSE',
  bricks: '积木', contour: '轮廓', variance: '方差', acc: '准确率', accuracy: '准确率', recall: '召回率', precision: '精确率', f1: 'F1', similarity: '相似度',
} as Record<string, string>)[key] || key;

export const ratio = (key: string, value: number) => ['acc','accuracy','recall','precision','f1','specificity','fpr','fnr'].includes(key) && value >= 0 && value <= 1;
export function metricValue(key: string, value: number) {
  return ratio(key,value) ? (100 * value).toFixed(2) + '%' : String(value);
}

export function firstMetric(score?: ScoreBody) {
  if (!score) return '';
  const [key] = Object.keys(score.values || {});
  return key ? metricName(key) + ' ' + metricValue(key, score.values[key]) : '';
}

export function scoreCoverage(scores: JournalEvent<ScoreBody>[]) {
  if (scores.length<=1) return firstMetric(scores[0]?.body);
  const runs=new Set(scores.map(s=>s.body.run)).size;
  if (runs<scores.length) return runs+' 次运行 · '+scores.length+' 次评分';
  const count = new Set(scores.map(s=>s.body.protocol)).size;
  return (count>1?count+' 个基准 · ':'')+scores.length+' 次评分';
}

export function runLabel(task?: TaskRow) {
  const params=task?.request?.params as Record<string,unknown>|undefined;
  return [params?.benchmark,params?.seed!=null && 'seed '+params.seed].filter(Boolean).join(' · ');
}

// The runner also stores a short machine-readable summary on historical tasks.
export function taskResult(task:TaskRow, text=task.summary) {
  if (task.kind!=='run' || !text) return text;
  const parts = /^(?:Measured (\{.*\})|Completed), (\d+) outputs$/.exec(text);
  if (!parts) return text;
  try {
    const numbers=Object.entries<number>(JSON.parse(parts[1]||'{}'));
    if (!numbers.every(([,value])=>Number.isFinite(value))) return text;
    const scores=numbers.map(([metric,value])=>metricName(metric)+' '+metricValue(metric,value));
    return [runLabel(task),...scores,parts[2]+' 份成果'].filter(Boolean).join(' · ');
  } catch { return text; }
}

// A parent is an experimental control only when evaluation and provenance match.
export function parentValue(score: ScoreBody, key:string, parent: JournalEvent<ScoreBody>[], tasks?:Map<string,TaskRow>) {
  if (!score.protocol || !key) return;
  const seed=(run:string)=>(tasks?.get(run)?.request?.params as Record<string,unknown>|undefined)?.seed;
  return parent.slice().reverse().find(e => e.body.protocol === score.protocol && e.body.origin === score.origin &&
    seed(e.body.run)===seed(score.run) && Number.isFinite(e.body.values?.[key]))?.body.values[key];
}

export function comparison(score: ScoreBody, parent: JournalEvent<ScoreBody>[], protocol?: JournalEvent, tasks?:Map<string,TaskRow>) {
  const [key] = Object.keys(score.values || {});
  const previous = parentValue(score,key,parent,tasks);
  if (previous == null) return;
  const value = score.values[key];
  const percent = ratio(key, value) && ratio(key, previous);
  const diff = (value - previous) * (percent ? 100 : 1);
  const direction = protocol?.body.directions?.[key];
  return {
    text: (diff > 0 ? '+' : '') + (percent ? diff.toFixed(2) + ' 个百分点' : Number(diff.toPrecision(4)).toString()),
    change: direction === 'max' ? diff : direction === 'min' ? -diff : 0,
  };
}

export function rejectionReason(body: JournalEvent['body']) {
  const raw = String(body.reason || '');
  const where = body.node ? '（' + body.node + '）' : '';
  if (raw.startsWith('Target fork failed')) return '分叉未创建' + where + '，已跳过依赖它的实验。';
  if (raw.startsWith('Fork ID already exists')) return '节点 ID 已存在' + where + '，请使用新的 ID。';
  if (raw.startsWith('Unknown parent node')) return '父节点不存在，无法创建分叉' + where + '。';
  if (raw.startsWith('Unknown contribution node')) return '贡献来源必须是已有节点。提案 ID 应填在 idea。';
  const field = body.field || raw.split('\n')[1] || '';
  if (field.startsWith('idea.sources')) return '想法未登记。来源只能填记录 ID，不能填说明文字。';
  if (field.startsWith('fork.contributions')) return '分叉未创建' + where + '。贡献要用已有节点 ID 和文字说明，提案 ID 应填在 idea。';
  if (field.startsWith('verdict.status')) return '结论未保存' + where + '。状态只能选探索中、保留、证伪或搁置。';
  if (raw.startsWith('Use a new node and existing parents')) return '分叉未创建。新节点 ID 必须唯一，父节点和贡献来源必须是已有节点，不能用提案 ID。';
  if (raw.startsWith('Unknown node')) return '目标节点不存在' + where + '，本条操作未执行。';
  if (raw.startsWith('Choose an authorized provider')) return '所选模型工具未获本次探索授权。';
  if (raw.startsWith('Run or turn budget exhausted')) return '实验或 Agent 任务额度已用完。';
  if (field && raw.includes('validation error')) return '字段格式有误 · ' + field;
  return raw || '操作未执行，请查看原始记录。';
}

export function readable(text: string) {
  return text.replace(/(?:artifacts\/file-[\w-]+\/)/g,'')
    .replace(/agent-[0-9a-f]{12,}/g,'子 Agent')
    .replace(/lead-[0-9a-f]{12,}/g,'Lead')
    .replace(/(?:protocol|score|idea|rejected|memory|run|artifact)-[0-9a-f]{12,}/g,'')
    .replace(/(accuracy\s*(?:为|从|=)?\s*)(0\.\d{4,})/gi,(_,prefix,v) => prefix + (Number(v)*100).toFixed(2)+'%')
    .replace(/[（(]\s*[)）]/g,'').replace(/\s+([，。])/g,'$1').replace(/[ \t]+/g,' ').trim();
}

const automatic = 'Assess progress and decide the next step.';
// A later chat binding changes the route for discussion, not the outcome of past jobs.
export function changedChatLogin(snapshot: MissionSnapshot, task: TaskRow) {
  const chat = snapshot.agent_chat;
  if (!chat?.enabled || chat.provider!==task.provider || task.state!=='failed' || task.kind!=='lead') return false;
  const blocked = snapshot.events.find(e=>e.kind==='provider_blocked' && e.body.task===task.id &&
    e.body.provider===chat.provider && e.body.reason==='authentication');
  if (!blocked || !snapshot.events.some(e=>e.kind==='lead' && e.id===task.origin &&
    (e.body.intent==='discuss' || e.body.intent==='suggest'))) return false;
  return snapshot.events.some(e=>e.seq>blocked.seq && e.kind==='chat_link' && e.body.enabled && e.body.provider===chat.provider);
}

export function taskInstruction(task: TaskRow) {
  const text = String(task.request.instruction || '');
  if (task.kind === 'lead' && text === automatic) return '根据当前结果决定下一步';
  if (task.kind === 'lead' && text.startsWith("Respond directly to the user's latest message")) return '回复用户消息';
  return text;
}

export function workerRoleLabel(role: unknown) {
  return ({explore:'调研',review:'审查',rebut:'反驳',verify:'验证',implement:'实现',recover:'接手'} as Record<string,string>)[String(role)] || '协作';
}

export function goalStream({tasks, events}: MissionSnapshot) {
  const messages = events.filter(e => ['lead', 'message', 'feedback'].includes(e.kind))
    .map(event => ({ event, created: event.created }));
  let round = 0;
  const turns = tasks.filter(t => t.kind !== 'run').map(task => ({
    task, round: task.kind === 'lead' ? ++round : 0,
    created: task.kind === 'lead' && task.state === 'running' ? Infinity : task.created,
  }));
  return [...messages, ...turns].sort((a, b) => a.created - b.created);
}

export function taskActivity(snapshot: MissionSnapshot) {
  const bySource = new Map<string, JournalEvent[]>();
  const perspectives = new Map<string, string>();
  const replies = new Map<string, string>();
  const nodes = new Map<string, string>();
  const roles = {lead:0,agent:0,run:0};
  for (const e of snapshot.events) {
    if (!bySource.has(e.source)) bySource.set(e.source, []);
    bySource.get(e.source)!.push(e);
    if (e.kind === 'sample') for (const m of e.body.members ?? []) perspectives.set(m.task,m.perspective);
    if (e.kind === 'lead_reply') replies.set(e.body.task,e.body.text);
    if (e.kind === 'fork') nodes.set(e.body.node,e.body.title);
  }
  return new Map(snapshot.tasks.map(t => {
    const events = bySource.get(t.id) || [];
    const rejected = events.filter(e => e.kind === 'rejected');
    const forks = events.filter(e => e.kind === 'fork');
    const runs = events.filter(e => e.kind === 'queued' && e.body.kind === 'run');
    const sample = events.find(e => e.kind === 'sample');
    const verdicts = events.filter(e => e.kind === 'verdict');
    const idea = events.find(e => e.kind === 'idea');
    const answer = replies.get(t.id) || taskResult(t) || '';
    const instruction = taskInstruction(t);
    const order = ++roles[t.kind];
    const role = ({lead:'Lead',agent:'Agent',run:'实验'})[t.kind] + ' ' + order;
    const sentence = readable(answer).split(/[。\n]/)[0];
    let title = instruction || sentence;
    if (t.kind === 'run') {
      const score = events.slice().reverse().find(e => e.kind === 'score' && e.body.run === t.id);
      title = [nodes.get(t.node || '') || t.request.command || instruction, runLabel(t), firstMetric(score?.body)].filter(Boolean).join(' · ');
    } else if (t.kind === 'agent') {
      title = sentence || perspectives.get(t.id) || instruction;
    } else if (t.origin === 'scheduler' || t.request.instruction === automatic) {
      if (sample) title = '派出 ' + (sample.body.members?.length || sample.body.count) + ' 个 Agent ' + (sample.body.context === 'fresh' ? '独立提案' : '批量提案');
      else if (runs.length) title = '派发' + (runs.length > 1 ? ' ' + runs.length + ' 次实验' : '实验') + ' · ' +
        runs.map(e => nodes.get(e.body.node) || e.body.node || '项目级').join('、');
      else if (forks.length) title = '建立路线 · ' + forks.map(e => e.body.title).join('、');
      else if (verdicts.length) title = verdicts.map(e => ({kept:'保留',parked:'搁置',dead:'证伪',bet:'继续探索'} as Record<string,string>)[e.body.status] + ' ' + e.body.node).join('、');
      else if (rejected.length) {
        const reasons = rejected.map(e => rejectionReason(e.body));
        title = reasons.some(reason => reason.includes('分叉')) ? '分叉未创建，检查节点与提案引用' : reasons[0];
      }
      else if (idea) title = '记录提案 · ' + readable(idea.body.text);
      else if (events.some(e => e.kind === 'memory')) title = '记录经验 · ' + readable(events.find(e => e.kind === 'memory')!.body.text).split('。')[0];
      else title = sentence || (order === 1 ? '规划首次探索' : '检查已有证据，决定下一步');
    }
    return [t.id, {title, role, answer, instruction, rejected, events, perspective:perspectives.get(t.id)}] as const;
  }));
}

// Older journal rows don't identify a failed target. Show subsequent facts, not a guessed resolution.
export function followUp(events: JournalEvent[], rejected: JournalEvent[]) {
  const last = rejected.at(-1);
  if (!last) return;
  const kind = rejected.map(e => e.body.op || String(e.body.reason).split('\n')[1]?.split('.')[0])
    .find(k => ['idea','fork','verdict'].includes(k))
    ?? (rejected.some(e => String(e.body.reason).startsWith('Use a new node')) ? 'fork' : null);
  return events.find(e => e.seq > last.seq && e.source !== last.source && (
    kind === 'idea' ? e.kind === 'idea' && rejected.some(r => e.body.sources?.includes(r.id)) :
    (kind === 'fork' || kind === 'verdict') && e.kind === kind
  ));
}

export function runBatches(tasks: TaskRow[], groups?:Map<string,JournalEvent>) {
  const batches = new Map<string,TaskRow[]>();
  for (const t of tasks) {
    if (t.kind !== 'run' || !t.node) continue;
    const key = groups?.get(t.id)?.id ?? (t.origin?.startsWith('lead-') ? t.origin : t.id);
    if (!batches.has(key)) batches.set(key, []);
    batches.get(key)!.push(t);
  }
  return Array.from(batches.values());
}

export function parallel(batch: TaskRow[]) {
  return batch.length > 1 && batch.every(t => t.started != null && (t.ended != null || t.state === 'running')) &&
    Math.max(...batch.map(t => t.started!)) < Math.min(...batch.map(t => t.ended ?? Infinity));
}
