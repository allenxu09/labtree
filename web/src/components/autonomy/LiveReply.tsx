import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { AutonomyClient, LiveText } from '../../autonomy/client';
import { runElapsed } from '../../autonomy/runs';
import type { TaskRow } from '../../autonomy/types';
import { MarkdownView } from './MarkdownView';

export function useLiveText(client:AutonomyClient|null, mission:string, id:string|null|undefined, interval=350) {
  const [partial,setPartial]=useState<LiveText|null>(null);
  const [now,tick]=useState(Date.now);
  useEffect(()=>{
    if(!client || !id)return;
    let timer:number;
    const controller=new AbortController();
    const {signal}=controller;
    const poll=async ()=>{
      if(signal.aborted||document.hidden)return;
      let delay=interval;
      try{
        const data=await client.liveText(mission,id,signal);
        if(!signal.aborted)setPartial(data);
      }catch{
        // The journal still delivers the final answer if live progress is unavailable.
        delay=Math.max(interval,1800);
      }
      if(!signal.aborted){
        tick(Date.now());
        timer=window.setTimeout(poll,delay);
      }
    };
    const resume=()=>{window.clearTimeout(timer);void poll()};
    void poll();
    document.addEventListener('visibilitychange',resume);
    return ()=>{
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange',resume);
    };
  },[client,mission,id,interval]);
  return {partial,now};
}

export function LiveReply({task,client,tools,inspect,onOpenRun}:{
  task:TaskRow; client:AutonomyClient; tools:string[]; inspect:()=>void;
  onOpenRun?:(id:string)=>void;
}) {
  const {partial,now}=useLiveText(client,task.mission,task.id);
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
    {partial?.active_runs?.map(run=><div key={run.id} className="grid min-w-0 gap-1.5 rounded-control border border-line bg-surface p-2.5 text-xs">
      <div className="flex items-center gap-2 tabular-nums text-ink-2">
        <LoaderCircle size={13} className="shrink-0 text-green motion-safe:animate-spin"/>
        <span className="mr-auto truncate font-medium text-ink" title={run.label}>运行中 · {run.label}</span>
        {run.started!=null&&<span className="shrink-0">{runElapsed(run.started,now/1000)}</span>}
        {run.image_count>0&&<span className="shrink-0">{run.image_count} 张图</span>}
      </div>
      {!!run.lines.length&&<div className="rounded bg-inset px-2 py-1.5 font-mono text-[11.5px] text-ink-2">
        {run.lines.slice(-3).map((line,i)=><div key={i} title={line} className="truncate">{line}</div>)}
      </div>}
      {onOpenRun&&<button type="button" className="w-fit text-accent-ink hover:underline" onClick={()=>onOpenRun(run.id)}>
        查看实时日志与图片
      </button>}
    </div>)}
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
