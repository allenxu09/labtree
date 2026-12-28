import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { AutonomyClient, LiveText } from '../../autonomy/client';
import type { TaskRow } from '../../autonomy/types';
import { MarkdownView } from './MarkdownView';

export function LiveReply({task,client,tools,inspect}:{
  task:TaskRow; client:AutonomyClient; tools:string[]; inspect:()=>void;
}) {
  const [partial,setPartial]=useState<LiveText|null>(null);
  const [now,tick]=useState(Date.now);
  useEffect(()=>{
    let timer:number;
    const controller=new AbortController();
    const {signal}=controller;
    async function poll(){
      if(signal.aborted||document.hidden)return;
      let delay=350;
      try{
        const data=await client.liveText(task.mission,task.id,signal);
        if(!signal.aborted&&data)setPartial(data);
      }catch{
        // The journal still delivers the final answer if live progress is unavailable.
        delay=1800;
      }
      if(!signal.aborted){
        tick(Date.now());
        timer=window.setTimeout(poll,delay);
      }
    }
    const resume=()=>{window.clearTimeout(timer);void poll()};
    void poll();
    document.addEventListener('visibilitychange',resume);
    return ()=>{
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange',resume);
    };
  },[client,task.mission,task.id]);
  const elapsed=task.started&&Math.max(0,Math.floor(now/1000-task.started));
  const steps=partial?.steps ?? [];
  const activeLabel=partial?.activity || (tools.length ? tools.at(-1) : '');
  const stage=partial?.text ? '正在回复'
    : activeLabel ? '正在执行 · '+activeLabel
    : partial?.tools ? '已执行 '+partial.tools+' 步'
    : partial?.submitted_seconds!=null ? '已提交，等待回复'
    : '正在处理';
  const recent=steps.slice(-4);
  return <div className="grid w-full min-w-0 gap-2 text-start" aria-busy="true">
    {partial?.text&&<MarkdownView text={partial.text}/>}
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-copy-13 tabular-nums text-ink-2">
      <LoaderCircle size={14} className="shrink-0 motion-safe:animate-spin"/>
      <span className="min-w-0 truncate font-medium text-ink">{stage}</span>
      {!!partial?.tools&&<span>· {partial.tools} 步</span>}
      {elapsed!=null&&<span>· {elapsed} 秒</span>}
      <button type="button" className="hover:text-ink hover:underline" onClick={inspect}>查看日志</button>
    </div>
    {recent.length>0&&<ol className="grid gap-1 border-l-2 border-line pl-2.5 text-[12px] text-ink-3">
      {steps.length>recent.length&&<li className="text-[11.5px]">… 省略前 {steps.length-recent.length} 步</li>}
      {recent.map((step,idx)=><li key={idx} className="flex items-baseline gap-2 min-w-0">
        <span className="shrink-0 font-mono tabular-nums text-[11px]">{Math.round(step.elapsed)}s</span>
        <span className="truncate">{step.label}</span>
      </li>)}
    </ol>}
  </div>;
}
