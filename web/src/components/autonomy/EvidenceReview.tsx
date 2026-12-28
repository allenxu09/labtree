import { useState } from 'react';
import type { AutonomyCommand, MissionSnapshot, Outcome, ReviewKind } from '../../autonomy/types';
import { formatUnixTime } from '../../autonomy/lineage';
import { Button } from '../ui/button';
import { SelectField } from '../ui/controls';
import { control, providerName } from './ActionForm';
import type { OrchestratePreset } from './OrchestratePanel';

const kinds = {claim:'观点', challenge:'质疑', response:'回应', recheck:'复核', dissent:'保留异议', conclusion:'结论'};
export const outcomeName = {untested:'待验证', testing:'验证中', deferred:'暂缓', insufficient:'证据不足',
  implementation_failed:'执行失败', refuted:'已证伪', verified:'有证据支持', recheck:'待复核'};
type Save = (cmd:AutonomyCommand)=>Promise<{id:string}>;

function Evidence({snapshot,selected,choose}:{snapshot:MissionSnapshot;selected:string;choose:(id:string)=>void}){
  const options=snapshot.events.filter(e=>['score','artifact'].includes(e.kind)).reverse().map(e=>({
    value:e.id,label:[e.body.node,e.kind==='artifact'?e.body.label||e.body.name:e.body.text||JSON.stringify(e.body.values),formatUnixTime(e.created)].filter(Boolean).join(' · '),
  }));
  return <SelectField label="引用证据" value={selected} onChange={choose} className="w-full"
    options={[{value:'',label:options.length?'选择评分或成果':'暂无评分或成果'},...options]}/>;
}

export function EvidenceReview({snapshot,save,onReview}:{snapshot:MissionSnapshot;save:Save;onReview?:(preset:OrchestratePreset)=>void}){
  const entries=snapshot.events.filter(e=>e.kind==='argument');
  const [target,respond]=useState('');
  const [text,write]=useState('');
  const [kind,setKind]=useState<ReviewKind>('claim');
  const [proof,cite]=useState('');
  const [issue,fail]=useState('');
  const [busy,pending]=useState(false);
  const previous=entries.find(e=>e.id===target);
  const reset=()=>{respond('');write('');setKind('claim');cite('');fail('')};
  const reply=(id:string)=>{reset();respond(id);setKind('challenge')};
  if(!entries.length&&!onReview&&!snapshot.work?.length)return null;
  return <details className="min-w-0 py-3 text-copy-13">
    <summary className="cursor-pointer font-medium">观点与复核 · {entries.length}</summary>
    <div className="divide-y divide-line-soft">{entries.map(e=>{
      const subject=entries.find(other=>other.id===e.body.target);
      const provider=snapshot.tasks.find(t=>t.id===e.source)?.provider;
      return <div key={e.id} className="space-y-1.5 py-3">
        <div className="flex flex-wrap gap-2 text-xs text-ink-2">
          <span>{provider?providerName[provider]:e.source==='human'?'你':e.source}</span>
          <span>{kinds[e.body.kind as ReviewKind]}</span>
          {e.review&&<span className="text-orange" title={e.review.join('，')}>待复核</span>}
          <time className="ms-auto">{formatUnixTime(e.created)}</time>
        </div>
        {subject&&<p className="truncate border-s-2 border-line ps-2 text-ink-2">{subject.body.text}</p>}
        <p className="whitespace-pre-wrap break-words">{e.body.text}</p>
        {e.body.probe&&<p className="text-ink-2">{e.body.probe}</p>}
        {e.body.evidence?.map((ref:string)=>{
          const evidence=snapshot.events.find(v=>v.id===ref);
          return <details key={ref}><summary className="cursor-pointer truncate text-xs text-ink-2">证据 · {evidence?.body.name||evidence?.body.node||ref}</summary>
            <div className="break-words py-1">{evidence?.body.text||JSON.stringify(evidence?.body.values)||ref}</div></details>
        })}
        <div className="flex gap-3">
          <button className="text-ink-2 hover:underline" onClick={()=>reply(e.id)}>回应</button>
          {onReview&&<button className="text-accent-ink hover:underline" onClick={()=>onReview({kind:'agent',evidence:e.id,role:'rebut'})}>请其他工具反驳</button>}
        </div>
      </div>
    })}</div>
    <form className="mt-2 grid min-w-0 gap-2" onSubmit={async e=>{
      e.preventDefault();
      if(busy)return;
      pending(true);
      try{await save({op:'argument',kind,text,target:target||undefined,evidence:proof?[proof]:[]});reset()}
      catch(err){fail((err as Error).message)}finally{pending(false)}
    }}>
      {previous&&<>
        <div className="flex min-w-0 gap-2 text-ink-2"><span className="flex-1 truncate">{previous.body.text}</span><button type="button" onClick={reset}>取消回应</button></div>
        <SelectField label="回应方式" value={kind} onChange={setKind} options={(Object.keys(kinds) as ReviewKind[]).filter(v=>v!=='claim').map(value=>({value,label:kinds[value]}))}/>
      </>}
      <textarea className={control} value={text} onChange={e=>write(e.target.value)} placeholder={previous?'理由和可验证的分歧':'记录一个可检验的观点'} rows={2}/>
      <Evidence snapshot={snapshot} selected={proof} choose={cite}/>
      {issue&&<p role="alert" className="text-red">{issue}</p>}
      <Button size="sm" variant="outline" className="justify-self-end" disabled={busy||!text.trim()||(kind==='conclusion'&&!proof)}>记录{kinds[kind]}</Button>
    </form>
  </details>;
}

