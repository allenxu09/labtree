import { useMemo, useState } from 'react';
import { ChevronRight, Pause, Play, Square } from 'lucide-react';
import { firstMetric, goalStream, taskInstruction, taskResult } from '../../autonomy/activity';
import type { AutonomyClient } from '../../autonomy/client';
import { buildNodeSummaries, compactVersion, formatUnixTime, groupMajorVersions, isPendingTask, MISSION_STATE_META, parseStructuredPoints, runProgress, shortGoalTitle, TASK_STATE_META } from '../../autonomy/lineage';
import type { AutonomyCommand, AutonomyNode, ControlAction, DecisionBody, JournalEvent, MissionSnapshot, TaskContextResponse } from '../../autonomy/types';
import type { Conversations } from '../../autonomy/useConversations';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { StatusPill } from '../ui/primitives';
import { providerName } from './ActionForm';
import { AgentStreamSheet, QuickMessage, taskProvider, turnTitle, type SendMessage } from './AgentStreamSheet';
import { Transcript } from './ExecutionBar';
import { LiveReply } from './LiveReply';
import { LiveRunBoard } from './LiveRunBoard';
import { MarkdownView } from './MarkdownView';
import { BriefDialog, PulseHighlights } from './PulseHighlights';
import { TaskControl } from './TaskControl';
import { RouteRequest } from './WorkPanel';
import { pickDistinctOutputRuns, runOutputLabel } from '../../autonomy/liveArtifacts';

interface Props {
  snapshot: MissionSnapshot;
  goalCode?: string;
  client: AutonomyClient | null;
  nodes: AutonomyNode[];
  manager?: Conversations;
  preview: boolean;
  workerRunning: boolean;
  lastVisitedSec: number;
  onMarkVisitedNow: () => void;
  onExecuteAction: (cmd: AutonomyCommand) => Promise<unknown>;
  onFetchReport: () => Promise<string>;
  onStart: (id: string) => void;
  onControl: (action: ControlAction, scope?: {task: string}) => void;
  onTask: (id: string) => void;
  onInspectContext?: (id: string) => Promise<TaskContextResponse>;
  onSendMessage?: SendMessage;
  onRun?: (id: string) => void;
  onJumpToNode: (id: string) => void;
  onViewExperiments?: (id: string, tab: 'overview'|'charts') => void;
  onEvaluations?: () => void;
}

