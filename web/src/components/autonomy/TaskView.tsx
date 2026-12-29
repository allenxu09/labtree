import type { Conversations } from '../../autonomy/useConversations';
import { RouteRequest } from './WorkPanel';
import { SelectField } from '../ui/controls';
import { runtimeTotals } from '../../autonomy/usage';
import { taskActivity, taskInstruction, taskResult, rejectionReason } from '../../autonomy/activity';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRightLeft, ChevronRight, Eye, History, MessageSquare, Search } from 'lucide-react';
import { compactRunLabel, formatDuration, formatUnixTime, LIVE_TASK_STATES, TASK_STATE_META } from '../../autonomy/lineage';
import type { ControlAction, MissionSnapshot, TaskContextResponse, TaskRow, TaskState } from '../../autonomy/types';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { providerName } from './ActionForm';
import { TurnTiming } from './TurnTiming';
import { MarkdownView } from './MarkdownView';

interface TaskViewProps {
  manager?:Conversations;
  snapshot: MissionSnapshot;
  workerRunning: boolean;
  isDemo: boolean;
  leases: Record<string, unknown> | unknown[];
  initialTask?: string | null;
  onMessage: (task: TaskRow) => void;
  onRequestControl: (action: ControlAction, scope?: { node?: string | null; task?: string | null }) => void;
  onInspectContext: (taskId: string) => Promise<TaskContextResponse>;
  onJumpToNode: (id: string) => void;
  onOpenLogs: () => void;
  onReference?: (ids: string[], prompt: string) => void;
}

const dot = { green: 'bg-green', orange: 'bg-orange', red: 'bg-red', accent: 'bg-accent', neutral: 'bg-ink-3' };
const columns = 'grid grid-cols-[5rem_minmax(0,1fr)_1rem] items-center gap-x-3 px-3 sm:grid-cols-[6rem_minmax(0,1fr)_7rem_1rem] sm:px-4 md:grid-cols-[6rem_minmax(0,1fr)_7rem_8rem_1rem] lg:grid-cols-[6rem_minmax(0,1fr)_8rem_8rem_8rem_1rem]';
const smallButton = 'max-sm:min-h-11';

export function TaskContext({ id, inspect }: { id: string; inspect: TaskViewProps['onInspectContext'] }) {
  const [data, setData] = useState<TaskContextResponse>();
  const [error, setError] = useState('');
  const [raw, setRaw] = useState(false);
  useEffect(() => {
    let active = true;
    inspect(id).then((value) => { if (active) setData(value); })
      .catch((err) => { if (active) setError(err instanceof Error ? err.message : '读取上下文失败'); });
    return () => { active = false; };
  }, [id, inspect]);
  if (error) return <p role="alert" className="text-red">{error}</p>;
  if (!data) return <p role="status">读取中…</p>;
  if (!data.prompt) return <p>该任务没有提示词。</p>;
  return (
    <div className="border-t border-line pt-2">
      <div className="mb-2 flex items-center justify-between text-copy-13 text-ink-2">
        <span>{data.sent ? '已发送' : data.recorded ? '已构造，未确认发送' : '发送前预览'}{data.estimated_prompt_tokens != null && ' · 本轮提示约 ' + data.estimated_prompt_tokens.toLocaleString() + ' tokens'}</span>
        <Button variant="ghost" size="sm" className={smallButton} onClick={() => setRaw(!raw)}>
          {raw ? '查看渲染' : '查看原文'}
        </Button>
      </div>
      <div className="max-h-[40dvh] overflow-auto overscroll-contain [overflow-wrap:anywhere]">
        {raw ? <pre className="whitespace-pre-wrap">{data.prompt}</pre> : <MarkdownView text={data.prompt} />}
      </div>
    </div>
  );
}

