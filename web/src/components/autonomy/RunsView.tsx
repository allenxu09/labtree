import { runObservation, type Reference } from '../../autonomy/resultObservations';
import { gpuUsage } from '../../autonomy/compute';
import { useMemo, useState } from 'react';
import { AtSign, ChevronRight, File, FlaskConical, GitBranch, History, Inbox, ListChecks, Plus, Search, Table2 } from 'lucide-react';
import { firstMetric, metricName, metricValue, taskInstruction, taskResult } from '../../autonomy/activity';
import { formatDuration, formatUnixTime, TASK_STATE_META } from '../../autonomy/lineage';
import { matchingRuns, runIndex, runStatus, runSteps, type RunRecord } from '../../autonomy/runs';
import type { AutonomyNode, MissionSnapshot, ScoreBody, TaskRow, TaskState } from '../../autonomy/types';
import { cn } from '../../lib/utils';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { EmptyState, Input, SelectField } from '../ui/controls';
import { Surface } from '../ui/layers';
import { StatusPill } from '../ui/primitives';
import type { OrchestratePreset } from './OrchestratePanel';

interface Props {
  snapshot: MissionSnapshot;
  nodes: AutonomyNode[];
  isDemo: boolean;
  preview: boolean;
  workerRunning: boolean;
  initialRun: string | null;
  onSelectRun: (id: string | null) => void;
  onTask: (id: string) => void;
  onNode: (id: string) => void;
  onArtifacts: (run: string) => void;
  onEvaluation: () => void;
  onDispatch: (preset: OrchestratePreset) => void;
  onLegacy?: () => void;
  onReference: Reference;
}

const columns = 'grid grid-cols-[minmax(0,1fr)_auto_14px] @xl:grid-cols-[minmax(0,1fr)_108px_28%_14px] @4xl:grid-cols-[minmax(0,1.4fr)_108px_minmax(0,1fr)_minmax(0,1fr)_108px_14px] items-center gap-3 px-3 @xl:px-4';
const link = 'text-left text-accent-ink underline-offset-2 hover:underline';
const sourceNames: Record<string, string> = { human: '人工', program: '自动评测', evaluator: '评测器', agent: 'Agent' };
const scoreSource = (score: ScoreBody) => score.origin ? sourceNames[score.origin] ?? score.origin : '来源未记录';
const versionName = (run: RunRecord) => run.version?.title || run.task.node || '未关联方案';
const commandName = (run: RunRecord) => String(run.params.benchmark || run.task.request.command || '未记录命令') +
  (run.params.seed == null ? '' : ' · seed ' + run.params.seed);

function duration(task: TaskRow) {
  if (task.started == null || task.ended == null) return '—';
  const seconds = task.ended - task.started;
  return seconds >= 0 && seconds < 1 ? Math.round(seconds * 1000) + ' ms' : formatDuration(seconds);
}

function RunStatus({ state }: { state: TaskState }) {
  return <StatusPill tone={TASK_STATE_META[state].tone}>{runStatus(state)}</StatusPill>;
}

function RunSummary({ run }: { run: RunRecord }) {
  const { task, scores } = run;
  const score = scores[0]?.body;
  const summary = score ? firstMetric(score) || score.text : task.state === 'done' ? '未登记评测' : task.summary || '—';
  return <span className="block min-w-0">
    <span className="block truncate" title={summary}>{summary}</span>
    <span className="block truncate text-xs text-ink-3">
      {score && scoreSource(score)}
      {score?.passes === false && <span className="text-orange"> · 未过门槛</span>}
      {scores.length > 1 && ` · 共 ${scores.length} 条`}
    </span>
  </span>;
}

