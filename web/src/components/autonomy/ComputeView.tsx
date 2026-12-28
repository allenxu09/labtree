import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, CircleStop, Inbox, ListChecks, Monitor, Pause, Play, Plus, Server, Square, X } from 'lucide-react';
import { computeOverview } from '../../autonomy/compute';
import { taskInstruction } from '../../autonomy/activity';
import { formatDuration, formatUnixTime, MISSION_STATE_META, TASK_STATE_META } from '../../autonomy/lineage';
import type { AutonomyIndexResponse, ControlAction, MissionSnapshot, TaskRow } from '../../autonomy/types';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { EmptyState, SectionTabs } from '../ui/controls';
import { ActionMenu } from '../ui/layers';
import { StatusPill } from '../ui/primitives';

interface Props {
  snapshot: MissionSnapshot;
  monitor?: ReactNode;
  index: AutonomyIndexResponse;
  isDemo: boolean;
  preview: boolean;
  onTask: (id: string) => void;
  onControl: (action: ControlAction, scope?: { node?: string | null; task?: string | null }) => void;
  onDispatch: () => void;
  onStart: () => Promise<unknown>;
}

type Overview = ReturnType<typeof computeOverview>;
const hours = (n: number | null) => n == null ? '未知' : n > 0 && n < 0.01 ? '<0.01' : n.toFixed(2);
const usd = (n: number | null) => n == null ? '未知' : n > 0 && n < 0.01 ? '<$0.01' : '$' + n.toFixed(2);

