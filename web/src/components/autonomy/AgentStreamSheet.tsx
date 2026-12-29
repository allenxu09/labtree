import { useEffect, useState, type FormEvent } from 'react';
import { ChevronRight, Square } from 'lucide-react';
import { rejectionReason, taskInstruction, taskResult, workerRoleLabel } from '../../autonomy/activity';
import type { AutonomyClient } from '../../autonomy/client';
import { formatDuration, NODE_STATUS_CN, TASK_STATE_META } from '../../autonomy/lineage';
import type { ControlAction, JournalEvent, MissionSnapshot, Provider, TaskContextResponse, TaskRow } from '../../autonomy/types';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { Surface } from '../ui/layers';
import { StatusPill } from '../ui/primitives';
import { providerName } from './ActionForm';
import { ArtifactViewer } from './ArtifactViewer';
import { LiveReply } from './LiveReply';
import { MarkdownView } from './MarkdownView';
import { TaskContext } from './TaskView';

export type SendMessage = (targets: string[], text: string) => Promise<void>;

export function taskProvider(task: TaskRow) {
  const provider = task.provider || (task.request.provider as Provider);
  return providerName[provider] || '待分配';
}

export function turnTitle(task: TaskRow, round: number) {
  return task.kind === 'lead' ? `目标 Lead · 第 ${round} 轮`
    : `子 Agent · ${taskProvider(task)} · ${workerRoleLabel(task.request.role)}`;
}

export function QuickMessage({ onSendMessage, task }: { onSendMessage: SendMessage; task?: TaskRow }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState('');
  const [direct, setDirect] = useState(false);
  const target = direct && task ? task.id : null;
  const placeholder = target ? '给此任务留言…' : '给当前目标的 Lead 留言 / 插话…';

  async function send(event: FormEvent) {
    event.preventDefault();
    if (busy || !text.trim()) return;
    setBusy(true);
    setError('');
    try {
      await onSendMessage(target ? [target] : [], text.trim());
      setSent(target ? '已给此任务留言' : '已给目标 Lead 留言');
      setText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '留言发送失败');
    } finally {
      setBusy(false);
    }
  }

  return <form onSubmit={send} className="shrink-0 space-y-2 border-t border-line p-3 text-copy-13">
    {task?.kind === 'agent' && <label className="flex w-fit items-center gap-1.5 text-ink-2">
      <input type="checkbox" checked={direct} disabled={busy} onChange={e => setDirect(e.target.checked)}/>
      仅向此子 Agent 留言
    </label>}
    <div className="flex items-center gap-2 rounded-lg border border-line-strong bg-surface p-1.5 pl-3 focus-within:border-ink-3">
      <input aria-label={placeholder} placeholder={placeholder} value={text} disabled={busy} maxLength={32000}
        className="min-w-0 flex-1 bg-transparent text-base outline-none focus-visible:outline-none sm:text-sm"
        onChange={e => { setText(e.target.value); setSent(''); }}/>
      <Button type="submit" size="sm" disabled={busy || !text.trim()}>{busy ? '发送中…' : '发送'}</Button>
    </div>
    {error && <p role="alert" className="text-red">{error}</p>}
    {task && sent && <p role="status" className="text-ink-2">{sent}</p>}
  </form>;
}

const outputNames: Record<string, string> = { rejected: '操作被拒', idea: '想法', fork: '分叉', verdict: '结论', artifact: '成果' };

function TaskOutputs({ events, client, onJumpToNode }: {
  events: JournalEvent[]; client: AutonomyClient | null; onJumpToNode: (id: string) => void;
}) {
  const [selected, select] = useState<string>();
  const outputs = events.filter(e => outputNames[e.kind]);
  const current = outputs.find(e => e.id === selected);
  if (!outputs.length) return null;

  return <div className="grid min-w-0 gap-2">
    <div className="flex flex-wrap gap-1.5">
      {outputs.map(({ id, kind, body }) => {
        const label = kind === 'rejected' ? rejectionReason(body) : kind === 'verdict'
          ? NODE_STATUS_CN[body.status]?.label || body.node : body.title || body.name || body.text || body.node;
        return <button key={id} aria-expanded={id === selected} onClick={() => select(id === selected ? undefined : id)}
          className={cn('flex max-w-full items-center gap-1 rounded-md border border-line px-2 py-1 text-xs hover:bg-hover aria-expanded:bg-hover',
            kind === 'rejected' && 'text-orange')}>
          <span className="truncate">{outputNames[kind]} · {label}</span>
          <ChevronRight size={12} className={cn('shrink-0', id === selected && 'rotate-90')}/>
        </button>;
      })}
    </div>
    {current && <div className="grid min-w-0 gap-2 rounded-md bg-inset p-3 text-copy-13">
      {current.kind === 'artifact' ? <ArtifactViewer artifact={current} client={client} isDemo={!client} compact/> :
        <MarkdownView text={current.kind === 'rejected' ? rejectionReason(current.body)
          : [current.body.title, current.body.text, current.body.reason, current.body.prediction, current.body.probe].filter(Boolean).join('\n\n')}/>}
      {current.body.node && current.kind !== 'rejected' &&
        <button className="w-fit text-accent-ink hover:underline" onClick={() => onJumpToNode(current.body.node)}>查看版本 · {current.body.node}</button>}
    </div>}
  </div>;
}

