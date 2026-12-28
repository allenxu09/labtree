import { describeParams, type GroupEvent, type ResultFile } from './evaluation.ts';
import { TASK_STATE_META } from './lineage.ts';
import type { AutonomyNode, BatchCell, JournalEvent, MissionSnapshot, RunParams, ScoreBody, TaskRow, TaskState } from './types';

export interface RunRecord {
  task: TaskRow;
  version?: AutonomyNode;
  round?: number;
  group?: GroupEvent;
  attempts: TaskRow[];
  params: RunParams;
  scores: JournalEvent<ScoreBody>[];
  files: ResultFile[];
  events: JournalEvent[];
}

export function runIndex(snapshot: MissionSnapshot, nodes: AutonomyNode[]) {
  const mid = snapshot.mission.id;
  const versions = new Map(nodes.map(n => [n.id, n]));
  const tasks = new Map(snapshot.tasks.filter(t => t.mission === mid).map(t => [t.id, t]));
  const runs = new Map<string, RunRecord>();
  for (const task of tasks.values()) {
    if (task.kind !== 'run') continue;
    runs.set(task.id, {
      task, version: task.node ? versions.get(task.node) : undefined,
      params: (task.request.params ?? {}) as RunParams,
      attempts: [task], scores: [], files: [], events: [],
    });
  }

  const references = new Map<string, JournalEvent>();
  const rounds: number[] = [];
  const next = new Map<string, string>();
  const resumed = new Set<string>();
  for (const event of snapshot.events) {
    if (event.mission !== mid) continue;
    references.set(event.id, event);
    const b = event.body;
    if (event.kind === 'round' || event.kind === 'start') rounds.push(event.created);
    if (event.kind === 'batch') {
      for (const member of (event as GroupEvent).body.members) {
        const run = runs.get(member.task);
        if (run) run.group = event;
      }
    }
    if (event.kind === 'artifact') runs.get(b.run)?.files.push(event);
    if (event.kind === 'score') runs.get(b.run)?.scores.push(event);
    if (b.task) runs.get(b.task)?.events.push(event);
    if (event.kind === 'recovery' && runs.has(b.previous) && runs.has(b.task)) {
      next.set(b.previous, b.task);
      resumed.add(b.task);
    }
  }
  // A recovery inherits the experiment group, never the previous attempt's scores or artifacts.
  for (const run of runs.values()) {
    run.round = rounds.filter(start => start <= run.task.created).length || undefined;
    run.scores.sort((a, b) => b.seq - a.seq);
    if (resumed.has(run.task.id)) continue;
    let id = next.get(run.task.id);
    while (id) {
      const child = runs.get(id)!;
      child.group = run.group;
      run.attempts.push(child.task);
      child.attempts = run.attempts;
      id = next.get(id);
    }
  }
  const ordered = Array.from(runs.values()).sort((a, b) => b.task.created - a.task.created);
  return { runs, ordered, references, tasks };
}

export function matchingRuns(rows: RunRecord[], version: string, state: string, query: string) {
  const terms = query.toLowerCase().replace(/\bseed(?:\s+|\s*[:=：]\s*)(\d+)\b/g, 'seed=$1')
    .trim().split(/\s+/).filter(Boolean);
  return rows.filter(run => {
    const { task, params, group } = run;
    if (version !== '*' && (task.node ?? '') !== version) return false;
    if (state !== '*' && task.state !== state) return false;
    if (!terms.length) return true;
    const text = [
      task.id, task.node, run.version?.title, task.request.command, task.request.target,
      task.request.instruction, task.revision, group?.id, group?.body.name, describeParams(params),
      ...run.files.map(f => f.body.name), ...run.scores.map(s => s.body.protocol),
    ].join(' ').toLowerCase();
    return terms.every(term => /^seed=\d+$/.test(term) ? String(params.seed) === term.slice(5) : text.includes(term));
  });
}

export const runStatus = (state: TaskState) => state === 'unknown' ? '状态未知' : TASK_STATE_META[state].label;

export function runElapsed(started: number, now: number) {
  const seconds = Math.max(0, Math.floor(now - started));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return (hours ? hours + ' 小时 ' : '') + (seconds >= 60 ? minutes + ' 分 ' : '') + seconds % 60 + ' 秒';
}

export function runSteps({ task, events }: RunRecord) {
  const steps: { at: number; label: string }[] = [];
  const has = (kind: string) => events.some(e => e.kind === kind);
  if (!has('queued')) steps.push({ at: task.created, label: '登记运行' });
  if (task.started != null && !has('claimed')) steps.push({ at: task.started, label: '领取任务' });
  if (task.ended != null && !has('reconciled') && !has('cancelled') &&
    !events.some(e => e.kind === 'result' && e.body.state === task.state)) {
    steps.push({ at: task.ended, label: runStatus(task.state) });
  }
  for (const { kind, body, created } of events) {
    let label;
    switch (kind) {
      case 'queued': label = '加入队列'; break;
      case 'claimed': label = '调度器领取'; break;
      case 'started': label = body.reconnect ? '恢复跟踪原作业' : '开始执行'; break;
      case 'lost': label = '连接中断，状态待核实'; break;
      case 'reconnected': label = '重新连接原作业'; break;
      case 'reconciled': label = '已核实作业退出'; break;
      case 'cancelled': label = '已取消'; break;
      case 'cancel_request': label = body.state === 'killing' ? '请求强制终止' : '请求停止'; break;
      case 'result': label = runStatus(body.state); break;
      case 'recovery': label = '登记断点续跑'; break;
      case 'control':
        if (body.action === 'pause') label = '暂缓派发';
        if (body.action === 'resume') label = '恢复排队';
        break;
    }
    if (label) steps.push({ at: created, label });
  }
  return steps.sort((a, b) => a.at - b.at);
}

// A historical group is the set that actually ran, independent of today's allowlist and code.
export function groupCells(snapshot: MissionSnapshot, group: GroupEvent): BatchCell[] {
  if (group.mission !== snapshot.mission.id) return [];
  const { runs } = runIndex(snapshot, []);
  return group.body.members.flatMap(member=>{
    const run = runs.get(member.task);
    if (!run) return [];
    const attempts = run.attempts.map(t=>t.id);
    const latest = runs.get(attempts.at(-1)!)!;
    const score = latest.scores.find(e=>e.body.protocol===member.protocol && e.body.origin==='program');
    return [{
      ...member, task:latest.task.id, attempts, command:String(latest.task.request.command??''),
      params:latest.params, state:latest.task.state, eligible:false, score:score?.id??null,
    }];
  });
}
