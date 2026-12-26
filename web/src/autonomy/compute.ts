import { LIVE_TASK_STATES, PENDING_REPLY_TERMINAL } from './lineage.ts';
import type { AutonomyIndexResponse, MissionSnapshot, TaskRow } from './types';

const occupying = (task: TaskRow) => LIVE_TASK_STATES.has(task.state) || task.state === 'unknown';
const waiting = (task: TaskRow) => task.state === 'queued' || task.state === 'held';

function machinesFor(index: AutonomyIndexResponse, tasks: Map<string, TaskRow>) {
  const leases = Array.isArray(index.leases) ? index.leases : null;
  const project = index.project?.path;
  return Object.entries(index.targets ?? {}).map(([name, target]) => {
    const host = target.host ?? (target.remote ? null : 'local');
    const devices = [...new Set(target.devices)].map(id => {
      const reserved = target.reserved?.includes(id) ?? false;
      const lease = leases?.find(l => l.host === host && l.device === id);
      const otherProject = !!project && !!lease?.project && lease.project !== project;
      const task = lease && !otherProject ? tasks.get(lease.task) : undefined;
      let status = leases && host ? '未见租约' : '租约未知';
      if (lease) {
        if (task) status = task.state === 'unknown' ? '本目标 · 待核实' : occupying(task) ? '本目标' : '本目标 · 租约未释放';
        else status = otherProject ? '其他项目' : '其他任务';
      }
      return { id, reserved, status, leased: !!lease, since: lease?.started, task };
    });
    return { name, host, devices, target };
  });
}

export function gpuUsage(task: TaskRow, now: number) {
  const rate = task.usage?.gpu_hourly_usd;
  const count = task.devices.length;
  if (!count && !(task.started != null && Number(task.request.gpus) > 0)) {
    return { hours: 0, cost: 0, committed: 0 };
  }
  const end = task.ended ?? (occupying(task) ? now : null);
  if (!count || task.started == null || end == null || end < task.started) {
    return { hours: null, cost: null, committed: null };
  }
  const hours = (end - task.started) * count / 3600;
  // The scheduler reserves the rest of a running job's deadline against this round's cap.
  const committed = task.ended != null ? hours : task.deadline == null ? null
    : hours + Math.max(0, task.deadline - now) * count / 3600;
  return { hours, cost: rate != null && rate >= 0 ? hours * rate : null, committed };
}

function sum(a: number | null, b: number | null) {
  return a == null || b == null ? null : a + b;
}

