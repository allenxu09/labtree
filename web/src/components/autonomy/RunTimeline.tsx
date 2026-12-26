import { ArrowUpRight, Bot, Check, FlaskConical, GitBranch } from 'lucide-react';
import type { MissionSnapshot } from '../../autonomy/types';
import { comparison, firstMetric, parallel, readable, runBatches, runLabel } from '../../autonomy/activity';
import { NODE_STATUS_CN, TASK_STATE_META, type NodeSummary } from '../../autonomy/lineage';
import { cn } from '../../lib/utils';
import { StatusPill } from '../ui/primitives';

export function RunTimeline({ snapshot, summaries, selectedId, select, conversation }: {
  snapshot: MissionSnapshot;
  summaries: Map<string,NodeSummary>;
  selectedId: string | null;
  select: (node: string, shift: boolean) => void;
  conversation: (task?: string) => void;
}) {
  const {tasks,events} = snapshot;
  const groups = new Map(events.filter(e=>e.kind==='batch').flatMap(e=>
    (e.body.members as {task:string}[]).map(m=>[m.task,e] as const)));
  const batches = runBatches(tasks,groups);
  const byId = new Map(tasks.map(t=>[t.id,t]));
  const steps = [
    ...batches.map(batch => ({at:batch[0].created, id:batch[0].id, batch})),
    ...events.filter(e=>(e.kind==='sample' && Array.isArray(e.body.members)) || e.kind==='verdict').map(event=>({at:event.created, id:event.id, event})),
  ].sort((a,b)=>a.at-b.at);
  const verdicts = new Set<string>();
  const time = new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false,timeZone:'Asia/Shanghai'});
  return <div className="h-full overflow-auto px-4 py-5 sm:px-7">
    <ol className="mx-auto max-w-3xl">
      {steps.map(step=>{
        const batch = 'batch' in step ? step.batch : null;
        const event = 'event' in step ? step.event : null;
        const sampling = event?.kind === 'sample';
        const decision = event?.kind === 'verdict';
        const source = event?.source || batch?.[0].origin || '';
        const parent = byId.get(source);
        if (decision && parent && verdicts.has(source)) return null;
        if (decision && parent) verdicts.add(source);
        const Icon = sampling ? Bot : decision ? Check : FlaskConical;
        const group = batch && groups.get(batch[0].id);
        const title = group && batch ? group.body.name + ' · ' + batch.length + ' 次运行' : batch ? (batch.length===1 ? ('验证方案' + (batch[0].request.command ? ' · ' + batch[0].request.command : '')) :
          (parallel(batch) ? '并行验证' : '同批派发') + ' · ' + batch.length + ' 条路线') :
          sampling ? (event.body.context === 'fresh' ? '独立提案' : '批量提案') + ' · ' + event.body.members.length + ' 个 Agent' : '记录结论';
        return <li key={step.id} className="relative flex gap-3 pb-5 last:pb-0 before:absolute before:top-7 before:bottom-0 before:left-3.5 before:w-px before:bg-line last:before:hidden">
          <span className="relative grid size-7 shrink-0 place-items-center rounded-full border border-line bg-surface"><Icon size={14}/></span>
          <div className="min-w-0 flex-1">
            <div className="mb-2 flex min-h-7 flex-wrap items-center gap-2 text-copy-13 text-ink-2">
              <h2 className="text-sm font-medium text-ink">{title}</h2>
              <time className="tabular-nums text-ink-3">{time.format(step.at*1000)}</time>
              {parent && <button className="ml-auto inline-flex items-center gap-0.5 hover:text-ink" onClick={()=>conversation(source)}>查看会话<ArrowUpRight size={14}/></button>}
            </div>
            <div className="divide-y divide-line overflow-hidden rounded-md border border-line bg-surface">
              {batch?.map(t=>{
                const summary = summaries.get(t.node!);
                if (!summary) return null;
                const {node} = summary;
                const score = summary.scores.filter(s=>s.body.run===t.id).at(-1)?.body;
                const parentScores = summaries.get(node.parent || '')?.scores || [];
                const delta = score && comparison(score,parentScores,events.find(e=>e.id===score.protocol),byId);
                const status = t.state==='done' && !group ? summary.status : TASK_STATE_META[t.state];
                return <button key={t.id} type="button" aria-pressed={selectedId === node.id}
                  className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-left text-sm hover:bg-inset aria-pressed:bg-accent-tint"
                  onClick={e=>select(node.id,e.shiftKey)}>
                  <div className="min-w-0 flex-1 basis-44">
                    <div className="truncate font-medium" title={node.title}>{node.title}</div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-copy-13 text-ink-2">
                      <GitBranch size={13}/><span className="truncate">{runLabel(t)||((node.parent ? node.parent + ' → ' : '')+node.id)}</span>
                    </div>
                  </div>
                  <div className="min-w-28 text-right text-copy-13 tabular-nums">
                    <div className="font-medium">{firstMetric(score)}</div>
                    {delta && <div title={'相对 ' + node.parent} className={cn('mt-0.5',delta.change>0?'text-green':delta.change<0?'text-orange':'text-ink-2')}>{delta.text}</div>}
                  </div>
                  <StatusPill className="w-[5rem] shrink-0" tone={status.tone}>{status.label}</StatusPill>
                </button>;
              })}
              {sampling && event.body.members.map((member:{task:string;perspective:string},i:number)=>{
                const t = byId.get(member.task);
                return <button key={member.task} type="button" onClick={()=>conversation(member.task)}
                  className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-copy-13 hover:bg-inset">
                  <span className="shrink-0 text-ink-2">Agent {i+1}</span>
                  <span className="min-w-0 flex-1">{readable(t?.summary || member.perspective || event.body.instruction || '').split(/[。\n]/)[0]}</span>
                  <ArrowUpRight size={14} className="text-ink-3"/>
                </button>;
              })}
              {decision && (parent ? events.filter(e=>e.kind==='verdict' && e.source===source) : [event]).map(e=>{
                const status=NODE_STATUS_CN[e.body.status];
                return <button type="button" key={e.id} onClick={ev=>select(e.body.node,ev.shiftKey)}
                  className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-copy-13 hover:bg-inset">
                  <StatusPill tone={status?.tone}>{status?.label || e.body.status}</StatusPill>
                  <span className="font-medium">{e.body.node}</span>
                  <span className="min-w-0 truncate text-ink-2" title={e.body.reason}>{e.body.reason}</span>
                </button>;
              })}
            </div>
          </div>
        </li>;
      })}
    </ol>
  </div>;
}