export function ComputeView({ snapshot, monitor, index, isDemo, preview, onTask, onControl, onDispatch, onStart }: Props) {
  const { mission } = snapshot;
  const { state, spec } = mission;
  const limits = spec.limits;
  const [now, setNow] = useState(() => Date.now() / 1000);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const controllable = !preview && !['draft', 'discussion', 'completed', 'stopped'].includes(state);
  useEffect(() => {
    if (isDemo || !controllable) return;
    setNow(Date.now() / 1000);
    const timer = window.setInterval(() => setNow(Date.now() / 1000), 15000);
    return () => window.clearInterval(timer);
  }, [isDemo, controllable, mission.id]);
  const data = useMemo(() => computeOverview(snapshot, index, now), [snapshot, index, now]);
  const scheduling = !preview && spec.mode !== 'manual' && (state === 'active' || state === 'waiting');
  const offline = !isDemo && scheduling && index.worker?.running === false;
  const canDispatch = scheduling && state === 'active' && !spec.ideas_only && data.machines.some(m => m.target.commands.length);
  const expired = !isDemo && data.deadline != null && now >= data.deadline;
  const exhausted = limits.runs != null && (snapshot.usage.round_tasks?.runs ?? 0) >= limits.runs;
  const worker = index.worker?.running;
  const showQueue = controllable || data.queue.length > 0 || data.history.length > 0;
  const configuredMachines = data.machines.filter(m=>m.devices.length || m.target.commands.length || m.target.evaluators.length);
  const gpu = limits.gpus>0 || data.gpuCount>0 || !!data.hours || data.machines.some(m=>m.devices.length);
  const completed = data.history.filter(r=>r.task.state==='done').length;
  const priceWarning = limits.cost_usd!=null && data.committedCost!=null && data.committedCost>=limits.cost_usd;
  const warning = limits.gpu_hours != null && data.committed != null && data.committed >= limits.gpu_hours;

  async function start() {
    setStarting(true);
    setError('');
    try { await onStart(); }
    catch (err) { setError(err instanceof Error ? err.message : '启动调度器失败'); }
    finally { setStarting(false); }
  }

  return <section aria-label="算力" className="@container mx-auto grid max-w-[1320px] grid-cols-1 gap-5 px-4 pt-5 pb-8 text-copy-13 tabular-nums sm:px-6">
    {monitor && <section aria-label="项目 GPU 监控" className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-heading-14">项目 GPU</h2>
        {!configuredMachines.some(m=>m.devices.length && m.target.commands.length) &&
          <span className="rounded bg-hover-2 px-2 py-0.5 text-xs text-ink-2" title="未授权工作台向 GPU 派发运行">仅监控</span>}
      </div>
      {monitor}
    </section>}
    <header className="flex flex-wrap items-center gap-2">
      <div className="mr-auto grid min-w-0 gap-1">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-heading-14">当前目标的任务</h1>
          {controllable && <StatusPill tone={isDemo || worker == null ? 'neutral' : worker ? 'green' : 'orange'}>
            {isDemo ? '示例 · 不执行任务' : worker == null ? '调度器状态未知' : worker ? '调度器在线' : '调度器离线'}
          </StatusPill>}
        </div>
        <div className="flex flex-wrap gap-x-2 text-copy-13 text-ink-2">
          <span>{state==='discussion' ? '讨论中，尚未启动运行' : spec.mode === 'manual' ? '手动记录' : MISSION_STATE_META[state].label}</span>
          {mission.round != null && mission.round > 0 && <span>第 {mission.round} 轮</span>}
          {data.deadline != null && controllable && <span className={expired ? 'text-orange' : ''}>
            {expired ? '本轮已到期' : '本轮截止'} {formatUnixTime(data.deadline)}
          </span>}
          {showQueue && limits.runs!==0 && snapshot.usage.round_tasks && <span className={exhausted ? 'text-orange' : ''}>
            本轮实验 {snapshot.usage.round_tasks.runs} / {limits.runs ?? '不限'}{exhausted && ' · 额度已用完'}
          </span>}
        </div>
      </div>
      {scheduling && <Button variant="outline" onClick={() => onControl('pause')}><Pause size={14}/>暂停派发</Button>}
      {state === 'paused' && <Button variant="outline" onClick={() => onControl('resume')}><Play size={14}/>恢复派发</Button>}
      {canDispatch && <Button disabled={expired || exhausted} variant={offline ? 'outline' : 'default'} onClick={onDispatch}><Plus size={15}/>新建运行</Button>}
      {controllable && spec.mode !== 'manual' && <ActionMenu label="控制当前目标" items={[
        ...(scheduling ? [
          { label: '等待在途任务结束', icon: <Pause size={15}/>, onClick: () => onControl('drain') },
          { label: '完成队列后结束', icon: <ListChecks size={15}/>, onClick: () => onControl('finish') },
        ] : []),
        { label: '请求停止目标', icon: <Square size={15}/>, onClick: () => onControl('stop') },
        { label: '紧急终止目标', icon: <CircleStop size={15} className="text-red"/>, onClick: () => onControl('emergency') },
      ]}/>}
    </header>
    {offline && data.queue.length>0 && <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3 py-2">
      <span>启动调度器后，本项目所有已启用目标的排队任务都可能开始执行。</span>
      <Button size="sm" disabled={starting} onClick={start}>{starting ? '启动中…' : '启动项目调度器'}</Button>
      {error && <p role="alert" className="w-full text-red">{error}</p>}
    </div>}
    {data.unknown > 0 && <div role="status" className="flex items-start gap-2 rounded-control bg-orange-tint px-3 py-2 text-orange">
      <AlertTriangle size={15} className="mt-0.5"/>
      <p>{data.unknown} 项任务状态未知，仍占用调度额度。请先核实原作业，确认退出后再对账，避免重复启动。</p>
    </div>}

    {showQueue && <div>
      <dl className={cn("grid grid-cols-2 gap-y-4 rounded-card border border-line py-3",gpu&&"@3xl:grid-cols-4")}>
        <Metric label="并发占用" value={`${data.occupied} / ${data.parallel}`} detail={`${data.waiting} 项排队或暂缓`}/>
        {gpu?<><Metric label="GPU 占用 / 上限" value={`${data.gpuCount} / ${limits.gpus}`} detail="当前目标分配的设备" className="border-l"/>
        <Metric label="本轮 GPU 小时" className="@3xl:border-l" value={`${hours(data.roundHours)}${limits.gpu_hours == null ? '' : ' / ' + limits.gpu_hours}`}
          detail={`含预留 ${hours(data.committed)}${warning ? ' · 已达上限' : ''}`} warning={warning}/>
        <Metric label="本轮 GPU 估算" className="border-l" warning={priceWarning}
          value={usd(data.roundCost)+(limits.cost_usd==null?'':' / '+usd(limits.cost_usd))}
          detail={data.committedCost==null?'缺少原单价或用时':'含预留 '+usd(data.committedCost)+(priceWarning?' · 已达上限':'')}/>
        </>:<Metric label="已完成任务" className="border-l" value={String(completed)} detail={'共 '+data.history.length+' 项已结束'}/>}
      </dl>
      {gpu&&<p className="mt-2 text-xs text-ink-3">目标累计 {hours(data.hours)} GPU 小时，按领取任务时的单价估算 {usd(data.cost)}。不含整机租期和空闲费用。{data.unknown > 0 && '未知任务暂按占用至今估算。'}</p>}
    </div>}
    {(!monitor || configuredMachines.length>0) && <Machines machines={monitor ? configuredMachines : data.machines} onTask={onTask}/>}
    {showQueue && <Queue key={mission.id} data={data} isDemo={isDemo} onTask={onTask} onControl={onControl} controllable={controllable} now={now}/>}
  </section>;
}

