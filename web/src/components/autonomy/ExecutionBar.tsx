import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, AtSign, Bot, ChartNoAxesCombined, Check, ChevronDown, ChevronRight,
  CircleStop, Ellipsis, GitBranch, History, LoaderCircle, Maximize2, Minimize2, PanelRightOpen, Pin, PinOff, Plus, X } from 'lucide-react';
import type { NativeHandoff } from './AgentChatLink';
import { LiveReply, useLiveText } from './LiveReply';
import { drawMessages, drawProgress, type DrawResult } from './drawMessages';
import { DrawTags } from './DrawHistory';
import { ObservationCard } from './ObservationCard';
import { createIdempotencyKey } from '../../autonomy/client';
import type { Observation } from '../../lib/observation';
import { changedChatLogin, taskInstruction, workerRoleLabel } from '../../autonomy/activity';
import { fileLabel } from '../../autonomy/artifacts';
import { contextMeter } from '../../autonomy/usage';
import { formatUnixTime, recordedVersionStatus, replyVersions, runProgress, shortGoalTitle, TASK_STATE_META, versionCaption } from '../../autonomy/lineage';
import type { AutonomousLiveSummary, AutonomyCommand, AutonomyNode, ControlAction, MissionSnapshot, TaskRow } from '../../autonomy/types';
import type { NavView } from '../Sidebar';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { StatusPill } from '../ui/primitives';
import { MarkdownView, WorkspaceClientContext } from './MarkdownView';
import { providerName } from './ActionForm';
import type { Conversations } from '../../autonomy/useConversations';
import { routeRequests, WorkPanel } from './WorkPanel';
import { ThreadLibrary } from './ThreadLibrary';
import { Surface } from '../ui/layers';

interface ExecutionBarProps {
  snapshot: MissionSnapshot;
  manager?:Conversations;
  workspaceGoal?:string;
  nodes: AutonomyNode[];
  personal: boolean;
  isDemo: boolean;
  workerRunning: boolean;
  project: boolean;
  projectName: string;
  modelName?: string;
  focus?: string;
  hasRecords: boolean;
  wide:boolean;
  pinned:boolean;
  setPinned:(value:boolean)=>void;
  leadOpen: boolean;
  setLeadOpen: (value:boolean)=>void;
  incoming: {ids:string[];prompt:string;item?:Observation;channel?:string}|null;
  contextualize?: (text:string)=>Observation|undefined;
  onRestore: (item:Observation)=>void;
  onReceived: () => void;
  message: TaskRow | null;
  setMessage: (value:TaskRow|null)=>void;
  onPage: (page: NavView, node?:string)=>void;
  onTask: (id:string)=>void;
  onRequestControl: (action:ControlAction,scope?:{node?:string|null;task?:string|null})=>void;
  onSendMessage: (targets:string[],text:string)=>Promise<void>;
  onExecuteAction: (cmd:AutonomyCommand)=>Promise<{id:string}>;
  onSettings: ()=>void;
  onStart: (id:string)=>Promise<unknown>;
  onNewGoal: ()=>void;
  chatLink?: (handoff?:NativeHandoff, disabled?:boolean)=>ReactNode;
}

export function Transcript({title, latestQuestion, children, compact}: {
  title: string;
  latestQuestion?: string;
  children: ReactNode;
  compact?: boolean;
}) {
  const viewport = useRef<HTMLElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [showJump, setShowJump] = useState(false);

  function jumpToLatest() {
    const el = viewport.current;
    if (!el) return;
    following.current = true;
    el.scrollTop = el.scrollHeight;
    setShowJump(false);
  }

  // Mount inside the dialog portal. Its viewport, Markdown and composer can all
  // finish sizing after the parent first opens the conversation.
  useLayoutEffect(() => {
    const el = viewport.current!;
    const follow = () => {
      if (following.current) el.scrollTop = el.scrollHeight;
    };
    jumpToLatest();
    const observer = new ResizeObserver(follow);
    observer.observe(el);
    observer.observe(messages.current!);
    return () => observer.disconnect();
  }, [latestQuestion]);

  return <div className="relative min-h-0 flex-1">
    <section className={cn('overflow-y-auto', compact ? 'max-h-[min(60dvh,36rem)]' : 'h-full overscroll-contain')} ref={viewport} aria-label={title}
      onScroll={({currentTarget:el}) => {
        following.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 32;
        setShowJump(!following.current);
      }}>
      <div ref={messages} className={cn('mx-auto flex w-full max-w-[808px] flex-col px-4', compact ? 'gap-4 py-4' : 'min-h-full gap-6 py-6 @[550px]/chat:px-7')}>
        {children}
      </div>
    </section>
    {showJump && <Button type="button" variant="outline" size="icon" title="回到最新消息" aria-label="回到最新消息"
      className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-surface shadow-raised" onClick={jumpToLatest}>
      <ArrowDown size={16}/>
    </Button>}
  </div>;
}

function DrawMessage({results,review}:{results:DrawResult[];review?:boolean}) {
  const [expanded,setExpanded] = useState(false);
  return <details className="group/draw min-w-0 text-copy-13" onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary className="flex min-h-8 w-fit cursor-pointer list-none items-center gap-1 text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
      <ChevronRight aria-hidden size={14} className="shrink-0 group-open/draw:rotate-90"/>
      <span className="tabular-nums" role="status">{drawProgress(results,review?'归类评审':'抽卡')}</span>
    </summary>
    {expanded && <ol className="max-h-[48dvh] divide-y divide-line-soft overflow-y-auto overscroll-contain">
      {results.map((result,i)=><li key={result.task} className="flex min-w-0 gap-2 py-3">
        <span className="shrink-0 tabular-nums text-ink-2">#{i+1}</span>
        <div className="min-w-0 flex-1 space-y-1.5">
          <DrawTags member={result}/>
          {(result.state!=='done'||!result.text) && <span className={result.state==='failed'?'text-red':'text-ink-2'}>
            {TASK_STATE_META[result.state].label}
          </span>}
          {result.text && <MarkdownView text={result.text}/>}
        </div>
      </li>)}
    </ol>}
  </details>;
}

