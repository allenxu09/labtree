import type { GpuProbeResponse } from '../types';
import { SIGNAL_META } from '../lib/status.ts';
import type {
  ArtifactBody,
  AutonomyNode,
  ControlAction,
  DecisionBody,
  FeedbackBody,
  ForkBody,
  JournalEvent,
  MissionSnapshot,
  ProtocolBody,
  ReplyBody,
  ReplyState,
  ScoreBody,
  TaskRow,
  TaskState,
} from './types';

export interface ReplySummary {
  eventId: string;
  target: string;
  state: ReplyState;
  text: string;
  results: string[];
  source: string;
  created: number;
}

export interface FeedbackImpact {
  feedbackId: string;
  directTargets: string[];
  replies: ReplySummary[];
  affectedNodeIds: Set<string>;
  affectedTaskIds: Set<string>;
  affectedEventIds: Set<string>;
  latestState: ReplyState | 'pending';
}

export interface NodeSummary {
  node: AutonomyNode;
  status: (typeof NODE_STATUS_CN)[string];
  forkEvent?: JournalEvent<ForkBody>;
  tasks: TaskRow[];
  artifacts: JournalEvent<ArtifactBody>[];
  scores: JournalEvent<ScoreBody>[];
  feedbacks: JournalEvent<FeedbackBody>[];
  decisions: JournalEvent<DecisionBody>[];
  hasChangesSince: boolean;
  runningCount: number;
  queuedCount: number;
  heldCount: number;
  failedCount: number;
  unknownCount: number;
  pendingCount: number;
}

export interface ProtocolCohort {
  protocolId: string;
  protocol: ProtocolBody;
  supersededBy: string | null;
  entries: {
    scoreEvent: JournalEvent<ScoreBody>;
    run: TaskRow | null;
    nodeId: string | null;
    isFrontier: boolean;
  }[];
  frontierIdsByOrigin: Record<string, Set<string>>;
  hasMultipleFrontierNoOverallBest: boolean;
}

export interface ControlBlastRadius {
  action: ControlAction;
  title: string;
  description: string;
  scopeLabel: string;
  affectedTasks: TaskRow[];
  unaffectedRunningTasks: TaskRow[];
  willContinueConsuming: string[];
  unknownRiskTasks: TaskRow[];
  requiresNote: boolean;
  severity: 'neutral' | 'warn' | 'danger';
}

export const MISSION_STATE_META: Record<
  string,
  { label: string; tone: 'green' | 'orange' | 'red' | 'accent' | 'neutral'; desc: string }
> = {
  discussion: { label: '讨论中', tone: 'neutral', desc: '尚未启动运行' },
  draft: { label: '草稿', tone: 'neutral', desc: '尚未启动' },
  active: { label: '已启用', tone: 'green', desc: '可继续派发新任务' },
  waiting: { label: '等待中', tone: 'orange', desc: '等待人工输入或外部结果' },
  paused: { label: '已暂停', tone: 'neutral', desc: '不再派发新任务，在途任务照常运行' },
  draining: { label: '排空中', tone: 'orange', desc: '等待在途工作结束后停止' },
  finishing: { label: '收尾中', tone: 'accent', desc: '继续处理已排队任务后完成' },
  stopping: { label: '停止中', tone: 'red', desc: '正在等待在途任务终止' },
  completed: { label: '已完成', tone: 'accent', desc: '探索正常完成' },
  stopped: { label: '已停止', tone: 'neutral', desc: '探索已停止' },
};

/**
 * Strictly separates 4 distinct operational concepts required by FRONTEND_BRIEF.md:
 * 1) Process exited normally / cancelled / interrupted
 * 2) Remote state unconfirmed (unknown)
 * 3) Execution failure (failed, e.g. OOM — NOT hypothesis refutation)
 * 4) Hypothesis refuted (node status === 'dead')
 */
export const TASK_STATE_META: Record<
  TaskState,
  {
    label: string;
    category: 'live' | 'waiting' | 'exited' | 'failed' | 'unknown';
    tone: 'green' | 'orange' | 'red' | 'accent' | 'neutral';
    hint: string;
  }
> = {
  queued: { label: '排队中', category: 'waiting', tone: 'neutral', hint: '已入队，尚未占用执行槽位' },
  held: { label: '已暂缓', category: 'waiting', tone: 'orange', hint: '因分支暂停或阻塞决策暂缓执行' },
  starting: { label: '领取中', category: 'live', tone: 'accent', hint: '调度器已领取，正在启动进程' },
  running: { label: '执行中', category: 'live', tone: 'green', hint: '进程活跃运行中' },
  stopping: { label: '请求停止中', category: 'live', tone: 'orange', hint: '已发送温和停止信号，等待退出确认' },
  killing: { label: '强制终止中', category: 'live', tone: 'red', hint: '已发送强杀信号，等待退出确认' },
  done: { label: '已完成', category: 'exited', tone: 'accent', hint: '进程正常退出并产出结果' },
  failed: { label: '执行失败', category: 'failed', tone: 'red', hint: '作业运行异常（如 OOM/代码报错），不代表研究假设被证伪' },
  cancelled: { label: '已取消', category: 'exited', tone: 'neutral', hint: '启动前已取消' },
  unknown: { label: '远端未知', category: 'unknown', tone: 'orange', hint: '失联待核查，不能视为已停止；核实后需显式对账' },
  interrupted: { label: '已确认中断', category: 'exited', tone: 'neutral', hint: '进程退出或人工核实中断' },
};