function Metric({ label, value, detail, className, warning }: {
  label: string; value: string; detail: string; className?: string; warning?: boolean;
}) {
  return <div className={cn('min-w-0 px-3 @xl:px-4', className)}>
    <dt className="text-xs text-ink-2">{label}</dt>
    <dd className="my-1 text-heading-18 [overflow-wrap:anywhere]">{value}</dd>
    <dd className={cn('text-xs', warning ? 'text-orange' : 'text-ink-3')}>{detail}</dd>
  </div>;
}

function Machines({ machines, onTask }: { machines: Overview['machines']; onTask: Props['onTask'] }) {
  return <section className="min-w-0">
    <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 className="text-heading-14">可调度的机器</h2>
      {machines.some(m=>m.devices.length>0)&&<span className="text-xs text-ink-3">仅显示 LabTree 租约，未见租约的设备仍可能被外部任务占用。</span>}
    </div>
    <ul className="divide-y divide-line rounded-card border border-line">
      {!machines.length && <li className="p-3 text-ink-2">暂无已登记的机器。</li>}
      {machines.map(({ name, host, devices, target }) => {
        const Icon = target.remote ? Server : Monitor;
        return <li key={name} className="grid items-start gap-x-5 gap-y-2 px-3 py-3 @3xl:grid-cols-[minmax(8rem,18%)_1fr_auto] @xl:px-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-medium"><Icon size={15}/><span className="truncate" title={name}>{name}</span></div>
            <div className="mt-1 text-xs text-ink-2 [overflow-wrap:anywhere]">{target.remote ? 'SSH · ' + (host ?? '主机未知') : '本机'}</div>
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap gap-1.5">
              {!devices.length && <span className="text-ink-2">CPU</span>}
              {devices.map(device => {
                const label = <>
                  <code className="text-ink [overflow-wrap:anywhere]">{device.id}</code>
                  {device.reserved && <span>已预留</span>}
                  {(!device.reserved || device.leased) && <span>{device.status}</span>}
                  {device.since != null && <span className="text-ink-3">自 {formatUnixTime(device.since)}</span>}
                </>;
                const style = cn('inline-flex max-w-full flex-wrap items-center gap-x-2 rounded-chip border border-line px-2 py-1 text-xs text-ink-2',
                  device.task && 'bg-accent-tint text-accent-ink hover:underline', device.task?.state === 'unknown' && 'bg-orange-tint text-orange');
                return device.task ? <button key={device.id} className={style} title={device.task.id} onClick={() => onTask(device.task!.id)}>{label}</button>
                  : <span key={device.id} className={style}>{label}</span>;
              })}
            </div>
            <p className="mt-1.5 text-xs text-ink-2 [overflow-wrap:anywhere]">命令 {target.commands.join('、') || '未授权'}
              {!!target.evaluators.length && ` · 评测器 ${target.evaluators.join('、')}`}</p>
          </div>
          {!!devices.length && <span className="text-xs text-ink-2">{target.hourly_rate == null ? '单价未知' : `$${target.hourly_rate} / GPU 小时`}</span>}
        </li>;
      })}
    </ul>
  </section>;
}

const columns = 'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 @xl:px-4 @3xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_9rem_5.5rem]';