function StructuredText({ text, maxItems }: { text: string; maxItems?: number }) {
  const { lead, items } = useMemo(() => parseStructuredPoints(text), [text]);
  if (!items.length) return <MarkdownView text={text} />;
  const shown = maxItems ? items.slice(0, maxItems) : items;
  return (
    <div className="space-y-2">
      {lead && <p className="text-sm font-medium leading-6 text-ink">{lead}</p>}
      <ol className="space-y-1.5">
        {shown.map(item => (
          <li key={item.num} className="flex items-start gap-2 text-copy-13 leading-6 text-ink-2">
            <span className="mt-0.5 shrink-0 rounded bg-hover-2 px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-ink">
              {item.num}
            </span>
            <span className="min-w-0 flex-1 break-words">{item.text}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function LeadSummary({ text, latest = false }: { text: string; latest?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const parsed = useMemo(() => parseStructuredPoints(text), [text]);
  if (parsed.items.length >= 2) {
    const cap = latest ? 3 : 2;
    const truncated = parsed.items.length > cap;
    return <>
      <StructuredText text={text} maxItems={expanded ? undefined : cap} />
      {truncated && <button className="w-fit text-copy-13 text-accent-ink hover:underline" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : `展开全部 ${parsed.items.length} 条`}</button>}
    </>;
  }
  const limit = latest ? 220 : 120;
  const maxLines = latest ? 3 : 2;
  const lines = text.split('\n').filter(l => l.trim()).slice(0, maxLines).join('\n');
  const firstSentence = lines.indexOf('。');
  const preview = !latest && firstSentence >= 16 && firstSentence <= limit
    ? lines.slice(0, firstSentence + 1)
    : lines.length > limit ? lines.slice(0, limit).trimEnd() : lines;
  if (preview === text.trim()) return <MarkdownView text={text}/>;
  return <>
    <MarkdownView text={expanded ? text : preview + (preview.endsWith('。') ? '' : '…')}/>
    <button className="w-fit text-copy-13 text-accent-ink hover:underline" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '展开全文'}</button>
  </>;
}

export function PulseView({
  snapshot, goalCode, client, nodes, manager, preview, workerRunning, lastVisitedSec, onMarkVisitedNow,
  onExecuteAction, onFetchReport, onStart, onControl, onTask, onInspectContext, onSendMessage, onRun, onJumpToNode, onViewExperiments, onEvaluations,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [selected, setSelected] = useState<string>();
  const [visualRunId, setVisualRunId] = useState<string>('');
  const { mission, events, tasks } = snapshot;
  const { state, spec } = mission;
  const stream = useMemo(() => goalStream(snapshot), [snapshot]);
  const visualRuns = useMemo(() => pickDistinctOutputRuns(tasks), [tasks]);
  const featuredRun = visualRuns.find(r => r.id === visualRunId) ?? visualRuns[0] ?? null;
  const latestLeadId = useMemo(() => {
    for (let i = stream.length - 1; i >= 0; i--) {
      const item = stream[i];
      if ('task' in item && item.task.kind === 'lead') return item.task.id;
    }
    return '';
  }, [stream]);
  const opened = selected && stream.find(entry => 'task' in entry && entry.task.id === selected);
  const send = !preview && !['completed', 'stopped'].includes(state) ? onSendMessage : undefined;
  const { title, hasDetail } = shortGoalTitle(spec.goal);
  const status = MISSION_STATE_META[state];
  const routes = useMemo(() => Array.from(buildNodeSummaries(nodes, snapshot, lastVisitedSec).values()).reverse(),
    [nodes, snapshot, lastVisitedSec]);
  const pending = events.filter(e => e.kind === 'decision' && snapshot.pending.includes(e.id));
  const decisions = pending.filter(e => !manager || !e.body.assignment) as JournalEvent<DecisionBody>[];
  const active = tasks.filter(isPendingTask);
  const canPause = (state === 'active' || state === 'waiting') && spec.mode !== 'manual';
  const canStop = !['draft', 'completed', 'stopped', 'stopping'].includes(state) &&
    (state !== 'discussion' || active.length > 0);
  const canStart = state === 'draft' || (canPause && !workerRunning &&
    (spec.mode === 'autonomous' || active.some(t => t.state === 'queued')));

  async function reply(target: string, text: string) {
    if (busy || !text.trim()) return false;
    setBusy(true);
    setError(null);
    try {
      await onExecuteAction({ op: 'reply', target, text: text.trim(), state: 'resolved', results: [] });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交失败');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function openReport() {
    setReport('');
    try {
      setReport(await onFetchReport());
    } catch (err) {
      setReport('加载报告失败 ' + String(err));
    }
  }

  return <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-5 p-4 md:p-6">
    <header className="flex flex-wrap items-start gap-3">
      <div className="grid min-w-0 flex-1 basis-72 grid-cols-1 gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {goalCode && <span className="rounded-md bg-ink px-2 py-0.5 font-mono text-xs font-semibold text-surface">{goalCode}</span>}
          <h1 className="break-words text-heading-18">{title}</h1>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-copy-13 text-ink-2">
          <StatusPill tone={status.tone}>{status.label}</StatusPill>
          <StatusPill tone={spec.mode === 'autonomous' ? 'green' : 'neutral'}>
            {spec.mode === 'autonomous' ? '自主探索' : spec.mode === 'manual' ? '手动记录' : '半自动'}
          </StatusPill>
          {spec.providers[0] && <span>Lead · {providerName[spec.providers[0]]}</span>}
          {!!mission.round && <span>第 {mission.round} 轮</span>}
          <span>{status.desc}</span>
        </div>
        {hasDetail && <details className="text-copy-13 text-ink-2">
          <summary className="w-fit cursor-pointer font-medium hover:text-ink">展开目标明细</summary>
          <div className="mt-2 rounded-lg border border-line bg-surface p-3.5">
            <StructuredText text={spec.goal} />
          </div>
        </details>}
      </div>
      {!preview && <div className="flex flex-wrap gap-2">
        {canStart && <Button size="sm" onClick={() => onStart(mission.id)}>
          <Play size={14}/>{state === 'draft' ? '启动探索' : '启动项目队列'}
        </Button>}
        {canPause && <Button size="sm" variant="outline" onClick={() => onControl('pause')}><Pause size={14}/>暂停派发</Button>}
        {state === 'paused' && <Button size="sm" variant="outline" onClick={() => onControl('resume')}><Play size={14}/>恢复派发</Button>}
        {canStop && <Button size="sm" variant="outline" className="text-red" onClick={() => onControl('stop')}><Square size={14}/>停止目标</Button>}
      </div>}
    </header>

    {manager && pending.filter(e => e.body.assignment).map(e => <RouteRequest key={e.id} m={manager} event={e}/>)}
    <PulseHighlights snapshot={snapshot} routes={routes} since={lastVisitedSec} onRecords={onViewExperiments}
      report={openReport} inspect={onJumpToNode} decisions={decisions} submit={reply}
      busy={busy} error={error} clearError={() => setError(null)}/>

    {!!active.length && <section aria-label="进行中的任务">
      <h2 className="mb-2 text-heading-14">进行中的任务 · {active.length}</h2>
      <div className="max-h-96 divide-y divide-line overflow-auto rounded-lg border border-line bg-surface">
        {active.map((task, idx) => {
          const meta = TASK_STATE_META[task.state];
          const open = task.kind === 'run' ? onRun ?? onTask : setSelected;
          const role = task.kind === 'lead' ? '目标 Lead' : task.kind === 'agent' ? '子 Agent · ' + taskProvider(task) : '实验运行';
          const label = task.kind === 'run'
            ? (shortGoalTitle(taskInstruction(task) || runOutputLabel(task), 48).title)
            : shortGoalTitle(taskInstruction(task) || task.id, 48).title;
          return <div key={task.id} className="flex flex-wrap items-center gap-x-2 px-3 text-copy-13">
            <button className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left hover:underline" onClick={() => open(task.id)}>
              <span className="shrink-0 rounded bg-inset px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-ink-2">#{idx + 1}</span>
              <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
              <span className="shrink-0 font-medium">{role}</span>
              <span className="truncate">{label}</span>
              <ChevronRight className="ml-auto shrink-0" size={14}/>
            </button>
            {!preview && <TaskControl task={task} onControl={onControl}/>}
          </div>;
        })}
      </div>
    </section>}

    {featuredRun && client && !preview && (
      <section aria-label="实时进度与可视化产物" className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-heading-14">实验可视化与进度</h2>
          {visualRuns.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {visualRuns.slice(0, 6).map(r => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setVisualRunId(r.id)}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                    featuredRun.id === r.id
                      ? 'border-ink bg-ink text-surface'
                      : 'border-line bg-surface text-ink-2 hover:bg-hover hover:text-ink',
                  )}
                >
                  {runOutputLabel(r)}
                </button>
              ))}
            </div>
          )}
        </div>
        <LiveRunBoard key={featuredRun.id} task={featuredRun} client={client} compact onOpenRun={onRun} />
      </section>
    )}

    <section aria-label="目标 Lead 对话流">
      <h2 className="mb-2 text-heading-14">目标 Lead 对话流</h2>
      <div className="rounded-lg border border-line bg-surface text-sm [overflow-wrap:anywhere]">
        <Transcript compact title="目标对话记录">
          {!stream.length && <p className="text-copy-13 text-ink-2">还没有目标对话或执行记录</p>}
          {stream.map((entry, entryIdx) => {
            if ('event' in entry) {
              const { id, kind, body, source, created } = entry.event;
              const choice = ({both:'两者都选', neither:'两者都不选', skip:'跳过'} as Record<string, string>)[body.winner] || body.winner;
              const text = body.text || (body.kind === 'favorite' ? '已收藏 ' + body.targets.join('、') : '选择结果 · ' + choice);
              return <div key={id} title={formatUnixTime(created)} className={cn('max-w-[90%] rounded-2xl px-3.5 py-2',
                source === 'human' ? 'self-end bg-hover' : 'self-start bg-inset')}>
                {source !== 'human' && <p className="mb-1 text-xs text-ink-2">{source.startsWith('lead-') ? '目标 Lead' : 'Agent 留言'}</p>}
                {kind === 'message' && !!body.targets?.length && <p className="mb-1 text-xs text-ink-2">@{body.targets.join(' · @')}</p>}
                <MarkdownView text={text}/>
              </div>;
            }
            const { task, round } = entry;
            const agent = task.kind === 'agent';
            const meta = TASK_STATE_META[task.state];
            const live = client && !preview && task.state === 'running' && task.id !== selected;
            const badge = agent ? `A${entryIdx + 1}` : `R${round}`;
            const turnReplies = !agent
              ? events.filter(e => e.kind === 'reply' && e.source === task.id && typeof e.body.text === 'string' && e.body.text.trim())
              : [];
            return <article key={task.id} className={cn('grid min-w-0 grid-cols-1 gap-2',
              agent && 'rounded-lg border border-line bg-inset/40 px-3 py-2.5 hover:border-line-strong')}>
              <button className="grid min-w-0 grid-cols-1 gap-1 text-left text-copy-13 text-ink-2 hover:text-ink"
                onClick={() => setSelected(task.id)}>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className={cn('shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums',
                    agent ? 'bg-hover-2 text-ink-2' : 'bg-accent-tint text-accent-ink')}>{badge}</span>
                  <strong className="font-medium text-ink">{turnTitle(task, round)}</strong>
                  {!agent && <span>{taskProvider(task)}</span>}
                  {task.node && <span className="rounded bg-hover px-1.5 py-0.5 font-mono text-[11px] text-ink-2">{task.node}</span>}
                  {(agent || task.state !== 'done') && <StatusPill tone={meta.tone}>{meta.label}</StatusPill>}
                  <time className="ml-auto text-xs tabular-nums">{formatUnixTime(task.created)}</time>
                  <ChevronRight size={14}/>
                </span>
                {agent && <span className="line-clamp-2">{shortGoalTitle(taskResult(task) || taskInstruction(task), 96).title}</span>}
              </button>
              {!agent && turnReplies.length > 0 ? (
                <div className="space-y-3">
                  {turnReplies.map(r => <MarkdownView key={r.id} text={String(r.body.text)}/>)}
                </div>
              ) : !agent && task.summary && <LeadSummary text={taskResult(task)} latest={task.id === latestLeadId}/>}
              {live && <LiveReply task={task} client={client} inspect={() => onTask(task.id)} onOpenRun={onRun}
                tools={events.filter(e => e.kind === 'tool' && e.body.task === task.id).map(e => e.body.name)}/>}
            </article>;
          })}
        </Transcript>
        {send && <QuickMessage onSendMessage={send}/>}
      </div>
    </section>
    {opened && 'task' in opened && <AgentStreamSheet key={opened.task.id} task={opened.task} round={opened.round}
      snapshot={snapshot} client={preview ? null : client} onClose={() => setSelected(undefined)}
      onTask={onTask} onRun={onRun} onJumpToNode={onJumpToNode} onInspectContext={preview ? undefined : onInspectContext}
      onControl={preview ? undefined : onControl} onSendMessage={send}/>}

    <section aria-label="关联版本">
      {(() => {
        const routeById = new Map(routes.map(r => [r.node.id, r]));
        const groups = groupMajorVersions(routes.map(r => r.node));
        const renderRouteRow = (node: AutonomyNode, idx: number, nested = false) => {
          const entry = routeById.get(node.id);
          if (!entry) return null;
          const { status, scores, artifacts } = entry;
          const score = scores.at(-1)?.body;
          const cap = compactVersion(node.title, node.id);
          const evidence = [firstMetric(score), score?.text || node.verdict || artifacts.at(-1)?.body.name, runProgress(node)].filter(Boolean).join(' · ');
          const hasCurves = Boolean(node.metrics_source || (node.curve_summary?.runs ?? 0) > 0);
          return <div key={node.id} className={cn('flex items-center gap-3 px-4 py-3', nested && 'bg-page/60 py-2 pl-10 text-xs')}>
            {!nested && (
              <span className="w-8 shrink-0 rounded bg-inset py-0.5 text-center font-mono text-[11px] font-medium tabular-nums text-ink-2">
                {cap.tag || String(idx + 1).padStart(2, '0')}
              </span>
            )}
            <button className="grid min-w-0 flex-1 gap-0.5 text-left hover:underline" onClick={() => onJumpToNode(node.id)}>
              <span className="flex min-w-0 items-center gap-2">
                <span className={cn('truncate text-ink', !nested && 'font-medium')} title={node.title}>{cap.name}</span>
                <code className="hidden shrink-0 rounded bg-hover px-1.5 py-0.2 font-mono text-[11px] text-ink-3 sm:inline">{cap.code}</code>
              </span>
              {evidence && <span className="line-clamp-1 break-words text-xs text-ink-2">{evidence}</span>}
            </button>
            {onViewExperiments && hasCurves && <Button size="sm" variant="ghost" onClick={() => onViewExperiments(node.id,'charts')}>曲线</Button>}
            <StatusPill tone={status.tone}>{status.label}</StatusPill>
          </div>;
        };
        return <>
          <header className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-heading-14">
              关联版本 · {groups.length} 大版本
              {routes.length > groups.length && (
                <span className="ml-2 text-xs font-normal text-ink-3">共 {routes.length} 节点</span>
              )}
            </h2>
            {onEvaluations && <Button size="sm" variant="ghost" onClick={onEvaluations}>评测矩阵<ChevronRight size={14}/></Button>}
          </header>
          <div className="divide-y divide-line rounded-lg border border-line bg-surface text-copy-13">
            {!routes.length && <p className="p-4 text-ink-2">暂无关联版本</p>}
            {groups.map(({ key, primary, children }, idx) => (
              <div key={key}>
                {renderRouteRow(primary, idx, false)}
                {children.length > 0 && (
                  <details className="group/sub border-t border-line-soft">
                    <summary className="flex cursor-pointer list-none items-center gap-1.5 bg-page/40 px-4 py-1.5 pl-14 text-xs text-ink-3 hover:text-ink [&::-webkit-details-marker]:hidden">
                      <ChevronRight size={12} className="shrink-0 transition-transform group-open/sub:rotate-90" />
                      <span>{key} 子分支 · {children.length} 个（分片 / 引擎 / 审计）</span>
                    </summary>
                    <div className="divide-y divide-line-soft border-t border-line-soft">
                      {children.map((child, ci) => renderRouteRow(child, ci, true))}
                    </div>
                  </details>
                )}
              </div>
            ))}
          </div>
        </>;
      })()}
    </section>
    {report !== null && <BriefDialog title="完整报告" wide close={() => setReport(null)}>
      {report ? <MarkdownView text={report}/> : <p role="status">正在生成报告…</p>}
      {report && <Button className="mt-3" size="sm" variant="outline" onClick={() => {onMarkVisitedNow();setReport(null)}}>标为已读</Button>}
    </BriefDialog>}
  </div>;
}