export const NODE_STATUS_CN: Record<
  string,
  { label: string; tone: 'green' | 'orange' | 'red' | 'accent' | 'neutral' }
> = {
  bet: { label: '探索中', tone: 'accent' },
  kept: { label: '保留方案', tone: 'green' },
  dead: { label: '假设证伪', tone: 'red' },
  parked: { label: '搁置', tone: 'orange' },
};

// An undecided version in a snapshot is not evidence that a task is running.
export function recordedVersionStatus(node: Pick<AutonomyNode,'status'|'signal'|'metrics'|'queue'>): NodeSummary['status'] {
  if (node.queue?.running) return { label: '运行中', tone: 'green' };
  if (node.status !== 'bet') return NODE_STATUS_CN[node.status];
  if (node.signal && node.signal !== 'waiting') return SIGNAL_META[node.signal];
  return { label: node.metrics?.length ? '待结论' : '待验证', tone: 'neutral' };
}

export const LIVE_TASK_STATES = new Set<TaskState>(['starting', 'running', 'stopping', 'killing']);

export function isPendingTask(task: TaskRow) {
  return LIVE_TASK_STATES.has(task.state) || ['unknown', 'queued', 'held'].includes(task.state);
}
export const PENDING_REPLY_TERMINAL = new Set<ReplyState>(['accepted', 'deferred', 'done', 'resolved']);