export function computeOverview(snapshot: MissionSnapshot, index: AutonomyIndexResponse, now: number) {
  const { mission } = snapshot;
  const { limits } = mission.spec;
  const tasks = snapshot.tasks.filter(t => t.mission === mission.id);
  const byId = new Map(tasks.map(t => [t.id, t]));
  const machines = machinesFor(index, byId);
  const targets = new Map(machines.map(machine => [machine.name, machine]));
  const live = tasks.filter(occupying);
  const unknown = live.filter(t => t.state === 'unknown');
  const gpuCount = live.reduce((n, t) => n + t.devices.length, 0);
  const parallel = limits.parallel ?? 64; // scheduler.MAX_PARALLEL
  const roundStart = mission.round_started ?? mission.created;
  const deadline = limits.seconds == null || ['draft', 'discussion'].includes(mission.state)
    ? null : roundStart + limits.seconds;

  const next = new Map<string, string>();
  const resolved = new Set<string>();
  const decisions = new Map<string | null, string>();
  const discussions = new Set<string>();
  for (const e of snapshot.events) {
    if (e.mission !== mission.id) continue;
    if (e.kind === 'recovery' || (e.kind === 'handoff' && e.body.automatic)) next.set(e.body.previous, e.body.task);
    if (e.kind === 'reply' && PENDING_REPLY_TERMINAL.has(e.body.state)) resolved.add(e.body.target);
    if (e.kind === 'lead' && e.body.intent !== 'execute') discussions.add(e.id);
  }
  for (const e of snapshot.events) {
    if (e.mission === mission.id && e.kind === 'decision' && e.body.blocking && !resolved.has(e.id)) {
      decisions.set(e.body.node ?? null, e.body.text);
    }
  }

  function dependency(original: string) {
    let id = original;
    while (next.has(id)) id = next.get(id)!;
    return { id, state: byId.get(id)?.state };
  }

  let hours: number | null = 0;
  let cost: number | null = 0;
  let roundCost: number | null = 0;
  let committedCost: number | null = 0;
  let roundHours: number | null = 0;
  let committed: number | null = 0;
  const rows = tasks.map(task => {
    const target = typeof task.request.target === 'string' ? task.request.target : null;
    const usage = gpuUsage(task, now);
    hours = sum(hours, usage.hours);
    cost = sum(cost, usage.cost);
    if (task.created >= roundStart) {
      roundHours = sum(roundHours, usage.hours);
      roundCost = sum(roundCost, usage.cost);
      const rate = task.usage?.gpu_hourly_usd;
      const amount = usage.committed===0 ? 0 : usage.committed==null || rate==null ? null : usage.committed*rate;
      committedCost = sum(committedCost,amount);
      committed = sum(committed, usage.committed);
    }
    const deps = Array.isArray(task.request.after) ? task.request.after.map(dependency) : [];
    return { task, target, usage, deps, requested: Number(task.request.gpus ?? 0), reason: '' };
  });

  function waitReason({ task, target, requested, deps }: typeof rows[number]) {
    if (!waiting(task)) return '';
    const decision = decisions.get(null) ?? decisions.get(task.node);
    if (decision && !discussions.has(task.origin ?? '')) return '待决策 · ' + decision;
    if (task.state === 'held') return '已暂缓派发';
    if (mission.state === 'paused') return '目标已暂停派发';
    if (mission.state === 'draining') return '等待在途任务退出';
    if (mission.state === 'stopping') return '目标正在停止';
    if (mission.spec.mode === 'manual') return '手动模式只记录任务';
    if (index.worker?.running === false) return '项目调度器未启动';
    if (deadline != null && now >= deadline) return '本轮已到截止时间';
    if (unknown.some(t => t.kind === 'lead')) return 'Lead 状态待核实';
    if (deps.some(d => d.state === 'failed' || d.state === 'cancelled' || d.state === 'interrupted')) return '依赖未成功，等待调度器处理';
    if (deps.some(d => d.state !== 'done')) return '等待依赖任务';
    if (live.length >= parallel) return '已达并发上限';
    if (task.kind === 'lead' && live.some(t => t.kind === 'lead')) return '等待上一轮 Lead 结束';
    if (task.node && live.some(t => t.node === task.node && (t.request.edit || task.request.edit))) return '同一方案有任务占用编辑窗口';
    if (requested > limits.gpus) return '所需 GPU 超过本轮上限';
    if (requested + gpuCount > limits.gpus) return '等待本目标释放 GPU';
    if (requested && limits.gpu_hours != null && committed != null && (limits.gpu_hours - committed) * 3600 < requested) {
      return '本轮 GPU 小时预算已用完或已预留';
    }
    const machine = target ? targets.get(target) : undefined;
    if (target && index.targets && !machine) return '机器已不在授权列表';
    if (machine) {
      if (!machine.target.commands.includes(String(task.request.command))) return '命令已不在授权列表';
      if (requested && limits.cost_usd!=null) {
        const rate=machine.target.hourly_rate;
        if (rate==null || committedCost==null) return 'GPU 单价或本轮历史费用未知';
        if (rate>0 && (limits.cost_usd-committedCost)*3600 < rate*requested) return '本轮费用已用完或已预留';
      }
      const pool = machine.devices.filter(d => !d.reserved);
      if (pool.length < requested) return '未预留的授权设备不足';
      if (pool.filter(d => !d.leased).length < requested) return '等待机器释放设备租约';
    }
    return '等待调度器领取';
  }

  const queue = rows.filter(r => occupying(r.task) || waiting(r.task))
    .sort((a, b) => Number(b.task.state === 'unknown') - Number(a.task.state === 'unknown') || a.task.created - b.task.created)
    .map(row => ({ ...row, reason: waitReason(row) }));
  const history = rows.filter(r => !occupying(r.task) && !waiting(r.task))
    .sort((a, b) => (b.task.ended ?? b.task.created) - (a.task.ended ?? a.task.created));
  return {
    machines, queue, history, hours, cost, roundCost, committedCost, roundHours, committed, deadline, parallel, gpuCount,
    occupied: live.length, unknown: unknown.length, waiting: queue.length - live.length,
  };
}