export function RunsView(props: Props) {
  const { snapshot, nodes, initialRun, onSelectRun, onDispatch, onEvaluation, onLegacy, isDemo, workerRunning } = props;
  const [version, setVersion] = useState('*');
  const [state, setState] = useState('*');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(50);
  const data = useMemo(() => runIndex(snapshot, nodes), [snapshot, nodes]);
  const active = initialRun ? data.runs.get(initialRun) : undefined;
  const matches = useMemo(() => matchingRuns(data.ordered, version, state, query), [data, version, state, query]);
  const { mission } = snapshot;
  const versions = new Map(nodes.map(n => [n.id, n.title]));
  const states = new Set<TaskState>();
  for (const run of data.ordered) {
    const id = run.task.node ?? '';
    if (!versions.has(id)) versions.set(id, versionName(run));
    states.add(run.task.state);
  }
  const canDispatch = !props.preview && mission.state === 'active' && mission.spec.mode !== 'manual' && !mission.spec.ideas_only;
  const offline = !isDemo && !workerRunning && states.has('queued');

  return <section aria-label="实验" className="@container mx-auto max-w-[1440px] px-4 pt-5 pb-8 text-copy-13 tabular-nums sm:px-6">
    <header className="mb-4 flex flex-wrap items-center gap-2">
      <h1 className="text-heading-18">实验</h1>
      {isDemo && <Badge>示例数据</Badge>}
      <span className="mr-auto text-ink-2">{data.runs.size} 次运行</span>
      {onLegacy && <Button variant="ghost" onClick={onLegacy}><History size={15}/>历史实验记录</Button>}
      <Button variant="outline" onClick={onEvaluation}><Table2 size={15}/>评测矩阵</Button>
      {canDispatch && <Button onClick={() => onDispatch({ kind: 'run', node: nodes.find(n => n.id === version)?.id })}>
        <Plus size={15}/>新建运行
      </Button>}
    </header>
    {offline && <p className="mb-3 text-orange">项目调度器未启动，排队中的实验暂时不会执行。</p>}
    {!!data.runs.size && <div className="mb-3 flex flex-wrap items-center gap-2">
      <div className="relative w-full @xl:w-64">
        <Search size={15} aria-hidden className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3"/>
        <Input aria-label="搜索运行" type="search" className="pl-9! sm:h-8!" placeholder="搜索运行、命令、seed 或实验组…"
          value={query} onChange={e => { setQuery(e.target.value); setLimit(50); }}/>
      </div>
      <SelectField label="方案版本" className="min-w-0 max-w-full @xl:max-w-60" value={version}
        options={[{ value: '*', label: '全部方案版本' }, ...Array.from(versions, ([value, label]) => ({ value, label }))]}
        onChange={id => { setVersion(id); setLimit(50); }}/>
      <SelectField label="运行状态" value={state} options={[{ value: '*', label: '全部状态' },
        ...(Object.keys(TASK_STATE_META) as TaskState[]).filter(s => states.has(s) || state === s)
          .map(value => ({ value, label: runStatus(value) }))]} onChange={id => { setState(id); setLimit(50); }}/>
      <span role="status" className="ml-auto text-ink-2">{matches.length === data.runs.size ? matches.length : `${matches.length} / ${data.runs.size}`} 次运行</span>
    </div>}
    <div className="overflow-hidden rounded-control border border-line bg-surface">
      {matches.length ? <>
        <div aria-hidden className={cn(columns, 'min-h-9 border-b border-line bg-inset text-ink-2')}>
          <span>方案版本 / 运行</span><span>状态</span>
          <span className="hidden @4xl:block">命令 / 实验组</span>
          <span className="hidden @xl:block">结果 / 最近评测</span>
          <span className="hidden text-right @4xl:block">创建时间 / 用时</span>
        </div>
        <ul className="divide-y divide-line">
          {matches.slice(0, limit).map(run => {
            const { task, files, group } = run;
            const attempt = run.attempts.indexOf(task);
            return <li key={task.id}>
              <button type="button" aria-haspopup="dialog" aria-expanded={initialRun === task.id}
                className={cn(columns, 'w-full py-2.5 text-left hover:bg-inset focus-visible:-outline-offset-2 aria-expanded:bg-accent-tint')}
                onClick={() => onSelectRun(task.id)}>
                <span className="grid min-w-0 gap-0.5">
                  <span className="truncate font-medium" title={versionName(run)}>{versionName(run)}</span>
                  <span className="flex min-w-0 items-center gap-2 text-xs text-ink-3">
                    <code className="truncate">{task.id}</code>
                    {attempt > 0 && <span className="shrink-0">续跑 {attempt}</span>}
                    {!!files.length && <span className="flex items-center gap-1" aria-label={`${files.length} 个成果`}><File size={12}/>{files.length}</span>}
                  </span>
                  <span className="truncate text-xs text-ink-2 @4xl:hidden">{commandName(run)} · {formatUnixTime(task.created)}</span>
                  <span className="text-xs @xl:hidden"><RunSummary run={run}/></span>
                </span>
                <RunStatus state={task.state}/>
                <span className="hidden min-w-0 @4xl:block">
                  <span className="block truncate" title={commandName(run)}>{commandName(run)}</span>
                  <span className="block truncate text-xs text-ink-3">{group?.body.name || String(task.request.target || '单次运行')}</span>
                </span>
                <span className="hidden min-w-0 @xl:block"><RunSummary run={run}/></span>
                <span className="hidden text-right text-ink-2 @4xl:block">
                  <time>{formatUnixTime(task.created)}</time>
                  <span className="block text-xs text-ink-3">{duration(task)}</span>
                </span>
                <ChevronRight size={14} className="text-ink-3" aria-hidden/>
              </button>
            </li>;
          })}
        </ul>
      </> : data.runs.size ? <EmptyState icon={<Search size={18}/>} action={
        <Button variant="outline" size="sm" onClick={() => { setQuery(''); setState('*'); setVersion('*'); }}>清除筛选</Button>
      }>没有符合条件的运行</EmptyState> : <EmptyState icon={<FlaskConical size={18}/>}>当前目标还没有实验运行记录。</EmptyState>}
    </div>
    {matches.length > limit && <Button variant="outline" className="mt-3" onClick={() => setLimit(limit + 50)}>显示更多</Button>}

    <Surface sheet title="运行详情" open={initialRun != null} onClose={() => onSelectRun(null)}>
      {active ? <RunDetails key={active.task.id} run={active} data={data} actions={props}/> :
        <EmptyState icon={<Inbox size={18}/>} action={<Button variant="outline" onClick={() => onSelectRun(null)}>返回运行列表</Button>}>
          当前目标中找不到这条运行记录。
        </EmptyState>}
    </Surface>
  </section>;
}

const stepTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  second: '2-digit', fractionalSecondDigits: 3, hour12: false,
});

function RunDetails({ run, data, actions }: { run: RunRecord; data: ReturnType<typeof runIndex>; actions: Props }) {
  const { task, group, params, attempts, files, scores, version } = run;
  const spend = gpuUsage(task,Date.now()/1000);
  const { onTask, onNode, onArtifacts, onEvaluation, onSelectRun, onReference } = actions;
  const { request } = task;
  const protocol = typeof request.protocol === 'string' ? data.references.get(request.protocol) : undefined;
  const inputs: string[] = Array.isArray(request.inputs) ? request.inputs : [];
  const after: string[] = Array.isArray(request.after) ? request.after : [];
  const ask = task.state === 'unknown' ? '请列出核实这次运行状态所需的证据，先不要重跑。'
    : task.state === 'failed' ? '请分析这次运行的失败原因，建议下一步验证。' : '请根据这次运行的证据分析结果，建议下一步验证。';
  function taskLink(id: string) {
    if (!data.tasks.has(id)) return <code>{id}</code>;
    return <button className={cn(link, 'block font-mono')} onClick={() => data.runs.has(id) ? onSelectRun(id) : onTask(id)}>{id}</button>;
  }

  return <div className="min-h-0 space-y-4 overflow-auto overscroll-contain p-4 text-copy-13 tabular-nums [overflow-wrap:anywhere]">
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <RunStatus state={task.state}/><code className="select-all text-xs">{task.id}</code>
        {run.round != null && <span className="text-xs text-ink-3">第 {run.round} 轮</span>}
      </div>
      {version ? <button className={cn(link, 'inline-flex items-center gap-1.5 text-sm font-medium')} onClick={() => onNode(version.id)}>
        <GitBranch size={15}/>{version.title}
      </button> : <p>{versionName(run)}</p>}
      {group ? <p className="text-ink-2">{commandName(run)} · {group.body.name}</p> : taskInstruction(task) && <p className="max-h-40 overflow-auto whitespace-pre-wrap text-ink-2">{taskInstruction(task)}</p>}
      {task.summary && !(task.state==='done' && scores.length && task.summary.startsWith('Measured ')) && <p className={cn('max-h-48 overflow-auto whitespace-pre-wrap',
        task.state === 'failed' && 'text-red', task.state === 'unknown' && 'text-orange')}>{taskResult(task)}</p>}
      {task.state === 'unknown' && <p className="text-orange">请先核实原作业是否退出，避免重复启动。</p>}
      <div className="flex flex-wrap gap-2 pt-1">
        <Button size="sm" onClick={() => { onSelectRun(null); onReference([task.id], ask, runObservation(run)); }}><AtSign size={14}/>引用到 Lead</Button>
        <Button size="sm" variant="outline" onClick={() => onTask(task.id)}><ListChecks size={14}/>任务详情</Button>
        <Button size="sm" variant="outline" disabled={!files.length} onClick={() => onArtifacts(task.id)}><File size={14}/>成果 {files.length}</Button>
      </div>
      {!!files.length && <button className={cn(link, 'line-clamp-2 text-xs')} onClick={() => onArtifacts(task.id)}>
        {files.map(f => f.body.label || f.body.name).join('、')}
      </button>}
    </div>

    {attempts.length > 1 && <section className="border-t border-line pt-4">
      <h3 className="mb-1 text-heading-14">断点续跑</h3>
      {attempts.map((attempt, i) => <button key={attempt.id} type="button" aria-current={attempt.id === task.id ? 'step' : undefined}
        disabled={attempt.id === task.id} onClick={() => onSelectRun(attempt.id)}
        className="flex w-full items-center gap-2 rounded-control px-2 py-2 text-left enabled:hover:bg-hover aria-current:bg-accent-tint">
        <span className="shrink-0 text-xs text-ink-2">{i ? '续跑 ' + i : '首次'}</span>
        <code className="min-w-0 flex-1 truncate text-xs">{attempt.id}</code>
        <RunStatus state={attempt.state}/>
      </button>)}
    </section>}

    <section className="space-y-3 border-t border-line pt-3">
      <div className="flex items-center justify-between">
        <h3 className="text-heading-14">评测记录 · {scores.length}</h3>
        <Button size="sm" variant="ghost" onClick={onEvaluation}><Table2 size={14}/>评测矩阵</Button>
      </div>
      {scores.map(({ id, source, created, body }) => {
        const proto = data.references.get(body.protocol)?.body;
        return <div key={id} className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium">{proto?.name || body.protocol}</span>
            {body.passes != null && <StatusPill tone={body.passes ? 'green' : 'orange'}>{body.passes ? '通过门槛' : '未过门槛'}</StatusPill>}
          </div>
          <div className="text-xs text-ink-3">{scoreSource(body)} · {source} · {formatUnixTime(created)}</div>
          <div className="text-xs text-ink-2">{[proto?.dataset, proto?.dataset_version, proto?.split, body.protocol].filter(Boolean).join(' · ')}</div>
          {!!Object.keys(body.values).length && <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-1.5 rounded-control bg-inset p-2.5">
            {Object.entries(body.values).map(([key, value]) => <div key={key} className="contents">
              <dt className="text-ink-2">{metricName(key)}</dt>
              <dd className="text-right font-medium" title={String(value)}>{metricValue(key, value)}</dd>
            </div>)}
          </dl>}
          {body.text && <p className="whitespace-pre-wrap">{body.text}</p>}
          <code className="block select-all text-xs text-ink-3">{id}</code>
        </div>;
      })}
      {!scores.length && <p className="text-ink-3">本次运行尚无评测记录。</p>}
    </section>

    <section className="space-y-3 border-t border-line pt-4">
      <h3 className="text-heading-14">运行配置</h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 [&>dt]:text-ink-3">
        {group && <><dt>实验组</dt><dd>{group.body.name}<code className="block text-xs text-ink-3">{group.id}</code></dd></>}
        <dt>来源</dt><dd>{task.origin === 'human' ? '用户' : task.origin ? taskLink(task.origin) : '未记录'}</dd>
        <dt>执行命令</dt><dd className="font-mono">{String(request.command || '未记录')}</dd>
        <dt>运行机器</dt><dd>{String(request.target || '未记录')}</dd>
        <dt>设备</dt><dd>{task.devices.length ? 'GPU ' + task.devices.join('、') :
          Number(request.gpus) > 0 ? `申请 ${request.gpus} 张 GPU` : 'CPU'}</dd>
        {!!task.devices.length&&<><dt>GPU 费用估算</dt><dd>{spend.cost==null?'未知':'$'+spend.cost.toFixed(4)+' · 每卡时 $'+task.usage.gpu_hourly_usd}</dd></>}
        {params.seed!=null&&<><dt>随机种子</dt><dd>{String(params.seed)}</dd></>}
        {request.protocol != null && <><dt>指定协议</dt><dd>{protocol?.body.name} <code>{String(request.protocol)}</code></dd></>}
        {request.idea != null && <><dt>想法 ID</dt><dd><code>{String(request.idea)}</code></dd></>}
        {!!inputs.length && <><dt>输入</dt><dd className="space-y-1.5">{inputs.map(id => {
          const event = data.references.get(id);
          return <div key={id}>
            {event?.kind === 'checkpoint' && <p>{event.body.name} · {event.body.version}</p>}
            {event?.kind === 'artifact' && <button className={link} onClick={() => onArtifacts(event.body.run)}>{event.body.label || event.body.name}</button>}
            <code className="block select-all text-xs">{id}</code>
          </div>;
        })}</dd></>}
        {!!after.length && <><dt>前置任务</dt><dd>{after.map(id => <div key={id}>{taskLink(id)}</div>)}</dd></>}
        <dt>代码版本</dt><dd className="select-all font-mono text-xs">{task.revision || task.final_revision || '未记录'}</dd>
        {request.timeout != null && <><dt>请求超时</dt><dd>{formatDuration(Number(request.timeout))}</dd></>}
        {task.deadline != null && <><dt>截止时间</dt><dd>{formatUnixTime(task.deadline)}</dd></>}
        {task.exit_code != null && <><dt>退出码</dt><dd>{task.exit_code}</dd></>}
        {task.ended != null && task.started != null && <><dt>执行用时</dt><dd>{duration(task)}</dd></>}
      </dl>
      {!!Object.keys(params).length && <details><summary className="cursor-pointer text-ink-2">运行参数</summary><pre className="max-h-64 overflow-auto rounded-control bg-inset p-3 text-xs whitespace-pre-wrap">{JSON.stringify(params, null, 2)}</pre></details>}
    </section>

    <section className="border-t border-line pt-4">
      <h3 className="mb-2 text-heading-14">运行过程</h3>
      <ol>{runSteps(run).map(({ at, label }, i) => <li key={i} className="flex flex-wrap items-center gap-x-2 py-1.5">
        <time className="font-mono text-xs text-ink-3">{stepTime.format(at * 1000)}</time>{label}
      </li>)}</ol>
    </section>
  </div>;
}