const compactTokens = new Intl.NumberFormat('en-US', { notation:'compact', maximumSignificantDigits:3 });

function ContextWindow({snapshot, footer=false}: {snapshot:MissionSnapshot;footer?:boolean}) {
  const meter = contextMeter(snapshot);
  const fmt = (n:number)=>n.toLocaleString('en-US');
  const percent=meter?.percent;
  const label=meter ? fmt(meter.used)+' / '+(meter.total ? fmt(meter.total) : '—') : '— / —';
  const description=meter ? '最近一次 Lead 回复后的上下文用量，单位为 tokens' : '工具尚未报告当前会话上下文用量';
  const percentLabel=percent==null?'':percent.toFixed(1)+'%';
  return <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs tabular-nums text-ink-2"
    title={description+' · '+label} aria-label={'上下文窗口 '+label+' '+percentLabel}>
    <svg width="14" height="14" viewBox="0 0 16 16" className="shrink-0 -rotate-90" aria-hidden>
      <circle cx="8" cy="8" r="6" fill="none" stroke="var(--line-strong)" strokeWidth="2"/>
      {percent!=null && <circle cx="8" cy="8" r="6" fill="none" className={percent>=85?'text-orange':'text-ink-2'}
        stroke="currentColor" pathLength="100" strokeWidth="2" strokeDasharray={Math.min(100,percent)+' 100'}/>}
    </svg>
    <span>上下文</span>
    <span className={cn(footer && percent!=null && 'hidden @[530px]/chat:inline')}>{label}</span>
    {footer && meter?.total && percent!=null && <span className="hidden @[416px]/chat:inline @[530px]/chat:hidden">
      {compactTokens.format(meter.used)} / {compactTokens.format(meter.total)}
    </span>}
    {percentLabel && <span>{percentLabel}</span>}
  </span>;
}

function AutonomousStatus({item,extra,onOpenGoal}:{
  item:AutonomousLiveSummary; extra:number; onOpenGoal:(mid:string)=>void;
}) {
  const client=useContext(WorkspaceClientContext);
  // Provider steps can change between journal events that refresh the index.
  const {partial}=useLiveText(client,item.id,item.active_task ?? item.lead_task,3000);
  const activity=partial?.activity || item.activity;
  const agentsRunning=!item.lead_task && !!item.running_agents;
  const {title}=shortGoalTitle(item.goal,22);
  return <button type="button" onClick={()=>onOpenGoal(item.id)} title={[title,activity].filter(Boolean).join(' · ')}
    className="ml-auto flex h-7 min-w-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-line bg-inset px-2.5 text-xs tabular-nums text-ink-2 hover:bg-hover hover:text-ink max-lg:order-last max-lg:mb-1.5 max-lg:basis-full lg:max-w-xl">
    <span className="size-1.5 shrink-0 rounded-full bg-green motion-safe:animate-pulse"/>
    <span className="shrink-0 font-medium text-green">自主探索</span>
    <span className="truncate text-ink">{title}</span>
    <span className={cn('shrink-0',agentsRunning && 'max-sm:hidden')}>(第 {item.round} 轮)</span>
    {agentsRunning && <span className="shrink-0">· {item.running_agents} 个子 Agent 执行中</span>}
    {activity && <span className="max-w-52 truncate">· {activity}</span>}
    {item.running_runs>0 && <span className="shrink-0">· {item.running_runs} 实验</span>}
    {extra>0 && <span className="shrink-0 rounded-full bg-hover-2 px-1.5 font-medium">+{extra}</span>}
  </button>;
}

export function LeadStatusBar({snapshot,label,onOpen,autonomous,onOpenGoal}:{
  snapshot:MissionSnapshot; label?:string; onOpen:()=>void;
  autonomous:AutonomousLiveSummary[]; onOpenGoal:(mid:string)=>void;
}) {
  const waiting=snapshot.tasks.some(t=>t.kind==='lead' && ['starting','running','queued'].includes(t.state));
  const item=autonomous[0];
  label=label || snapshot.mission.spec.goal;
  return <footer className={cn('flex min-h-10 shrink-0 items-center justify-between gap-x-2 border-t border-line bg-surface px-3 pb-[env(safe-area-inset-bottom)] text-copy-13 sm:px-5',item && 'max-lg:flex-wrap')}>
    <button className={cn('flex min-h-9 min-w-0 items-center gap-2 rounded-md px-1 text-ink-2 hover:text-ink',item && 'sm:max-w-1/4')}
      type="button" title={label} onClick={onOpen} aria-label={'打开 Lead 面板，'+label}>
      {waiting?<LoaderCircle size={15} className="shrink-0 animate-spin"/>:<PanelRightOpen size={15} className="shrink-0"/>}
      <span className="shrink-0 font-medium text-ink">{waiting?'处理中':'Lead'}</span>
      <span className="hidden truncate sm:inline">{label}</span>
      <kbd className="hidden shrink-0 whitespace-nowrap rounded border border-line px-1.5 text-xs leading-4 text-ink-3 lg:block">⌘J</kbd>
    </button>
    {item && <AutonomousStatus key={item.active_task ?? item.lead_task ?? item.id} item={item} extra={autonomous.length-1} onOpenGoal={onOpenGoal}/>}
    <span className="shrink-0"><ContextWindow snapshot={snapshot}/></span>
  </footer>;
}

