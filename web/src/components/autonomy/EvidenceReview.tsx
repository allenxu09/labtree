import { useEffect, useRef, useState } from 'react';
import { linkedIdeas, probePlan, type ProbeSelection } from '../../autonomy/probe';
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

export function EvidenceReview({snapshot,save,onReview,onProbe}:{
  snapshot:MissionSnapshot; save:Save; onReview:(preset:OrchestratePreset)=>void; onProbe?:(selection:ProbeSelection)=>void;
}){
  const entries=snapshot.events.filter(e=>e.kind==='argument');
  const [target,respond]=useState('');
  const [text,write]=useState('');
  const [idea,link]=useState('');
  const [prediction,predict]=useState('');
  const [probe,propose]=useState('');
  const [kind,setKind]=useState<ReviewKind>('claim');
  const [proof,cite]=useState('');
  const [issue,fail]=useState('');
  const [busy,pending]=useState(false);
  const previous=entries.find(e=>e.id===target);
  const reset=()=>{respond('');write('');link('');predict('');propose('');setKind('claim');cite('');fail('')};
  const reply=(id:string)=>{reset();respond(id);setKind('challenge')};
  return <details className="min-w-0 py-3 text-copy-13">
    <summary className="cursor-pointer font-medium">观点与复核 · {entries.length}</summary>
    <div className="divide-y divide-line-soft">{entries.map(e=>{
      const subject=snapshot.events.find(other=>other.id===e.body.target);
      const ideas=linkedIdeas(snapshot,e);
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
        {e.body.prediction&&<p className="text-ink-2">预测 · {e.body.prediction}</p>}
        {e.body.probe&&<p className="whitespace-pre-wrap break-words text-ink-2">{e.body.probe}</p>}
        {e.body.evidence?.map((ref:string)=>{
          const evidence=snapshot.events.find(v=>v.id===ref);
          return <details key={ref}><summary className="cursor-pointer truncate text-xs text-ink-2">证据 · {evidence?.body.name||evidence?.body.node||ref}</summary>
            <div className="break-words py-1">{evidence?.body.text||JSON.stringify(evidence?.body.values)||ref}</div></details>
        })}
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          <button className="text-ink-2 hover:underline" onClick={()=>reply(e.id)}>回应</button>
          <button className="text-accent-ink hover:underline" onClick={()=>onReview({kind:'sample',approach:'challenge',evidence:e.id,ideas})}>定向反例</button>
          <button className="text-accent-ink hover:underline" onClick={()=>onReview({kind:'sample',approach:'gap',evidence:e.id,ideas})}>补采样</button>
          {onProbe && snapshot.ideas.length>0 && <button className="text-accent-ink hover:underline"
            onClick={()=>onProbe({target:e.id,ideas})}>拟定验证</button>}
        </div>
      </div>
    })}</div>
    <form className="mt-2 grid min-w-0 gap-2" onSubmit={async e=>{
      e.preventDefault();
      if(busy)return;
      pending(true);
      try{await save({op:'argument',kind,text,target:target||idea||undefined,evidence:proof?[proof]:[],prediction,probe});reset()}
      catch(err){fail((err as Error).message)}finally{pending(false)}
    }}>
      {previous&&<>
        <div className="flex min-w-0 gap-2 text-ink-2"><span className="flex-1 truncate">{previous.body.text}</span><button type="button" onClick={reset}>取消回应</button></div>
        <SelectField label="回应方式" value={kind} onChange={setKind} options={(Object.keys(kinds) as ReviewKind[]).filter(v=>v!=='claim').map(value=>({value,label:kinds[value]}))}/>
      </>}
      {!previous && snapshot.ideas.length>0 && <SelectField label="关联想法" value={idea} onChange={link}
        options={[{value:'',label:'关联想法（可选）'},...snapshot.ideas.map(i=>({value:i.id,label:i.body.text}))]}/>}
      <textarea className={control} value={text} onChange={e=>write(e.target.value)} placeholder={previous?'理由和可验证的分歧':'记录一个可检验的观点'} rows={2}/>
      <input className={control} aria-label="观点预测" value={prediction} onChange={e=>predict(e.target.value)} placeholder="可区分的预测（可选）"/>
      <input className={control} aria-label="观点检验" value={probe} onChange={e=>propose(e.target.value)} placeholder="怎样低成本检验（可选）"/>
      <Evidence snapshot={snapshot} selected={proof} choose={cite}/>
      {issue&&<p role="alert" className="text-red">{issue}</p>}
      <Button size="sm" variant="outline" className="justify-self-end" disabled={busy||!text.trim()||(kind==='conclusion'&&!proof)}>记录{kinds[kind]}</Button>
    </form>
  </details>;
}

