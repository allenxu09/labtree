import { versionObservation, type CompareCandidate, type Reference } from '../../autonomy/resultObservations';
import { ObservationActions } from '../ObservationActions';
import { SelectField } from '../ui/controls';
import { fileLabel } from '../../autonomy/artifacts';
import { metricName, metricValue } from '../../autonomy/activity';
import { useEffect, useMemo, useState } from 'react';
import {
  AtSign,
  Check,
  Eye,
  EyeOff,
  GitBranch,
  Send,
  Shuffle,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { AutonomyClient } from '../../autonomy/client';
import {
  computeFeedbackImpact,
  extractRepliesByTarget,
  formatUnixTime,
  type ReplySummary,
} from '../../autonomy/lineage';
import type {
  AnnotationLocation,
  ArtifactBody,
  AutonomyCommand,
  AutonomyNode,
  FeedbackBody,
  JournalEvent,
  MissionSnapshot,
  ScoreBody,
} from '../../autonomy/types';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { StatusPill, Switch } from '../ui/primitives';
import { ArtifactViewer, type ArtifactAnnotationOverlay } from './ArtifactViewer';

interface CompareStudioProps {
  onReference?: Reference;
  nodes: AutonomyNode[];
  onChooseNode: (node:string)=>void;
  onPair: (value:{left:string;right:string;blind:boolean})=>void;
  onOpenTree: ()=>void;
  snapshot: MissionSnapshot | null;
  client: AutonomyClient | null;
  isDemo: boolean;
  initialLeftId: string | null;
  initialRightId: string | null;
  initialBlind?: boolean;
  onExecuteAction: (cmd: AutonomyCommand) => Promise<{ id: string }>;
  onHighlightFeedbackInTree: (feedbackId: string) => void;
  onJumpToNode: (nodeId: string) => void;
}

type MessageChannel = 'note' | 'directive' | 'change';

export function CompareStudio({
  nodes, onChooseNode, onOpenTree, onPair, onReference,
  snapshot,
  client,
  isDemo,
  initialLeftId,
  initialRightId,
  initialBlind = false,
  onExecuteAction,
  onHighlightFeedbackInTree,
  onJumpToNode,
}: CompareStudioProps) {
  const writable = !client?.preview && !!snapshot && !['draft','discussion'].includes(snapshot.mission.state);
  const candidates = useMemo<CompareCandidate[]>(() => {
    const out: CompareCandidate[] = [];
    const scoresByRun = new Map<string, JournalEvent<ScoreBody>>();
    const scoresByNode = new Map<string, JournalEvent<ScoreBody>>();
    const arts: JournalEvent<ArtifactBody>[] = [];

    if (snapshot) {
      for (const ev of snapshot.events) {
        if (ev.kind === 'score') {
          const s = ev as JournalEvent<ScoreBody>;
          scoresByRun.set(s.body.run, s);
          if (s.body.node) scoresByNode.set(s.body.node, s);
        } else if (ev.kind === 'artifact') {
          arts.push(ev as JournalEvent<ArtifactBody>);
        }
      }
    }

    const labels = new Map<string,number>();
    for (const a of arts) {
      const label = a.body.label || a.body.name;
      labels.set(label,(labels.get(label)??0)+1);
    }
    const jobs = new Map(snapshot?.tasks.map(t=>[t.id,t]));
    const titles = new Map(nodes.map(n=>[n.id,n.title]));
    for (const a of arts) {
      const task = jobs.get(a.body.run);
      const label = a.body.label || a.body.name;
      out.push({
        id: a.id,
        nodeId: a.body.node,
        title: labels.get(label)!>1 ? fileLabel(a.body,task,a.body.node ? titles.get(a.body.node) : undefined) : label,
        seed: (task?.request.params as Record<string, unknown>|undefined)?.seed,
        artifact: a,
        latestScore: scoresByRun.get(a.body.run) ?? null,
      });
    }

    const nodesWithArt = new Set(arts.map((a) => a.body.node).filter(Boolean));
    for (const n of nodes) {
      if (nodesWithArt.has(n.id)) continue;
      out.push({
        id: n.id,
        nodeId: n.id,
        title: n.title,
        artifact: null,
        latestScore: scoresByNode.get(n.id) ?? null,
      });
    }
    return out;
  }, [nodes, snapshot]);

  const versions = useMemo(()=>{
    const byNode = new Map<string,CompareCandidate[]>();
    for (const item of candidates) {
      const key=item.nodeId??item.id;
      const list=byNode.get(key)??[];
      list.push(item);
      byNode.set(key,list);
    }
    const titles=new Map(nodes.map(n=>[n.id,n.title]));
    return [...byNode].map(([id,items])=>({id,items,title:titles.get(id)??items[0].title}));
  },[nodes,candidates]);
  const comparable = (a: CompareCandidate,b: CompareCandidate) => {
    const left=a.latestScore?.body, right=b.latestScore?.body;
    return !!left && !!right && left.protocol===right.protocol && left.origin===right.origin && a.seed===b.seed;
  };
  const resolveCandidateId = (rawId: string | null, fallbackIdx: number, base?:CompareCandidate) => {
    const exact = rawId && candidates.find(c=>c.id===rawId);
    if (exact && exact.id!==base?.id) return exact.id;
    const options=candidates.filter(c=>c.id!==base?.id);
    const choices=options.filter(c=>rawId?c.nodeId===rawId:!base||c.nodeId!==base.nodeId);
    if (!choices.length) return options[0]?.id??'';
    const aligned=base && choices.find(c=>comparable(base,c) && c.artifact?.body.name===base.artifact?.body.name);
    const visual=choices.find(c=>c.artifact && /\.(png|jpe?g|webp|svg|gif)$/i.test(c.artifact.body.name));
    const samples=choices.find(c=>c.artifact && /^samples\.jsonl?$/i.test(c.artifact.body.name));
    return (aligned || visual || samples || choices[0] || candidates[fallbackIdx])?.id ?? '';
  };

  const leftId = resolveCandidateId(initialLeftId, 0);
  const rightId = resolveCandidateId(initialRightId, 1, candidates.find(c=>c.id===leftId));
  const blind=initialBlind;
  const setBlind=(next:boolean)=>onPair({left:leftId,right:rightId,blind:next});
  const [swapped, setSwapped] = useState(() => !!initialBlind && Math.random()<0.5);
  const [showNotes,setShowNotes] = useState(false);
  const [saved,setSaved] = useState(false);
  const [choiceScope, setChoiceScope]=useState<'once'|'project'>('once');
  const [mobileFocus, setMobileFocus] = useState<'both' | 'slot1' | 'slot2'>('both');

  const candA = candidates.find((c) => c.id === leftId) ?? null;
  const candB = candidates.find((c) => c.id === rightId) ?? null;
  const slot1 = swapped ? candB : candA;
  const slot2 = swapped ? candA : candB;
  const item = !blind && slot1 && slot2 && versionObservation(slot1, slot2, nodes, comparable(slot1,slot2));

  const [choiceReason, setChoiceReason] = useState('');
  const [choiceBusy, setChoiceBusy] = useState(false);
  const [lastSubmittedFeedbackId, setLastSubmittedFeedbackId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attachedLocation, setAttachedLocation] = useState<{ targetId: string; loc: AnnotationLocation } | null>(null);

  const [channel, setChannel] = useState<MessageChannel>('directive');
  const [directiveScope, setDirectiveScope] = useState<'once' | 'branch' | 'project'>('branch');
  const [composerText, setComposerText] = useState('');
  const [selectedTargets, setSelectedTargets] = useState<string[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [composerBusy, setComposerBusy] = useState(false);
  const [budgetRunsOverride, setBudgetRunsOverride] = useState<string>('');

  const annotationsFor = (cand: CompareCandidate | null): ArtifactAnnotationOverlay[] => {
    if (!cand || !snapshot) return [];
    const list: ArtifactAnnotationOverlay[] = [];
    for (const ev of snapshot.events) {
      if (ev.kind !== 'feedback') continue;
      const b = ev.body as unknown as FeedbackBody;
      if (!b.location || Object.keys(b.location).length === 0 || (b.location.artifact && b.location.artifact !== cand.id)) continue;
      if (b.targets.includes(cand.id) || (cand.nodeId && b.targets.includes(cand.nodeId))) {
        list.push({ id: ev.id, label: b.location.label, text: b.text || b.kind, location: b.location });
      }
    }
    return list;
  };

  const submitBlindChoice = async (selection: 'slot1' | 'slot2' | 'both' | 'neither' | 'skip') => {
    if(choiceBusy || !writable)return;
    if (!slot1 || !slot2 || slot1.id === slot2.id) {
      setError('请选择两个不同的版本进行比较');
      return;
    }
    const winner = selection === 'slot1' ? slot1.id : selection === 'slot2' ? slot2.id : selection;
    setChoiceBusy(true);
    setError(null);
    try {
      const res = await onExecuteAction({
        op: 'feedback',
        kind: 'choice',
        targets: [slot1.id, slot2.id],
        winner,
        text: choiceReason.trim(),
        location: attachedLocation ? {...attachedLocation.loc, artifact: attachedLocation.targetId} : {},
        scope: blind?'once':choiceScope,
      });
      setLastSubmittedFeedbackId(res.id);
      setSaved(true);
      setChoiceReason('');
      setAttachedLocation(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交比较选择失败');
    } finally {
      setChoiceBusy(false);
    }
  };

  useEffect(() => {
    if (!writable || candidates.length < 2) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || document.querySelector('dialog[open],[role=dialog]')) return;
      if (e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        if (!blind) setSwapped(Math.random()<0.5);
        setBlind(!blind);
      } else if (e.key === '1') {
        e.preventDefault();
        void submitBlindChoice('slot1');
      } else if (e.key === '2') {
        e.preventDefault();
        void submitBlindChoice('slot2');
      } else if (e.key === '3') {
        e.preventDefault();
        void submitBlindChoice('both');
      } else if (e.key === '4') {
        e.preventDefault();
        void submitBlindChoice('neither');
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        void submitBlindChoice('skip');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [writable, candidates.length, slot1?.id, slot2?.id, choiceReason, attachedLocation,choiceScope,choiceBusy,blind]);

  const pickerObjects = useMemo(() => {
    const out: { id: string; label: string; kind: string }[] = [];
    for (const n of nodes) out.push({ id: n.id, label: `${n.id} · ${n.title}`, kind: '版本' });
    if (snapshot) {
      const jobs = new Map(snapshot.tasks.map(t=>[t.id,t]));
      for (const t of snapshot.tasks) out.push({ id: t.id, label: `${t.id} (${t.state})`, kind: '任务' });
      for (const ev of snapshot.events) {
        if (ev.kind === 'artifact') {
          const b = ev.body as unknown as ArtifactBody;
          out.push({ id: ev.id, label: fileLabel(b,jobs.get(b.run)), kind: '成果' });
        }
      }
    }
    return out;
  }, [nodes, snapshot]);

  const insertReference = (obj: { id: string; label: string }) => {
    setSelectedTargets((prev) => (prev.includes(obj.id) ? prev : [...prev, obj.id]));
    setComposerText((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@${obj.id} `);
    setPickerOpen(false);
  };

  const handleSubmitComposer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!composerText.trim()) return;
    setComposerBusy(true);
    setError(null);
    try {
      if (channel === 'change') {
        if (!snapshot) throw new Error('当前无活动探索');
        const nextLimits = { ...snapshot.mission.spec.limits };
        if (budgetRunsOverride.trim()) {
          nextLimits.runs = Math.max(0, Number(budgetRunsOverride));
        }
        const res = await onExecuteAction({
          op: 'change',
          reason: composerText.trim(),
          limits: nextLimits,
        });
        setLastSubmittedFeedbackId(res.id);
      } else {
        const defaultTargets = [
          ...selectedTargets,
          ...(attachedLocation ? [attachedLocation.targetId] : []),
          ...(selectedTargets.length === 0 && slot1 && slot2
            ? [slot1.nodeId || slot1.id, slot2.nodeId || slot2.id]
            : []),
        ];
        const uniqueTargets = Array.from(new Set(defaultTargets.filter(Boolean)));
        const res = await onExecuteAction({
          op: 'feedback',
          kind: channel,
          targets: uniqueTargets,
          text: composerText.trim(),
          location: attachedLocation ? {...attachedLocation.loc, artifact: attachedLocation.targetId} : {},
          scope: directiveScope,
        });
        setLastSubmittedFeedbackId(res.id);
      }
      setComposerText('');
      setAttachedLocation(null);
      setBudgetRunsOverride('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交失败');
    } finally {
      setComposerBusy(false);
    }
  };

  const feedbackHistory = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.events
      .filter((e) => e.kind === 'feedback')
      .map((e) => e as JournalEvent<FeedbackBody>)
      .slice()
      .reverse();
  }, [snapshot]);

  const repliesByTarget = useMemo(
    () => (snapshot ? extractRepliesByTarget(snapshot.events) : new Map<string, ReplySummary[]>()),
    [snapshot],
  );

  if (candidates.length < 2) return (
    <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
      <h1 className="text-heading-16">有两个候选后就能对照</h1>
      <Button variant="outline" onClick={onOpenTree}><GitBranch size={16}/>查看演化树</Button>
    </div>
  );

  const renderSlot = (cand: CompareCandidate | null, slotNum: 1 | 2) => {
    const other=slotNum===1?slot2:slot1;
    const current=versions.find(v=>v.id===(cand?.nodeId??cand?.id));
    const node=nodes.find(n=>n.id===cand?.nodeId);
    function choose(id:string) {
      if (!id||id===other?.id) return;
      onPair({left:first?id:leftId,right:first?rightId:id,blind});
      const chosen=candidates.find(c=>c.id===id);
      if(chosen?.nodeId && first)onChooseNode(chosen.nodeId);
      setAttachedLocation(null);setSaved(false);
    }
    const label = '候选 ' + slotNum;
    const first = swapped ? slotNum === 2 : slotNum === 1;
    return (
      <div className="flex min-w-0 flex-col overflow-hidden rounded-md border border-line bg-surface">
        <div className="grid min-h-11 min-w-0 grid-cols-1 items-center gap-0.5 px-3 py-1">
          {blind ? <h2 className="font-medium">{label}</h2> : <>
            <SelectField label={slotNum===1?'左侧方案版本':'右侧方案版本'} variant="inline" className="font-medium"
              value={current?.id||''} onChange={v=>choose(resolveCandidateId(v,0,other??undefined))}
              options={versions.map(v=>({value:v.id,label:v.title,disabled:v.items.every(c=>c.id===other?.id)}))}/>
            {current && current.items.length>1 && <SelectField label={slotNum===1?'左侧成果':'右侧成果'} variant="inline"
              value={cand?.id||''} onChange={choose}
              options={current.items.map(c=>({value:c.id,label:c.title,disabled:c.id===other?.id}))}/>}
          </>}
        </div>
        {!cand ? (
          <div className="flex h-44 items-center justify-center rounded-md border border-dashed border-line text-[13px] text-ink-3">
            请在上方选择候选版本
          </div>
        ) : cand.artifact ? (
          <ArtifactViewer
            artifact={cand.artifact}
            client={client}
            isDemo={isDemo}
            blind={blind}
            key={cand.id}
            annotations={blind||!showNotes?[]:annotationsFor(cand)}
            enableRectSelect={writable}
            onSelectLocation={(loc) => {setAttachedLocation({ targetId: cand.id, loc });setSaved(false);}}
            frameless
            comparison
          />
        ) : (
          <div key={cand.id} className="min-h-36 flex-1 space-y-3 border-t border-line px-4 py-4 text-copy-13 text-ink-2 [overflow-wrap:anywhere]">
            {!blind && (node?.benchmark || node?.model) && <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-medium text-ink">
              {node.benchmark && <span>{node.benchmark}</span>}
              {node.model && <span>{node.model}</span>}
            </div>}
            {(node?.bet || node?.pass_criteria || (!blind && (node?.verdict || cand.latestScore?.body.text))) && <details className="group/notes">
              <summary className="list-none [&::-webkit-details-marker]:hidden">
                {node?.bet && <span className="line-clamp-3 whitespace-pre-wrap group-open/notes:line-clamp-none">{node.bet}</span>}
                <span className="mt-2 inline-block font-medium text-ink hover:underline group-open/notes:hidden">展开详情</span>
                <span className="mt-2 hidden font-medium text-ink hover:underline group-open/notes:inline-block">收起详情</span>
              </summary>
              {node?.pass_criteria && <div className="mt-3"><p className="mb-1 font-medium text-ink">通过条件</p>{node.pass_criteria}</div>}
              {!blind && (node?.verdict || cand.latestScore?.body.text) && <div className="mt-3"><p className="mb-1 font-medium text-ink">结论</p>{node?.verdict || cand.latestScore?.body.text}</div>}
            </details>}
            {!node?.bet&&!node?.pass_criteria&&(blind||(!node?.verdict&&!cand.latestScore?.body.text))&&
              <span>{blind?'暂无预览':node?.parent?'基于 '+(nodes.find(n=>n.id===node.parent)?.title||node.parent):'尚未记录假设或成果'}</span>}
          </div>
        )}
        {!blind && <div className="mt-auto flex flex-wrap items-center gap-4 border-t border-line px-3 py-2 text-[13px] tabular-nums">
          {Object.entries(cand?.latestScore?.body.values || {}).slice(0,3).map(([k,v])=><span key={k} className="text-ink-3">
            {metricName(k)} <strong className="font-medium text-ink">{metricValue(k,v)}</strong></span>)}
          {cand?.nodeId&&<button type="button" className="ml-auto inline-flex items-center gap-1 text-ink-2 hover:text-ink" onClick={()=>onJumpToNode(cand.nodeId!)}><GitBranch size={14}/>查看版本</button>}
        </div>}
      </div>
    );
  };

  return (
    <div className="mx-auto w-full max-w-[1500px] p-4 md:p-6 md:pt-4">
      <section className="mb-3 grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-heading-14">{blind?'盲评':'项目版本 · '+versions.length}</h1>
          <div className="flex flex-wrap items-center gap-3 text-[13px]">
            {item && <ObservationActions item={item} onReference={onReference && (item => onReference([], '', item))}/>}
            {!blind && feedbackHistory.some(e=>e.body.location && Object.keys(e.body.location).length) && <button className="text-ink-2 hover:text-ink" aria-pressed={showNotes} onClick={()=>setShowNotes(v=>!v)}>{showNotes?'隐藏标注':'显示标注'}</button>}
            {writable && <label className="inline-flex items-center gap-1.5 font-medium text-ink">
              {blind ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5 text-ink-3" />}
              <span>盲评</span>
              <Switch
                checked={blind}
                onChange={(v) => {
                  setBlind(v);
                  if (v) setSwapped(Math.random() < 0.5);
                }}
                label="切换盲评模式"
              />
            </label>}
            <Button size="sm" variant="outline" onClick={() => setSwapped((v) => !v)}>
              <Shuffle className="size-3" />
              换位
            </Button>
          </div>
        </div>

        {!blind && candA?.latestScore && candB?.latestScore && !comparable(candA,candB) &&
          <p className="text-copy-13 text-orange">这两份结果的基准、评分来源或随机种子不同。可以对照内容，分数请看同条件的评测矩阵。</p>}
        <div className="flex gap-0.5 rounded-md border border-line bg-surface p-0.5 md:hidden">
          {(['both', 'slot1', 'slot2'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMobileFocus(m)}
              className={cn(
                'flex-1 rounded px-2 py-1.5 text-[13px]',
                mobileFocus === m ? 'bg-hover-2 font-medium text-ink' : 'text-ink-2',
              )}
            >
              {m === 'both' ? '全部' : m === 'slot1' ? '候选 1' : '候选 2'}
            </button>
          ))}
        </div>
      </section>

      <div
        className={cn(
          'grid gap-4',
          mobileFocus === 'both' ? 'md:grid-cols-2' : 'grid-cols-1',
        )}
      >
        {mobileFocus !== 'slot2' && renderSlot(slot1, 1)}
        {mobileFocus !== 'slot1' && renderSlot(slot2, 2)}
      </div>

      {writable && <>
      <section className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface p-3">
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <h2 className="font-medium">你更喜欢哪一个？</h2>
          {!blind&&<label className="flex items-center gap-2 text-[13px] text-ink-2"><input className="accent-ink" type="checkbox" checked={choiceScope==='project'} onChange={e=>setChoiceScope(e.target.checked?'project':'once')}/>记住项目偏好</label>}
        </div>
        <Button size="sm" variant="outline" disabled={choiceBusy||!slot1||!slot2} onClick={() => submitBlindChoice('slot1')} aria-keyshortcuts="1" title="快捷键 1">
          选 1
        </Button>
        <Button size="sm" variant="outline" disabled={choiceBusy||!slot1||!slot2} onClick={() => submitBlindChoice('slot2')} aria-keyshortcuts="2" title="快捷键 2">
          选 2
        </Button>
        <Button size="sm" variant="outline" disabled={choiceBusy||!slot1||!slot2} onClick={() => submitBlindChoice('both')} aria-keyshortcuts="3" title="快捷键 3">
          都可以
        </Button>
        <Button size="sm" variant="outline" disabled={choiceBusy||!slot1||!slot2} onClick={() => submitBlindChoice('neither')} aria-keyshortcuts="4" title="快捷键 4">
          都不选
        </Button>
        <Button size="sm" variant="ghost" disabled={choiceBusy} onClick={() => submitBlindChoice('skip')} aria-keyshortcuts="S" title="快捷键 S">
          跳过
        </Button>
        <input
          type="text"
          value={choiceReason}
          onChange={(e) => setChoiceReason(e.target.value)}
          aria-label="选择理由" placeholder="补充理由（可选）"
          className="h-9 min-w-[150px] flex-1 rounded-md border border-line bg-surface px-2.5 text-[13px] text-ink focus:border-[#171717] focus:outline-none"
        />
      </section>

      {saved&&<p className="mt-3 text-sm text-green" role="status">{isDemo?'已记录示例选择':'选择已保存'}</p>}
      {error&&<p className="mt-3 text-red" role="alert">{error}</p>}
      {!blind&&<>
      <details className="mt-3 rounded-md border border-line bg-surface p-3" open={attachedLocation ? true : undefined}>
        <summary className="font-medium">反馈与指令</summary>
        <div className="my-3">
          <div className="inline-flex rounded-md border border-line bg-inset p-[2px] text-[13px]">
            {(
              [
                ['directive', '任务指令'],
                ['note', '意见'],
                ['change', '预算调整'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setChannel(k)}
                className={cn(
                  'rounded-[4px] px-2.5 py-0.5 font-medium cursor-pointer transition-colors',
                  channel === k ? 'bg-surface text-ink shadow-btn' : 'text-ink-2 hover:text-ink',
                )}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleSubmitComposer} className="flex flex-col gap-2.5">
          {attachedLocation && (
            <div className="flex items-center justify-between text-[13px] text-accent-ink">
              <span>
                已标注候选 {slot1?.id === attachedLocation.targetId ? 1 : 2}
              </span>
              <button type="button" onClick={() => setAttachedLocation(null)} className="cursor-pointer hover:underline">
                移除
              </button>
            </div>
          )}

          {selectedTargets.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
              <span className="text-ink-3">引用：</span>
              {selectedTargets.map((id) => (
                <span key={id} className="inline-flex items-center gap-1 rounded-[4px] border border-line px-1.5 py-0.5 font-mono text-ink">
                  @{id}
                  <button
                    type="button"
                    onClick={() => setSelectedTargets((prev) => prev.filter((x) => x !== id))}
                    className="text-ink-3 hover:text-ink cursor-pointer"
                    aria-label={`移除 ${id}`}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="relative">
            <textarea
              rows={2}
              value={composerText}
              onChange={(e) => {
                setComposerText(e.target.value);
                if (e.target.value.endsWith('@')) setPickerOpen(true);
              }}
              placeholder={
                channel === 'directive'
                  ? '希望下一轮保留或调整什么？'
                  : channel === 'note'
                    ? '记录观察或偏好意见…'
                    : '填写调整原因…'
              }
              className="w-full rounded-[6px] border border-line bg-surface px-3 py-2 text-[13px] text-ink focus:border-[#171717] focus:outline-none"
            />
            {pickerOpen && (
              <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-48 overflow-y-auto rounded-[6px] border border-line bg-surface p-1 shadow-raised">
                {pickerObjects.map((obj) => (
                  <button
                    key={obj.id}
                    type="button"
                    onClick={() => insertReference(obj)}
                    className="flex w-full items-center justify-between rounded-[4px] px-2.5 py-1.5 text-left text-[13px] hover:bg-hover cursor-pointer"
                  >
                    <span className="truncate text-ink">{obj.label}</span>
                    <span className="ml-2 shrink-0 font-mono text-ink-3">{obj.kind}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setPickerOpen((v) => !v)}>
                <AtSign className="size-3" />
                插入引用
              </Button>
              {channel !== 'change' ? (
                <SelectField label="适用范围" value={directiveScope} onChange={setDirectiveScope}
                  options={[{value:'once',label:'仅此一次'},{value:'branch',label:'作用于分支'},
                    {value:'project',label:'项目级偏好'}]}/>
              ) : (
                <label className="inline-flex items-center gap-1.5 text-[13px] text-ink-2">
                  <SlidersHorizontal className="size-3" />
                  运行上限
                  <input
                    type="number"
                    min={0}
                    value={budgetRunsOverride}
                    onChange={(e) => setBudgetRunsOverride(e.target.value)}
                    placeholder={String(snapshot?.mission.spec.limits.runs ?? '不限')}
                    className="h-8 w-20 rounded-md border border-line px-2 font-mono text-ink"
                  />
                </label>
              )}
            </div>
            <Button type="submit" size="sm" disabled={composerBusy || !composerText.trim()}>
              <Send className="size-3" />
              {composerBusy ? '提交中…' : channel === 'directive' ? '发送指令' : channel === 'note' ? '保存意见' : '提交预算变更'}
            </Button>
          </div>
        </form>
      </details>

      {feedbackHistory.length > 0 && <section className="flex flex-col gap-2 py-5">
        <div className="flex items-center justify-between">
          <h2 className="text-heading-14 text-ink">反馈记录</h2>
          <span className="font-mono text-[13px] text-ink-3 tabular-nums">{feedbackHistory.length} 条</span>
        </div>

        <div className="divide-y divide-line border-t border-line">
          {feedbackHistory.map((fb) => {
              const impact = snapshot ? computeFeedbackImpact(fb.id, snapshot, nodes) : null;
              const replies = repliesByTarget.get(fb.id) ?? [];
              return (
                <div
                  key={fb.id}
                  className={cn(
                    'flex flex-col gap-1.5 py-3 text-[13px]',
                    lastSubmittedFeedbackId === fb.id && 'bg-inset px-2',
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-ink-3">{fb.id}</span>
                      <span className="font-mono text-ink-2">{fb.body.kind}</span>
                      <StatusPill
                        tone={
                          impact && ['accepted', 'done', 'resolved'].includes(impact.latestState)
                            ? 'green'
                            : impact?.latestState === 'working'
                              ? 'accent'
                              : 'orange'
                        }
                      >
                        {impact?.latestState === 'pending' ? '已收到 · 待处理' : impact?.latestState}
                      </StatusPill>
                      <span className="font-mono text-ink-3">{formatUnixTime(fb.created)}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onHighlightFeedbackInTree(fb.id)}
                      className="inline-flex items-center gap-1 text-accent-ink hover:underline cursor-pointer"
                    >
                      <GitBranch className="size-3" />
                      查看关联
                    </button>
                  </div>
                  <p className="text-[13px] text-ink">
                    {fb.body.text || (fb.body.winner ? `盲评胜出：${fb.body.winner}` : '（无说明）')}
                  </p>
                  {impact && (
                    <div className="flex flex-wrap items-center gap-2 font-mono text-ink-3">
                      <span>版本：{Array.from(impact.affectedNodeIds).join(', ') || '—'}</span>
                      {impact.affectedTaskIds.size > 0 && (
                        <span>· 派生任务：{Array.from(impact.affectedTaskIds).join(', ')}</span>
                      )}
                    </div>
                  )}
                  {replies.map((r) => (
                    <div key={r.eventId} className="flex items-start gap-1.5 text-ink-2">
                      <Check className="mt-0.5 size-3.5 shrink-0 text-green" />
                      <span>
                        <strong className="font-mono font-medium text-ink">{r.source}</strong>：{r.text}
                      </span>
                    </div>
                  ))}
                </div>
              );
            })}
        </div>
      </section>}
      </>}
      </>}
    </div>
  );
}