function TaskDetails({ task, select, controls }: { task: TaskRow; select: (id: string) => void; controls: TaskViewProps }) {
  const { snapshot, onJumpToNode, onMessage, onReference, onRequestControl, onInspectContext } = controls;
  const [showContext, setShowContext] = useState(false);
  const rejected = snapshot.events.filter(e => e.kind === 'rejected' && e.source === task.id);
  const actual = snapshot.events.filter(e => e.kind === 'provider' && e.body.task === task.id).at(-1)?.body;
  const runtime = actual ?? task.request;
  const resetNames:Record<string,string> = {
    handoff:'交接', configuration:'配置已变更', revision:'代码版本已变化', window:'上下文余量不足',
    incomplete:'上轮会话不可用', session_missing:'找不到原会话', fallback:'切换工具', large_delta:'新增记录过长',
  };
  const history = snapshot.events.filter((e) =>
    ['handoff', 'recovery', 'lost', 'reconnected', 'fallback', 'provider_blocked'].includes(e.kind)
    && [e.body.task, e.body.previous].includes(task.id));
  const canStop = ['running', 'starting', 'queued', 'held'].includes(task.state);
  return (
    <div className="space-y-3 border-t border-line bg-inset px-3 py-4 text-sm sm:px-4 [overflow-wrap:anywhere]">
      <p className="font-medium">{taskInstruction(task) || task.id}</p>
      {rejected.map(e => <p key={e.id} className="text-copy-13 text-orange">操作 {e.body.action + 1} 被拒 · {rejectionReason(e.body)}</p>)}
      {task.summary && <MarkdownView text={taskResult(task)} />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-copy-13 text-ink-2">
        <code>{task.id}</code>
        {task.node && <button className="underline underline-offset-2 hover:text-ink" onClick={() => onJumpToNode(task.node!)}>{task.node}</button>}
        <span>{task.provider ? providerName[task.provider] : String(task.request.target || task.request.provider || '本地')}</span>
        {task.kind !== 'run' && <span>{actual ? '调用' : '计划'} · {String(runtime.model || '默认模型')} · Effort {String(runtime.effort || '默认')}</span>}
        {actual?.transport && <span>{actual.transport === 'app-server' ? 'App Server' : actual.transport === 'acp' ? 'ACP' : actual.transport === 'desktop' ? 'Codex 桌面端' : 'CLI'}</span>}
        {actual?.continued_from && <button className="hover:underline" onClick={()=>select(actual.continued_from)}>
          {task.state==='done' ? '续接上一轮' : '尝试续接'} ↗
        </button>}
        {actual?.reset && <span>重建 · {resetNames[actual.reset] || actual.reset}</span>}
        {actual?.lane && !actual.continued_from && !actual.reset && <span>新会话</span>}
        <TurnTiming task={task}/>
        {typeof task.usage?.context_tokens === 'number' && <span>最近请求 {task.usage.context_tokens.toLocaleString()} / {task.usage.model_context_window?.toLocaleString() ?? '未知'}</span>}
        {typeof task.usage?.input_tokens === 'number' && <span>输入 {task.usage.input_tokens.toLocaleString()} tokens</span>}
        {typeof task.usage?.cached_input_tokens === 'number' && <span>其中缓存 {task.usage.cached_input_tokens.toLocaleString()}</span>}
        {typeof task.usage?.cache_write_input_tokens === 'number' && <span>缓存写入 {task.usage.cache_write_input_tokens.toLocaleString()}</span>}
        {typeof task.usage?.output_tokens === 'number' && <span>输出 {task.usage.output_tokens.toLocaleString()} tokens</span>}
        {task.devices.length > 0 && <span>GPU {task.devices.join(', ')}</span>}
        <span>创建于 {formatUnixTime(task.created)}</span>
        {task.ended && task.started && <span>用时 {formatDuration(task.ended - task.started)}</span>}
      </div>
      {history.map(({ id, kind, body }) => {
        const next = body.previous === task.id;
        const linked = String(next ? body.task : body.previous);
        const transfer = kind === 'handoff' || kind === 'recovery';
        const label = kind === 'lost' ? '连接中断' : kind === 'reconnected' ? '已重新连接' :
          kind === 'provider_blocked' ? String(body.provider) + ' 暂不可用' :
          kind === 'fallback' ? String(body.from) + ' → ' + String(body.to) :
          (kind === 'handoff' ? '交接' : '续跑') + (next ? '至' : '自');
        return (
          <div key={id} className="flex flex-wrap items-center gap-2 text-copy-13 text-ink-2">
            <ArrowRightLeft className="size-4" aria-hidden />{label}
            {transfer && (snapshot.tasks.some((t) => t.id === linked)
              ? <button className="font-mono underline underline-offset-2" onClick={() => select(linked)}>{linked}</button>
              : <code>{linked}</code>)}
          </div>
        );
      })}
      <div className="flex flex-wrap gap-2">
        {!['completed','stopped'].includes(snapshot.mission.state) && <Button variant="outline" size="sm" className={smallButton} onClick={() => onMessage(task)}>
          <MessageSquare className="size-4" aria-hidden />留言
        </Button>}
        {onReference && <Button variant="outline" size="sm" onClick={() =>
          onReference([task.id], '请总结任务 ' + task.id + ' 的进展和下一步建议。')}>询问 Lead</Button>}
        {task.kind !== 'run' && <Button variant="outline" size="sm" className={smallButton} aria-expanded={showContext} onClick={() => setShowContext(!showContext)}>
          <Eye className="size-4" aria-hidden />{showContext ? '收起上下文' : '上下文'}
        </Button>}
        {task.state === 'unknown' && <Button variant="outline" size="sm" className={smallButton} onClick={() => onRequestControl('reconcile', { task: task.id })}>核实</Button>}
        {canStop && snapshot.mission.state !== 'completed' && <Button variant="outline" size="sm" className={cn(smallButton, 'text-red hover:bg-red-tint')} onClick={() => onRequestControl('stop', { task: task.id })}>停止任务</Button>}
      </div>
      {showContext && <TaskContext id={task.id} inspect={onInspectContext} />}
    </div>
  );
}

export function TaskView(props: TaskViewProps) {
  const { snapshot, workerRunning, isDemo, leases, initialTask, onOpenLogs } = props;
  const { tasks, usage } = snapshot;
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [expanded, setExpanded] = useState(initialTask);
  const selected = useRef<HTMLButtonElement>(null);
  const select = (id?: string | null) => {
    setQuery('');
    setStatus('');
    setExpanded(id);
  };
  useEffect(() => { select(initialTask); }, [initialTask, snapshot.mission.id]);
  useEffect(() => {
    if (expanded) selected.current?.scrollIntoView({ block: 'nearest' });
  }, [expanded]);
  const activity = useMemo(() => taskActivity(snapshot), [snapshot]);
  const needle = query.trim().toLowerCase();
  const visible = [...tasks].reverse().filter((task) =>
    (!status || task.state === status) &&
    [task.id, task.node, activity.get(task.id)?.title, activity.get(task.id)?.role, task.summary, task.request.instruction, task.request.command, task.provider, task.request.target]
      .join(' ').toLowerCase().includes(needle));
  const live = tasks.filter((task) => LIVE_TASK_STATES.has(task.state)).length;
  const waiting = tasks.filter((task) => ['queued', 'held'].includes(task.state)).length;
  const rented = Object.keys(leases).length;
  const totals = useMemo(()=>runtimeTotals(snapshot),[snapshot]);

  return (
    <div className="h-full min-w-0 overflow-y-auto px-4 pt-5 pb-8 sm:px-6">
      {props.manager&&snapshot.events.filter(e=>e.kind==='decision'&&e.body.assignment&&snapshot.pending.includes(e.id))
        .map(e=><RouteRequest key={e.id} m={props.manager!} event={e}/>)}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="flex h-9 min-w-0 basis-full items-center gap-2 rounded-control border border-line-strong bg-surface px-3 focus-within:border-ink sm:max-w-md sm:flex-1 max-sm:h-11">
          <Search className="size-4 text-ink-3" aria-hidden />
          <input type="search" aria-label="搜索任务" placeholder="搜索任务、版本或模型…" value={query} onChange={(e) => setQuery(e.target.value)}
            className="min-w-0 flex-1 text-base outline-none focus-visible:outline-none sm:text-sm" />
        </label>
        <div className="relative">
          <SelectField variant="field" label="任务状态" value={status} onChange={setStatus}
            options={[{value:'',label:'全部状态'},...(Object.keys(TASK_STATE_META) as TaskState[]).map(value=>({
              value,label:TASK_STATE_META[value].label
            }))]}/>
        </div>
        <Button variant="outline" className="ml-auto max-sm:h-11" onClick={onOpenLogs}><History className="size-4" aria-hidden />活动记录</Button>
      </div>
      {(tasks.length > 0 || snapshot.mission.state==='active') && <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-copy-13 tabular-nums text-ink-2">
        <span>{isDemo ? '示例' : workerRunning ? '调度器在线' : '调度器未启动'}</span>
        <span>运行 {live} / {snapshot.mission.spec.limits.parallel ?? '不限'}</span>
        <span>排队 {waiting}</span>
        {rented > 0 && <span>已占用设备 {rented}</span>}
        {(usage.gpu_seconds>0 || snapshot.mission.spec.limits.gpus>0) && <span>GPU {(usage.gpu_seconds / 3600).toFixed(2)} h</span>}
        <span>已用 {formatDuration(usage.elapsed)}</span>
        {usage.reported_usd != null && <span>费用 ${usage.reported_usd.toFixed(2)}</span>}
      </div>}
      {tasks.some(t=>t.kind!=='run') && <details className="mb-4 rounded-md border border-line bg-surface text-copy-13 text-ink-2">
        <summary className="cursor-pointer px-3 py-2 tabular-nums">
          <span className="ml-1 inline-flex flex-wrap gap-x-5 gap-y-1">
            <span>会话 {totals.sessions || '—'} · 续接 {totals.reused}</span>
            <span>输入 {totals.input?.toLocaleString() ?? '—'}</span>
            <span>缓存命中 {totals.cache}</span>
            <span>首请求命中 {totals.firstCache}</span>
          </span>
        </summary>
        <div className="flex flex-wrap gap-x-5 gap-y-2 border-t border-line px-4 py-3 tabular-nums">
          <span>Lead 最近请求 / 窗口　{totals.context?.toLocaleString() ?? '—'} / {totals.window?.toLocaleString() ?? '—'}</span>
          <span>未命中 {totals.uncached?.toLocaleString() ?? '—'}</span>
          <span>输出 {totals.output?.toLocaleString() ?? '—'}</span>
          <span>原生压缩 {totals.compacted ?? '—'}</span>
          <span>重建 {totals.resets}</span>
          <span>仅统计工具已报告的 tokens{totals.partial && '，部分记录缺失'}。— 表示未知。</span>
        </div>
      </details>}
      <div className="overflow-hidden rounded-control border border-line bg-surface">
        <div className={cn(columns, 'min-h-9 border-b border-line bg-inset text-copy-13 text-ink-2')}>
          <span>状态</span><span>任务</span><span className="hidden lg:block">版本</span>
          <span className="hidden sm:block">执行端</span><span className="hidden text-right md:block">更新时间</span>
        </div>
        {visible.length === 0 ? (
          <div className="flex flex-wrap items-center justify-center gap-2 py-12 text-sm text-ink-2" role="status">
            {tasks.length ? '没有匹配的任务' : '尚未派发任务'}
            {tasks.length > 0 && <Button variant="ghost" size="sm" onClick={() => select(null)}>清除筛选</Button>}
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {visible.map((task, idx) => {
              const meta = TASK_STATE_META[task.state];
              const open = expanded === task.id;
              const { title: label, role, rejected } = activity.get(task.id)!;
              const shortLabel = compactRunLabel(label, 28);
              const taskNo = visible.length - idx;
              return (
                <li key={task.id}>
                  <button ref={open ? selected : undefined} type="button" aria-expanded={open}
                    className={cn(columns, 'min-h-12 w-full text-left text-sm leading-5 hover:bg-inset focus-visible:-outline-offset-2', open && 'bg-inset')}
                    onClick={() => setExpanded(open ? null : task.id)}>
                    <span title={meta.hint} className="flex items-center gap-2 text-copy-13">
                      <span aria-hidden className={cn('size-2 shrink-0 rounded-full', dot[meta.tone])} />{meta.label}
                    </span>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 rounded bg-inset px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-ink-2">#{taskNo}</span>
                      <span title={role} className="shrink-0 rounded bg-hover px-1.5 py-0.5 text-xs text-ink-2">
                        {{lead:'Lead 决策', agent:'子 Agent', run:'实验运行'}[task.kind]}
                      </span>
                      <span className="truncate font-medium" title={label}>{shortLabel}</span>
                      {!!rejected.length && <span className="shrink-0 text-copy-13 text-orange">{rejected.length} 项被拒</span>}
                    </span>
                    <span className="hidden truncate font-mono text-copy-13 text-ink-2 lg:block">{task.node || '—'}</span>
                    <span className="hidden truncate text-copy-13 text-ink-2 sm:block">
                      {task.provider ? providerName[task.provider] : String(task.request.target || task.request.provider || '本地')}
                    </span>
                    <time className="hidden text-right text-copy-13 tabular-nums text-ink-2 md:block">{formatUnixTime(task.ended || task.started || task.created)}</time>
                    <ChevronRight aria-hidden className={cn('size-4 text-ink-3', open && 'rotate-90')} />
                  </button>
                  {open && <TaskDetails task={task} controls={props} select={select} />}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
