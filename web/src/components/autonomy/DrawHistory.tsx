import { useState } from 'react';
import { ChevronRight, Quote } from 'lucide-react';
import type { AutonomyClient } from '../../autonomy/client';
import type { MissionSnapshot } from '../../autonomy/types';
import { materialLabel } from '../../autonomy/sampling';
import { StatusPill } from '../ui/primitives';
import { providerName } from './ActionForm';
import { exposureNames, recordedExposure, type DrawMember } from './drawMessages';
import { outcomeName } from './EvidenceReview';

export function DrawTags({member}:{member:DrawMember}) {
  const {exposure,strategy,perspective,provider,model,effort}=member;
  const role=strategy || perspective;
  const tool=provider ? providerName[provider]+' / '+(model || '默认模型') : model;
  return <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-ink-2 empty:hidden">
    {exposure && <span className="rounded bg-inset px-1.5 py-0.5 font-medium text-ink">{exposureNames[exposure]}</span>}
    {role && <span className="max-w-full truncate rounded border border-line-soft px-1.5 py-0.5"
      title={[strategy,perspective].filter(Boolean).join(' · ')}>{role}</span>}
    {tool && <span className="min-w-0 truncate" title={[tool,effort].filter(Boolean).join(' · ')}>{tool}</span>}
  </div>;
}

export function SentPrompt({client,task}:{client:AutonomyClient;task:string}) {
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(false);
  return <details className="pt-1 text-ink-2" onToggle={async e=>{
    if (!e.currentTarget.open || loading) return;
    setLoading(true);
    try {
      const result = await client.getTaskContext(task);
      setText(result.prompt && (result.sent||result.recorded)
        ? (result.sent?'':'已构造，未确认发送。\n')+result.prompt : '尚无本轮输入记录。');
    } catch (err) {
      setText((err as Error).message);
    } finally {
      setLoading(false);
    }
  }}>
    <summary className="cursor-pointer">查看本轮输入</summary>
    <pre className="mt-2 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md bg-inset p-2 text-xs">{loading ? '读取中…' : text}</pre>
  </details>;
}

export function DrawHistory({snapshot,client,onQuote,onDraw}:{
  snapshot:MissionSnapshot;
  client:AutonomyClient|null;
  onQuote?:(id:string)=>void;
  onDraw?:()=>void;
}) {
  const pool=snapshot.exploration;
  const members=new Map<string,DrawMember>();
  const events=new Map(snapshot.events.map(e=>[e.id,e]));
  const jobs=new Map(snapshot.tasks.map(t=>[t.id,t]));
  for(const event of snapshot.events){
    if(event.kind!=='sample')continue;
    for(const member of event.body.members ?? [])members.set(member.task,{
      ...member, exposure:member.exposure ?? recordedExposure(jobs.get(member.task)?.request.context),
    });
  }
  const groups=new Map<string,MissionSnapshot['ideas']>();
  const minority=new Set(pool?.minority);
  for(const idea of snapshot.ideas){
    const name=(pool?.ideas[idea.id]?.mechanism ?? idea.body.mechanism) || '未分类';
    if(!groups.has(name))groups.set(name,[]);
    groups.get(name)!.push(idea);
  }
  const count=groups.size-Number(groups.has('未分类'));
  return <section aria-label="机制地图" className="min-w-0 text-copy-13 [overflow-wrap:anywhere]">
    <div className="mb-3 flex items-center justify-between gap-2">
      <h3 className="font-medium tabular-nums">{count} 种机制
        {minority.size>0 && <span className="font-normal text-ink-2"> · {minority.size} 条独立思路待验证</span>}
      </h3>
      {onDraw && <button type="button" className="min-h-8 shrink-0 font-medium text-accent-ink hover:underline"
        onClick={onDraw}>对话抽卡</button>}
    </div>
    {!groups.size && <p className="py-6 text-center text-ink-2">还没有想法。抽卡结果会按机制汇总在这里。</p>}
    {[...groups].map(([name,ideas])=><details key={name} open className="group/mechanism border-t border-line">
      <summary className="flex cursor-pointer list-none items-center gap-2 py-3 font-medium [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden size={14} className="shrink-0 text-ink-2 group-open/mechanism:rotate-90"/>
        <span>{name}</span>
        {ideas.some(i=>pool?.ideas[i.id]?.new) && <span className="shrink-0 text-xs text-accent-ink">新机制</span>}
        <span className="ms-auto text-xs tabular-nums text-ink-2">{ideas.length}</span>
      </summary>
      <div className="divide-y divide-line-soft ps-5">
        {ideas.map(({id,source,body})=>{
          const info=pool?.ideas[id];
          const status=info?.status || 'untested';
          const job=jobs.get(source);
          const member=members.get(source);
          return <article key={id} className="grid min-w-0 gap-2 pb-3 pt-3 first:pt-0">
            {member ? <DrawTags member={member}/> : job?.provider &&
              <DrawTags member={{task:source,provider:job.provider,model:String(job.request.model||'')}}/>}
            <div>
              <p className="whitespace-pre-wrap leading-relaxed">{body.text}</p>
              {body.prediction && <p className="mt-1 text-ink-2">预测 · {body.prediction}</p>}
              {body.probe && <p className="mt-1 text-ink-2">验证 · {body.probe}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <StatusPill className="text-xs" tone={status==='verified'?'green':status==='refuted'?'red':status==='recheck'?'orange':'neutral'}>
                {outcomeName[status]}
              </StatusPill>
              {minority.has(id) && <span className="text-ink-2">少数路线</span>}
              {onQuote && <button type="button" className="ms-auto inline-flex min-h-7 items-center gap-1 text-accent-ink hover:underline"
                aria-label={'引用到对话 · '+body.text.slice(0,50)} onClick={()=>onQuote(id)}>
                <Quote size={12} aria-hidden/>引用到对话
              </button>}
            </div>
            {(body.assumptions || body.falsifier || body.difference || info?.text || body.sources?.length>0 || job) &&
              <details className="text-xs text-ink-2">
                <summary className="cursor-pointer hover:text-ink">依据与来源</summary>
                <div className="mt-2 grid gap-1.5">
                  {body.assumptions && <p>前提 · {body.assumptions}</p>}
                  {body.falsifier && <p>反证条件 · {body.falsifier}</p>}
                  {body.difference && <p>与已知路线的差异 · {body.difference}</p>}
                  {info?.text && <p>验证记录 · {info.text}</p>}
                  {member?.perspective && <p>视角 · {member.perspective}</p>}
                  {body.sources?.map(ref=>{
                    const event=events.get(ref);
                    return <p key={ref}>{event && materialLabel(event) || ref}</p>;
                  })}
                  {job && client && !client.preview && <SentPrompt client={client} task={source}/>}
                </div>
              </details>}
          </article>;
        })}
      </div>
    </details>)}
  </section>;
}
