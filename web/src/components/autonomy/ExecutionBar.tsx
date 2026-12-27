import { fileLabel } from '../../autonomy/artifacts';
import { taskInstruction } from '../../autonomy/activity';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ArrowUp, AtSign, Check, ChevronDown, Ellipsis, History,
  Maximize2, Minimize2, Pause, Pin, PinOff, Play, SlidersHorizontal, X,
} from 'lucide-react';
import { formatUnixTime, TASK_STATE_META } from '../../autonomy/lineage';
import type {
  AutonomyCommand, AutonomyNode, ControlAction, MissionSnapshot, TaskRow,
} from '../../autonomy/types';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { Surface } from '../ui/layers';
import { MarkdownView } from './MarkdownView';
import { providerName } from './ActionForm';

interface ExecutionBarProps {
  chatLink?: ReactNode;
  snapshot: MissionSnapshot;
  nodes: AutonomyNode[];
  incoming: {ids:string[];prompt:string}|null;
  onReceived: () => void;
  message: TaskRow | null;
  setMessage: (value: TaskRow | null) => void;
  leadOpen: boolean;
  setLeadOpen: (value: boolean) => void;
  pinned: boolean;
  setPinned: (value: boolean) => void;
  isDemo: boolean;
  workerRunning: boolean;
  onRequestControl: (action: ControlAction, scope?: { node?: string | null; task?: string | null }) => void;
  onSendMessage: (targets: string[], text: string) => Promise<void>;
  onExecuteAction: (cmd: AutonomyCommand) => Promise<{ id: string }>;
  onOrchestrate: () => void;
  onSettings: () => void;
  onConversation: () => void;
  onStart: (id: string) => Promise<unknown>;
}

const intents = {
  discuss: ['讨论', '和 Lead 讨论…'],
  suggest: ['建议', '征求建议…'],
  execute: ['执行', '安排任务…'],
} as const;
type Intent = keyof typeof intents;
type Panel = 'history' | 'refs';

export function canHandoff(task: TaskRow) {
  return task.kind !== 'run' && ['failed', 'done', 'cancelled', 'interrupted'].includes(task.state)
    && (!task.request.edit || !!task.final_revision);
}

