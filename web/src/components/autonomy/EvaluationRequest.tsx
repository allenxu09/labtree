import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUp, Loader2, Search } from 'lucide-react';
import { createIdempotencyKey } from '../../autonomy/client';
import { metricName } from '../../autonomy/activity';
import type { AutonomyCommand, MissionSnapshot } from '../../autonomy/types';
import { Button } from '../ui/button';

interface Props {
  snapshot: MissionSnapshot;
  preview: boolean;
  onConnect: ()=>void;
  onSettings: ()=>void;
  onExecute: (cmd: AutonomyCommand, key?: string)=>Promise<{id:string}>;
  onResult: (metric:string)=>void;
}

// Read-only examples search existing results. No Agent request or scoring job is simulated.
function lookup(text:string, keys:string[]) {
  const aliases:Record<string,string[]> = {
    recall:['召回','漏判','漏检','查全'], roc_auc:['aucroc','auroc','auc','排序质量'],
    accuracy:['准确率','正确率'],precision:['精确率','查准'],
  };
  const normalized=text.toLowerCase().replace(/[\s_-]/g,'');
  return keys.filter(key=>[key,metricName(key),...aliases[key]??[]]
    .some(name=>normalized.includes(name.toLowerCase().replace(/[\s_-]/g,''))));
}

export function EvaluationRequest({snapshot,preview,onConnect,onSettings,onExecute,onResult}:Props) {
  const [text,setText]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const receipt=useRef<{text:string;key:string}>();
  const [submitted,setSubmitted]=useState('');
  const {mission,events,tasks}=snapshot;
  const withAgent=!!mission.spec.providers.length && mission.spec.mode!=='manual';
  const last=events.filter(e=>e.kind==='lead' && e.body.intent==='evaluate').at(-1);
  const job=last&&tasks.find(t=>t.origin===last.id);
  const pending=!!job && ['queued','held','starting','running','unknown'].includes(job.state);
  const reply=last&&events.find(e=>e.kind==='lead_reply' && e.body.target===last.id);
  const result=last&&events.find(e=>e.kind==='evaluation'&&e.body.request===last.id);
  const measured=Object.keys(result?.body.counts??{});
  const status=reply?.body.text || job?.summary || '评测请求已登记。';
  const displayStatus=measured.length
    ? status.replace('已计算 '+measured.join('、')+'。','已计算 '+measured.map(metricName).join('、')+'。')
    : status;

  useEffect(()=>{
    if (!submitted||last?.id!==submitted||!reply) return;
    if(measured.length) onResult(measured.at(-1)!);
    setSubmitted('');
  },[last?.id,submitted,reply?.id,result?.id]);

  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const query=text.trim();
    if(!query || busy || pending) return;
    setError('');setMessage('');
    if(preview) {
      const keys=[...new Set(events.filter(e=>e.kind==='score').flatMap(e=>Object.keys(e.body.values)))];
      const matches=lookup(query,keys);
      if(!matches.length) {setError('预览中没有这项结果。');return}
      onResult(matches.at(-1)!);
      setMessage('已有结果 · '+matches.map(metricName).join('、'));
      return;
    }
    setBusy(true);
    try {
      if(receipt.current?.text!==query) receipt.current={text:query,key:createIdempotencyKey('evaluate')};
      const id=await onExecute({
        op:'lead',intent:'evaluate',text:query,targets:[],
        after_completion:['discussion','completed'].includes(mission.state),
      }, receipt.current.key);
      setSubmitted(id.id);setText('');receipt.current=undefined;
    } catch(err) {
      setError(err instanceof Error?err.message:'暂时无法提交评测。');
    } finally {setBusy(false)}
  }

  const submitting=busy||pending;
  const hint=preview?'查询已有结果，例如「我更在意漏判」':withAgent?
    '描述你想验证什么，例如「更在意漏判，同时检查排序质量」':'告诉我想看什么，例如「复评召回率和 ROC-AUC」';
  return <div className="grid min-w-0 gap-1.5">
    <form onSubmit={submit} className="flex items-center gap-2 rounded-control border border-line-strong bg-surface py-1 pl-3 pr-1 shadow-btn focus-within:border-ink">
      {preview&&<Search size={15} className="shrink-0 text-ink-3"/>}
      <input className="h-8 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-ink-3 sm:text-sm"
        aria-label="描述评测需求" maxLength={32000} value={text} placeholder={hint} disabled={submitting}
        onChange={e=>{setText(e.target.value);setError('');setMessage('')}}/>
      <Button type="submit" size="sm" disabled={submitting||!text.trim()}>
        {submitting?<Loader2 className="animate-spin" size={14}/>:<ArrowUp size={14}/>}
        {preview?'查结果':withAgent?'交给 Agent':'本地复评'}
      </Button>
    </form>
    {error&&<p className="text-copy-13 text-red" role="alert">{error}
      {preview&&<button className="text-accent-ink hover:underline" onClick={onConnect}>连接项目后发起评测</button>}
    </p>}
    {message&&<div role="status" className="text-copy-13 text-ink-2">{message}</div>}
    {!preview&&<>
      {!withAgent&&<p className="text-copy-12 text-ink-3">{mission.spec.mode==='manual'?'手动模式':'未配置模型'}，仅从已有样本计算常用指标。
        <button className="text-accent-ink hover:underline" onClick={onSettings}>配置 Lead</button></p>}
      {submitting&&<p role="status" className="text-copy-13 text-ink-2">{withAgent?'Agent 正在设计评测、核对已有样本…':'正在复评…'}</p>}
      {!submitting && last && <div className="text-copy-13 text-ink-2" role="status">
        {displayStatus}
        {reply?.body.rationale&&<details className="mt-1">
          <summary className="w-fit cursor-pointer text-ink-3 hover:text-ink">Agent 选择指标的理由</summary>
          <p className="mt-1 whitespace-pre-wrap break-words">{reply.body.rationale}</p>
        </details>}
      </div>}
    </>}
  </div>;
}
