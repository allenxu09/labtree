import type { JournalEvent, TaskRow, TaskState, WorkItem } from '../../autonomy/types';

export type DrawResult = { task: string; state: TaskState; text: string };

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
    const ordered: {task:string}[] = members?.length ? members : assigned;
    if (!ordered.length) continue;
    const results = ordered.map(({task}): DrawResult=>{
      const job = byId.get(task) ?? local.get(task);
      const receipt = deliveries.get(task);
      const delivered = receipt?.batch===batch && receipt.work===group ? receipt : undefined;
      covered.set(task,batch);
      return {
        task, state:job?.state ?? delivered?.state ?? 'unknown',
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
  return [status,failed && '失败 '+failed,stopped && '已停止 '+stopped].filter(Boolean).join(' · ');
}