export function formatUnixTime(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec)) return '—';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(sec * 1000));
  } catch {
    return new Date(sec * 1000).toISOString().slice(5, 16).replace('T', ' ');
  }
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${h}h ${m}m`;
}

export function extractRepliesByTarget(events: JournalEvent[]): Map<string, ReplySummary[]> {
  const map = new Map<string, ReplySummary[]>();
  for (const ev of events) {
    if (ev.kind !== 'reply') continue;
    const b = ev.body as unknown as ReplyBody;
    if (!b?.target) continue;
    const list = map.get(b.target) ?? [];
    list.push({
      eventId: ev.id,
      target: b.target,
      state: b.state,
      text: b.text || '',
      results: Array.isArray(b.results) ? b.results : [],
      source: ev.source,
      created: ev.created,
    });
    map.set(b.target, list);
  }
  return map;
}

/**
 * Traces the full downstream causal chain of any feedback / decision / message event:
 * feedback -> replies -> referenced results (forks, tasks, scores, artifacts) -> derived child nodes & tasks.
 */
export function computeFeedbackImpact(
  feedbackId: string,
  snapshot: MissionSnapshot,
  nodes: AutonomyNode[],
): FeedbackImpact {
  const eventById = new Map(snapshot.events.map((e) => [e.id, e]));
  const taskById = new Map(snapshot.tasks.map((t) => [t.id, t]));
  const repliesByTarget = extractRepliesByTarget(snapshot.events);

  const root = eventById.get(feedbackId);
  const directTargets: string[] = [];
  const affectedNodeIds = new Set<string>();
  const affectedTaskIds = new Set<string>();
  const affectedEventIds = new Set<string>([feedbackId]);

  if (root) {
    const body = root.body as Record<string, unknown>;
    if (Array.isArray(body.targets)) {
      for (const t of body.targets) {
        if (typeof t === 'string') {
          directTargets.push(t);
          if (nodes.some((n) => n.id === t)) affectedNodeIds.add(t);
          if (taskById.has(t)) affectedTaskIds.add(t);
          const ev = eventById.get(t);
          if (ev) {
            affectedEventIds.add(ev.id);
            const evNode = (ev.body as Record<string, unknown>).node;
            if (typeof evNode === 'string') affectedNodeIds.add(evNode);
          }
        }
      }
    }
    if (typeof body.node === 'string' && body.node) {
      affectedNodeIds.add(body.node);
    }
  }

  const replies = repliesByTarget.get(feedbackId) ?? [];
  const queue: string[] = [];
  for (const r of replies) {
    affectedEventIds.add(r.eventId);
    for (const resId of r.results) {
      queue.push(resId);
    }
  }

  // Also check tasks whose request.inputs references this feedback or any reply
  for (const t of snapshot.tasks) {
    const reqInputs = Array.isArray(t.request?.inputs) ? (t.request.inputs as string[]) : [];
    if (reqInputs.includes(feedbackId) || replies.some((r) => reqInputs.includes(r.eventId))) {
      queue.push(t.id);
    }
  }

  const visited = new Set<string>();
  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (visited.has(curr)) continue;
    visited.add(curr);

    // Is it a node ID directly?
    if (nodes.some((n) => n.id === curr)) {
      affectedNodeIds.add(curr);
      // Descendants share lineage. Only follow results that could postdate the feedback.
      for (const t of snapshot.tasks) {
        if (t.node === curr && t.created >= (eventById.get(feedbackId)?.created ?? 0)) queue.push(t.id);
      }
      for (const n of nodes) {
        if (n.parent === curr || (n.contributions && curr in n.contributions)) {
          const fork = snapshot.events.find((e) => e.kind === 'fork' && (e.body as ForkBody).node === n.id);
          if (fork && fork.created >= (eventById.get(feedbackId)?.created ?? 0)) queue.push(n.id);
        }
      }
    }

    // Is it a task ID?
    const task = taskById.get(curr);
    if (task) {
      affectedTaskIds.add(task.id);
      if (task.node) affectedNodeIds.add(task.node);
      // Include events produced by this task (scores, artifacts, forks, verdicts)
      for (const ev of snapshot.events) {
        const b = ev.body as Record<string, unknown>;
        if (ev.source === task.id || b.run === task.id) {
          affectedEventIds.add(ev.id);
          if (ev.kind === 'fork' && typeof b.node === 'string') {
            queue.push(b.node);
          }
        }
      }
      // Include downstream dependent tasks (`after`)
      for (const dt of snapshot.tasks) {
        const after = Array.isArray(dt.request?.after) ? (dt.request.after as string[]) : [];
        if (after.includes(task.id)) queue.push(dt.id);
      }
    }

    // Is it a journal event ID (e.g. fork-xxx, score-xxx, artifact-xxx)?
    const ev = eventById.get(curr);
    if (ev) {
      affectedEventIds.add(ev.id);
      const b = ev.body as Record<string, unknown>;
      if (ev.kind === 'fork' && typeof b.node === 'string') {
        queue.push(b.node);
      }
      if (typeof b.run === 'string') queue.push(b.run);
      if (typeof b.node === 'string') affectedNodeIds.add(b.node);
    }
  }

  const latestReply = replies[replies.length - 1];
  return {
    feedbackId,
    directTargets,
    replies,
    affectedNodeIds,
    affectedTaskIds,
    affectedEventIds,
    latestState: latestReply ? latestReply.state : 'pending',
  };
}

export function buildProtocolCohorts(snapshot: MissionSnapshot): ProtocolCohort[] {
  const protocols = new Map<string, JournalEvent<ProtocolBody>>();
  const supersededBy = new Map<string, string>();
  const taskById = new Map(snapshot.tasks.map((t) => [t.id, t]));

  for (const ev of snapshot.events) {
    if (ev.kind === 'protocol') {
      const p = ev as JournalEvent<ProtocolBody>;
      protocols.set(ev.id, p);
      if (p.body.supersedes) {
        supersededBy.set(p.body.supersedes, ev.id);
      }
    }
  }

  const cohorts: ProtocolCohort[] = [];
  for (const [pid, pEv] of protocols.entries()) {
    const frontierMeta = snapshot.comparisons[pid];
    const frontierIdsByOrigin: Record<string, Set<string>> = {};
    if (frontierMeta?.fronts) {
      for (const [origin, ids] of Object.entries(frontierMeta.fronts)) {
        frontierIdsByOrigin[origin] = new Set(ids);
      }
    }
    const entries = snapshot.events
      .filter((e) => e.kind === 'score' && (e.body as unknown as ScoreBody).protocol === pid)
      .map((e) => {
        const sEv = e as JournalEvent<ScoreBody>;
        const run = taskById.get(sEv.body.run) ?? null;
        const origin = sEv.body.origin || 'human';
        const isFrontier = frontierIdsByOrigin[origin]?.has(sEv.id) ?? false;
        return {
          scoreEvent: sEv,
          run,
          nodeId: sEv.body.node ?? run?.node ?? null,
          isFrontier,
        };
      });

    const maxFrontierSize = Math.max(
      0,
      ...Object.values(frontierIdsByOrigin).map((set) => set.size),
    );

    cohorts.push({
      protocolId: pid,
      protocol: pEv.body,
      supersededBy: supersededBy.get(pid) ?? null,
      entries,
      frontierIdsByOrigin,
      hasMultipleFrontierNoOverallBest: maxFrontierSize > 1,
    });
  }

  return cohorts;
}

/** Only include versions referenced by the selected goal, including explicitly imported starting points. */
export function nodesForGoal(nodes: AutonomyNode[], snapshot: MissionSnapshot | null) {
  if (!snapshot) return nodes;
  const ids = referencedVersions(snapshot);
  for (const id of snapshot.mission.spec.scope?.nodes ?? []) ids.add(id);
  return nodes.filter(n=>ids.has(n.id));
}

export function referencedVersions(snapshot: MissionSnapshot) {
  const ids = new Set<string>();
  for (const t of snapshot.tasks) if (t.node) ids.add(t.node);
  for (const ev of snapshot.events) {
    const b = ev.body as Record<string, unknown>;
    if (typeof b.node === 'string' && b.node) ids.add(b.node);
    if (typeof b.parent === 'string' && b.parent) ids.add(b.parent);
    if (b.contributions && typeof b.contributions === 'object') {
      for (const k of Object.keys(b.contributions as Record<string, unknown>)) ids.add(k);
    }
  }
  return ids;
}

// Curve files cannot count queued experiments that have not produced a measurement.
export function versionQueue(nodeId: string, probe?: GpuProbeResponse | null): AutonomyNode['queue'] {
  const data = probe?.data;
  if (!probe?.ok || !data || data.node_id !== nodeId) return;
  const {done_total: completed, total_runs: total, workers = []} = data;
  if (completed == null || !total || completed < 0 || completed > total) return;
  const worker = workers.length === 1 ? workers[0] : null;
  return {completed, total, running: workers.length,
    ...(worker && worker.step != null && worker.total_steps > 0
      ? {step: worker.step, steps: worker.total_steps} : {})};
}

export function runProgress(node: Pick<AutonomyNode,'curve_summary'|'metrics'|'queue'>) {
  const c=node.curve_summary;
  // The HUD can cover only a subset of a version's imported runs.
  if (node.queue && (!c || c.runs<=node.queue.total)) return node.queue.completed+'/'+node.queue.total+' 组完成';
  if(!c)return '';
  if(!c.runs)return node.metrics?.length ? '' : '暂无曲线';
  if(c.runs>1)return c.completed===c.runs ? c.completed+'/'+c.runs+' 组完成' : c.runs+' 组曲线';
  return [c.latest_step!=null?'第 '+c.latest_step+' 步':'', c.completed===1?'运行完成':''].filter(Boolean).join(' · ');
}

export function recordTime(node: Pick<AutonomyNode,'curve_summary'|'updated_at'>) {
  return node.curve_summary?.updated || node.updated_at?.match(/\d{4}-(\d\d-\d\d \d\d:\d\d)/)?.[1];
}

export function shortGoalTitle(goal: string, max = 42): { title: string; hasDetail: boolean } {
  const full = goal.trim();
  let title = full.split(/[\r\n]/, 1)[0].trimEnd();
  // Strip verbose parenthetical notes (e.g. "(ssh -p ...)" or "（Astra 交互式...）") when they blow up the title
  const stripped = title.replace(/\s*[（(][^）)]{10,}[）)]/g, '').trim();
  if (stripped.length >= 6) title = stripped;
  const chars = Array.from(title);
  if (chars.length > max) {
    const cut = chars.findIndex((c, i) => i >= 8 && i <= max && '：:。；;，,（('.includes(c));
    title = cut < 0 ? chars.slice(0, max).join('').trimEnd() + '…' : chars.slice(0, cut).join('').trimEnd();
  }
  title = title.replace(/[：:，,；;\s]+$/, '');
  return { title: title || full.slice(0, max), hasDetail: title !== full };
}

export function goalCodeMap(missions: { id: string; created: number }[]): Map<string, string> {
  const ordered = [...missions].sort((a, b) => a.created - b.created);
  return new Map(ordered.map((m, i) => [m.id, `G${i + 1}`]));
}

export function goalOptionLabel(
  missions: { id: string; created: number }[],
  mission: { id: string; spec: { goal: string } },
  max = 28,
): string {
  const code = goalCodeMap(missions).get(mission.id);
  const { title } = shortGoalTitle(mission.spec.goal, max);
  return code ? `${code} · ${title}` : title;
}

export function parseStructuredPoints(text: string): { lead: string; items: { num: string; text: string }[] } {
  const cleaned = text.trim();
  if (!cleaned) return { lead: '', items: [] };
  // Split inline or multi-line numbered markers: "1) ", "2) ", "(1) ", "（1）", or line-start "1. "
  const marker = /(?:^|[\r\n]+|(?<=[：:。；;]))\s*(?:[（(](\d{1,2})[）)]|(\d{1,2})[)）.]\s+)/g;
  const matches = [...cleaned.matchAll(marker)];
  if (matches.length < 2) {
    return { lead: cleaned, items: [] };
  }
  const lead = cleaned.slice(0, matches[0].index ?? 0).replace(/[：:\s]+$/, '').trim();
  const items: { num: string; text: string }[] = [];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? cleaned.length) : cleaned.length;
    const rawNum = m[1] || m[2] || String(i + 1);
    const body = cleaned.slice(start, end).trim().replace(/[；;]+$/, '');
    if (body) items.push({ num: rawNum.padStart(2, '0'), text: body });
  }
  return { lead, items };
}

export function versionCaption(title: string) {
  const match = title.match(/^(v\d+[a-z]?)\s*[·:：-]\s*(.+)$/i);
  const name = match?.[2] ?? title;
  return { tag: match?.[1], name: name.replace(/\s*\(\d{4}\.\d{4,}\)/g, '') };
}

export function compactVersion(title: string, id?: string): { tag?: string; code: string; name: string; fullName: string } {
  const cleaned = title.replace(/\s*\(\d{4}\.\d{4,}\)/g, '').trim();
  // Match "v7 · xxx", "v7: xxx", "v7 整合蒸馏版 · 12 类...", "v7 造样分片 S6 · ..."
  const explicit = cleaned.match(/^(v\d+[a-z]?)\s*[·:：-]\s*(.+)$/i);
  const spaced = !explicit ? cleaned.match(/^(v\d+[a-z]?)\s+(.+)$/i) : null;
  const idTag = id?.match(/^(v\d+[a-z]?)(?:[-_]|$)/i)?.[1];
  const tag = explicit?.[1] ?? spaced?.[1] ?? idTag;
  const fullName = (explicit?.[2] ?? spaced?.[2] ?? cleaned).trim();
  let short = fullName
    .split(/\s+[·|]\s+/, 1)[0]
    .replace(/\s*[（(][^）)]{6,}[）)]/g, '')
    .split(/\s+\+\s+/, 1)[0]
    .trim();
  if (!short) short = fullName;
  const chars = Array.from(short);
  if (chars.length > 18) short = chars.slice(0, 18).join('').trimEnd() + '…';
  const code = id || tag || '';
  return { tag, code, name: short, fullName };
}

export interface MajorVersionGroup<T> {
  key: string;
  primary: T;
  children: T[];
}

export function majorVersionKey(node: { id: string; title: string }): string {
  const fromId = node.id.match(/^(v\d+)(?:[a-z]|[-_]|$)/i)?.[1];
  if (fromId) return fromId.toLowerCase();
  const fromTitle = node.title.match(/^(v\d+)(?:[a-z]|\s|[·:：-]|$)/i)?.[1];
  if (fromTitle) return fromTitle.toLowerCase();
  return node.id;
}

export function isSubShardNode(node: {
  id: string;
  title: string;
  status?: string;
  metrics_source?: string | null;
  curve_summary?: { runs?: number } | null;
}): boolean {
  if (node.metrics_source || (node.curve_summary?.runs ?? 0) > 0 || node.status === 'kept') {
    return false;
  }
  return /(?:^|[-_])(s\d+|shard\d*|data[-_]\w+|studio[-_]\w+|audit|check|probe|prep|engine|infra|scaffold|setup)(?:$|[-_])/i.test(node.id)
    || /造样分片|扩样|精造|代码核查|根因审计|蒸馏与评测引擎|支撑与偏航引擎/.test(node.title);
}

export function downstreamReferencedIds(
  nodes: { id: string; parent?: string | null; contributions?: Record<string, string> }[],
): Set<string> {
  const refs = new Set<string>();
  for (const n of nodes) {
    if (n.parent && n.parent !== n.id) refs.add(n.parent);
    for (const src of Object.keys(n.contributions ?? {})) {
      if (src && src !== n.id) refs.add(src);
    }
  }
  return refs;
}

export interface CollapsedGraph<T> {
  visibleNodes: T[];
  hiddenCount: number;
  collapsedCountByNode: Map<string, number>;
  resolveVisible: (id: string | null | undefined) => string | null;
}

export function collapseSubNodesForGraph<
  T extends {
    id: string;
    title: string;
    parent?: string | null;
    status?: string;
    metrics_source?: string | null;
    curve_summary?: { runs?: number } | null;
    contributions?: Record<string, string>;
  },
>(
  nodes: T[],
  keepIds: Set<string> = new Set(),
): CollapsedGraph<T> {
  const groups = groupMajorVersions(nodes);
  const byId = new Map(nodes.map(n => [n.id, n]));
  const primaryByGroup = new Map<string, T>();
  const visibleSet = new Set<string>();
  const collapsedCountByNode = new Map<string, number>();

  for (const g of groups) {
    primaryByGroup.set(g.key, g.primary);
    visibleSet.add(g.primary.id);
    let collapsed = 0;
    for (const child of g.children) {
      const keep =
        keepIds.has(child.id) ||
        Boolean(child.metrics_source || (child.curve_summary?.runs ?? 0) > 0) ||
        (child.status != null && child.status !== 'bet');
      if (keep) {
        visibleSet.add(child.id);
      } else {
        collapsed += 1;
      }
    }
    if (collapsed > 0) collapsedCountByNode.set(g.primary.id, collapsed);
  }

  const visibleNodes = nodes.filter(n => visibleSet.has(n.id));
  const hiddenCount = nodes.length - visibleNodes.length;

  const resolveVisible = (startId: string | null | undefined): string | null => {
    let cur = startId ?? null;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      if (visibleSet.has(cur)) return cur;
      seen.add(cur);
      const node = byId.get(cur);
      if (!node) return null;
      cur = node.parent ?? null;
    }
    if (startId) {
      const node = byId.get(startId);
      if (node) {
        const primary = primaryByGroup.get(majorVersionKey(node));
        if (primary && visibleSet.has(primary.id)) return primary.id;
      }
    }
    return null;
  };

  return { visibleNodes, hiddenCount, collapsedCountByNode, resolveVisible };
}

export function groupMajorVersions<
  T extends {
    id: string;
    title: string;
    status?: string;
    metrics_source?: string | null;
    curve_summary?: { runs?: number } | null;
    contributions?: Record<string, string>;
  },
>(nodes: T[]): MajorVersionGroup<T>[] {
  const buckets = new Map<string, { node: T; idx: number }[]>();
  nodes.forEach((node, idx) => {
    const key = majorVersionKey(node);
    const list = buckets.get(key) ?? [];
    list.push({ node, idx });
    buckets.set(key, list);
  });

  const score = (node: T, idx: number) => {
    let s = idx * 0.01;
    if (node.metrics_source || (node.curve_summary?.runs ?? 0) > 0) s += 50;
    if (node.status === 'kept') s += 30;
    if (node.status === 'bet') s += 20;
    if (node.status === 'parked' || node.status === 'dead') s -= 35;
    if (node.contributions && Object.keys(node.contributions).length > 0) s += 25;
    if (isSubShardNode(node)) s -= 100;
    return s;
  };

  const groups: { group: MajorVersionGroup<T>; maxIdx: number; num: number | null }[] = [];
  for (const [key, entries] of buckets.entries()) {
    const sorted = [...entries].sort((a, b) => score(b.node, b.idx) - score(a.node, a.idx));
    const primary = sorted[0].node;
    const children = sorted.slice(1).sort((a, b) => b.idx - a.idx).map(e => e.node);
    const numMatch = key.match(/^v(\d+)$/i);
    groups.push({
      group: { key, primary, children },
      maxIdx: Math.max(...entries.map(e => e.idx)),
      num: numMatch ? Number(numMatch[1]) : null,
    });
  }

  return groups
    .sort((a, b) => {
      if (a.num != null && b.num != null && a.num !== b.num) return b.num - a.num;
      return b.maxIdx - a.maxIdx;
    })
    .map(g => g.group);
}

export function compactRunLabel(raw: string, max = 22): string {
  const first = raw.trim().split(/[\r\n]/, 1)[0].trim();
  if (!first) return '未命名运行';
  const cleaned = first
    .replace(/\s*[（(][^）)]{6,}[）)]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(cleaned);
  if (chars.length <= max) return cleaned;
  const cut = chars.findIndex((c, i) => i >= 8 && i <= max && '：:，,。；;（('.includes(c));
  return cut > 0 ? chars.slice(0, cut).join('').trimEnd() : chars.slice(0, max).join('').trimEnd() + '…';
}

export function humanizeRunSummary(summary: string | null | undefined, state: TaskState): string {
  const raw = (summary ?? '').trim();
  if (!raw) {
    if (state === 'running' || state === 'starting') return '运行中…';
    if (state === 'done') return '已完成';
    if (state === 'queued') return '排队等待';
    return '—';
  }
  if (/^timeout$/i.test(raw)) return '运行超时';
  const exitMatch = raw.match(/Job exited with (\d+)/i);
  if (exitMatch) return `异常退出 (码 ${exitMatch[1]})`;
  const completedMatch = raw.match(/^Completed,\s*(\d+)\s*outputs?$/i);
  if (completedMatch) return Number(completedMatch[1]) > 0 ? `已完成 · ${completedMatch[1]} 项产物` : '已完成';
  if (/^cancelled$/i.test(raw)) return '已取消';
  if (/^interrupted$/i.test(raw)) return '已中断';
  return compactRunLabel(raw, 24);
}

// Old replies can refer to versions no longer present in this project. Never replace
// a missing primary reference with links to comparisons buried in the rest of the reply.
export function replyVersions(text: string, nodes: AutonomyNode[], focus?: string) {
  const first = focus || text.split('\n', 1)[0].match(/\x60(v\d+[a-z]?-[\w.-]+)\x60/i)?.[1];
  if (first && !nodes.some(n => n.id === first)) {
    return { historical: first, mentioned: [] };
  }
  const mentioned = nodes.map(node => {
    const tag = versionCaption(node.title).tag;
    const pos = tag ? text.search(new RegExp('\\b'+tag+'\\b', 'i')) : text.indexOf(node.id);
    return {node, pos};
  }).filter(item => item.pos >= 0).sort((a,b) => a.pos-b.pos).slice(0,2).map(item => item.node);
  return { historical: null, mentioned };
}

export function buildNodeSummaries(
  nodes: AutonomyNode[],
  snapshot: MissionSnapshot | null,
  lastVisitedSec: number,
): Map<string, NodeSummary> {
  const map = new Map<string, NodeSummary>();
  const idle = !snapshot || ['discussion','draft','completed','stopped'].includes(snapshot.mission.state);
  for (const node of nodes) {
    map.set(node.id, {
      node,
      status: idle ? recordedVersionStatus(node) : NODE_STATUS_CN[node.status],
      tasks: [],
      artifacts: [],
      scores: [],
      feedbacks: [],
      decisions: [],
      hasChangesSince: false,
      runningCount: 0,
      queuedCount: 0,
      heldCount: 0,
      failedCount: 0,
      unknownCount: 0,
      pendingCount: 0,
    });
  }
  if (!snapshot) return map;

  const pendingSet = new Set(snapshot.pending);
  const taskById = new Map(snapshot.tasks.map((t) => [t.id, t]));

  for (const task of snapshot.tasks) {
    if (!task.node || !map.has(task.node)) continue;
    const s = map.get(task.node)!;
    s.tasks.push(task);
    if (LIVE_TASK_STATES.has(task.state)) s.runningCount += 1;
    else if (task.state === 'queued') s.queuedCount += 1;
    else if (task.state === 'held') s.heldCount += 1;
    else if (task.state === 'failed') s.failedCount += 1;
    else if (task.state === 'unknown') s.unknownCount += 1;
    if ((task.ended || task.started || task.created) > lastVisitedSec) {
      s.hasChangesSince = true;
    }
  }

  const artifactNodeMap = new Map<string, string>();
  for (const ev of snapshot.events) {
    const b = ev.body as Record<string, unknown>;
    if (ev.kind === 'artifact') {
      const ab = ev.body as unknown as ArtifactBody;
      const nid = ab.node || (ab.run ? taskById.get(ab.run)?.node : null) || null;
      if (nid && map.has(nid)) {
        artifactNodeMap.set(ev.id, nid);
        const s = map.get(nid)!;
        s.artifacts.push(ev as JournalEvent<ArtifactBody>);
        if (ev.created > lastVisitedSec) s.hasChangesSince = true;
      }
    } else if (ev.kind === 'fork') {
      const fb = ev.body as unknown as ForkBody;
      if (fb.node && map.has(fb.node)) {
        const s = map.get(fb.node)!;
        s.forkEvent = ev as JournalEvent<ForkBody>;
        if (ev.created > lastVisitedSec) s.hasChangesSince = true;
      }
    } else if (ev.kind === 'score') {
      const sb = ev.body as unknown as ScoreBody;
      const nid = sb.node || (sb.run ? taskById.get(sb.run)?.node : null) || null;
      if (nid && map.has(nid)) {
        const s = map.get(nid)!;
        s.scores.push(ev as JournalEvent<ScoreBody>);
        if (ev.created > lastVisitedSec) s.hasChangesSince = true;
      }
    } else if (ev.kind === 'decision') {
      const db = ev.body as unknown as DecisionBody;
      if (db.node && map.has(db.node)) {
        const s = map.get(db.node)!;
        s.decisions.push(ev as JournalEvent<DecisionBody>);
        if (pendingSet.has(ev.id)) s.pendingCount += 1;
        if (ev.created > lastVisitedSec) s.hasChangesSince = true;
      }
    } else if (ev.kind === 'feedback') {
      const fb = ev.body as unknown as FeedbackBody;
      const targetNodes = new Set<string>();
      for (const t of fb.targets || []) {
        if (map.has(t)) targetNodes.add(t);
        else if (artifactNodeMap.has(t)) targetNodes.add(artifactNodeMap.get(t)!);
      }
      for (const nid of targetNodes) {
        const s = map.get(nid)!;
        s.feedbacks.push(ev as JournalEvent<FeedbackBody>);
        if (pendingSet.has(ev.id)) s.pendingCount += 1;
        if (ev.created > lastVisitedSec) s.hasChangesSince = true;
      }
    } else if (ev.kind === 'verdict' && typeof b.node === 'string' && map.has(b.node)) {
      if (ev.created > lastVisitedSec) map.get(b.node)!.hasChangesSince = true;
    }
  }

  const finished=['completed','stopped'].includes(snapshot.mission.state);
  const referenced = downstreamReferencedIds(nodes);
  for (const route of map.values()) {
    if (route.node.status !== 'bet' || !(route.forkEvent || route.tasks.length || route.scores.length)) continue;
    if (route.unknownCount) route.status = { label: '待核实', tone: 'orange' };
    else if (route.runningCount || route.queuedCount || route.heldCount) continue;
    else if (route.scores.length) {
      // Imported scores can describe a baseline still under exploration.
      if (finished || route.scores.some(s=>taskById.get(s.body.run)?.state==='done')) {
        route.status = { label: '已评测', tone: 'accent' };
      }
    } else if (route.failedCount) route.status = { label: '运行失败', tone: 'red' };
    else if (referenced.has(route.node.id) && (isSubShardNode(route.node) || route.tasks.some(t => t.state === 'done'))) {
      route.status = { label: '已合入', tone: 'neutral' };
    } else if (isSubShardNode(route.node) && route.tasks.some(t => t.state === 'done')) {
      route.status = { label: '工程完成', tone: 'neutral' };
    } else route.status = { label: finished?'未评测':'待验证', tone: 'neutral' };
  }
  return map;
}

/**
 * Computes exact client-side blast radius preview before sending a Control command
 * (aligned with labtree/autonomy/service.py control() semantics).
 */
export function previewControlBlastRadius(
  action: ControlAction,
  snapshot: MissionSnapshot,
  scope: { node?: string | null; task?: string | null } = {},
): ControlBlastRadius {
  const isScoped = Boolean(scope.node || scope.task);
  const inScope = (t: TaskRow) => {
    if (scope.task) return t.id === scope.task;
    if (scope.node) return t.node === scope.node;
    return true;
  };

  const scopedTasks = snapshot.tasks.filter(inScope);
  const liveInScope = scopedTasks.filter((t) => LIVE_TASK_STATES.has(t.state));
  const queuedInScope = scopedTasks.filter((t) => t.state === 'queued' || t.state === 'held');
  const unknownInScope = scopedTasks.filter((t) => t.state === 'unknown');
  const unaffectedRunningTasks = snapshot.tasks.filter(
    (t) => !inScope(t) && LIVE_TASK_STATES.has(t.state),
  );

  const scopeLabel = scope.task
    ? `任务 ${scope.task}`
    : scope.node
      ? `分支节点 ${scope.node}`
      : `整个探索 ${snapshot.mission.id}`;

  const willContinueConsuming: string[] = [];
  if (action === 'pause') {
    if (liveInScope.length > 0) {
      willContinueConsuming.push(`${liveInScope.length} 个已在运行的任务会继续消耗设备与额度直到自然结束`);
    }
    if (unaffectedRunningTasks.length > 0) {
      willContinueConsuming.push(`其他分支的 ${unaffectedRunningTasks.length} 个在途任务不受影响`);
    }
    return {
      action,
      title: isScoped ? '暂缓该范围排队任务' : '暂停探索派发（Pause）',
      description: isScoped
        ? '仅将此范围内尚未启动的 queued 任务转为 held，不打断已经在跑的任务与其他分支。'
        : '不再派发新任务，不终止在途训练或推理。之后可随时恢复。',
      scopeLabel,
      affectedTasks: queuedInScope,
      unaffectedRunningTasks,
      willContinueConsuming,
      unknownRiskTasks: unknownInScope,
      requiresNote: false,
      severity: 'neutral',
    };
  }

  if (action === 'drain') {
    if (liveInScope.length > 0) {
      willContinueConsuming.push(`${liveInScope.length} 个在途任务将继续运行直至完成`);
    }
    return {
      action,
      title: '排空在途工作（Drain）',
      description: '不再派发新任务，等待所有正在运行的任务完成后自动停止探索。',
      scopeLabel,
      affectedTasks: liveInScope,
      unaffectedRunningTasks: [],
      willContinueConsuming,
      unknownRiskTasks: unknownInScope,
      requiresNote: false,
      severity: 'warn',
    };
  }

  if (action === 'finish') {
    const open = [...liveInScope, ...queuedInScope];
    if (open.length > 0) {
      willContinueConsuming.push(`${open.length} 个在途与已排队任务会全部执行完毕，期间继续消耗资源`);
    }
    return {
      action,
      title: '完成队列后收尾（Finish）',
      description: '不再规划新方向，继续跑完所有已排队与在途任务后标记探索完成。',
      scopeLabel,
      affectedTasks: open,
      unaffectedRunningTasks: [],
      willContinueConsuming,
      unknownRiskTasks: unknownInScope,
      requiresNote: false,
      severity: 'neutral',
    };
  }

  if (action === 'stop') {
    if (unknownInScope.length > 0) {
      willContinueConsuming.push(`${unknownInScope.length} 个远端失联（unknown）作业无法确认是否已停，需通过本地 CLI 核实`);
    }
    if (unaffectedRunningTasks.length > 0) {
      willContinueConsuming.push(`范围外仍有 ${unaffectedRunningTasks.length} 个运行中任务将继续执行`);
    }
    return {
      action,
      title: '请求温和停止（Stop）',
      description: '立即取消范围内排队/暂缓任务，并向在途可管理进程发送正常退出信号（状态转为 stopping）。',
      scopeLabel,
      affectedTasks: [...liveInScope, ...queuedInScope],
      unaffectedRunningTasks,
      willContinueConsuming,
      unknownRiskTasks: unknownInScope,
      requiresNote: false,
      severity: 'warn',
    };
  }

  if (action === 'emergency') {
    if (unknownInScope.length > 0) {
      willContinueConsuming.push(`${unknownInScope.length} 个远端失联（unknown）作业不能被前端直接确认停止，仍可能占用远端 GPU`);
    }
    if (unaffectedRunningTasks.length > 0) {
      willContinueConsuming.push(`范围外仍有 ${unaffectedRunningTasks.length} 个任务不受此次强杀影响`);
    }
    return {
      action,
      title: '紧急强制终止（Emergency Kill）',
      description: '取消排队任务并向可管理进程发出强制终止信号（状态转为 killing），可能导致未落盘中间结果丢失。',
      scopeLabel,
      affectedTasks: [...liveInScope, ...queuedInScope],
      unaffectedRunningTasks,
      willContinueConsuming,
      unknownRiskTasks: unknownInScope,
      requiresNote: false,
      severity: 'danger',
    };
  }

  if (action === 'reconcile') {
    return {
      action,
      title: '人工对账远端未知任务（Reconcile）',
      description: '仅在通过本地 CLI 核实原远端作业确已结束后执行，将其从 unknown 转为 interrupted 并记录核查依据。不会自动重提交。',
      scopeLabel,
      affectedTasks: unknownInScope,
      unaffectedRunningTasks,
      willContinueConsuming: [],
      unknownRiskTasks: unknownInScope,
      requiresNote: true,
      severity: 'warn',
    };
  }

  // resume
  return {
    action: 'resume',
    title: isScoped ? '恢复该范围暂缓任务（Resume）' : '恢复探索派发（Resume）',
    description: isScoped
      ? '将此范围内 held 状态的任务重新放回 queued 队列。'
      : '将探索状态恢复为 active，允许调度器继续派发任务。',
    scopeLabel,
    affectedTasks: scopedTasks.filter((t) => t.state === 'held'),
    unaffectedRunningTasks,
    willContinueConsuming: ['恢复后将在当前授权预算范围内继续派发与消耗资源'],
    unknownRiskTasks: [],
    requiresNote: false,
    severity: 'neutral',
  };
}
