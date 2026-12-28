import type { Exposure, JournalEvent, Provider, TaskRow, TaskState, WorkItem } from '../../autonomy/types';

export const exposureNames = {blind:'盲抽', scoped:'带观察', context:'带历史'};
export function recordedExposure(context:unknown):Exposure|undefined {
  if(context==='fresh')return 'blind';
  if(context==='review')return 'scoped';
  if(context==='full'||context==='informed'||context==='focused')return 'context';
}
export type DrawMember = {
  task:string; exposure?:Exposure; strategy?:string; perspective?:string;
  provider?:Provider|null; model?:string; effort?:string;
};
export type DrawResult = DrawMember & { state: TaskState; text: string };

export function drawMessages(history: JournalEvent[], work: WorkItem[], tasks: TaskRow[]) {
  const groups = new Map(work.map(item=>[item.id,item.tasks]));
  const local = new Map(tasks.map(task=>[task.id,task]));
  const deliveries = new Map(history.filter(e=>e.kind==='delivery' && e.body.batch).map(e=>[e.body.task,e.body]));
  const cards = new Map<string,DrawResult[]>();
  const covered = new Map<string,string>();
  for (const event of history) {
    if (event.kind!=='sample' && event.kind!=='sample_card') continue;
    const {batch,work:group,members} = event.body;
    if (!batch) continue;
    // A single work item can contain multiple draws and follow-up tasks.
    const assigned = (groups.get(group) || []).filter(t=>t.batch===batch);
    const byId = new Map(assigned.map(t=>[t.task,t]));
    const ordered: DrawMember[] = members?.length ? members : assigned;
    if (!ordered.length) continue;
    const results = ordered.map(({task,exposure,strategy,provider,model,effort,perspective}): DrawResult=>{
      const assignment = byId.get(task);
      const row = local.get(task);
      const job = assignment ?? row;
      const receipt = deliveries.get(task);
      const delivered = receipt?.batch===batch && receipt.work===group ? receipt : undefined;
      covered.set(task,batch);
      return {
        task, strategy, perspective, model:model || assignment?.model, effort, provider:job?.provider || provider,
        exposure:exposure ?? recordedExposure(assignment?.context ?? row?.request.context),
        state:job?.state ?? delivered?.state ?? 'unknown',
        text:job?.summary?.trim() || delivered?.text?.trim() || '',
      };
    });
    cards.set(event.id,results);
  }
  return {cards,covered};
}

export function drawProgress(results: DrawResult[], name='抽卡') {
  const done = results.filter(t=>t.state==='done').length;
  const failed = results.filter(t=>t.state==='failed').length;
  const stopped = results.filter(t=>t.state==='cancelled' || t.state==='interrupted').length;
  const finished = done+failed+stopped;
  const total = results.length;
  const status = finished<total ? name+'中 '+finished+'/'+total :
    done===total ? name+'完成 '+done+'/'+total : name+'结束 · 完成 '+done+'/'+total;
  const mix = Object.entries(exposureNames).map(([key,label])=>{
    const count=results.filter(r=>r.exposure===key).length;
    return count && count+' '+label;
  });
  return [status,failed && '失败 '+failed,stopped && '已停止 '+stopped,...mix].filter(Boolean).join(' · ');
}
