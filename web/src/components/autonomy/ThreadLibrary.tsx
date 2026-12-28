import { useState, type FormEvent } from 'react';
import { Archive, ArchiveRestore, Check, ChevronLeft, MessageSquare, Pin, PinOff, Plus, Search, SlidersHorizontal } from 'lucide-react';
import type { Conversation, ConversationChange, Effort, Provider } from '../../autonomy/types';
import type { Conversations } from '../../autonomy/useConversations';
import { formatUnixTime, versionCaption } from '../../autonomy/lineage';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { SelectField } from '../ui/controls';
import { Field, control, providerName } from './ActionForm';
import { Harness, ModelControls } from './ModelControls';
import { TurnTiming } from './TurnTiming';
import { SentPrompt } from './DrawHistory';
import { MarkdownView } from './MarkdownView';

function categories(c: Conversation, manager:Conversations) {
  const {missions,nodes}=manager.index;
  return [...c.goals.map(id=>missions.find(g=>g.id===id)?.spec.goal),
    ...c.versions.map(id=>{const n=nodes.find(n=>n.id===id);return n?(versionCaption(n.title).tag||n.title):id}),
    ...c.tags].filter(x=>x&&x!==c.title).join(' · ');
}

export function ThreadLibrary({manager:m,focus,goal}:{manager:Conversations;focus?:string;goal?:string}) {
  const [query,search]=useState('');
  const [archive,showArchive]=useState(false);
  const [filter,selectFilter]=useState('');
  const [busy,pending]=useState(false);
  const [error,notice]=useState('');
  const [editing,edit]=useState<Conversation>();
  const mode=editing?'edit':m.mode??'list';
  const current=editing??m.current;
  const creating=mode==='new';
  const [title,rename]=useState(creating?'':current?.title||'');
  const [tags,tag]=useState(creating?'':current?.tags.join('，')||'');
  const [goals,link]=useState<string[]>(creating?(goal?[goal]:[]):current?.goals||[]);
  const [versions,refer]=useState<string[]>(creating?(focus?[focus]:[]):current?.versions||[]);
  const [provider,choose]=useState<Provider|undefined>(current?.provider||m.index.providers[0]);
  const [model,setModel]=useState(current?.model||'');
  const [effort,setEffort]=useState<Effort>(current?.effort||'');
  const [transfer,setTransfer]=useState<'continue'|'fresh'|'review'>('continue');
  const [note,setNote]=useState('');
  const close=()=>{if(editing){edit(undefined);notice('')}else{m.show(null);m.inspect(null)}};
  async function change(cmd:ConversationChange,item?:Conversation){
    if(busy)return;
    pending(true);notice('');
    try{await m.change(cmd,item);edit(undefined)}
    catch(e){notice(e instanceof Error?e.message:'操作失败')}finally{pending(false)}
  }
  const save=(e:FormEvent)=>{
    e.preventDefault();
    const metadata={title:title.trim(),goals,versions,tags:tags.split(/[,，\n]/).map(t=>t.trim()).filter(Boolean)};
    if(mode==='edit')void change({action:'edit',...metadata},current);
    else if(mode==='new')void change({action:'new',...metadata,provider,model,effort,transfer});
    else void change({action:'switch',provider,model,effort,transfer,note});
  };
  const workspace=m.index;
  const toggle=(ids:string[],id:string)=>ids.includes(id)?ids.filter(x=>x!==id):[...ids,id];
  const list=m.threads.filter(c=>!c.empty&&c.archived===archive&&(!filter||c.provider===filter||c.versions.includes(filter)||c.goals.includes(filter)))
    .filter(c=>(c.title+' '+categories(c,m)+' '+c.model+' '+(c.provider&&providerName[c.provider])).toLowerCase().includes(query.trim().toLowerCase()));
  const task=m.snapshot?.tasks.find(t=>t.id===m.displayTask);
  const run=m.snapshot?.events.filter(e=>e.kind==='provider'&&e.body.task===task?.id).at(-1)?.body;
  const taskCalls=m.snapshot?.events.filter(e=>e.body.task===task?.id&&e.kind==='tool')||[];
  const heading=task?'执行记录':mode==='list'?'全部对话':mode==='edit'?'标题与分类':creating?'新对话':'切换负责人';
  return <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-surface">
    <div className="mx-auto w-full max-w-[720px] px-4 pt-3 pb-5 text-sm">
      <header className="mb-4 flex items-center gap-2">
        <Button type="button" variant="ghost" size="icon" aria-label="返回对话" onClick={close}><ChevronLeft size={16}/></Button>
        <h2 className="me-auto font-medium">{heading}</h2>
        {mode==='list'&&<Button size="sm" onClick={()=>m.show('new')}><Plus size={14}/>新对话</Button>}
      </header>
      {error&&<p role="alert" className="mb-2 break-words text-copy-13 text-red">{error}</p>}
      {task?<div className="grid gap-3 text-copy-13">
        <p className="break-words">{String(task.request.instruction||'')}</p>
        <div className="flex flex-wrap gap-2 text-ink-2">
          <span>{task.provider && providerName[task.provider]}</span><span>{String(task.request.model||'')}</span>
          <span>{String(task.request.effort||'')}</span><time>{formatUnixTime(task.started)}</time>
        </div>
        {run&&<div className="grid gap-1.5">
          <p>派发给 {providerName[run.provider as Provider]} · {run.model||'工具默认模型'} {run.effort} · {run.transport}</p>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-ink-2 tabular-nums">
            <TurnTiming task={task}/>
            {task.usage.input_tokens!=null&&<span>输入 {task.usage.input_tokens.toLocaleString()}</span>}
            {task.usage.cached_input_tokens!=null&&<span>缓存读取 {task.usage.cached_input_tokens.toLocaleString()}</span>}
            {task.usage.output_tokens!=null&&<span>输出 {task.usage.output_tokens.toLocaleString()}</span>}
            {task.ended&&task.started&&<span>总用时 {(task.ended-task.started).toFixed(1)} 秒</span>}
          </div>
          <p className="text-xs text-ink-2">{run.continued_from?'续接原会话':'新会话'} · {run.workspace_access?'本机完整权限':'受限工具'}。原生客户端未报告的内部模型和用量未知。</p>
          {m.client&&<SentPrompt client={m.client} task={task.id}/>}
        </div>}
        {taskCalls.length>0&&<details><summary>项目命令 · {taskCalls.length}</summary>
          {taskCalls.map(c=><div key={c.id} className="my-1 flex gap-2"><time>{formatUnixTime(c.created)}</time><code>{c.body.name}</code></div>)}</details>}
        <MarkdownView text={task.summary||'等待回复'}/>
      </div>:mode==='list'?<>
        <div className="mb-3 flex flex-wrap gap-2">
          <label className="flex min-h-8 min-w-0 flex-1 basis-36 items-center gap-2 rounded-md border border-line-strong px-2">
            <Search size={14} className="shrink-0 text-ink-3"/><input value={query} onChange={e=>search(e.target.value)} aria-label="搜索对话"
              placeholder="搜索对话或分类" className="min-w-0 flex-1 bg-transparent text-base outline-none sm:text-sm"/>
          </label>
          <SelectField className="max-w-40" label="筛选对话" value={filter} onChange={selectFilter} options={[
            {label:'全部分类',value:''},...workspace.providers.map(p=>({value:p,label:providerName[p]})),
            ...workspace.missions.map(g=>({value:g.id,label:g.spec.goal})),...workspace.nodes.map(n=>({value:n.id,label:n.title})),
          ]}/>
        </div>
        <div className="mb-2 flex items-center gap-1 text-copy-13">
          {['最近','已归档'].map((name,i)=><Button key={name} variant={archive===!!i?'secondary':'ghost'} size="sm" onClick={()=>showArchive(!!i)}>{name}</Button>)}
        </div>
        <div className="divide-y divide-line">{list.map(c=><div key={c.id} className="group flex min-w-0 items-center gap-1 py-1.5">
          <button onClick={()=>c.archived?change({action:'edit',archived:false},c):m.select(c.id)} disabled={busy}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-md p-2 text-start hover:bg-hover" aria-label={c.title}>
            {c.pinned?<Pin size={14} className="shrink-0"/>:<MessageSquare size={14} className="shrink-0 text-ink-3"/>}
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate font-medium">{c.title}</span>
              <span className="truncate text-xs text-ink-2">{[c.provider&&providerName[c.provider],categories(c,m),c.busy?'处理中':formatUnixTime(c.changed)].filter(Boolean).join(' · ')}</span>
            </span>
            {m.current?.id===c.id&&<Check size={14} className="shrink-0"/>}
          </button>
          {!archive&&<>
            <Button size="icon" variant="ghost" aria-label={c.pinned?'取消置顶':'置顶'} title={c.pinned?'取消置顶':'置顶'}
              onClick={()=>change({action:'edit',pinned:!c.pinned},c)}>{c.pinned?<PinOff size={14}/>:<Pin size={14}/>}</Button>
            <Button size="icon" variant="ghost" aria-label="标题与分类" title="标题与分类"
              onClick={()=>{edit(c);rename(c.title);tag(c.tags.join('，'));link(c.goals);refer(c.versions)}}><SlidersHorizontal size={14}/></Button>
          </>}
          <Button size="icon" variant="ghost" aria-label={archive?'恢复对话':'归档对话'} title={archive?'恢复对话':'归档对话'}
            disabled={c.busy||busy} onClick={()=>change({action:'edit',archived:!archive},c)}>
            {archive?<ArchiveRestore size={14}/>:<Archive size={14}/>}
          </Button>
        </div>)}</div>
        {!list.length&&<p className="py-10 text-center text-copy-13 text-ink-3">{archive?'没有已归档对话':'没有匹配的对话'}</p>}
      </>:<form onSubmit={save} className="grid min-w-0 gap-4">
        {mode!=='switch'&&<>
          <Field label="标题"><input className={control} placeholder="留空时由第一条消息命名" value={title} maxLength={160} onChange={e=>rename(e.target.value)}/></Field>
          <Field label="分类"><input className={control} placeholder="用逗号分隔" value={tags} onChange={e=>tag(e.target.value)}/></Field>
          {([['目标',workspace.missions.map(g=>({id:g.id,label:g.spec.goal})),goals,link],
             ['版本',workspace.nodes.map(n=>({id:n.id,label:n.title})),versions,refer]] as const).map(([name,options,ids,set])=>options.length>0&&
            <details key={name} className="border-b border-line pb-2"><summary className="cursor-pointer text-copy-13 font-medium">关联{name} · {ids.length}</summary>
              <div className="mt-1 grid max-h-44 overflow-auto">{options.map(o=><label key={o.id} className="flex min-h-9 items-center gap-2 text-copy-13">
                <input type="checkbox" className="accent-ink" checked={ids.includes(o.id)} onChange={()=>set(toggle(ids,o.id))}/>{o.label}
              </label>)}</div>
            </details>)}
        </>}
        {mode!=='edit'&&<>
          <Field label="负责人"><Harness role="对话" options={workspace.providers} value={provider} placeholder="选择工具"
            onChange={p=>{choose(p);setModel('');setEffort('')}}/></Field>
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_110px] items-end gap-2">
            <span className="text-copy-13">模型</span><span className="text-copy-13">推理强度</span>
            <ModelControls key={provider} client={m.client} role="对话" provider={provider} model={model} effort={effort}
              onModel={setModel} onEffort={setEffort}/>
          </div>
        </>}
        {(mode==='switch'||creating)&&<>
          <Field label="上下文"><SelectField variant="field" label="交接方式" value={transfer} onChange={setTransfer}
            options={[{value:'continue',label:creating?'关联目标与版本':'接力 · 近期摘要与证据'},{value:'review',label:'审查 · 目标与指定证据'},{value:'fresh',label:'空白 · 仅问题和必要约束'}]}/></Field>
          {transfer!=='continue'&&<p className="text-copy-13 text-ink-2">不带入过去的讨论和结论。{workspace.native_agent?'本机工具仍可访问项目文件。需隔离时请使用独立抽卡或托管审查。':'使用受限工具。'}</p>}
          {!creating&&transfer==='continue'&&<Field label="补充交接说明"><textarea value={note} className={control} rows={3} onChange={e=>setNote(e.target.value)}/></Field>}
        </>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>取消</Button>
          <Button type="submit" disabled={busy||(!provider&&mode!=='edit')}>{creating?'创建对话':mode==='edit'?'保存':'确认切换'}</Button>
        </div>
      </form>}
    </div>
  </div>;
}
