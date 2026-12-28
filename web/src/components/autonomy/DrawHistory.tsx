import { useEffect, useState } from 'react';
import type { AutonomyClient } from '../../autonomy/client';
import type { ContextMode, MissionSnapshot, StrategyInsight } from '../../autonomy/types';
import { contexts } from '../../autonomy/sampling';
import { Button } from '../ui/button';
import { providerName } from './ActionForm';
import { ObservationCard } from './ObservationCard';
import type { OrchestratePreset } from './OrchestratePanel';

type Props = {
  snapshot: MissionSnapshot;
  client: AutonomyClient | null;
  onSample: (preset: OrchestratePreset) => void;
};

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

export function DrawHistory({snapshot,client,onSample}:Props) {
  const [open,setOpen] = useState(false);
  const [groups,setGroups] = useState<StrategyInsight[]>();
  const [error,setError] = useState('');
  const {id,changed} = snapshot.mission;
  const pool = snapshot.exploration;
  useEffect(()=>{
    if (!open || !client || client.preview) return;
    let active = true;
    setError('');
    client.getInsights(id).then(result=>{
      if (active) setGroups(result.strategies.filter(g=>g.method));
    }).catch(e=>{if (active) setError(e.message)});
    return ()=>{active=false};
  },[client,open,id,changed]);
  if (!pool?.batches.length) return null;
  const attempts = pool.batches.reduce((n,b)=>n+(b.attempts ?? b.completed),0);
  const novel = pool.batches.reduce((n,b)=>n+b.new,0);
  const jobs = new Map(snapshot.tasks.map(t=>[t.id,t]));
  const bySource = new Map<string, MissionSnapshot['ideas']>();
  for (const idea of snapshot.ideas) {
    if (!bySource.has(idea.source)) bySource.set(idea.source,[]);
    bySource.get(idea.source)!.push(idea);
  }
  const records = new Map(snapshot.events.filter(e=>e.kind==='sample').map(e=>[e.id,e.body]));
  const observations = new Map(snapshot.events.filter(e=>e.kind==='observation').map(e=>[e.id,e.body]));
  return <details className="min-w-0 py-3 text-copy-13 [overflow-wrap:anywhere]">
    <summary className="cursor-pointer font-medium">采样与验证 · {pool.batches.length} 批 · 已开始 {attempts} 次尝试 · 新增 {novel} 种机制</summary>
    <p className="py-2 text-ink-2">尝试中至少有一个想法获证据支持或被证伪，才计为有结论。同一次实验在每组只算一次观察。</p>
    {client && !client.preview && <details className="py-2" onToggle={e=>setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">按方法、模型与视角对照</summary>
      {error ? <p role="alert" className="text-red">{error}</p> : !groups ? <p role="status">读取策略历史…</p> :
        <div className="divide-y divide-line-soft">
          {groups.map((g,i)=><div key={i} className="grid gap-1 py-2 tabular-nums">
            <p className="font-medium">{[g.method,g.provider,g.model || '工具默认模型',g.perspective].filter(Boolean).join(' · ')}</p>
            <p className="text-ink-2">{contexts[g.context as ContextMode]} · {g.strategy}</p>
            <p>{g.counts.conclusive_attempts ?? 0}/{g.counts.attempts ?? 0} 次尝试有结论 · 新机制 {g.counts.new_mechanisms ?? 0} 种</p>
            <p className="text-ink-2">相关观察 {g.counts.observations ?? 0} 次 · 支持 {g.counts.verified ?? 0} · 证伪 {g.counts.refuted ?? 0} · 待复核 {g.counts.recheck ?? 0}</p>
          </div>)}
          <p className="pt-2 text-ink-2">相关观察和想法会追溯到多个来源。不同组可能共享证据，不宜相加。</p>
        </div>}
    </details>}
    <div className="divide-y divide-line-soft">
      {pool.batches.slice().reverse().map(batch=>{
        const record = records.get(batch.id);
        const unresolved = batch.ideas.filter(id=>!['verified','refuted','testing','deferred'].includes(pool.ideas[id]?.status));
        return <details key={batch.id} className="py-2 tabular-nums">
          <summary className="cursor-pointer">
            <span className="font-medium">{batch.method}</span>
            <span className="ms-2 text-ink-2">{batch.completed}/{batch.count} 已结束 · {batch.mechanisms} 种机制 · 新增 {batch.new}</span>
          </summary>
          <div className="mt-2 grid min-w-0 gap-1.5">
            <p className="whitespace-pre-wrap text-ink-2">{batch.instruction}</p>
            {record?.inputs?.map((ref:string)=>observations.has(ref) && <div key={ref} className="min-w-0">
              <p className="mb-1 text-xs text-ink-2">目标内的观察 · {ref}</p>
              <ObservationCard item={observations.get(ref)}/>
            </div>)}
            <p>{batch.attempts ?? batch.completed} 次尝试 · {batch.ideas.length} 个想法 · {batch.unclassified} 未分类 · {batch.failures} 项执行失败</p>
            <p>{batch.conclusive_attempts ?? 0} 次尝试有结论 · {batch.observations ?? 0} 次观察</p>
            <p>支持 {batch.outcomes.verified ?? 0} · 证伪 {batch.outcomes.refuted ?? 0} · 待复核 {batch.outcomes.recheck ?? 0}</p>
            {batch.completed===batch.count && !batch.new && !batch.unclassified && batch.ideas.length>0 &&
              <p className="text-orange">本批没有新机制，可换视角或先验证分歧。</p>}
            {record?.members.map((m:{task:string;model:string;perspective:string;provider:keyof typeof providerName},i:number)=>{
              const job = jobs.get(m.task);
              if (!job) return null;
              const provider = job.provider || m.provider;
              return <details key={m.task}>
                <summary className="cursor-pointer text-ink-2">{[i+1,providerName[provider],m.model||'工具默认模型',m.perspective].filter(Boolean).join(' · ')}</summary>
                <p className="pt-1">{job.summary || '暂无回执'}</p>
                {client && !client.preview && <SentPrompt client={client} task={m.task}/>}
                {bySource.get(m.task)?.map(idea=>
                  <p key={idea.id} className="pt-1">{pool.ideas[idea.id]?.new && <span className="text-accent-ink">新机制 · </span>}{idea.body.text}</p>)}
              </details>;
            })}
            {unresolved.length>0 && <Button type="button" size="sm" variant="outline" className="mt-1 justify-self-start"
              onClick={()=>onSample({kind:'sample',approach:'gap',ideas:unresolved})}>针对 {unresolved.length} 个缺口补采样</Button>}
          </div>
        </details>;
      })}
    </div>
  </details>;
}
