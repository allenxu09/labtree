import { useState } from 'react';
import { ChevronLeft, GitBranch, LockKeyhole, MessageSquarePlus, Plus, Trash2 } from 'lucide-react';
import type { Conversations } from '../../autonomy/useConversations';
import type { JournalEvent, Provider, WorkerRole, WorkerRoute, WorkerRules, WorkItem } from '../../autonomy/types';
import { formatUnixTime, TASK_STATE_META } from '../../autonomy/lineage';
import { Button } from '../ui/button';
import { SelectField } from '../ui/controls';
import { StatusPill } from '../ui/primitives';
import { control, providerName } from './ActionForm';
import { Harness, ModelControls } from './ModelControls';
import { EvidenceReview } from './EvidenceReview';
import { MarkdownView } from './MarkdownView';

const roles={any:'默认',explore:'探索抽卡',review:'审查',rebut:'反驳',verify:'验证',implement:'实现',recover:'故障接手',run:'执行'};
const selectRoles=Object.keys(roles).filter(r=>r!=='run') as WorkerRole[];

function Worker({m,route,onChange,options,label='子任务'}:{
  m:Conversations;route?:WorkerRoute;onChange:(r?:WorkerRoute)=>void;options?:Provider[];label?:string;
}){
  return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_106px] gap-2">
    <div className="col-span-2">
      <Harness role={label} options={options||m.index.providers} value={route?.provider} placeholder="选择工具"
        onChange={provider=>onChange(provider?{provider,locked:route?.locked}:undefined)}/>
    </div>
    {route&&<ModelControls key={route.provider} role={label} client={m.client} provider={route.provider} model={route.model||''}
      effort={route.effort||''} onModel={model=>onChange({...route,model})} onEffort={effort=>onChange({...route,effort})}/>}
  </div>;
}

export function Rules({m,defaultOpen}:{m:Conversations;defaultOpen?:WorkerRole}){
  const [rules,edit]=useState<WorkerRules>(m.index.routing||{});
  const [open,pick]=useState<WorkerRole|undefined>(defaultOpen);
  const [busy,pending]=useState(false);
  const [saved,markSaved]=useState(false);
  const [error,fail]=useState('');
  const directions=m.snapshot?.directions;
  const pool=rules.explore_pool ?? [];
  const locked=rules.explore?.locked || rules.any?.locked;
  const setPool=(explore_pool:WorkerRoute[])=>edit({...rules,explore_pool});
  return <>
    <p className="mb-4 text-copy-13 text-ink-2">锁定的分工优先于对话中的临时指定和抽卡模型池。</p>
    <div className="divide-y divide-line border-y border-line">
      {selectRoles.filter(r=>r!=='recover'||m.index.handoff_edits).map(role=>{
        const rule=rules[role];
        return <div key={role}>
          <button className="flex min-h-11 w-full items-center gap-2 rounded px-2 text-sm hover:bg-hover" onClick={()=>pick(open===role?undefined:role)} aria-expanded={role===open}>
            <span className="shrink-0 font-medium">{roles[role]}</span>
            <span className="ms-auto truncate text-copy-13 text-ink-2">
              {role==='explore' && pool.length && !locked ? '模型池 · '+pool.length :
                rule && [providerName[rule.provider],rule.model,rule.effort].filter(Boolean).join(' · ')}
            </span>
            {rule?.locked?<LockKeyhole size={14}/>:!rule?<Plus size={14}/>:'编辑'}
          </button>
          {open===role&&<div className="grid gap-3 px-2 pb-3">
            {role==='explore' && <div className="grid gap-2 border-b border-line-soft pb-3">
              <h3 className="text-copy-13 font-medium">抽卡模型池</h3>
              <p className="text-xs text-ink-2">{locked?'分工已锁定，模型池暂不生效。':
                '默认按顺序轮换。留空时沿用探索分工，未设置时使用当前对话模型。'}</p>
              {pool.map((entry,i)=>{
                const update=(value?:WorkerRoute)=>setPool(value ? pool.map((r,j)=>j===i?value:r) : pool.filter((_,j)=>j!==i));
                return <div key={i} className="flex min-w-0 items-start gap-2 rounded-md bg-inset p-2">
                  <div className="min-w-0 flex-1"><Worker m={m} label={'抽卡模型 '+(i+1)} route={entry} onChange={update}/></div>
                  <Button size="icon" variant="ghost" aria-label={'移除模型 '+(i+1)} onClick={()=>update()}><Trash2 size={14}/></Button>
                </div>;
              })}
              <Harness role="添加抽卡模型" options={m.index.providers} placeholder="＋ 添加模型到池中"
                onChange={provider=>{if(provider)setPool([...pool,{provider}])}}/>
            </div>}
            {role==='explore' && <h3 className="text-copy-13 font-medium">单一探索分工</h3>}
            <Worker m={m} route={rule} onChange={r=>edit({...rules,[role]:r})}/>
            {rule&&<div className="flex items-center justify-between">
              <label className="flex items-center gap-2 text-copy-13"><input type="checkbox" className="accent-ink" checked={!!rule.locked}
                onChange={e=>edit({...rules,[role]:{...rule,locked:e.target.checked}})}/>锁定分工</label>
              <Button size="icon" variant="ghost" aria-label="移除分工" onClick={()=>{edit({...rules,[role]:undefined});pick(undefined)}}><Trash2 size={14}/></Button>
            </div>}
          </div>}
        </div>
      })}
    </div>
    {directions&&Object.keys(directions).length>0&&<div className="mt-4 space-y-1 text-copy-13">
      <h3 className="font-medium">本对话的偏好</h3>
      {selectRoles.map(r=>{const rule=directions[r];return rule&&<p key={r}>{[roles[r],providerName[rule.provider],rule.model,rule.effort].filter(Boolean).join(' · ')}</p>})}
    </div>}
    <p className="my-3 text-copy-13 text-ink-2">可直接说「这次审查用 Claude Code 的 sonnet，effort high」。加「以后」会保存为对话偏好。</p>
    <p className="text-xs text-ink-2">分工适用于工作台派发。原生工具自行启动的子任务由工具管理。</p>
    {error&&<p className="my-2 text-copy-13 text-red" role="alert">{error}</p>}
    <div className="mt-5 flex items-center justify-end gap-3">
      {saved && <span className="text-copy-13 text-green" role="status">已保存</span>}
      <Button size="sm" disabled={busy} onClick={async()=>{
        pending(true);fail('');markSaved(false);try{await m.setRules(rules);markSaved(true)}catch(e){fail((e as Error).message)}finally{pending(false)}
      }}>保存项目分工</Button>
    </div>
  </>;
}