export function ExecutionBar({
  snapshot, chatLink, nodes = [], incoming, onReceived, isDemo, workerRunning, onRequestControl, onSendMessage,
  onExecuteAction, onOrchestrate, onSettings, onConversation, onStart, message, setMessage, leadOpen, setLeadOpen, pinned, setPinned,
}: ExecutionBarProps) {
  const { mission, tasks, events } = snapshot;
  const { state, spec } = mission;
  const [referencing, setReferencing] = useState(false);
  const [full,setFull] = useState(false);
  const [wide,setWide] = useState(()=>window.matchMedia('(min-width: 1100px)').matches);
  useEffect(()=>{
    const screen=window.matchMedia('(min-width: 1100px)');
    const resize=()=>setWide(screen.matches);
    screen.addEventListener('change',resize);
    return ()=>screen.removeEventListener('change',resize);
  },[]);
  const shown=leadOpen || !!message;
  const docked=wide && pinned && !full && !message;
  const panel:Panel = referencing ? 'refs' : 'history';
  const [intent, setIntent] = useState<Intent>('discuss');
  // A task message must never pick up an unfinished prompt intended for the Lead.
  const [drafts,setDrafts] = useState<Record<string,string>>({});
  const recipient = message?.id ?? 'lead';
  const text = drafts[recipient] ?? '';
  const setText = (value:string) => setDrafts(current=>({...current,[recipient]:value}));
  const [references, setReferences] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState('');
  const [query, setQuery] = useState('');
  const composer = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLDetailsElement>(null);

  useEffect(()=>{
    if(!incoming)return;
    setIntent('discuss');
    setReferences(ids=>[...new Set([...ids,...incoming.ids])]);
    if(incoming.prompt)setDrafts(prev=>({...prev,lead:[prev.lead,incoming.prompt].filter(Boolean).join('\n')}));
    onReceived();
  },[incoming,onReceived]);
  const terminal = ['discussion', 'completed', 'stopped', 'stopping'].includes(state);
  const followUp = (state === 'completed' || state === 'discussion') && spec.mode !== 'manual' && spec.providers.length > 0;
  const linked = !!snapshot.agent_chat?.enabled && (intent!=='execute' || followUp);
  const responding = (followUp || linked) && tasks.some(t => t.kind === 'lead' && ['queued','starting','running'].includes(t.state));
  const currentIntent = followUp && intent === 'execute' ? 'discuss' : intent;
  const active = state === 'active' || state === 'waiting';
  const offline = !linked && !workerRunning && !isDemo && active && spec.mode !== 'manual';
  const configureModel = active && spec.mode !== 'manual' && !spec.providers.length;
  const canStart = !configureModel && offline;
  const blocked = events.some((e) => e.kind === 'decision' && snapshot.pending.includes(e.id) && e.body.blocking && !e.body.node);
  const native = linked && snapshot.agent_chat?.native;
  const leadReason = native ? '退出原生界面后可发送' : responding ? 'Lead 正在回复…' : followUp ? '' : state === 'draft' ? '启动后可讨论' : terminal ? '本次探索已结束' :
    spec.mode === 'manual' ? '手动模式仅记录实验' : !active ? '恢复后可讨论' :
    !spec.providers.length ? '请先配置模型' : '';
  const waiting = new Set(events.filter(e=>e.kind==='codex_waiting').map(e=>e.body.task));
  const conversation = events.filter((e) => e.kind === 'lead' || e.kind === 'lead_reply' || e.kind === 'message');
  const jobs = new Map(tasks.map(t=>[t.id,t]));
  const titles = new Map(nodes.map(n=>[n.id,n.title]));
  const refs = [
    ...nodes.map((n) => ({ id: n.id, label: n.title, type: '节点' })),
    ...snapshot.ideas.map((e) => ({ id: e.id, label: e.body.text, type: '想法' })),
    ...events.filter((e) => e.kind === 'artifact').map((e) => ({ id: e.id, label: fileLabel(e.body,jobs.get(e.body.run),titles.get(e.body.node)), type: '成果' })),
    ...tasks.map((t) => ({ id: t.id, label: taskInstruction(t) || t.id, type: '任务' })),
  ];
  const filtered = refs.filter((r) => (r.label + r.id).toLowerCase().includes(query.toLowerCase()));
  const open = (next: Panel | null) => {
    setReferencing(next === 'refs' && !referencing);
    setQuery('');
  };
  const close=()=>{
    setLeadOpen(false);
    setMessage(null);
    setReferencing(false);
  };

  useEffect(() => {
    const input = composer.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 112) + 'px';
  }, [text,shown,docked]);
  useEffect(() => {
    if (panel === 'history' && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [panel, conversation.length, shown, docked]);

  useEffect(() => {
    setReferencing(false);
    if (!shown) setFull(false);
    if (shown) composer.current?.focus();
  }, [message,leadOpen,docked]);
  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!text.trim() || text.trim().length>32000 || busy || (!message && (leadReason || (currentIntent === 'execute' && blocked)))) return;
    setBusy(true);
    setError('');
    setReceipt('');
    try {
      if (message) {
        await onSendMessage([message.id], text.trim());
        setReceipt(isDemo ? '示例仅记录，不会实际发送。' : '已留言，后续调用时可见。');
        setMessage(null);
        setLeadOpen(true);
      } else {
        await onExecuteAction({ op: 'lead', intent: currentIntent, ...(linked&&snapshot.agent_chat?.provider!=='codex'&&snapshot.agent_chat?.id&&{chat_id:snapshot.agent_chat.id}), ...(followUp && {after_completion: true}), text: text.trim(), targets: references });
        setIntent('discuss');
        setReferences([]);
        setReferencing(false);
        if (isDemo) setReceipt('示例仅记录，不调用模型。');
        else if (offline) setReceipt('已入队，启动调度器后处理。');
      }
      setText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送失败，请重试。');
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    setError('');
    setBusy(true);
    try {
      await onStart(mission.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '启动失败，请重试。');
    } finally {
      setBusy(false);
    }
  };
  const controls = (action: ControlAction) => {
    if (more.current) more.current.open = false;
    close();
    onRequestControl(action);
  };
  const sectionLabel = { history: '与 Lead 对话', refs: '添加引用' };
  const toggleReference = (id: string) => {
    setText(text.replace(/@$/, ''));
    setReferences((prev) => prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]);
  };
  const closePanel = () => {
    const addReferences = panel === 'refs';
    open(null);
    if (addReferences) composer.current?.focus();
  };
  const buttonStyle = 'max-sm:size-11';
  const linkStyle = 'inline-flex min-h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-copy-13 text-ink-2 hover:bg-hover hover:text-ink max-sm:min-h-11';
  const intentHint = message ? '定向留言…' :
    followUp ? (leadReason || (state==='discussion' ? '与 Lead 讨论这个目标…' : '追问本次结果，不重启实验…')) :
    !leadReason && offline && intent === 'discuss' ? '问 Lead…' : leadReason || intents[intent][1];

  const title=message?'发送留言':sectionLabel[panel];
  const actions=!message&&<>
    <Button variant="ghost" size="icon" className="max-[1099px]:hidden" aria-label={pinned?'取消固定':'固定面板'}
      title={pinned?'取消固定':'固定面板'} onClick={()=>{setFull(false);setPinned(!pinned)}}>
      {pinned?<PinOff size={15}/>:<Pin size={15}/>}
    </Button>
    <Button variant="ghost" size="icon" aria-label={full?'退出全屏':'全屏对话'} title={full?'退出全屏':'全屏对话'} onClick={()=>setFull(!full)}>
      {full?<Minimize2 size={15}/>:<Maximize2 size={15}/>}
    </Button>
  </>;
  const content=(
    <div className="mx-auto flex min-h-0 w-full max-w-[860px] flex-1 flex-col px-4 text-sm"
      onKeyDown={event=>{
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        if (more.current?.open) more.current.open=false;
        else if (referencing) closePanel();
        else if (docked) close();
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}>
          <section className="flex min-h-0 flex-1 flex-col border-b border-line py-2" aria-label={title}>
            <div className="mb-1 flex min-h-8 items-center gap-3">
              <span className="min-w-0 flex-1 truncate text-copy-13 text-ink-2" title={spec.goal}>{spec.goal}</span>
              {panel === 'history' && chatLink}
              {panel === 'history' && <Button size="sm" variant="ghost" onClick={()=>{close();onConversation()}}>全部会话</Button>}
              {panel === 'refs' && <Button size="sm" variant="outline" onClick={closePanel}>完成</Button>}
            </div>
            <div ref={scroll} className="min-h-0 flex-1 overflow-auto overscroll-contain text-copy-13">
              {panel === 'history' && (
                <div className="space-y-4 py-3">
                  {!conversation.length && <p className="text-ink-2">尚无对话。可以从一个问题开始。</p>}
                  {conversation.map((event) => {
                    const terminalName=event.source==='codex'?'Codex':event.source==='claude'?'Claude Code':event.source==='agy'?'agy':'';
                    const sender = terminalName ? (event.kind==='lead'?'你 · '+terminalName:terminalName) :
                      event.kind === 'lead_reply' ? (event.body.local?'本地复评':'Lead') : event.kind === 'message' ?
                      (event.source === 'human' ? '你 · 留言' : event.source === 'coding-agent' ? 'Coding Agent' : event.source) : '你 · ' + (event.body.intent==='evaluate'?'评测':intents[event.body.intent as Intent]?.[0]);
                    const job = event.kind === 'lead' && events.find((e) => e.kind === 'queued' && e.source === event.id);
                    const pending = job && !conversation.some((e) => e.body.target === event.id) && tasks.find((t) => t.id === job.body.task);
                    return (
                      <article key={event.id} className="max-w-3xl break-words">
                        <div className="mb-1 flex flex-wrap items-center gap-2 text-label-13">
                          {sender}<time className="text-copy-12 text-ink-3">{formatUnixTime(event.created)}</time>
                          {pending && <span className="text-ink-2">{pending.state==='running' && waiting.has(pending.id) ? '等待 Codex 接收或回复…' : TASK_STATE_META[pending.state].label}</span>}
                        </div>
                        <MarkdownView text={String(event.body.text || '')} />
                        {pending && pending.state === 'failed' && <p role="alert" className="text-red">{pending.summary}</p>}
                        {Array.isArray(event.body.targets) && event.body.targets.length > 0 &&
                          <p className="text-copy-12 text-ink-2">{event.body.targets.map((id: string) => '@' + id).join('　')}</p>}
                      </article>
                    );
                  })}
                </div>
              )}
              {panel === 'refs' && <>
                <input autoFocus aria-label="搜索引用" className="mb-2 min-h-11 w-full rounded-md border border-line-strong px-3 text-base sm:min-h-9 sm:text-sm" placeholder="查找节点、任务、想法或产物…" value={query} onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && filtered[0]) {
                      e.preventDefault();
                      toggleReference(filtered[0].id);
                      closePanel();
                    }
                  }} />
                {!filtered.length && <p className="py-3 text-ink-2">没有匹配的对象。</p>}
                {filtered.map((ref) => (
                  <button key={ref.id} type="button" className="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-md px-2 text-left hover:bg-hover sm:min-h-9"
                    aria-pressed={references.includes(ref.id)}
                    onClick={() => toggleReference(ref.id)}>
                    <span className="text-ink-2">{ref.type}</span>
                    <span className="min-w-0 flex-1 truncate">{ref.label}</span>
                    {references.includes(ref.id) && <Check className="size-4" aria-hidden />}
                  </button>
                ))}
              </>}
            </div>
          </section>

        {(receipt || error) && (
          <div className={cn('flex items-center justify-between gap-2 pt-1 text-copy-13', error ? 'text-red' : 'text-ink-2')} role="status">
            <span className="min-w-0 break-words">{error || receipt}</span>
            <Button size="icon" variant="ghost" aria-label="关闭提示" onClick={() => { setError(''); setReceipt(''); }}><X className="size-4" /></Button>
          </div>
        )}
        {(message || references.length > 0 || isDemo || followUp || linked || currentIntent === 'execute') && (
          <div className="flex max-h-24 flex-wrap items-center gap-1 overflow-auto overscroll-contain pt-2 text-copy-13 text-ink-2">
            {message && <button className={linkStyle} onClick={close}>留言给 {message.id}<X className="size-3" /></button>}
            {isDemo && <span className="text-ink-2">示例仅记录，不执行</span>}
            {!message && !isDemo && followUp && !linked && <span className="text-ink-2">只读追问 · 每条单独调用一次 {spec.providers[0]}</span>}
            {!message && !isDemo && linked && <span>{native?
              (spec.providers[0]==='agy'?'退出 agy 原生界面后同步新问答':'退出原生界面后可从网页继续发送'):
              '与本目标的 '+providerName[spec.providers[0]]+' 对话同步'}</span>}
            {!message && !isDemo && currentIntent === 'execute' && <span className="text-orange">{blocked ? '先处理阻塞决定' : '发送后将允许执行'}</span>}
            {!message && references.map((id) => (
              <button key={id} className={cn(linkStyle, 'max-w-full bg-hover')} onClick={() => setReferences(references.filter((v) => v !== id))}>
                <span className="truncate">@{refs.find((r) => r.id === id)?.label || id}</span><X className="size-3" />
              </button>
            ))}
          </div>
        )}

        {!message && leadReason && text && <p className="pt-2 text-xs text-ink-2">草稿未发送 · {leadReason}</p>}
        <div className="flex flex-wrap items-center gap-1 py-3">
          {text.trim().length>32000&&<p role="alert" className="w-full text-xs text-red">超出单条消息上限，缩短草稿后再发送。</p>}
          <form onSubmit={send} className="flex w-full min-w-0 items-center gap-0.5 rounded-md border border-line bg-surface p-0.5 focus-within:border-ink sm:gap-1">
            {!message && !leadReason && <>
              <div className="relative shrink-0">
                <select aria-label="Lead 意图" value={currentIntent} disabled={busy || !!leadReason}
                  className="min-h-11 cursor-pointer appearance-none rounded-md pl-2 pr-6 text-sm hover:bg-hover disabled:text-ink-3 sm:min-h-8"
                  onChange={(e) => setIntent(e.target.value as Intent)}>
                  {Object.entries(intents).filter(([key]) => !followUp || key !== 'execute').map(([key, [label]]) => (
                    <option key={key} value={key} disabled={key === 'execute' && blocked}>{label}</option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute top-1/2 right-1.5 size-3.5 -translate-y-1/2 text-ink-2" aria-hidden />
              </div>
              <Button type="button" variant="ghost" size="icon" title="引用对象" aria-label="引用对象" aria-expanded={panel === 'refs'}
                onClick={() => open('refs')} disabled={busy || !!leadReason} className={cn(buttonStyle, 'hidden sm:inline-flex')}>
                <AtSign className="size-4" />
              </Button>
            </>}
            <textarea ref={composer} rows={1} aria-label={message ? '定向留言' : '发送给 Lead'} value={text} placeholder={intentHint}
              className="min-w-0 flex-1 resize-none bg-transparent px-1 py-1.5 text-base leading-5 placeholder:whitespace-nowrap focus:outline-none sm:text-sm"
              disabled={busy}
              onChange={(e) => { setText(e.target.value); if (!message && /(^|\s)@$/.test(e.target.value) && panel !== 'refs') open('refs'); }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }} />
            <Button type="submit" size="icon" className={cn(buttonStyle, 'shrink-0')} aria-label={message ? '发送留言' : '发送给 Lead'}
              disabled={!text.trim() || text.trim().length>32000 || busy || (!message && (!!leadReason || (currentIntent === 'execute' && blocked)))}>
              <ArrowUp className="size-4" />
            </Button>
          </form>
          {configureModel && <Button type="button" variant="outline" className="shrink-0 max-sm:size-11 max-sm:px-0"
            onClick={onSettings} aria-label="探索设置">
            <SlidersHorizontal className="size-4" /><span className="hidden sm:inline">探索设置</span>
          </Button>}
          {canStart && <Button type="button" variant="outline" onClick={start} disabled={busy} aria-label={offline ? '启动调度器' : '启动探索'} className="shrink-0 max-sm:size-11 max-sm:px-0">
            <Play className="size-4" /><span className="hidden sm:inline">{offline ? '启动调度器' : '启动探索'}</span>
          </Button>}
          {!terminal && state !== 'draft' && (
            <Button variant="ghost" aria-label="手动编排" title="手动编排" onClick={() => onOrchestrate()} className="hidden sm:inline-flex">
              <SlidersHorizontal className="size-4" />编排
            </Button>
          )}
          <details ref={more} className="relative ml-auto shrink-0" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.open = false; }}>
            <summary className="flex size-11 cursor-pointer list-none items-center justify-center rounded-md hover:bg-hover sm:size-9 [&::-webkit-details-marker]:hidden" aria-label="更多操作" title="更多操作">
              <Ellipsis className="size-4" />
            </summary>
            <div className="absolute right-0 bottom-full z-40 mb-2 grid max-h-[calc(100dvh-96px)] w-48 overflow-auto overscroll-contain rounded-xl border border-line bg-surface p-1 shadow-overlay">
              <button className={linkStyle} onClick={() => { close(); onConversation(); }}><History className="size-4" />全部会话</button>
              {!message && !leadReason && <button className={cn(linkStyle, 'sm:hidden')} onClick={() => { more.current!.open = false; open('refs'); }}><AtSign className="size-4" />引用对象</button>}
              {!terminal && state !== 'draft' && <>
                <button className={cn(linkStyle, 'sm:hidden')} onClick={() => { more.current!.open = false; onOrchestrate(); }}><SlidersHorizontal className="size-4" />手动编排</button>
                <div className="my-1 border-t border-line" />
                {state === 'paused' ? (
                  <button className={linkStyle} onClick={() => controls('resume')}><Play className="size-4" />恢复派发</button>
                ) : (
                  <button className={linkStyle} onClick={() => controls('pause')}><Pause className="size-4" />暂停派发</button>
                )}
                <button className={linkStyle} onClick={() => controls('drain')}>等待在途任务结束</button>
                <button className={linkStyle} onClick={() => controls('finish')}>完成队列后结束</button>
                <button className={linkStyle} onClick={() => controls('stop')}>请求停止</button>
                <button className={cn(linkStyle, 'text-red hover:bg-red-tint')} onClick={() => controls('emergency')}>紧急终止</button>
              </>}
            </div>
          </details>
        </div>
    </div>
  );
  if (docked) return shown ? <aside aria-label="Lead 面板" className="flex w-[388px] shrink-0 flex-col border-l border-line bg-surface">
    <div className="flex items-center gap-1 border-b border-line px-4 py-2.5">
      <h2 className="mr-auto text-sm font-medium">{title}</h2>{actions}
      <Button size="icon" variant="ghost" aria-label="关闭 Lead" onClick={close}><X size={16}/></Button>
    </div>{content}
  </aside> : null;
  return <Surface open={shown} initialFocus={leadReason && !message ? undefined : composer} sheet full={full} title={title} onClose={close} actions={actions}>{content}</Surface>;
}
