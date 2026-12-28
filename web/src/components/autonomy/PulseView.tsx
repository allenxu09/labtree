import { useMemo, useState } from 'react';
import { ChevronRight, GitBranch, Pause, Play, Square } from 'lucide-react';
import { firstMetric, taskInstruction } from '../../autonomy/activity';
import type { AutonomyClient } from '../../autonomy/client';
import { buildNodeSummaries, isPendingTask, MISSION_STATE_META, runProgress, shortGoalTitle, TASK_STATE_META } from '../../autonomy/lineage';
import type { AutonomyCommand, AutonomyNode, ControlAction, DecisionBody, JournalEvent, MissionSnapshot } from '../../autonomy/types';
import type { Conversations } from '../../autonomy/useConversations';
import { Button } from '../ui/button';
import { StatusPill } from '../ui/primitives';
import { providerName } from './ActionForm';
import { LiveReply } from './LiveReply';
import { MarkdownView } from './MarkdownView';
import { BriefDialog, PulseHighlights } from './PulseHighlights';
import { TaskControl } from './TaskControl';
import { RouteRequest } from './WorkPanel';

interface Props {
  snapshot: MissionSnapshot;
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
  onRun?: (id: string) => void;
  onJumpToNode: (id: string) => void;
  onViewExperiments?: (id: string, tab: 'overview'|'charts') => void;
  onEvaluations?: () => void;
}

export function PulseView({
  snapshot, client, nodes, manager, preview, workerRunning, lastVisitedSec, onMarkVisitedNow,
  onExecuteAction, onFetchReport, onStart, onControl, onTask, onRun, onJumpToNode, onViewExperiments, onEvaluations,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const { mission, events, tasks } = snapshot;
  const { state, spec } = mission;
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

  return <div className="mx-auto grid w-full max-w-5xl grid-cols-1 gap-5 p-4 md:p-6">
    <header className="flex flex-wrap items-start gap-3">
      <div className="grid min-w-0 flex-1 basis-72 grid-cols-1 gap-2">
        <h1 className="break-words text-heading-18">{title}</h1>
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
          <summary className="w-fit cursor-pointer hover:text-ink">展开目标说明</summary>
          <div className="mt-2 whitespace-pre-wrap break-words rounded-control bg-inset px-3 py-2">{spec.goal}</div>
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
        {active.map(task => {
          const meta = TASK_STATE_META[task.state];
          const open = task.kind === 'run' && onRun ? onRun : onTask;
          return <div key={task.id} className="flex flex-wrap items-center gap-x-2 px-3 text-copy-13">
            <button className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left hover:underline" onClick={() => open(task.id)}>
              <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
              <span className="truncate">{taskInstruction(task) || task.id}</span>
              <ChevronRight className="ml-auto shrink-0" size={14}/>
            </button>
            {!preview && <TaskControl task={task} onControl={onControl}/>}
            {client && !preview && task.kind === 'lead' && task.state === 'running' &&
              <div className="w-full min-w-0 pb-3">
                <LiveReply task={task} client={client} inspect={() => onTask(task.id)} onOpenRun={onRun}
                  tools={events.filter(e => e.kind === 'tool' && e.body.task === task.id).map(e => e.body.name)}/>
              </div>}
          </div>;
        })}
      </div>
    </section>}

    <section aria-label="关联版本">
      <header className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-heading-14">关联版本 · {routes.length}</h2>
        {onEvaluations && <Button size="sm" variant="ghost" onClick={onEvaluations}>评测矩阵<ChevronRight size={14}/></Button>}
      </header>
      <div className="divide-y divide-line rounded-lg border border-line bg-surface text-copy-13">
        {!routes.length && <p className="p-4 text-ink-2">暂无关联版本</p>}
        {routes.map(({node, status, scores, artifacts}) => {
          const score = scores.at(-1)?.body;
          const evidence = [firstMetric(score), score?.text || node.verdict || artifacts.at(-1)?.body.name, runProgress(node)].filter(Boolean).join(' · ');
          return <div key={node.id} className="flex items-center gap-3 px-4 py-3">
            <GitBranch size={15} className="shrink-0 text-ink-3"/>
            <button className="grid min-w-0 flex-1 gap-1 text-left hover:underline" onClick={() => onJumpToNode(node.id)}>
              <span className="truncate font-medium">{node.title}</span>
              {evidence && <span className="line-clamp-2 break-words text-ink-2">{evidence}</span>}
            </button>
            {onViewExperiments && node.metrics_source && <Button size="sm" variant="ghost" onClick={() => onViewExperiments(node.id,'charts')}>曲线</Button>}
            <StatusPill tone={status.tone}>{status.label}</StatusPill>
          </div>;
        })}
      </div>
    </section>
    {report !== null && <BriefDialog title="完整报告" wide close={() => setReport(null)}>
      {report ? <MarkdownView text={report}/> : <p role="status">正在生成报告…</p>}
      {report && <Button className="mt-3" size="sm" variant="outline" onClick={() => {onMarkVisitedNow();setReport(null)}}>标为已读</Button>}
    </BriefDialog>}
  </div>;
}