export function RouteRequest({m,event}:{m:Conversations;event:JournalEvent}){
  const [route,select]=useState<WorkerRoute>();
  const [remember,keep]=useState(false);
  const [error,fail]=useState('');
  const [busy,pending]=useState(false);
  const spec=m.index.missions.find(g=>g.id===event.mission)?.spec;
  async function send(defer=false) {
    pending(true);
    try{await m.control(event.mission,{op:'assign',decision:event.id,route:defer?undefined:route,remember})}
    catch(e){fail((e as Error).message)}finally{pending(false)}
  }
  const request=event.body.assignment;
  return <section className="mb-3 grid gap-3 rounded-lg border border-line p-3">
    <h3 className="font-medium">{event.body.text}</h3>
    <div className="text-copy-13 text-ink-2">{request.count&&request.count+' 个独立任务 · '}{request.instruction}</div>
    <Worker m={m} route={route} onChange={select} options={spec?.providers}/>
    <label className="flex items-center gap-2 text-copy-13"><input type="checkbox" className="accent-ink" checked={remember} onChange={e=>keep(e.target.checked)}/>本对话沿用</label>
    {error&&<p role="alert" className="text-copy-13 text-red">{error}</p>}
    <div className="flex justify-end gap-2">
      <Button size="sm" variant="ghost" disabled={busy} onClick={()=>send(true)}>暂不派发</Button>
      <Button size="sm" disabled={!route||busy} onClick={()=>send()}>确认派发</Button>
    </div>
  </section>;
}

