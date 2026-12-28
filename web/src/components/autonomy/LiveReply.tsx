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
  const stage=partial?.text?'正在回复':tools.length?'已调用 '+tools.at(-1):partial?.tools?
    '已使用工具 '+partial.tools+' 次':partial?.submitted_seconds!=null?'已提交，等待回复':'正在处理';
  return <div className="grid w-full min-w-0 gap-2 text-start" aria-busy="true">
    {partial?.text&&<MarkdownView text={partial.text}/>}
    <div className="flex flex-wrap items-center gap-2 text-copy-13 tabular-nums text-ink-2">
      <LoaderCircle size={14} className="motion-safe:animate-spin"/>
      <span>{stage}</span>
      {elapsed!=null&&<span>{elapsed} 秒</span>}
      <button type="button" className="hover:underline" onClick={inspect}>查看进度</button>
    </div>
  </div>;
}
