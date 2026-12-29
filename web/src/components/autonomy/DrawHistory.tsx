import { useState } from 'react';
import { ChevronRight, Quote } from 'lucide-react';
import type { AutonomyClient } from '../../autonomy/client';
import { compactRunLabel } from '../../autonomy/lineage';
import type { MissionSnapshot } from '../../autonomy/types';
import { materialLabel } from '../../autonomy/sampling';
import { Button } from '../ui/button';
import { Surface } from '../ui/layers';
import { StatusPill } from '../ui/primitives';
import { providerName } from './ActionForm';
import { exposureNames, recordedExposure, type DrawMember } from './drawMessages';
import { outcomeName } from './EvidenceReview';

function cleanMechanismTitle(raw: string, fallbackText?: string): { title: string; detail?: string } {
  const trimmed = raw.trim();
  const isSnake = /^[a-z0-9]+(?:_[a-z0-9]+)+$/i.test(trimmed);
  const chars = Array.from(trimmed).length;
  // If mechanism was misused as a long paragraph, prefer a concise fallback sentence from idea text if shorter
  if (chars > 24 && fallbackText) {
    const fb = compactRunLabel(fallbackText, 18);
    if (Array.from(fb).length <= 19) {
      return { title: fb, detail: trimmed };
    }
  }
  if (isSnake) {
    return { title: trimmed.replace(/_/g, ' '), detail: trimmed };
  }
  if (chars <= 18) return { title: trimmed };
  return { title: compactRunLabel(trimmed, 18), detail: trimmed };
}

export function DrawTags({member}:{member:DrawMember}) {
  const {exposure,strategy,perspective,provider,model,effort}=member;
  const role=strategy || perspective;
  const tool=provider ? providerName[provider]+' / '+(model || '默认模型') : model;
  return <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-ink-2 empty:hidden">
    {exposure && <span className="rounded bg-inset px-1.5 py-0.5 font-medium text-ink">{exposureNames[exposure]}</span>}
    {role && <span className="max-w-full truncate rounded border border-line-soft px-1.5 py-0.5"
      title={[strategy,perspective].filter(Boolean).join(' · ')}>{compactRunLabel(role, 20)}</span>}
    {tool && <span className="min-w-0 truncate" title={[tool,effort].filter(Boolean).join(' · ')}>{tool}</span>}
  </div>;
}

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