function TaskElapsed({ task }: { task: TaskRow }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (task.started == null || task.ended != null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [task.started, task.ended]);
  if (task.started == null) return null;
  return <span>用时 {formatDuration((task.ended ?? now / 1000) - task.started)}</span>;
}

interface Props {
  task: TaskRow;
  round: number;
  snapshot: MissionSnapshot;
  client: AutonomyClient | null;
  onClose: () => void;
  onTask: (id: string) => void;
  onRun?: (id: string) => void;
  onJumpToNode: (id: string) => void;
  onInspectContext?: (id: string) => Promise<TaskContextResponse>;
  onControl?: (action: ControlAction, scope: { task: string }) => void;
  onSendMessage?: SendMessage;
}

export function AgentStreamSheet({
  task, round, snapshot, client, onClose, onTask, onRun, onJumpToNode, onInspectContext, onControl, onSendMessage,
}: Props) {
  const [showPrompt, setShowPrompt] = useState(false);
  const { events, mission } = snapshot;
  const status = TASK_STATE_META[task.state];
  const runtime = events.filter(e => e.kind === 'provider' && e.body.task === task.id).at(-1)?.body ?? task.request;
  const tools = events.filter(e => e.kind === 'tool' && e.body.task === task.id).map(e => e.body.name);
  const notes = events.filter(e => e.kind === 'message' && e.body.targets?.includes(task.id));
  const replies = events.filter(e => e.kind === 'reply' && e.source === task.id && typeof e.body.text === 'string' && e.body.text.trim());
  const { input_tokens, output_tokens } = task.usage;
  const title = turnTitle(task, round);

  return <Surface sheet wide open title={<span className="rounded bg-hover px-2 py-1 text-copy-13">{title}</span>} onClose={onClose}>
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3 text-copy-13 tabular-nums text-ink-2">
      <StatusPill tone={status.tone}>{status.label}</StatusPill>
      {task.kind === 'lead' && <span>{taskProvider(task)}</span>}
      <span>{runtime.model || '默认模型'} · Effort {runtime.effort || '默认'}</span>
      <TaskElapsed task={task}/>
      {input_tokens != null && <span>输入 {input_tokens.toLocaleString()} tokens</span>}
      {output_tokens != null && <span>输出 {output_tokens.toLocaleString()} tokens</span>}
      {onControl && ['starting', 'running'].includes(task.state) &&
        <Button variant="outline" size="sm" className="ml-auto text-red" onClick={() => {
          onClose();
          onControl('stop', {task: task.id});
        }}><Square size={13}/>停止任务</Button>}
    </div>
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-5 [overflow-wrap:anywhere]">
      <div className="ml-auto w-fit max-w-[94%] whitespace-pre-wrap rounded-2xl bg-hover px-3.5 py-2">{taskInstruction(task) || task.id}</div>
      {onInspectContext && <div className="grid gap-2 text-copy-13">
        <button className="flex items-center gap-1 justify-self-end text-ink-2 hover:text-ink" aria-expanded={showPrompt}
          onClick={() => setShowPrompt(!showPrompt)}>
          <ChevronRight size={13} className={showPrompt ? 'rotate-90' : ''}/>{showPrompt ? '收起提示词' : '查看完整提示词'}
        </button>
        {showPrompt && <TaskContext id={task.id} inspect={onInspectContext}/>}
      </div>}
      {task.state === 'running' && client && <LiveReply task={task} client={client} tools={tools}
        inspect={() => onTask(task.id)} onOpenRun={onRun}/>}
      {replies.length > 0 ? (
        <div className="space-y-3">
          {replies.map(r => <MarkdownView key={r.id} text={String(r.body.text)}/>)}
          {task.summary && (
            <details className="rounded-md bg-inset p-2.5 text-xs text-ink-2">
              <summary className="cursor-pointer font-medium">本轮内部摘要</summary>
              <div className="mt-2"><MarkdownView text={taskResult(task)}/></div>
            </details>
          )}
        </div>
      ) : task.summary && <MarkdownView text={taskResult(task)}/>}
      <TaskOutputs events={events.filter(e => e.source === task.id)} client={client} onJumpToNode={onJumpToNode}/>
      {notes.map(e => <div key={e.id} className="ml-auto w-fit max-w-[94%] whitespace-pre-wrap rounded-2xl bg-hover px-3.5 py-2">{e.body.text}</div>)}
    </div>
    {onSendMessage && !['completed', 'stopped'].includes(mission.state) && <QuickMessage task={task} onSendMessage={onSendMessage}/>}
  </Surface>;
}
