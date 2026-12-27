import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Bot, Box, MessageSquare, Search, User } from 'lucide-react';
import { followUp, readable, rejectionReason, taskActivity } from '../../autonomy/activity';
import { TASK_STATE_META } from '../../autonomy/lineage';
import type { MissionSnapshot, TaskRow } from '../../autonomy/types';
import type { DisplayTimezone } from '../../lib/prefs';
import { cn } from '../../lib/utils';
import { MarkdownView } from './MarkdownView';
import { providerName } from './ActionForm';

type Entry = {
  id: string;
  at: number;
  role: string;
  title: string;
  task?: TaskRow;
  native?: boolean;
};

const labels = { all:'全部', lead:'Lead', agent:'子 Agent', run:'实验', rejected:'被拒操作' };
const modes: Record<string,string> = { manual:'手动记录', assisted:'辅助探索', autonomous:'自主探索' };

export function ConversationView({ snapshot, initialTask, onTask, onNode, timezone, chatLink }: {
  chatLink?:ReactNode;
  snapshot: MissionSnapshot;
  initialTask: string | null;
  onTask: (id: string) => void;
  onNode: (id: string) => void;
  timezone: DisplayTimezone;
}) {
  const [filter, setFilter] = useState<keyof typeof labels>('all');
  const [query, setQuery] = useState('');
  const target = useRef<HTMLElement>(null);
  useEffect(() => {
    target.current?.scrollIntoView({block:'center'});
  }, [initialTask]);
  const activity = useMemo(() => taskActivity(snapshot), [snapshot]);
  const clock = new Intl.DateTimeFormat('zh-CN', {
    timeZone: timezone === 'local' ? undefined : timezone, hour12:false, hour:'2-digit', minute:'2-digit', second:'2-digit',
  });
  const entries: Entry[] = snapshot.tasks.map(task => {
    const turn = activity.get(task.id)!;
    return {id: task.id, at:task.ended ?? task.started ?? task.created, task, role:turn.role, title:turn.title};
  });
  const counts = snapshot.events.filter(e => e.kind === 'rejected').length;
  for (const e of snapshot.events) {
    const b = e.body;
    let title = '';
    switch (e.kind) {
      case 'lead': case 'message': case 'feedback': case 'reply': case 'decision': title = b.text; break;
      case 'discussion': case 'start': title = b.goal; break;
      case 'round': title = '开始新一轮 · Agent 任务上限 ' + (b.limits.turns ?? '不限') + ' · 实验运行上限 ' + (b.limits.runs ?? '不限'); break;
      case 'change': title = [b.mode ? '切换到' + modes[b.mode] : '调整探索设置', b.reason].filter(Boolean).join(' · '); break;
      case 'protocol': if (!b.request) title = '登记评测条件 · ' + b.name; break;
      case 'lead_reply': if (!activity.has(b.task)) title = b.text; break;
      case 'idea': if (e.source === 'human') title = '提出想法 · ' + b.text; break;
    }
    const client=e.source==='codex'?'Codex':e.source==='claude'?'Claude Code':e.source==='agy'?'agy':'';
    if (title) entries.push({id:e.id, at:e.created, title, native:!!client, role:e.source === 'human' ? '你' :
      client ? (e.kind==='lead'?'你 · '+client:client) :
      e.source === 'local' ? '本地复评' : e.source === 'coding-agent' ? 'Coding Agent' : activity.get(e.source)?.role || (e.kind === 'lead_reply' ? 'Lead' : '系统')});
  }
  const needle = query.trim().toLowerCase();
  const visible = entries.sort((a,b) => a.at-b.at).filter(entry => {
    const turn = activity.get(entry.id);
    if (filter === 'rejected' ? !turn?.rejected.length : filter !== 'all' && filter !== (entry.native ? 'lead' : entry.task?.kind)) return false;
    return !needle || [entry.title,entry.role,entry.task?.node,turn?.answer,turn?.instruction,turn?.perspective,
      ...turn?.rejected.map(e => rejectionReason(e.body)) ?? []].join(' ').toLowerCase().includes(needle);
  });
  return <div className="mx-auto w-full max-w-[960px] px-4 pb-10 sm:px-7">
    <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-line bg-page pt-3">
      <div className="flex gap-4 overflow-auto sm:gap-5">
        {(Object.keys(labels) as (keyof typeof labels)[]).map(k => <button key={k} type="button"
          className="lt-section-tab" aria-pressed={filter===k} onClick={() => setFilter(k)}>
          {labels[k]}{k==='rejected' && counts > 0 && <span className="ml-1.5 tabular-nums text-orange">{counts}</span>}
        </button>)}
      </div>
      <div className="mb-1.5 flex min-w-0 flex-1 items-center justify-end gap-2 max-md:basis-full">
        <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-ink-3 focus-within:border-ink-2 md:max-w-56">
          <Search size={15}/><input type="search" aria-label="搜索会话" placeholder="搜索会话…" className="min-w-0 flex-1 text-sm text-ink outline-none"
            value={query} onChange={e=>setQuery(e.target.value)}/>
        </label>
        {chatLink}
      </div>
    </div>
    {!visible.length && <p className="py-12 text-center text-sm text-ink-2">没有匹配的记录</p>}
    {visible.map(({id,task,at,role,title}) => {
      const turn = activity.get(id);
      const Icon = task?.kind==='run' ? Box : task ? Bot : role.startsWith('你') ? User : ['Codex','Claude Code','agy'].includes(role) ? Bot : MessageSquare;
      const rejected = new Map<string,number>();
      for (const e of turn?.rejected || []) {
        const reason = rejectionReason(e.body);
        rejected.set(reason,(rejected.get(reason) || 0)+1);
      }
      const next = turn?.rejected.length ? followUp(snapshot.events,turn.rejected) : undefined;
      const later = next && activity.get(next.source);
      const files = turn?.events.filter(e=>e.kind==='artifact') ?? [];
      const note = task?.kind === 'run' && files.length ? files.map(e=>e.body.name).join(' · ') : turn?.perspective || (turn?.answer && !readable(turn.answer).startsWith(title) ? readable(turn.answer).split(/[。\n]/)[0] : '');
      return <article key={id} ref={initialTask===id ? target : null} className={cn('flex gap-3 border-b border-line py-4 text-sm',initialTask===id && 'bg-accent-tint')}>
        <div className={cn('mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border border-line bg-surface text-ink-2',
          task?.kind==='lead' && 'bg-ink text-white',task?.kind==='agent' && 'bg-accent-tint text-accent-ink')}>
          <Icon size={15}/>
        </div>
        <div className="grid min-w-0 flex-1 gap-1.5">
          <div className="flex flex-wrap items-center gap-2 text-copy-13 text-ink-2">
            <strong className="font-medium text-ink">{role}</strong>
            {task?.provider && <span>{providerName[task.provider]}</span>}
            <time className="tabular-nums text-ink-3">{clock.format(at*1000)}</time>
            {task && task.state !== 'done' && <span>{TASK_STATE_META[task.state].label}</span>}
            {task?.node && <button onClick={()=>onNode(task.node!)} className="font-mono text-accent-ink hover:underline">{task.node}</button>}
            {task && <button onClick={()=>onTask(task.id)} className="ml-auto inline-flex items-center gap-1 hover:text-ink">任务<ArrowUpRight size={13}/></button>}
          </div>
          <p className="whitespace-pre-wrap leading-relaxed break-words">{rejected.size && title === Array.from(rejected.keys())[0] ? '本轮部分操作未执行' : title}</p>
          {note && !rejected.size && <p className="text-copy-13 leading-relaxed text-ink-2">{note}</p>}
          {Array.from(rejected).map(([reason,count]) => <div key={reason} className="flex gap-2 text-copy-13 text-orange">
            <span className="shrink-0 font-medium">{count} 项被拒</span><span className="break-words">{reason}</span>
          </div>)}
          {later && <button type="button" onClick={()=>onTask(next.source)} className="w-fit text-left text-copy-13 text-accent-ink hover:underline">
            后续 · {later.role} · {later.title} <ArrowUpRight size={13} className="inline"/>
          </button>}
          {turn && <details open={initialTask===id || undefined} className="text-copy-13 text-ink-2">
            <summary className="w-fit cursor-pointer hover:text-ink">{task?.kind==='run' ? '任务与结果' : '任务与回复'}</summary>
            <div className="mt-2 grid gap-2 rounded-md border border-line bg-surface p-3 [overflow-wrap:anywhere]">
              <p className="whitespace-pre-wrap">{turn.instruction}</p>
              {turn.answer && <div className="border-t border-line pt-2 text-ink"><MarkdownView text={turn.answer}/></div>}
              {turn.rejected.map(e => <details key={e.id}>
                <summary className="cursor-pointer">操作 {e.body.action+1} · 原始错误</summary>
                <pre className="mt-1 whitespace-pre-wrap text-xs">{e.body.reason}</pre>
              </details>)}
            </div>
          </details>}
        </div>
      </article>;
    })}
  </div>;
}