export function DrawHistory({snapshot,client,onQuote,onDraw}:{
  snapshot:MissionSnapshot;
  client:AutonomyClient|null;
  onQuote?:(id:string)=>void;
  onDraw?:()=>void;
}) {
  const [openedId, setOpenedId] = useState<string | null>(null);
  const pool=snapshot.exploration;
  const members=new Map<string,DrawMember>();
  const events=new Map(snapshot.events.map(e=>[e.id,e]));
  const jobs=new Map(snapshot.tasks.map(t=>[t.id,t]));
  for(const event of snapshot.events){
    if(event.kind!=='sample')continue;
    for(const member of event.body.members ?? [])members.set(member.task,{
      ...member, exposure:member.exposure ?? recordedExposure(jobs.get(member.task)?.request.context),
    });
  }
  const groups=new Map<string,MissionSnapshot['ideas']>();
  const minority=new Set(pool?.minority);
  for(const idea of snapshot.ideas){
    const name=(pool?.ideas[idea.id]?.mechanism ?? idea.body.mechanism) || '未分类';
    if(!groups.has(name))groups.set(name,[]);
    groups.get(name)!.push(idea);
  }
  const count=groups.size-Number(groups.has('未分类'));
  const groupList=[...groups];

  const openedEntry = (() => {
    if (!openedId) return null;
    for (let gi = 0; gi < groupList.length; gi++) {
      const [name, ideas] = groupList[gi];
      const idx = ideas.findIndex(i => i.id === openedId);
      if (idx >= 0) {
        return {
          code: `M${gi + 1}`,
          subCode: `M${gi + 1}.${idx + 1}`,
          mechanism: name,
          heading: cleanMechanismTitle(name, ideas[idx].body.text),
          idea: ideas[idx],
        };
      }
    }
    return null;
  })();

  return <section aria-label="机制地图" className="min-w-0 text-copy-13 [overflow-wrap:anywhere]">
    <div className="mb-3 flex items-center justify-between gap-2">
      <h3 className="font-medium tabular-nums">{count} 种机制
        {minority.size>0 && <span className="font-normal text-ink-2"> · {minority.size} 条待验证</span>}
      </h3>
      {onDraw && <button type="button" className="min-h-8 shrink-0 font-medium text-accent-ink hover:underline"
        onClick={onDraw}>对话抽卡</button>}
    </div>
    {!groups.size && <p className="py-6 text-center text-ink-2">还没有想法。抽卡结果会按机制汇总在这里。</p>}

    <div className="divide-y divide-line">
      {groupList.map(([name, ideas], groupIdx) => {
        const code = `M${groupIdx + 1}`;
        const first = ideas[0];
        const heading = cleanMechanismTitle(name, first?.body.text);
        const primaryStatus = (first && pool?.ideas[first.id]?.status) || 'untested';
        const single = ideas.length === 1 && first;
        if (single) {
          const job = jobs.get(first.source);
          const provider = job?.provider ? providerName[job.provider] : undefined;
          return (
            <button
              key={first.id}
              type="button"
              onClick={() => setOpenedId(first.id)}
              className="group flex w-full items-center gap-2.5 py-2.5 text-left transition-colors hover:bg-inset/70"
            >
              <span className="shrink-0 rounded bg-inset px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-ink-2">
                {code}
              </span>
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="truncate font-medium text-ink" title={heading.title}>{heading.title}</span>
                <span className="flex items-center gap-1.5 text-xs text-ink-3">
                  <span>{outcomeName[primaryStatus]}</span>
                  {provider && <><span>·</span><span className="truncate">{provider}</span></>}
                </span>
              </span>
              <ChevronRight size={14} className="shrink-0 text-ink-3 group-hover:text-ink" />
            </button>
          );
        }
        return (
          <details key={name} className="group/mechanism">
            <summary className="flex cursor-pointer list-none items-center gap-2.5 py-2.5 font-medium hover:bg-inset/70 [&::-webkit-details-marker]:hidden">
              <ChevronRight aria-hidden size={14} className="shrink-0 text-ink-2 transition-transform group-open/mechanism:rotate-90"/>
              <span className="shrink-0 rounded bg-inset px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-ink-2">{code}</span>
              <span className="min-w-0 flex-1 truncate text-ink" title={heading.title}>{heading.title}</span>
              <span className="shrink-0 rounded-full bg-hover px-1.5 py-0.2 text-xs tabular-nums text-ink-2">{ideas.length}</span>
            </summary>
            <div className="divide-y divide-line-soft pb-1.5 ps-5">
              {ideas.map((idea, ideaIdx) => {
                const status = pool?.ideas[idea.id]?.status || 'untested';
                return (
                  <button
                    key={idea.id}
                    type="button"
                    onClick={() => setOpenedId(idea.id)}
                    className="flex w-full items-center gap-2 py-2 text-left text-xs hover:bg-inset/60"
                  >
                    <span className="shrink-0 rounded bg-hover px-1.5 py-0.5 font-mono text-[11px] text-ink-2">
                      {code}.{ideaIdx + 1}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-ink">{compactRunLabel(idea.body.text, 22)}</span>
                    <span className="shrink-0 text-ink-3">{outcomeName[status]}</span>
                    <ChevronRight size={13} className="shrink-0 text-ink-3" />
                  </button>
                );
              })}
            </div>
          </details>
        );
      })}
    </div>

    <Surface
      sheet
      wide
      open={!!openedEntry}
      onClose={() => setOpenedId(null)}
      title={openedEntry ? `${openedEntry.subCode} · ${openedEntry.heading.title}` : '想法详情'}
    >
      {openedEntry && (() => {
        const { idea, heading } = openedEntry;
        const { id, source, body } = idea;
        const info = pool?.ideas[id];
        const status = info?.status || 'untested';
        const job = jobs.get(source);
        const member = members.get(source);
        return (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-5 text-sm [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-ink px-2 py-0.5 font-mono text-xs font-semibold text-surface">
                {openedEntry.subCode}
              </span>
              <StatusPill tone={status==='verified'?'green':status==='refuted'?'red':status==='recheck'?'orange':'neutral'}>
                {outcomeName[status]}
              </StatusPill>
              {minority.has(id) && <span className="rounded bg-inset px-2 py-0.5 text-xs text-ink-2">独立路线</span>}
              <code className="text-xs text-ink-3">{id}</code>
              {onQuote && (
                <Button size="sm" variant="outline" className="ml-auto" onClick={() => { setOpenedId(null); onQuote(id); }}>
                  <Quote size={13}/>引用到对话
                </Button>
              )}
            </div>

            {member ? <DrawTags member={member}/> : job?.provider &&
              <DrawTags member={{task:source,provider:job.provider,model:String(job.request.model||'')}}/>}

            <section className="space-y-1.5 rounded-lg border border-line bg-surface p-4">
              <h4 className="text-xs font-medium text-ink-3">01 · 核心方案</h4>
              <p className="whitespace-pre-wrap leading-6 text-ink">{body.text}</p>
            </section>

            {body.prediction && (
              <section className="space-y-1.5 rounded-lg border border-line bg-surface p-4">
                <h4 className="text-xs font-medium text-ink-3">02 · 预期效果</h4>
                <p className="whitespace-pre-wrap leading-6 text-ink-2">{body.prediction}</p>
              </section>
            )}

            {body.probe && (
              <section className="space-y-1.5 rounded-lg border border-line bg-surface p-4">
                <h4 className="text-xs font-medium text-ink-3">03 · 低成本验证</h4>
                <p className="whitespace-pre-wrap leading-6 text-ink-2">{body.probe}</p>
              </section>
            )}

            {(heading.detail || body.assumptions || body.falsifier || body.difference || info?.text || body.sources?.length > 0 || job) && (
              <details className="rounded-lg border border-line bg-inset p-3.5 text-copy-13 text-ink-2">
                <summary className="cursor-pointer font-medium text-ink">补充细节与来源</summary>
                <div className="mt-3 space-y-2.5">
                  {heading.detail && <p><span className="font-medium text-ink">原机制备注：</span>{heading.detail}</p>}
                  {body.assumptions && <p><span className="font-medium text-ink">前提：</span>{body.assumptions}</p>}
                  {body.falsifier && <p><span className="font-medium text-ink">反证条件：</span>{body.falsifier}</p>}
                  {body.difference && <p><span className="font-medium text-ink">与已知路线的差异：</span>{body.difference}</p>}
                  {info?.text && <p><span className="font-medium text-ink">验证记录：</span>{info.text}</p>}
                  {member?.perspective && <p><span className="font-medium text-ink">视角：</span>{member.perspective}</p>}
                  {body.sources?.map(ref => {
                    const event = events.get(ref);
                    return <p key={ref} className="font-mono text-xs">{event && materialLabel(event) || ref}</p>;
                  })}
                  {job && client && !client.preview && <SentPrompt client={client} task={source}/>}
                </div>
              </details>
            )}
          </div>
        );
      })()}
    </Surface>
  </section>;
}