function Queue({ data, now, onTask, onControl, controllable, isDemo }: Pick<Props, 'onTask' | 'onControl' | 'isDemo'> & {
  data: Overview; now: number; controllable: boolean;
}) {
  const [selected, setSelected] = useState<string>();
  const tab = selected ?? (data.queue.length || !data.history.length ? 'queue' : 'history');
  const [limit, setLimit] = useState(50);
  const current = tab === 'queue';
  const rows = current ? data.queue : data.history;
  return <section aria-label="任务队列" className="min-w-0">
    <SectionTabs label="运行状态" value={tab} onChange={value => { setSelected(value); setLimit(50); }} options={[
      { value: 'queue', label: `当前队列 ${data.queue.length}` },
      { value: 'history', label: `已结束 ${data.history.length}` },
    ]}/>
    {!rows.length && <EmptyState icon={<Inbox size={18}/>}>{current ? '当前没有排队或在途任务' : '还没有已结束的任务'}</EmptyState>}
    {!!rows.length && <div className={cn(columns, 'hidden bg-inset py-2 text-xs text-ink-2 @3xl:grid')}>
      <span>状态与任务</span><span>运行位置与用量</span><span>时间</span><span className="text-right">操作</span>
    </div>}
    <ol className="divide-y divide-line">
      {rows.slice(0, limit).map(row => {
        const { task, target, requested, usage, deps } = row;
        const reason = isDemo && task.state === 'queued' ? task.summary || '示例任务不执行' : row.reason;
        const meta = TASK_STATE_META[task.state];
        const instruction = taskInstruction(task);
        const run = task.kind === 'run';
        const title = run ? String(task.request.command || instruction || '实验') : task.kind === 'lead' ? 'Lead' : 'Agent';
        const seed = (task.request.params as Record<string, unknown> | undefined)?.seed;
        const location = run ? target || '机器未记录' : task.provider || String(task.request.provider || '工具待定');
        const hardware = task.devices.length ? 'GPU ' + task.devices.join('、') : requested ? `申请 ${requested} 张 GPU` : 'CPU';
        const elapsed = task.started == null ? null : (task.ended ?? (current ? now : NaN)) - task.started;
        return <li key={task.id} className={cn(columns, 'py-2.5 hover:bg-inset')}>
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <StatusPill tone={meta.tone}>{task.state === 'unknown' ? '状态未知' : meta.label}</StatusPill>
              <button className="truncate font-medium hover:underline" title={instruction || task.id} onClick={() => onTask(task.id)}>
                {title}{seed != null && ` · seed ${String(seed)}`}{task.node && ` · ${task.node}`}
              </button>
            </div>
            <button className="mt-0.5 block max-w-full truncate font-mono text-xs text-ink-3 hover:underline" onClick={() => onTask(task.id)}>{task.id}</button>
          </div>
          <div className="col-start-1 min-w-0 text-ink-2 @3xl:col-auto">
            <p className="truncate" title={location}>{location}{run && ` · ${hardware}`}</p>
            {!!task.devices.length && <p className="text-xs text-ink-3">{hours(usage.hours)} GPU 小时 · 估算 {usd(usage.cost)}{task.usage?.gpu_hourly_usd!=null?' · $'+task.usage.gpu_hourly_usd+'/卡时':''}</p>}
          </div>
          <div className="col-start-1 flex flex-wrap gap-x-2 text-xs text-ink-2 @3xl:col-auto @3xl:block">
            <p>{current && task.started == null ? '已等 ' + formatDuration(Math.max(0, now - task.created))
              : task.started == null ? '未启动' : '用时 ' + formatDuration(elapsed)}</p>
            {current && task.deadline != null && <p>截止 {formatUnixTime(task.deadline)}</p>}
            {!current && <p>结束 {formatUnixTime(task.ended)}</p>}
          </div>
          <div className="col-start-2 row-start-1 justify-self-end @3xl:col-auto @3xl:row-auto">
            {current && controllable
              ? <TaskControl task={task} onControl={onControl}/>
              : <Button variant="ghost" size="sm" onClick={() => onTask(task.id)}>详情</Button>}
          </div>
          {task.state === 'unknown' && task.summary && <p className="col-span-full line-clamp-2 text-xs text-orange [overflow-wrap:anywhere]">{task.summary}</p>}
          {(reason || deps.length > 0) && <div className="col-span-full flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-2 [overflow-wrap:anywhere]">
            {reason && <span>{reason}</span>}
            {deps.map(dep => dep.state ? <button key={dep.id} className="text-accent-ink hover:underline" onClick={() => onTask(dep.id)}>
              依赖 {dep.id} · {TASK_STATE_META[dep.state].label}
            </button> : <span key={dep.id}>依赖 {dep.id} · 未找到</span>)}
          </div>}
        </li>;
      })}
    </ol>
    {limit < rows.length && <Button className="mt-2" variant="outline" size="sm" onClick={() => setLimit(limit + 50)}>显示更多</Button>}
  </section>;
}

function TaskControl({ task, onControl }: { task: TaskRow; onControl: Props['onControl'] }) {
  const act = (action: ControlAction) => onControl(action, { task: task.id });
  if (task.state === 'unknown') return <Button size="sm" variant="outline" onClick={() => act('reconcile')}>核实对账</Button>;
  if (task.state === 'killing') return <span className="text-xs text-ink-3">等待退出</span>;
  const held = task.state === 'held';
  const queued = held || task.state === 'queued';
  return <ActionMenu label={`控制任务 ${task.id}`} items={queued ? [
    { label: held ? '恢复排队' : '暂缓派发', icon: held ? <Play size={14}/> : <Pause size={14}/>, onClick: () => act(held ? 'resume' : 'pause') },
    { label: '取消任务', icon: <X size={14}/>, onClick: () => act('stop') },
  ] : [
    ...(task.state === 'stopping' ? [] : [{ label: '请求停止', icon: <Square size={14}/>, onClick: () => act('stop') }]),
    { label: '紧急终止', icon: <CircleStop size={14} className="text-red"/>, onClick: () => act('emergency') },
  ]}/>;
}