export function CompareIdeas({snapshot,save,request,onPrepare}:{
  snapshot:MissionSnapshot; save:Save; request?:ProbeSelection; onPrepare:(preset:OrchestratePreset)=>void;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  const [ids,select] = useState<string[]>([]);
  const [mode,setMode] = useState<'verification'|'regroup'>('verification');
  const [target,respond] = useState('');
  const [proof,cite] = useState('');
  const [edits,edit] = useState<Record<string,string>>({});
  const [outcomes,judge] = useState<Record<string,Outcome>>({});
  const [notes,setNotes] = useState('');
  const [busy,pending] = useState(false);
  const [issue,report] = useState('');
  const [notice,notify] = useState('');
  const [planning,showPlan] = useState(false);
  const claims = snapshot.events.filter(e=>e.kind==='argument');
  const dispute = claims.find(e=>e.id===target);
  const selected = snapshot.ideas.filter(i=>ids.includes(i.id));
  const predictions = Object.fromEntries(selected.map(i=>{
    const ref = snapshot.exploration?.ideas[i.id]?.ref;
    const previous = ref && snapshot.events.find(e=>e.id===ref)?.body.predictions?.[i.id];
    return [i.id, edits[i.id] ?? (previous || i.body.prediction || '')];
  }));
  const description = probePlan(selected,predictions,dispute);
  const plan = [description, notes.trim()].filter(Boolean).join('\n');
  const needsEvidence = ids.some(id=>['verified','refuted'].includes(outcomes[id]));
  const canRun = snapshot.mission.state==='active' && !snapshot.mission.spec.ideas_only && snapshot.mission.spec.mode!=='manual';

  useEffect(()=>{
    if (!request || !panel.current) return;
    select(request.ideas);
    respond(request.target || '');
    setMode('verification');
    showPlan(true);
    cite('');judge({});report('');notify('');setNotes('');
    panel.current.open = true;
    panel.current.scrollIntoView({block:'nearest'});
  },[request]);

  if (!snapshot.ideas.length) return null;
  async function submit(command: AutonomyCommand, message: string) {
    if (busy) return false;
    pending(true);report('');notify('');
    try {
      await save(command);
      notify(message);
      return true;
    } catch (err) {
      report((err as Error).message);
      return false;
    } finally {
      pending(false);
    }
  }

  return <details ref={panel} className="py-3 text-copy-13">
    <summary className="cursor-pointer font-medium">对照预测、验证计划与手动归类</summary>
    <form className="mt-2 grid min-w-0 gap-3" onSubmit={async e=>{
      e.preventDefault();
      if (busy || !ids.length) return;
      const form=e.currentTarget, data=new FormData(form);
      const reason=String(data.get('reason')||'');
      const cmd: AutonomyCommand = mode==='regroup'
        ? {op:mode,ideas:ids,mechanism:String(data.get('mechanism')),reason}
        : {op:mode,text:reason,evidence:proof?[proof]:[],target:target||undefined,predictions,
            outcomes:Object.fromEntries(ids.map(id=>[id,outcomes[id]||'insufficient']))};
      if (await submit(cmd,'已记录')) {
        select([]);form.reset();cite('');edit({});judge({});respond('');setNotes('');showPlan(false);
      }
    }}>
      <SelectField label="处理想法" value={mode} onChange={v=>{setMode(v);report('');notify('')}} options={[
        {value:'verification',label:'同一次观察，逐条判断预测'},{value:'regroup',label:'归入同一机制'}]}/>
      {mode==='verification' && claims.length>0 && <SelectField label="对应分歧" value={target} onChange={respond} options={[
        {value:'',label:'对应分歧（可选）'},...claims.map(e=>({value:e.id,label:e.body.text}))]}/>}
      <div className="max-h-48 overflow-y-auto">{snapshot.ideas.map(i=><label key={i.id} className="flex min-h-8 items-center gap-2">
        <input type="checkbox" checked={ids.includes(i.id)} onChange={()=>{
          select(ids.includes(i.id)?ids.filter(id=>id!==i.id):[...ids,i.id]);report('');notify('');
        }}/>
        <span className="line-clamp-2" title={i.body.text}>{i.body.text}</span>
      </label>)}</div>
      {ids.length===0 && <p className="text-ink-2">选择一个或多个想法。同一份观察可以检验不同预测。</p>}
      {ids.length>0 && (mode==='regroup' ? <>
        {ids.length>=2 && <Button type="button" size="sm" variant="outline" className="justify-self-start"
          onClick={()=>onPrepare({kind:'sample',approach:'group',ideas:ids})}>请模型建议归类</Button>}
        <input name="mechanism" aria-label="新机制名称" className={control} placeholder="机制名称" required/>
      </> : <>
        <div className="flex flex-wrap gap-2">
          {ids.length>1 && <Button size="sm" type="button" variant="outline"
            onClick={()=>onPrepare({kind:'sample',approach:'fuse',ideas:ids})}>融合所选</Button>}
          <Button size="sm" type="button" variant="outline"
            onClick={()=>onPrepare({kind:'sample',approach:'gap',ideas:ids,evidence:target||undefined})}>定向补采样</Button>
        </div>
        {selected.map(i=><div key={i.id} className="grid min-w-0 gap-1.5">
          <label className="grid gap-1.5 [overflow-wrap:anywhere]">{i.body.text}
            <input className={control} value={predictions[i.id]} onChange={e=>edit({...edits,[i.id]:e.target.value})}
              placeholder="这个想法预测会出现什么结果" required/>
          </label>
          <SelectField<Outcome> label={'验证状态 · '+i.body.text} value={outcomes[i.id]||'insufficient'}
            onChange={value=>judge({...outcomes,[i.id]:value})}
            options={(['insufficient','verified','refuted','testing','implementation_failed','deferred'] as Outcome[])
              .map(value=>({value,label:outcomeName[value]}))}/>
        </div>)}
        <details open={planning} onToggle={e=>showPlan(e.currentTarget.open)} className="min-w-0">
          <summary className="cursor-pointer font-medium">低成本验证计划</summary>
          <p className="my-2 whitespace-pre-wrap text-ink-2 [overflow-wrap:anywhere]">{description}</p>
          <textarea className={control} aria-label="补充验证条件" rows={2} value={notes} onChange={e=>setNotes(e.target.value)}
            placeholder="补充样本、指标或判定阈值（可选）"/>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={busy}
              onClick={()=>submit({op:'argument',kind:target?'response':'claim',text:'低成本验证计划（尚未执行）',
                target:target||ids[0],evidence:ids,probe:plan},'计划已保存到观点与复核，未启动任务。')}>只保存计划</Button>
            {canRun && <Button type="button" size="sm" variant="outline" disabled={busy}
              onClick={()=>onPrepare({kind:'run',node:dispute?.body.node,idea:ids[0],instruction:plan,
                inputs:target?[...ids,target]:ids})}>检查实验设置</Button>}
          </div>
        </details>
        <Evidence snapshot={snapshot} selected={proof} choose={cite}/>
        {needsEvidence && !proof && <p role="status" className="text-orange">支持或证伪必须引用实际评分或成果。</p>}
      </>)}
      {ids.length>0 && <>
        <textarea className={control} key={mode} name="reason" aria-label={mode==='regroup'?'归类依据':'观察结果'}
          placeholder={mode==='regroup'?'归类依据':'观察结果或暂缓理由'} rows={2} required/>
        <Button size="sm" variant="outline" disabled={busy || selected.length!==ids.length || (mode==='verification' && needsEvidence && !proof)}>
          {mode==='regroup'?'保存归类':'记录观察结果'}
        </Button>
      </>}
      {notice && <span role="status" className="text-green">{notice}</span>}
      {issue && <span role="alert" className="text-red">{issue}</span>}
    </form>
  </details>;
}

export function MechanismReview({snapshot,save,onPrepare}:{
  snapshot: MissionSnapshot; save: Save; onPrepare: (preset:OrchestratePreset)=>void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pool = snapshot.exploration;
  const candidates = pool?.candidates || [];
  const history = snapshot.events.filter(e=>e.kind==='regroup').reverse();
  const changes = history.filter(e=>!e.body.undo);
  const undone = new Set(history.map(e=>e.body.undo));
  const proposals = snapshot.events.filter(e=>e.kind==='argument' && e.body.suggested_mechanism);
  const pending = proposals.filter(e=>!changes.some(c=>c.body.proposal===e.id));
  if (!pool || (!candidates.length && !changes.length && !proposals.length)) return null;

  async function update(cmd: Extract<AutonomyCommand,{op:'regroup'}>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await save(cmd);
      setNotice(cmd.undo ? '已撤销，后续调整不变。' : '已调整归类，原想法与验证记录均保留。');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <details className="min-w-0 py-3 text-copy-13">
    <summary className="cursor-pointer font-medium">
      机制归类 · {candidates.length} 组候选 · {pending.length ? pending.length+' 条待确认' : changes.length+' 次调整'}
    </summary>
    {notice && <p role="status" className="pt-2 text-green">{notice}</p>}
    {error && <p role="alert" className="pt-2 text-red">{error}</p>}
    {pending.map(e=>{
      const {suggested_mechanism: mechanism,evidence:ideas,text:reason} = e.body;
      const author = snapshot.tasks.find(t=>t.id===e.source);
      const matching = snapshot.ideas.filter(i=>ideas.includes(i.id));
      const stale = !!e.review || matching.length!==ideas.length;
      return <details key={e.id} className="mt-2 border-b border-line-soft pb-2 [overflow-wrap:anywhere]">
        <summary className="cursor-pointer">模型建议 · {ideas.length} 条归入 {mechanism}</summary>
        <p className="mt-1 text-ink-2">{author?.provider && providerName[author.provider]} {String(author?.request.model||'')} · {formatUnixTime(e.created)}</p>
        <p className="my-1 whitespace-pre-wrap">{reason}</p>
        {matching.map(i=><p className="my-1 text-ink-2" key={i.id}>{pool.ideas[i.id]?.mechanism || '未分类'} · {i.body.text}</p>)}
        {stale ? <p className="text-orange">想法或引用已变化，请重新核对。</p> :
          <Button type="button" size="sm" variant="outline" disabled={busy}
            onClick={()=>update({op:'regroup',proposal:e.id,ideas,mechanism,reason})}>确认归类</Button>}
      </details>;
    })}
    {candidates.length>0 && <p className="pt-2 text-ink-2">本地匹配只供核对。预测相同也可能来自不同机制。</p>}
    <div className="divide-y divide-line-soft [overflow-wrap:anywhere]">
      {candidates.map(({left,right,reason})=>{
        const groups = [left,right].map(name=>snapshot.ideas.filter(i=>pool.ideas[i.id]?.mechanism===name));
        return <details className="py-2" key={JSON.stringify([left,right])}>
          <summary className="cursor-pointer">{left} / {right}<span className="mt-1 block text-ink-2">{reason}</span></summary>
          {[left,right].map((name,i)=><div key={name} className="mt-2">
            <p className="font-medium">{i===0?'A':'B'} · {name} ({groups[i].length})</p>
            {groups[i].map(idea=><p key={idea.id} className="mt-1 text-ink-2">{idea.body.text}</p>)}
          </div>)}
          <div className="mt-2 flex flex-wrap gap-2">
            {[left,right].map((mechanism,i)=>{
              const ideas = groups[1-i].map(idea=>idea.id);
              return <Button type="button" key={mechanism} size="sm" variant="outline"
                disabled={busy || !ideas.length || ideas.length>128}
                onClick={()=>update({op:'regroup',ideas,mechanism,reason})}>统一归入 {i===0?'A':'B'}</Button>;
            })}
            <Button type="button" size="sm" variant="ghost" disabled={busy}
              onClick={()=>onPrepare({kind:'sample',approach:'group',ideas:groups.flat().map(i=>i.id)})}>请模型核对</Button>
          </div>
        </details>;
      })}
    </div>
    {changes.length>0 && <div className="mt-2 border-t border-line">
      {changes.map(e=><div key={e.id} className="flex items-start gap-2 pt-2">
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <p>{e.body.ideas.length} 条归入 {e.body.mechanism}</p>
          <p className="text-ink-2">{e.body.reason} · {formatUnixTime(e.created)}</p>
        </div>
        {undone.has(e.id) ? <span className="text-ink-2">已撤销</span> :
          <Button type="button" size="sm" variant="outline" disabled={busy}
            onClick={()=>update({op:'regroup',undo:e.id,reason:'撤销本次归类'})}>撤销</Button>}
      </div>)}
    </div>}
  </details>;
}