export function CompareIdeas({snapshot,save}:{snapshot:MissionSnapshot;save:Save}){
  const [ids,select]=useState<string[]>([]);
  const [mode,setMode]=useState<'verification'|'regroup'>('verification');
  const [proof,cite]=useState('');
  const [busy,pending]=useState(false);
  const [issue,report]=useState('');
  if(!snapshot.ideas.length)return null;
  return <details className="py-3 text-copy-13">
    <summary className="cursor-pointer font-medium">对照预测与调整分类</summary>
    <form className="mt-2 grid min-w-0 gap-3" onSubmit={async e=>{
      e.preventDefault();
      if(busy)return;
      pending(true);report('');
      const form=e.currentTarget, data=new FormData(form);
      const reason=String(data.get('reason')||'');
      try{
        if(mode==='regroup')await save({op:mode,ideas:ids,mechanism:String(data.get('mechanism')),reason});
        else await save({op:mode,text:reason,evidence:proof?[proof]:[],
          predictions:Object.fromEntries(ids.map(id=>[id,String(data.get(id))])),
          outcomes:Object.fromEntries(ids.map(id=>[id,String(data.get('outcome-'+id)) as Outcome]))});
        select([]);form.reset();cite('');report('已记录');
      }catch(e){report((e as Error).message)}finally{pending(false)}
    }}>
      <SelectField label="处理想法" value={mode} onChange={setMode} options={[{value:'verification',label:'同一次验证'},{value:'regroup',label:'归入同一机制'}]}/>
      <div className="max-h-48 overflow-y-auto">{snapshot.ideas.map(i=><label key={i.id} className="flex min-h-8 items-center gap-2">
        <input type="checkbox" checked={ids.includes(i.id)} onChange={()=>{select(ids.includes(i.id)?ids.filter(id=>id!==i.id):[...ids,i.id]);report('')}}/>
        <span className="line-clamp-2">{i.body.text}</span>
      </label>)}</div>
      {ids.length>0&&<>
        {mode==='regroup'?<input name="mechanism" className={control} placeholder="机制名称" required/>:<>
          <Evidence snapshot={snapshot} selected={proof} choose={cite}/>
          {snapshot.ideas.filter(i=>ids.includes(i.id)).map(i=><div key={i.id} className="grid min-w-0 gap-1.5">
            <label className="grid gap-1.5">{i.body.text}
              <input className={control} name={i.id} defaultValue={i.body.prediction} placeholder="这个想法预测会出现什么结果" required/>
            </label>
            <SelectField label="验证状态" name={'outcome-'+i.id} defaultValue="insufficient" options={
              (['insufficient','verified','refuted','testing','implementation_failed','deferred'] as Outcome[])
              .map(value=>({value,label:outcomeName[value]}))}/>
          </div>)}
        </>}
        <textarea className={control} name="reason" placeholder={mode==='regroup'?'归类依据':'观察结果或暂缓理由'} rows={2} required/>
        <Button size="sm" variant="outline" disabled={busy}>保存记录</Button>
      </>}
      {issue&&<span role="status" className={issue==='已记录'?'text-green':'text-red'}>{issue}</span>}
    </form>
  </details>;
}