function Group({m,item}:{m:Conversations;item:WorkItem}){
  const [target,setTarget]=useState('');
  const [message,reply]=useState('');
  const [error,fail]=useState('');
  const [thread,choose]=useState('');
  const [busy,pending]=useState(false);
  const recipients=m.threads.filter(t=>!t.archived&&t.channel!==item.owner);
  const done=item.tasks.filter(t=>['done','failed','interrupted','cancelled'].includes(t.state)).length;
  const execute=async(run:()=>Promise<void>)=>{
    if(busy)return;
    pending(true);fail('');
    try{await run();reply('');setTarget('')}catch(e){fail((e as Error).message)}finally{pending(false)}
  };
  return <section className="mb-3 min-w-0 rounded-lg border border-line">
    <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-copy-13">
      <GitBranch size={14} className="shrink-0 text-ink-2"/>
      <h3 className="min-w-0 flex-1 truncate font-medium">{item.tasks[0].instruction}</h3>
      <span className="tabular-nums text-ink-2">{done} / {item.tasks.length}</span>
    </div>
    <div className="divide-y divide-line">{item.tasks.map(t=>{
      const meta=TASK_STATE_META[t.state];
      const complete=['done','failed','interrupted','cancelled'].includes(t.state);
      return <details key={t.task} className="p-3 text-copy-13">
        <summary className="flex cursor-pointer items-center gap-2">
          {t.depth>1&&<span className="text-ink-3">↳</span>}
          <span className="truncate">{[roles[t.role],t.provider&&providerName[t.provider],t.model,t.effort].filter(Boolean).join(' · ')}</span>
          <StatusPill className="ms-auto shrink-0" tone={meta.tone}>{meta.label}</StatusPill>
        </summary>
        <p className="my-2 break-words text-ink-2">{t.instruction}</p>
        <div className="flex flex-wrap gap-2 text-xs text-ink-2">
          <code>{t.task}</code><time>{formatUnixTime(t.started)}</time>
          <span>{{fresh:'独立采样',review:'独立审查',focused:'聚焦',informed:'带项目资料',full:'带历史'}[t.context]}</span>
          {t.usage.input_tokens!=null&&<span>输入 {t.usage.input_tokens}</span>}
          {t.usage.cached_input_tokens!=null&&<span>缓存 {t.usage.cached_input_tokens}</span>}
          {t.usage.cost_usd!=null&&<span>{'$'+t.usage.cost_usd}</span>}
        </div>
        {t.summary&&<div className="my-3 break-words"><MarkdownView text={t.summary}/></div>}
        {t.role!=='run'&&<div className="mt-2 flex flex-wrap gap-2">
          {complete?<Button variant="outline" size="sm" disabled={busy} onClick={()=>execute(()=>m.change({action:'promote',task:t.task,provider:t.provider||undefined,model:t.model,effort:t.effort}))}>
            <MessageSquarePlus size={14}/>转为独立对话</Button>:
            <Button variant="outline" size="sm" onClick={()=>setTarget(t.task)}>追加要求</Button>}
          {t.state==='done'&&t.resumable&&item.goal===m.current?.channel&&
            <Button variant="ghost" size="sm" onClick={()=>setTarget(t.task)}>继续追问</Button>}
        </div>}
        {target===t.task&&<form className="mt-2 flex gap-2" onSubmit={e=>{
          e.preventDefault();void execute(async()=>{
            if(complete)await m.send({op:'lead',intent:'discuss',text:'@'+t.task+' '+message,targets:[],after_completion:m.snapshot?.mission.state==='discussion'});
            else await m.control(item.goal,{op:'message',targets:[t.task],text:message});
          })
        }}>
          <input className={control} aria-label="补充要求" value={message} onChange={e=>reply(e.target.value)} autoFocus placeholder={complete?'继续这条子任务':'下一次读取任务时可见'}/>
          <Button size="sm" disabled={busy||!message.trim()}>发送</Button>
        </form>}
      </details>
    })}</div>
    {recipients.length>0&&done<item.tasks.length&&<details className="border-t border-line px-3 py-2 text-copy-13">
      <summary className="cursor-pointer text-ink-2">移交工作</summary>
      <div className="mt-2 flex flex-wrap gap-2">
        <SelectField label="接手对话" className="min-w-0 flex-1" value={thread} onChange={choose}
          options={[{value:'',label:'选择接手对话'},...recipients.map(t=>({value:t.id,label:t.title}))]}/>
        <Button size="sm" disabled={busy||!thread} onClick={()=>execute(()=>m.control(item.goal,{op:'takeover',thread,work:item.id,previous:item.revision}))}>移交</Button>
      </div>
    </details>}
    {error&&<p role="alert" className="p-2 text-copy-13 text-red">{error}</p>}
  </section>;
}

export function routeRequests(m:Conversations){
  return m.snapshot?.route_requests || m.snapshot?.events.filter(e=>e.kind==='decision'&&e.body.assignment&&m.snapshot?.pending.includes(e.id))||[];
}

export function WorkPanel({manager:m}:{manager:Conversations}){
  const snapshot = m.snapshot;
  const reports=m.snapshot?.events.filter(e=>e.kind==='native_result')||[];
  const policy=m.mode==='rules', work=m.snapshot?.work||[], requests=routeRequests(m);
  return <div className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-surface">
    <div className="mx-auto w-full max-w-[660px] px-4 py-3 text-sm">
      <header className="mb-4 flex items-center gap-2">
        <Button variant="ghost" size="icon" aria-label="返回对话" onClick={()=>m.show(null)}><ChevronLeft size={16}/></Button>
        <h2 className="me-auto font-medium">{policy?'子 Agent 分工':'协作记录'}</h2>
        {!policy&&<Button variant="outline" size="sm" onClick={()=>m.show('rules')}>分工</Button>}
      </header>
      {policy?<Rules m={m}/>:<>
        {requests.map(e=><RouteRequest m={m} event={e} key={e.id}/>)}
        {snapshot && <EvidenceReview snapshot={snapshot} save={m.send}/>}
        {work.map(g=><Group key={g.id} m={m} item={g}/>)}
        {reports.length>0&&<section className="mt-3 border-t border-line pt-3">
          <h3 className="mb-2 font-medium">原生工具自报 · {reports.length}</h3>
          {reports.map(e=><details className="py-2 text-copy-13" key={e.id}>
            <summary className="cursor-pointer">{[roles[e.body.role as WorkerRole],e.body.provider,e.body.model,formatUnixTime(e.created)].filter(Boolean).join(' · ')}</summary>
            <MarkdownView text={e.body.text}/>
            <p className="text-xs text-ink-2">原生工具管理，用量未核实</p>
          </details>)}
        </section>}
        {!work.length&&!requests.length&&!reports.length&&<p className="py-8 text-center text-copy-13 text-ink-2">输入 @ 点名其他工具协作，任务和结果会留在这里。</p>}
      </>}
    </div>
  </div>;
}