export function ExecutionBar({
  snapshot,manager,workspaceGoal,nodes,personal,project,projectName,focus,hasRecords,modelName,isDemo,workerRunning,
  message,setMessage,wide,pinned,setPinned,leadOpen,setLeadOpen,incoming,onReceived,contextualize,onRestore,
  onPage,onTask,onRequestControl,onExecuteAction,onSendMessage,onSettings,onStart,onNewGoal,chatLink,
}:ExecutionBarProps) {
  const {mission,tasks,events}=snapshot;
  const {spec,state}=mission;
  const provider=spec.providers[0];
  const followUp=['discussion','completed','paused','stopped'].includes(state);
  const active=state==='active'||state==='waiting';
  const linked=!!snapshot.agent_chat?.enabled;
  const native=linked&&snapshot.agent_chat?.native;
  const pending=tasks.find(t=>t.kind==='lead'&&['starting','running'].includes(t.state)) ??
    tasks.find(t=>t.kind==='lead'&&t.state==='queued');
  const tools=new Map<string, string[]>();
  for(const event of events){
    if(event.kind!=='tool')continue;
    const {task,name}=event.body;
    tools.set(task,[...(tools.get(task)??[]),name]);
  }
  const ids=new Set([...(snapshot.thread?.versions??[]),...(spec.scope?.nodes??[]),...tasks.map(t=>t.node)]);
  const related=nodes.filter(n=>project || ids.has(n.id) || n.id===focus).reverse();
  const drawGoal=manager?.index.missions.find(g=>g.id===workspaceGoal);
  const goalTitle=drawGoal?.spec.goal;
  const different=manager&&workspaceGoal&&!manager.current?.goals.includes(workspaceGoal);
  const title=manager?.current?.title || (project?'对话':spec.goal);
  const recipient=message?.id??'lead';
  const draftKey='labtree:draft:'+mission.id+':'+recipient;
  const [drafts,setDrafts]=useState<Record<string,string>>({});
  const text=drafts[recipient]??'';
  const observationKey='labtree:observation:'+mission.id;
  const [selection,select]=useState<Observation|null|undefined>(()=>{
    try {return JSON.parse(sessionStorage.getItem(observationKey)??'') as Observation|null} catch {return undefined}
  });
  const pin=(value:Observation|null|undefined)=>{
    select(value);
    try {
      if(value===undefined)sessionStorage.removeItem(observationKey);
      else sessionStorage.setItem(observationKey,JSON.stringify(value));
    }catch {}
  };
  // Bind the view on the first keystroke. Pointer travel, changes of tab and later polls
  // must not substitute a different measurement while the user is still writing.
  const [draftView,setDraftView]=useState<{read?:typeof contextualize}>();
  const reader=draftView?draftView.read:contextualize;
  const automatic=useMemo(()=>!message&&leadOpen&&selection===undefined&&!text.startsWith('/')?
    reader?.(text):undefined,[message,leadOpen,selection,text,reader]);
  const observation=message?undefined:selection??automatic;
  const capture=useRef<{key:string;value:string} | null>(null);
  async function saveObservation(item:Observation) {
    if(!manager?.client||!manager.current||manager.current.channel!==mission.id)throw new Error('请先选定接收观察的对话。');
    const value=JSON.stringify(item);
    if(capture.current?.value!==value)capture.current={key:createIdempotencyKey('observe'),value};
    return (await manager.client.capture(mission.id,manager.current.id,item,capture.current.key)).id;
  }
  const [references,setReferences]=useState<string[]>([]);
  const [referencing,setReferencing]=useState(false);
  const [query,setQuery]=useState('');
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const composer=useRef<HTMLTextAreaElement>(null);
  const more=useRef<HTMLDetailsElement>(null);
  const visible=leadOpen||!!message;
  const [full,setFull]=useState(false);
  const docked=wide && pinned && !full && !message;
  useEffect(()=>{
    if(!visible){setFull(false);setReferencing(false)}
    else if(docked)composer.current?.focus();
  },[visible,docked]);
  const managedWork=manager?snapshot.work||[]:[];
  const requests=manager?routeRequests(manager):[];
  const history=useMemo(()=>[...(snapshot.earlier??[]),...events],[snapshot.earlier,events]);
  const {cards,covered}=useMemo(()=>drawMessages(history,snapshot.work||[],tasks),[history,snapshot.work,tasks]);
  const activeWork=managedWork.map(w=>w.tasks.find(t=>
    !covered.has(t.task) && !['done','failed','cancelled','interrupted'].includes(t.state)
  )).filter(Boolean);
  const items=new Map(history.filter(e=>e.kind==='observation').map(e=>[e.id,e.body as Observation]));
  const conversation=history.filter(e=>
    e.kind==='delivery' ? !e.body.batch || covered.get(e.body.task)!==e.body.batch :
    (e.kind==='sample'||e.kind==='sample_card') ? cards.has(e.id) :
    e.kind==='native_result'||e.kind==='separator'||e.kind==='lead' || e.kind==='lead_reply' || (e.kind==='message'&&!e.body.targets?.length));
  const questions=new Map(conversation.filter(e=>e.kind==='lead').map(e=>[e.id,e.body.focus]));
  const decisions=events.filter(e=>e.kind==='decision'&&snapshot.pending.includes(e.id));
  const managed=tasks.filter(t=>t.kind!=='lead' && !covered.has(t.id));
  const activeJobs=managed.filter(t=>['starting','running','queued','unknown'].includes(t.state));
  const lastReply=conversation.at(-1)?.created ?? 0;
  const recentWork=managed.filter(t=>t.ended && t.ended>lastReply && ['done','failed'].includes(t.state))
    .sort((a,b)=>(b.ended??0)-(a.ended??0));
  const update=activeJobs.find(t=>t.state==='unknown') ?? recentWork.find(t=>t.state==='failed') ??
    activeJobs[0] ?? recentWork[0];
  const jobs=new Map(tasks.map(t=>[t.id,t]));
  const titles=new Map(nodes.map(n=>[n.id,n.title]));
  const refs=[
    ...nodes.map(n=>({id:n.id,label:n.title,type:'版本'})),
    ...snapshot.ideas.map(e=>({id:e.id,label:e.body.text,type:'想法'})),
    ...events.filter(e=>e.kind==='artifact').map(e=>({id:e.id,label:fileLabel(e.body,jobs.get(e.body.run),titles.get(e.body.node)),type:'成果'})),
    ...tasks.map(t=>({id:t.id,label:taskInstruction(t)||t.id,type:'任务'})),
  ];
  const selectedNode=observation?.node??focus;
  const blocked=!message && (native?'请先退出原生终端':!provider||spec.mode==='manual'?'请先设置模型':
    !followUp&&!active?'正在结束当前任务':null);
  const needWorker=active && !personal && !linked && !workerRunning && !isDemo;
  const setText=(value:string)=>{
    if(!message){
      if(!value.trim())setDraftView(undefined);
      else if(!text.trim())setDraftView({read:contextualize});
    }
    setDrafts(d=>({...d,[recipient]:value}));
    try { if (value) sessionStorage.setItem(draftKey,value); else sessionStorage.removeItem(draftKey); } catch {}
  };
  useEffect(()=>{
    try { const saved=sessionStorage.getItem(draftKey); if(saved)setDrafts(d=>({...d,[recipient]:saved})); } catch {}
  },[draftKey,recipient]);
  useEffect(()=>{
    if(!incoming)return;
    if(incoming.channel&&incoming.channel!==mission.id){
      setNotice('对话已切换，未带入原来的引用。');onReceived();return;
    }
    if(incoming.item)pin(incoming.item);
    setReferences(old=>[...new Set([...old,...incoming.ids])]);
    if(incoming.prompt)setText([text,incoming.prompt].filter(Boolean).join('\n'));
    onReceived();
    composer.current?.focus();
  },[incoming,onReceived]);
  useEffect(()=>{
    if(!composer.current)return;
    composer.current.style.height='auto';
    composer.current.style.height=Math.min(composer.current.scrollHeight,152)+'px';
  },[text,visible,docked,full]);
  const close=()=>{setLeadOpen(false);setMessage(null);setReferencing(false)};
  const open=(page:NavView,node?:string)=>{if(!docked)close();onPage(page,node)};
  const inspect=(id:string)=>{if(manager){manager.inspect(id);return}if(!docked)close();onTask(id)};
  async function revise(action:'fork'|'clear'|'compact',at?:string){
    if(!manager||busy)return;
    setNotice('');setBusy(true);
    try{await manager.change({action,at})}
    catch(err){setNotice(err instanceof Error?err.message:'操作失败')}
    finally{setBusy(false)}
  }
  const fill=(prompt:string,refs:string[]=[])=>{if(text)return;setText(prompt);setReferences(refs);setNotice('');composer.current?.focus()};
  const toggle=(id:string)=>setReferences(prev=>prev.includes(id)?prev.filter(v=>v!==id):[...prev,id]);
  const send=async(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();
    if(!text.trim()||busy||text.trim().length>32000)return;
    if(manager&&['/clear','/compact','/new'].includes(text.trim())){
      const command=text.trim();
      setText('');
      if(command==='/new')manager.show('new');
      else await revise(command==='/clear'?'clear':'compact');
      return;
    }
    if(blocked)return;
    setBusy(true);setNotice('');
    try{
      if(message){
        await onSendMessage([message.id],text.trim());
        setMessage(null);
      }else{
        const ident=observation?await saveObservation(observation):undefined;
        await onExecuteAction({op:'lead',intent:'discuss',text:text.trim(),targets:references,
          ...(selectedNode&&{focus:selectedNode}),...(ident&&{observation:ident}),...(followUp&&{after_completion:true}),
          ...(linked&&snapshot.agent_chat?.provider!=='codex'&&snapshot.agent_chat?.id&&{chat_id:snapshot.agent_chat.id})});
        setReferences([]);
        pin(undefined);
        capture.current=null;
        if(needWorker)await onStart(mission.id);
        if(isDemo)setNotice('示例仅记录，不调用模型。');
      }
      setText('');setReferencing(false);
    }catch(err){setNotice(err instanceof Error?err.message:'发送失败，草稿已保留。')}
    finally{setBusy(false)}
  };
  const model=provider && (modelName || spec.models[provider] || providerName[provider]);
  function card(item:Observation,id?:string){
    const draft=!id;
    const askForIdeas = !busy && !message && manager && personal && !spec.ideas_only && !native && !isDemo;
    return <ObservationCard item={item} automatic={draft&&!!automatic}
      onUse={!busy&&!message?(value)=>{pin(value);setReferencing(false);composer.current?.focus()}:undefined}
      onRemove={draft&&!busy?()=>pin(null):undefined}
      onRestore={hasRecords&&item.kind==='chart'&&item.metric&&nodes.some(n=>n.id===item.node)?()=>onRestore(item):undefined}
      onExplore={askForIdeas ? ()=>{
        pin(item);
        setReferencing(false);
        setText([text.trim()==='@'?'':text, '针对这里，帮我抽几个不同的解释，先别跑实验。'].filter(Boolean).join('\n'));
        composer.current?.focus();
      } : undefined}/>;
  }
  const titleNode=manager ? <button type="button" aria-label={'选择对话，'+title} title={title}
      className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md px-1.5 py-1 text-copy-13 font-medium hover:bg-hover" onClick={()=>manager.show('list')}>
      <span className="truncate">{title}</span><ChevronDown size={14} className="shrink-0 text-ink-2"/>
    </button> : title;
  const add=manager && <Button size="icon" variant="ghost" aria-label="新对话" title="新对话" onClick={()=>manager.show('new')}><Plus size={16}/></Button>;
  const library=manager&&(manager.mode||manager.displayTask);
  const content=manager&&library ? <>
    {manager.mode==='work'||manager.mode==='rules'?<WorkPanel manager={manager}/> :
      <ThreadLibrary key={library} manager={manager} focus={focus} goal={workspaceGoal}/>}
    <div className="shrink-0 border-t border-line px-4 py-2"><ContextWindow snapshot={snapshot}/></div>
  </> : <div className="lt-chat @container/chat flex min-h-0 min-w-0 flex-1 flex-col bg-surface" onKeyDown={e=>{
    if(e.key!=='Escape'||e.nativeEvent.isComposing)return;
    if(more.current?.open)more.current.open=false;
    else if(referencing){setReferencing(false);composer.current?.focus()}
    else if(docked)close();
    else return;
    e.stopPropagation();
  }}>
    {different&&<button className="mx-auto flex w-full max-w-[808px] shrink-0 items-center gap-2 border-b border-line px-4 py-2 text-start text-xs text-ink-2 hover:text-ink"
      onClick={()=>manager.show('edit')} title="当前对话未关联这个目标，点击编辑关联">
      <span className="min-w-0 flex-1 truncate">{goalTitle?'当前目标 · '+goalTitle:'当前目标'}</span>
      <span className="inline-flex shrink-0 items-center gap-1">未关联<ChevronRight size={13}/></span>
    </button>}
    <Transcript key={JSON.stringify([mission.id,snapshot.thread?.id,recipient,full])}
      title={title} latestQuestion={[...questions.keys()].at(-1)}>
        {!conversation.length && <div className="my-auto w-full self-center py-4">
          <div className="mb-1 text-copy-13 text-ink-2">{manager?projectName:project?'对话':'当前目标'}</div>
          <h1 className="mb-5 break-words text-heading-18">{manager?manager.current?.title==='新对话'?'想一起解决什么问题？':title:project?projectName:title}</h1>
          {related.length>0 && <div className="mb-4 divide-y divide-line rounded-lg border border-line">
            {related.slice(0,2).map(n=>{
              const v=versionCaption(n.title),status=recordedVersionStatus(n),curve=n.curve_summary;
              const latest=curve&&curve.runs>curve.completed&&curve.latest_step!=null;
              const records=runProgress(n);
              return <button key={n.id} className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-hover"
                title={n.title} onClick={()=>open(hasRecords?(latest?'charts':'overview'):'explore',n.id)}>
                <GitBranch size={15} className="shrink-0 text-ink-3"/>{v.tag&&<span className="font-mono text-copy-13 text-ink-2">{v.tag}</span>}
                <span className="min-w-0 flex-1 truncate text-sm">{v.name}</span>
                {records&&<span className="shrink-0 text-copy-13 tabular-nums text-ink-2" title={curve?.updated?'最近更新 '+curve.updated:undefined}>{records}</span>}
                <StatusPill className={cn(records && 'hidden @[500px]/chat:inline-flex')} tone={status.tone}>{status.label}</StatusPill><ChevronRight size={14} className="shrink-0 text-ink-3"/>
              </button>
            })}
          </div>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={!!text} onClick={()=>fill('你能看到当前进度么')}>总结当前进展</Button>
            {related.length>1&&<Button size="sm" variant="outline" disabled={!!text}
              onClick={()=>fill('对比这两个版本，哪些结果能直接比较？还有哪些问题需要验证？',related.slice(0,2).map(n=>n.id))}>比较最近两个版本</Button>}
            {project&&<Button variant="ghost" size="sm" onClick={onNewGoal}><Plus size={14}/>新建目标</Button>}
          </div>
        </div>}

        {conversation.map(event=>{
          const results=cards.get(event.id);
          if(results)return <DrawMessage key={event.id} results={results} review={event.body.grouping_review}/>;
          if(event.kind==='separator')return <div key={event.id} className="flex items-center gap-3 text-xs text-ink-2 before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">{event.body.text}</div>;
          const mine=event.kind==='lead'||(event.kind==='message'&&event.source==='human');
          const task=mine?tasks.find(t=>t.origin===event.id):jobs.get(event.body.task);
          const answer=String(event.body.text||'');
          const calls=task && tools.get(task.id);
          const queued=task?.state==='queued' && task.id!==pending?.id;
          const failed=mine&&task?.state==='failed';
          const ongoing=mine&&task && ['running','starting','queued','unknown'].includes(task.state);
          const {mentioned,historical}=mine ? {mentioned:[],historical:null} :
            replyVersions(answer,nodes,questions.get(event.body.target));
          if(event.kind==='delivery') {
            const worker=event.body.provider?providerName[event.body.provider as keyof typeof providerName]:'子 Agent';
            const state=(event.body.state as keyof typeof TASK_STATE_META|undefined)??task?.state??'done';
            const roleLabel=workerRoleLabel(event.body.role);
            return <details key={event.id} className="w-full min-w-0 rounded-lg border border-line bg-inset/40 px-3 py-2 text-copy-13">
              <summary className="flex cursor-pointer list-none items-center gap-2 text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
                <ChevronRight size={14} className="shrink-0 transition-transform [[open]>&]:rotate-90"/>
                <span className="font-medium text-ink">子 Agent 回执 · {worker}</span>
                <span className="rounded bg-hover-2 px-1.5 py-0.5 text-xs">{roleLabel}</span>
                <span>{TASK_STATE_META[state]?.label ?? '已完成'}</span>
                <time className="ml-auto text-xs tabular-nums">{formatUnixTime(event.created)}</time>
              </summary>
              <div className="mt-2.5 space-y-2 border-t border-line-soft pt-2.5 text-ink">
                <MarkdownView text={answer}/>
                <div className="flex items-center gap-3 pt-1 text-xs text-ink-2">
                  {manager&&managedWork.some(g=>g.id===event.body.work)?<button className="hover:text-ink" onClick={()=>manager.show('work')}>协作记录</button>:task&&<button className="hover:text-ink" onClick={()=>inspect(task.id)}>执行记录</button>}
                  {manager&&<button className="inline-flex items-center gap-1 hover:text-ink" onClick={()=>revise('fork',event.id)} disabled={busy}><GitBranch size={12}/>分叉</button>}
                </div>
              </div>
            </details>;
          }
          return <article key={event.id} className={cn('group/entry grid min-w-0 gap-2',mine?'justify-items-end':'justify-items-start')}>
            {!mine&&<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-copy-13 text-ink-2"><Bot size={16}/>
              <strong className="font-medium text-ink">{event.kind==='lead_reply'?task?.provider?providerName[task.provider]:'Lead':event.body.provider?providerName[event.body.provider as keyof typeof providerName]:'协作'}</strong>
              {event.kind==='native_result'&&<span className="text-xs">原生工具自报</span>}
              <time>{formatUnixTime(event.created)}</time>
              {event.kind==='delivery'&&manager&&managedWork.some(g=>g.id===event.body.work)?<button className="hover:text-ink" onClick={()=>manager.show('work')}>协作记录</button>:task&&<button className="hover:text-ink" onClick={()=>inspect(task.id)}>执行记录</button>}
              {manager&&<button className="inline-flex items-center gap-1 hover:text-ink" onClick={()=>revise('fork',event.id)} disabled={busy}><GitBranch size={13}/>分叉</button>}
            </div>}
            {historical&&<span title={historical} className="inline-flex items-center gap-1.5 text-xs text-ink-2">
              <History size={13}/>历史回复 · {historical.split('-')[0]} 已不在当前版本列表
            </span>}
            {!mine&&calls?.some(name=>name!=='labtree draw')&&<details className="w-full min-w-0 text-copy-13 text-ink-2">
              <summary className="w-fit cursor-pointer hover:text-ink">已调用 {calls.length} 次项目命令</summary>
              <ol className="mt-1 grid gap-1 border-l border-line pl-3">
                {[...new Set(calls)].map(name=>{
                  const count=calls.filter(v=>v===name).length;
                  return <li key={name} className="flex items-center gap-1.5">
                    <code>{name}</code>{count>1&&<span className="text-xs">× {count}</span>}
                  </li>
                })}
              </ol>
            </details>}
            <div className={cn('min-w-0 break-words',mine?'max-w-[90%] rounded-2xl bg-hover px-4 py-2.5':'w-full')}>
              <MarkdownView text={answer}/>
            </div>
            {mine&&manager&&!ongoing&&<button className="inline-flex items-center gap-1 text-xs text-ink-2 hover:text-ink [@media(hover:hover)]:opacity-0 group-hover/entry:opacity-100 focus:opacity-100"
              onClick={()=>revise('fork',event.id)} disabled={busy}><GitBranch size={13}/>从这里分叉</button>}
            {event.body.targets?.length>0&&<span className="text-xs text-ink-2">
              {event.body.targets.map((id:string)=>'@'+(titles.get(id)||id)).join(' · ')}
            </span>}
            {ongoing&&task.state==='running'&&manager?.client&&task.kind==='lead'?
              <LiveReply key={task.id} task={task} client={manager.client} tools={calls??[]} inspect={()=>inspect(task.id)}
                onOpenRun={id=>open('runs',id)}/>:
              ongoing&&<span className="flex items-center gap-2 text-copy-13 text-ink-2">
              {task.state!=='unknown'&&<LoaderCircle size={14} className="animate-spin"/>}
              {task.state==='running'?(calls?.length?'已调用 '+calls.at(-1):'Lead 正在处理…'):queued?'等待上一条回复':TASK_STATE_META[task.state].label}
              {queued?<button className="hover:underline" onClick={()=>onRequestControl('stop',{task:task.id})}>取消排队</button>:
                <button className="hover:underline" onClick={()=>inspect(task.id)}>查看进度</button>}
            </span>}
            {mine&&task?.state==='cancelled'&&<span className="text-copy-13 text-ink-2">已取消</span>}
            {failed&&<div className="flex flex-wrap items-center justify-end gap-2 text-copy-13 text-ink-2">
              {changedChatLogin(snapshot,task)?'上次未通过验证，已切换到本机对话':task.summary||'上次请求未完成'}
              {!text&&!references.length&&!busy&&!message&&event.source==='human'&&['discuss','suggest'].includes(event.body.intent)&&
                <button className="text-accent-ink hover:underline" onClick={()=>{fill(answer,event.body.targets);pin(items.get(event.body.observation)??null)}}>填回输入框</button>}
            </div>}
            {mentioned.length>0&&<div className="flex flex-wrap gap-2">
              {mentioned.map(n=><Button key={n.id} size="sm" variant="outline" title={n.title}
                onClick={()=>open(hasRecords?'overview':'explore',n.id)}><GitBranch size={14}/>{versionCaption(n.title).tag || n.title}</Button>)}
              {hasRecords && mentioned.filter(n=>n.metrics_source).slice(0,2).map(n=>
                <Button key={'chart-'+n.id} size="sm" variant="outline" title={n.title}
                  onClick={()=>open('charts',n.id)}><ChartNoAxesCombined size={14}/>{versionCaption(n.title).tag} 曲线
                </Button>)}
            </div>}
          </article>
        })}
    </Transcript>

    <div className="relative mx-auto w-full max-w-[808px] shrink-0 px-4 pb-3 pt-2 @[550px]/chat:px-7">
      {referencing && <div className="absolute inset-x-4 bottom-full z-20 mb-1 rounded-xl border border-line bg-surface p-2 shadow-overlay">
        <div className="flex items-center"><input autoFocus={text!=='@'} placeholder="搜索工具、版本、任务或成果" value={query}
          className="h-9 min-w-0 flex-1 px-2 text-sm outline-none" onChange={e=>setQuery(e.target.value)}
          onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();setReferencing(false);composer.current?.focus()}}}/>
          <Button size="sm" variant="ghost" onClick={()=>{setReferencing(false);composer.current?.focus()}}>完成</Button>
        </div>
        <div className="max-h-[min(52dvh,450px)] overflow-y-auto overscroll-contain">
          {!message&&!query&&observation&&<div className="my-1">{card(observation)}</div>}
          {!message&&!query&&selection!==undefined&&contextualize&&<button type="button" className="lt-menu-item text-copy-13"
            onClick={()=>{pin(undefined);setDraftView({read:contextualize})}}>跟随当前画面</button>}
          {!message&&items.size>0&&<details className="text-copy-13">
            <summary className="flex min-h-8 cursor-pointer items-center gap-1 px-2 text-ink-2"><History size={14}/>之前的观察</summary>
            <div className="grid gap-1">{[...items].reverse().filter(([,o])=>
              (o.title+' '+o.summary).toLowerCase().includes(query.trim().toLowerCase())).map(([id,o])=>
              <div key={id}>{card(o,id)}</div>)}</div>
          </details>}
          {manager&&manager.index.providers.filter(p=>providerName[p].toLowerCase().includes(query.toLowerCase())).map(p=>
            <button key={p} className="lt-menu-item text-copy-13" onClick={()=>{setText('@'+p+' '+text.replace(/^@/,''));setReferencing(false);composer.current?.focus()}}>
              <Bot size={14}/>{providerName[p]}<span className="ms-auto text-ink-2">邀请协作</span>
            </button>)}
          {refs.filter(item=>(item.id+item.label).toLowerCase().includes(query.trim().toLowerCase())).map(item=>
            <button key={item.id} className="lt-menu-item text-copy-13" onClick={()=>{if(text==='@')setText('');toggle(item.id)}} aria-pressed={references.includes(item.id)}>
              <span className="text-ink-2">{item.type}</span><span className="min-w-0 flex-1 truncate">{item.label}</span>
              {references.includes(item.id)&&<Check size={14}/>}
            </button>)}
        </div>
      </div>}
      {manager&&(requests.length>0||activeWork.length>0)?
        <button className="mb-2 flex w-full items-center gap-2 text-left text-copy-13 hover:underline" onClick={()=>manager.show('work')}>
          <GitBranch size={14}/><span className={cn('shrink-0',requests.length>0&&'text-orange')}>
            {requests.length?requests.length+' 项待分工':activeWork.length+' 项协作中'}
          </span>
          <span className="truncate text-ink-2">{requests[0]?.body.text||activeWork[0]?.instruction}</span>
          <ChevronRight size={14} className="ms-auto shrink-0"/>
        </button>:
      !message&&(!project&&decisions.length>0?
        <button className="mb-2 flex w-full items-center gap-2 text-left text-copy-13 hover:underline" onClick={()=>open('briefing')}>
          <span className="shrink-0 text-orange">{decisions.length} 项待决定</span>
          <span className="truncate">{decisions[0].body.text}</span><ChevronRight size={14} className="ml-auto shrink-0"/>
        </button>:update&&
        <button className="mb-2 flex w-full items-center gap-2 text-left text-copy-13 hover:underline" onClick={()=>inspect(update.id)}>
          <StatusPill className="shrink-0" tone={TASK_STATE_META[update.state].tone}>{TASK_STATE_META[update.state].label}</StatusPill>
          <span className="truncate">{taskInstruction(update)}</span><ChevronRight size={14} className="ml-auto shrink-0"/>
        </button>)}
      {notice&&<div role="status" className="flex items-center justify-between gap-2 pb-2 text-copy-13 text-orange">
        <span className="break-words">{notice}</span><button onClick={()=>setNotice('')} aria-label="关闭提示"><X size={14}/></button>
      </div>}
      <form onSubmit={send} className="rounded-xl border border-line-strong bg-surface p-2 shadow-btn focus-within:border-ink-3">
        {(references.length>0||message)&&<div className="flex flex-wrap items-center gap-1 px-1 pb-1 text-copy-13 text-ink-2">
          {message&&<span className="truncate">给任务留言 · {message.id}</span>}
          {references.map(id=><button key={id} type="button" onClick={()=>toggle(id)} className="flex max-w-52 items-center gap-1 rounded-md bg-hover px-2 py-1">
            <span className="truncate">@{refs.find(r=>r.id===id)?.label || manager?.index.project?.ideas.find(i=>i.id===id)?.body.text || id}</span><X size={12}/></button>)}
        </div>}
        <textarea ref={composer} rows={2} aria-label={message?'定向留言':'发送给 Lead'} value={text} disabled={busy}
          placeholder={blocked || (message?'追加一条留言…':pending?'补充要求，当前回复结束后接着处理…':'发消息，输入 @ 邀请协作或引用资料…')}
          className="block min-h-12 w-full resize-none bg-transparent px-2 py-1 text-base leading-6 outline-none focus-visible:outline-none sm:text-sm"
          onChange={e=>{
            const value=e.target.value;
            setText(value);
            if(!message&&!value&&selection===null)pin(undefined);
            if(manager&&value==='@'){setReferencing(true);setQuery('')}
            else if(manager&&text==='@')setReferencing(false);
            else if(!message&&/(^|\s)@$/.test(value)){setText(value.slice(0,-1));setReferencing(true);setQuery('')}
          }}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229){e.preventDefault();e.currentTarget.form?.requestSubmit()}}}/>
        <div className="mt-1 flex min-w-0 items-center gap-1">
          {!message&&<Button type="button" variant="ghost" size="icon" aria-label="引用项目资料" title="查看当前画面、引用资料或邀请协作"
            onClick={()=>{setQuery('');setReferencing(!referencing)}}><AtSign size={16}/></Button>}
          <button type="button" onClick={manager?()=>manager.show('switch'):onSettings} title={manager?'切换负责人或模型':'模型设置'} aria-label={manager?'切换负责人或模型':'模型设置'}
            className="flex min-h-8 min-w-0 items-center gap-1.5 rounded-md px-2 text-copy-13 hover:bg-hover">
            <span className="truncate">{model || '设置模型'}</span>
            {provider&&spec.efforts?.[provider]&&<span className="text-ink-2">{spec.efforts?.[provider]}</span>}
            <ChevronDown size={13} className="shrink-0 text-ink-3"/>
          </button>
          <details ref={more} className="relative ml-auto shrink-0" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))e.currentTarget.open=false}}>
            <summary className="flex size-8 cursor-pointer list-none items-center justify-center rounded-md hover:bg-hover [&::-webkit-details-marker]:hidden"
              aria-label="更多操作" title="更多操作"><Ellipsis size={16}/></summary>
            <div className="absolute right-0 bottom-full z-20 mb-2 grid max-h-[46dvh] w-48 overflow-y-auto rounded-xl border border-line bg-surface p-1 text-copy-13 shadow-overlay"
              onClick={()=>{if(more.current)more.current.open=false}}>
              {manager&&<>
                <button type="button" className="lt-menu-item" onClick={()=>manager.show('list')}><History size={14}/>全部对话</button>
                <button type="button" className="lt-menu-item" onClick={()=>manager.show('edit')}>标题与分类</button>
                <button type="button" className="lt-menu-item" onClick={()=>manager.show('work')}>协作记录</button>
                <button type="button" className="lt-menu-item" onClick={()=>manager.show('rules')}>子 Agent 分工</button>
                <button type="button" className="lt-menu-item" onClick={()=>manager.show('switch')}>切换负责人</button>
                <button type="button" className="lt-menu-item" onClick={()=>revise('compact')}>压缩上下文 <span className="ms-auto text-xs text-ink-3">/compact</span></button>
                <button type="button" className="lt-menu-item" onClick={()=>revise('clear')}>重置上下文 <span className="ms-auto text-xs text-ink-3">/clear</span></button>
                <div className="my-1 border-t border-line"/>
              </>}
              <button type="button" className="lt-menu-item" onClick={()=>open('logs')}>日志与事件</button>
              <button type="button" className="lt-menu-item" onClick={()=>open('tasks')}>任务与用量</button>
              {needWorker&&<button type="button" className="lt-menu-item" onClick={()=>void onStart(mission.id)}>启动调度器</button>}
              {(!manager||manager.current?.channel===workspaceGoal)&&(active||state==='paused')&&<>
                {(['pause','drain','finish','stop','emergency'] as const).map((action,i)=>
                  <button type="button" key={action} className="lt-menu-item"
                    onClick={()=>onRequestControl(i===0&&state==='paused'?'resume':action)}>
                    {[state==='paused'?'恢复派发':'暂停派发','等待在途任务结束','完成队列后结束','请求停止','紧急停止'][i]}
                  </button>)}
              </>}
            </div>
          </details>
          {pending&&<Button type="button" variant="ghost" size="icon" title="停止本次任务" aria-label="停止本次任务"
            onClick={()=>onRequestControl('stop',{task:pending.id})}><CircleStop size={17}/></Button>}
          <Button type="submit" size="icon" aria-label={message?'发送留言':'发送给 Lead'} className="shrink-0 rounded-lg"
            disabled={!text.trim()||text.trim().length>32000||busy||!!blocked&&!(manager&&['/clear','/compact','/new'].includes(text.trim()))}>
            {busy?<LoaderCircle size={16} className="animate-spin"/>:<ArrowUp size={17}/>}
          </Button>
        </div>
      </form>
      <div className="mt-2 flex min-h-7 flex-wrap items-center justify-between gap-2 px-1 text-xs text-ink-2">
        <div className="flex items-center gap-2.5">
          <ContextWindow snapshot={snapshot} footer/>
          {!isDemo&&provider&&(personal&&!spec.ideas_only?
            <span title="本机 Agent 可用当前用户权限读写文件、运行命令。工作目录不限制系统权限。" className="whitespace-nowrap"><span className="hidden @[530px]/chat:inline">本机 · </span>完整权限</span>:
            <span title={spec.ideas_only?'本目标仅收集想法':'仅在可信项目中运行 labtree autonomy enable --native-agent 可启用本机工具。'}>受限对话</span>)}
        </div>
        {text.length>32000?<span role="alert" className="text-red">消息过长</span>:blocked?<span>{blocked}</span>:
          isDemo?<span>示例</span>:!message&&chatLink?.(observation?{item:observation,save:()=>saveObservation(observation)}:undefined,busy||!!pending)}
      </div>
    </div>
  </div>;
  if(!visible)return null;
  const actions=!message&&<>
    {!library&&add}
    {wide&&<Button size="icon" variant="ghost" aria-label={pinned?'取消固定':'固定面板'} title={pinned?'取消固定':'固定面板'}
      onClick={()=>{setFull(false);setPinned(!pinned)}}>{pinned?<PinOff size={15}/>:<Pin size={15}/>}</Button>}
    <Button size="icon" variant="ghost" aria-label={full?'退出全屏':'全屏对话'} title={full?'退出全屏':'全屏对话'}
      onClick={()=>setFull(!full)}>{full?<Minimize2 size={15}/>:<Maximize2 size={15}/>}</Button>
  </>;
  if(docked)return <aside aria-label="Lead 面板" className="flex w-[clamp(388px,30vw,460px)] shrink-0 flex-col border-s border-line bg-surface">
    <div className="flex shrink-0 items-center gap-1 border-b border-line px-3 py-2">
      <Bot size={16} className="me-1 shrink-0 text-ink-2"/>
      <h2 className="me-auto truncate text-copy-13 font-medium" title={title}>{titleNode}</h2>
      {actions}
      <Button size="icon" variant="ghost" aria-label="关闭 Lead" onClick={close}><X size={16}/></Button>
    </div>
    {content}
  </aside>;
  return <Surface open={visible} sheet full={full} actions={actions} initialFocus={blocked ? undefined : composer}
    title={message?'任务留言':titleNode} onClose={close}>{content}</Surface>;
}
