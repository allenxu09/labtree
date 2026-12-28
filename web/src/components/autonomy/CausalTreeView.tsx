import { SelectField } from '../ui/controls';
import type { VersionSource } from './VersionForm';
import { metricName, metricValue, scoreCoverage, taskResult } from '../../autonomy/activity';
import { RunTimeline } from './RunTimeline';
import { DrawHistory, SentPrompt } from './DrawHistory';
import { useEffect, useMemo, useState } from 'react';
import {
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useReactFlow, useViewportStore,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import dagre from 'dagre';
import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  GitBranch,
  GitCompare,
  Lightbulb,
  Plus,
  Send,
  X,
} from 'lucide-react';
import type { AutonomyClient } from '../../autonomy/client';
import {
  buildNodeSummaries, nodesForGoal,
  computeFeedbackImpact,
  formatUnixTime,
  NODE_STATUS_CN,
  TASK_STATE_META,
  type NodeSummary,
} from '../../autonomy/lineage';
import type {
  AutonomyCommand,
  AutonomyNode,
  AutonomyNodeStatus,
  ContextMode,
  FeedbackBody,
  IdeaBody,
  JournalEvent,
  MissionSnapshot,
  SamplingPreferences,
} from '../../autonomy/types';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { StatusPill, Switch } from '../ui/primitives';
import type { OrchestratePreset } from './OrchestratePanel';
import type { ProbeSelection } from '../../autonomy/probe';
import { approaches, contexts, materialLabel } from '../../autonomy/sampling';
import { MarkdownView } from './MarkdownView';
import { CompareIdeas, EvidenceReview, MechanismReview, outcomeName } from './EvidenceReview';
import { providerName } from './ActionForm';
import { ArtifactViewer } from './ArtifactViewer';

interface CausalTreeViewProps {
  ideas:boolean;
  showIdeas:(value:boolean)=>void;
  nodes: AutonomyNode[];
  imported: boolean;
  onCreateVersion: (source: VersionSource)=>void;
  onResearch?: (id:string, page:'charts'|'overview')=>void;
  snapshot: MissionSnapshot | null;
  client: AutonomyClient | null;
  isDemo: boolean;
  lastVisitedSec: number;
  selectedNodeId: string | null;
  onSelectNode: (id: string) => void;
  onConversation: (task?: string) => void;
  onDraw?: () => void;
  onExplore:(scope:{nodes:string[]; ideas:string[]})=>void;
  onOrchestrate:(preset:OrchestratePreset)=>void;
  highlightedFeedbackId: string | null;
  onHighlightFeedback: (id: string | null) => void;
  onJumpToCompare: (leftId: string, rightId: string, blind?: boolean) => void;
  onExecuteAction: (cmd: AutonomyCommand,key?:string) => Promise<{ id: string }>;
}

interface TreeNodeData extends Record<string, unknown> {
  summary: NodeSummary;
  compact: boolean;
  selected: boolean;
  dimmed: boolean;
  causalHighlighted: boolean;
  shiftComparePicked: boolean;
}

function CausalNodeCard({ data }: NodeProps<Node<TreeNodeData>>) {
  const { summary, selected, dimmed, causalHighlighted, shiftComparePicked } = data;
  const { node } = summary;
  const statusMeta = summary.status;
  const contribCount = Object.keys(node.contributions || {}).length;
  const latestScore = summary.scores[summary.scores.length - 1];
  const metricPairs = latestScore ? Object.entries(latestScore.body.values || {}).slice(0, 2) : [];

  return (
    <div
      className={cn(
        'rounded-md border bg-surface px-3 py-2.5 text-left transition-[border-color,opacity] duration-150',
        data.compact ? 'flex h-11 w-[360px] items-center gap-2.5' : 'w-[236px]',
        selected ? 'border-ink shadow-btn' : 'border-line',
        causalHighlighted && 'border-accent ring-2 ring-accent/20',
        shiftComparePicked && 'border-green ring-2 ring-green/20',
        dimmed && 'opacity-30',
      )}
    >
      <Handle type="target" position={Position.Top} className="!size-2 !border-line-strong !bg-surface" />
      <Handle type="source" position={Position.Bottom} className="!size-2 !border-line-strong !bg-surface" />

      {data.compact ? <>
        <StatusPill tone={statusMeta.tone}><span className="sr-only">{statusMeta.label}</span></StatusPill>
        <span title={node.title} className="min-w-0 truncate text-copy-13 font-medium text-ink">{node.title}</span>
      </> : <>
        <div className="flex items-center justify-between gap-2 text-[13px]">
          <span className="min-w-0 truncate font-mono text-ink-3">{node.id}</span>
          <StatusPill tone={statusMeta.tone}>{statusMeta.label}</StatusPill>
        </div>

        <div className="mt-1 line-clamp-2 text-sm font-medium leading-snug text-ink">{node.title}</div>

        <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-line-soft pt-1.5 text-[13px] tabular-nums">
          {summary.scores.length>1 ? <span className="truncate text-ink-2">{scoreCoverage(summary.scores)}</span> : metricPairs.length > 0 ? (
            <div className={cn('flex min-w-0 items-center gap-3', node.status === 'dead' && 'line-through text-ink-3')}>
              {metricPairs.map(([k, v]) => (
                <span key={k} className="truncate text-ink-2" title={k}>
                  {metricName(k)} <strong className="font-medium text-ink">{metricValue(k,v)}</strong>
                </span>
              ))}
            </div>
          ) : summary.runningCount > 0 ? (
            <span className="font-medium text-green">{summary.runningCount} 运行中</span>
          ) : summary.queuedCount > 0 ? (
            <span className="text-ink-3">{summary.queuedCount} 排队中</span>
          ) : (
            <span className="truncate text-ink-3">{node.metrics_source ? '实验曲线' : node.metrics?.length ? '已记录指标' : node.verdict ? '已有结论' : '待评测'}</span>
          )}
          {contribCount > 0 && <span className="shrink-0 font-medium text-accent-ink">+{contribCount} 融合</span>}
        </div>
      </>}
    </div>
  );
}

const NODE_TYPES = { causalNode: CausalNodeCard };

function layoutGraph(
  nodes: AutonomyNode[],
  summaries: Map<string, NodeSummary>,
  opts: {
    imported: boolean;
    selectedNodeId: string | null;
    sinceLens: boolean;
    causalNodes: Set<string> | null;
    comparePick: string | null;
  },
): { rfNodes: Node<TreeNodeData>[]; rfEdges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'TB', ranksep: 32, nodesep: 34 });

  const idSet = new Set(nodes.map((n) => n.id));
  const compact = new Set<string>();
  for (const n of nodes) {
    const summary = summaries.get(n.id)!;
    if (opts.imported && !summary.tasks.length && !summary.scores.length && !summary.artifacts.length) compact.add(n.id);
    g.setNode(n.id, compact.has(n.id) ? { width: 360, height: 44 } : { width: 236, height: 104 });
  }

  const rfEdges: Edge[] = [];
  for (const n of nodes) {
    if (n.parent && idSet.has(n.parent)) {
      g.setEdge(n.parent, n.id);
      const isCausal = opts.causalNodes ? opts.causalNodes.has(n.parent) && opts.causalNodes.has(n.id) : false;
      rfEdges.push({
        id: `p-${n.parent}-${n.id}`,
        source: n.parent,
        target: n.id,
        type: 'smoothstep',
        markerEnd: { type: MarkerType.ArrowClosed, width: 13, height: 13 },
        style: {
          stroke: isCausal ? 'var(--accent)' : 'var(--line-strong)',
          strokeWidth: isCausal ? 2 : 1.4,
          opacity: opts.causalNodes && !isCausal ? 0.22 : 1,
        },
      });
    }
    for (const [srcId] of Object.entries(n.contributions || {})) {
      if (!idSet.has(srcId)) continue;
      g.setEdge(srcId, n.id);
      const isCausal = opts.causalNodes ? opts.causalNodes.has(srcId) && opts.causalNodes.has(n.id) : false;
      rfEdges.push({
        id: `c-${srcId}-${n.id}`,
        source: srcId,
        target: n.id,
        type: 'smoothstep',
        markerEnd: { type: MarkerType.ArrowClosed, width: 13, height: 13, color: 'var(--accent)' },
        style: {
          stroke: 'var(--accent)',
          strokeWidth: isCausal ? 2.2 : 1.5,
          strokeDasharray: '5 4',
          opacity: opts.causalNodes && !isCausal ? 0.22 : 0.9,
        },
      });
    }
  }

  dagre.layout(g);

  const rfNodes: Node<TreeNodeData>[] = nodes.map((n) => {
    const pos = g.node(n.id);
    const summary = summaries.get(n.id)!;
    const isCausal = opts.causalNodes ? opts.causalNodes.has(n.id) : false;
    const dimmed =
      (opts.causalNodes != null && !isCausal) ||
      (opts.sinceLens && !summary.hasChangesSince && summary.runningCount === 0);
    return {
      id: n.id,
      type: 'causalNode',
      position: { x: pos.x - pos.width/2, y: pos.y - pos.height/2 },
      data: {
        summary,
        compact: compact.has(n.id),
        selected: opts.selectedNodeId === n.id,
        dimmed,
        causalHighlighted: isCausal,
        shiftComparePicked: opts.comparePick === n.id,
      },
    };
  });

  return { rfNodes, rfEdges };
}

function FitOnResize() {
  const width=useViewportStore(state=>state.width);
  const {fitView}=useReactFlow();
  useEffect(()=>{
    if(!width)return;
    const frame=requestAnimationFrame(()=>void fitView({padding:0.08,maxZoom:1}));
    return ()=>cancelAnimationFrame(frame);
  },[width,fitView]);
  return null;
}

export function CausalTreeView({
  nodes, imported, ideas, showIdeas, onResearch, onCreateVersion,
  snapshot,
  client,
  isDemo,
  lastVisitedSec,
  selectedNodeId: requestedNode,
  onSelectNode, onExplore, onOrchestrate, onConversation, onDraw,
  highlightedFeedbackId,
  onHighlightFeedback,
  onJumpToCompare,
  onExecuteAction,
}: CausalTreeViewProps) {
  const scopedNodes = useMemo(()=>nodesForGoal(nodes,snapshot),[nodes,snapshot]);
  const outside = !!requestedNode && nodes.some(n=>n.id===requestedNode) && !scopedNodes.some(n=>n.id===requestedNode);
  const [missionOnly,setMissionOnly] = useState(!imported && !outside);
  useEffect(()=>{if (outside) setMissionOnly(false)},[outside]);
  const [sinceLens, setSinceLens] = useState(false);
  const [view, setView] = useState<'process' | 'graph' | 'list'>();
  const hasRuns = !!snapshot?.tasks.some(t => t.kind==='run' && t.node);
  const display = highlightedFeedbackId ? 'graph' : view ?? (hasRuns && !outside && !imported ? 'process'
    : window.innerWidth < (imported ? 1024 : 768) ? 'list' : 'graph');
  const process = display === 'process' && hasRuns;
  const rightTab=ideas?'ideas':'inspector';
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null);
  const [comparePick, setComparePick] = useState<string | null>(null);

  const [actionErr, setActionErr] = useState<string | null>(null);

  const [verdictStatus, setVerdictStatus] = useState<AutonomyNodeStatus>('kept');
  const [verdictReason, setVerdictReason] = useState('');
  const [verdictBusy, setVerdictBusy] = useState(false);

  const [selection, setMechFilter] = useState<string>('全部');
  const [sparseOnly, setSparseOnly] = useState(false);
  const [newIdeaText, setNewIdeaText] = useState('');
  const [newIdeaMech, setNewIdeaMech] = useState('');
  const [newIdeaProbe, setNewIdeaProbe] = useState('');
  const [newPrediction, setNewPrediction] = useState('');
  const [probe, proposeProbe] = useState<ProbeSelection>();
  const [samplingPrefs, setSamplingPrefs] = useState<SamplingPreferences>({
    auto: true,
    independence: 60,
    breadth: 65,
    novelty: 55,
    depth: 50,
    hidePriorVerdicts: false,
  });
  const [samplingMsg, setSamplingMsg] = useState<string | null>(null);

  const summaries = useMemo(
    () => buildNodeSummaries(nodes, snapshot, lastVisitedSec),
    [nodes, snapshot, lastVisitedSec],
  );
  const visibleNodes = missionOnly ? scopedNodes : nodes;
  const selectedNodeId = visibleNodes.find(n=>n.id===requestedNode)?.id ?? scopedNodes[0]?.id ?? visibleNodes.at(-1)?.id ?? null;
  const parentId = selectedNodeId ? summaries.get(selectedNodeId)?.node.parent : null;
  const selectedParent = parentId ? summaries.get(parentId)?.node : null;
  const canSwitchScope = !isDemo && !!snapshot && scopedNodes.length !== nodes.length;
  const feedbackEvents = useMemo(
    () =>
      snapshot
        ? snapshot.events
            .filter((e) => e.kind === 'feedback')
            .map((e) => e as JournalEvent<FeedbackBody>)
            .slice()
            .reverse()
        : [],
    [snapshot],
  );
  const activeImpact = useMemo(() => {
    if (!highlightedFeedbackId || !snapshot) return null;
    return computeFeedbackImpact(highlightedFeedbackId, snapshot, nodes);
  }, [highlightedFeedbackId, snapshot, nodes]);

  const { rfNodes, rfEdges } = useMemo(
    () =>
      layoutGraph(visibleNodes, summaries, {
        imported, selectedNodeId,
        sinceLens,
        causalNodes: activeImpact ? activeImpact.affectedNodeIds : null,
        comparePick,
      }),
    [imported, visibleNodes, summaries, selectedNodeId, sinceLens, activeImpact, comparePick],
  );

  const selectedSummary = selectedNodeId ? summaries.get(selectedNodeId) ?? null : null;

  useEffect(() => {
    if (!selectedSummary) {
      setSelectedArtifactId(null);
      return;
    }
    const preferred =
      selectedSummary.artifacts.find((a) => /\.(png|jpe?g|webp|svg|gif)$/i.test(a.body.name)) ??
      selectedSummary.artifacts.find((a) => /\.md$/i.test(a.body.name)) ??
      selectedSummary.artifacts[0] ??
      null;
    setSelectedArtifactId(preferred?.id ?? null);
  }, [selectedNodeId, selectedSummary?.artifacts.length]);

  const activeInspectorArtifact = useMemo(() => {
    if (!selectedSummary) return null;
    return (
      selectedSummary.artifacts.find((a) => a.id === selectedArtifactId) ??
      selectedSummary.artifacts[0] ??
      null
    );
  }, [selectedSummary, selectedArtifactId]);

  const handleNodeClick = (nodeId: string, shiftKey: boolean) => {
    if (shiftKey) {
      if (comparePick && comparePick !== nodeId) {
        onJumpToCompare(comparePick, nodeId, false);
        setComparePick(null);
      } else {
        setComparePick(nodeId);
      }
      return;
    }
    setComparePick(null);
    onSelectNode(nodeId);
    showIdeas(false);
  };

  const handleAddIdea = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!newIdeaText.trim()) return;
    const form = e.currentTarget, data = new FormData(form);
    const value = (name:string) => String(data.get(name) || '').trim();
    setActionErr(null);
    try {
      await onExecuteAction({
        op: 'idea',
        text: newIdeaText.trim(),
        mechanism: newIdeaMech.trim(),
        probe: newIdeaProbe.trim(),
        prediction: newPrediction.trim(),
        assumptions: value('assumptions'),
        falsifier: value('falsifier'),
        difference: value('difference'),
      });
      form.reset();
      setNewIdeaText('');
      setNewIdeaProbe('');
      setNewPrediction('');
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : '记录想法失败');
    }
  };

  const handleApplySamplingGuidance = async () => {
    setSamplingMsg(null);
    const strategyStr = samplingPrefs.auto
      ? 'auto'
      : `软偏好（非硬配额）：独立=${samplingPrefs.independence}% 广度=${samplingPrefs.breadth}% 创新=${samplingPrefs.novelty}% 深度=${samplingPrefs.depth}%${samplingPrefs.hidePriorVerdicts ? ' · 隐藏已有判词' : ''}`;
    try {
      await onExecuteAction({ op: 'change', reason: '更新采样探索软偏好', strategy: strategyStr });
      setSamplingMsg('已将采样软偏好传递给 Lead');
    } catch (err) {
      setSamplingMsg(err instanceof Error ? err.message : '更新策略失败');
    }
  };

  const handleRecordVerdict = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSummary || !verdictReason.trim()) return;
    const evidenceIds = [
      ...selectedSummary.scores.map((s) => s.id),
      ...selectedSummary.artifacts.map((a) => a.id),
    ].slice(-2);
    if (evidenceIds.length === 0) {
      setActionErr('请为版本结论引用至少一条评分或成果。');
      return;
    }
    setVerdictBusy(true);
    setActionErr(null);
    try {
      await onExecuteAction({
        op: 'verdict',
        node: selectedSummary.node.id,
        status: verdictStatus,
        reason: verdictReason.trim(),
        evidence: evidenceIds,
      });
      setVerdictReason('');
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : '更新判词失败');
    } finally {
      setVerdictBusy(false);
    }
  };

  const canFork = !client?.preview && !!snapshot && snapshot.mission.state!=='draft' && !snapshot.mission.spec.ideas_only;
  const writable = !client?.preview && !!snapshot && !['draft','discussion'].includes(snapshot.mission.state);
  const canCollect=!!snapshot&&!client?.preview&&snapshot.mission.state!=='draft';
  const pool=snapshot?.exploration;
  const mechanisms = pool?.mechanisms||snapshot?.mechanisms || {};
  const eventsById = new Map(snapshot?.events.map(e=>[e.id,e]));
  const providers = new Map(snapshot?.events.filter(e=>e.kind==='provider').map(e=>[e.body.task,e.body]));
  const authors = new Map(snapshot?.tasks.map(t=>{
    const actual = providers.get(t.id);
    const origin = [t.provider && providerName[t.provider], actual?.model || t.request.model, actual?.effort || t.request.effort];
    return [t.id,{model:origin.filter(Boolean).join(' · '),context:contexts[t.request.context as ContextMode]}];
  }));
  const totalIdeas = snapshot?.ideas.length || 0;
  const mechCount = Object.keys(mechanisms).filter(k=>k!=='未分类').length;
  const mechFilter = Object.hasOwn(mechanisms, selection) ? selection : '全部';
  const sparse = new Set(pool?.minority);
  const filterSparse = sparseOnly && sparse.size > 0;
  const filteredIdeas = (snapshot?.ideas || []).filter(
    i => filterSparse ? sparse.has(i.id) : mechFilter === '全部' ||
      ((pool?.ideas[i.id]?.mechanism ?? i.body.mechanism) || '未分类') === mechFilter,
  );

  if (!visibleNodes.length && !canCollect && !canFork && !canSwitchScope) return (
    <div className="flex h-full flex-col items-center justify-center gap-4">
      <h1 className="text-heading-16">还没有方案版本</h1>
      {snapshot ? <p className="text-ink-2">在简报中启动探索后，可以从这里分叉。</p> :
        <Button onClick={()=>onExplore({nodes:[],ideas:[]})}>新建目标</Button>}
    </div>
  );

  return (
    <div className="@container/tree flex h-full min-h-0 flex-col bg-surface">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-page px-4 py-2.5 text-[13px] sm:px-6">
        <h1 className="mr-auto text-sm font-medium">{process ? '运行过程' : visibleNodes.length + ' 个方案版本'}</h1>
        {!process && canSwitchScope && <SelectField label="版本范围" value={missionOnly?'mission':'project'}
          onChange={v=>{
            setMissionOnly(v==='mission');
            setComparePick(null);
            if(v==='mission' && outside && scopedNodes.length) onSelectNode(scopedNodes[0].id);
          }}
          options={[{value:'project',label:'整个项目'},{value:'mission',label:'当前目标'}]}/>}
        {!process && writable && nodes.length>0 && <div className="flex items-center gap-2 max-lg:order-last max-lg:w-full">
          <button
            type="button"
            onClick={() => setSinceLens((v) => !v)}
            className={cn(
              'h-8 shrink-0 rounded-md border px-3 font-medium cursor-pointer transition-colors',
              sinceLens ? 'border-[#171717] bg-[#171717] text-white' : 'border-line bg-surface text-ink-2 hover:bg-hover hover:text-ink',
            )}
          >
            最新变化
          </button>

          {feedbackEvents.length>0 && <div className="flex min-w-0 items-center gap-1.5">
            <SelectField label="选择反馈指令以高亮下游影响链" value={highlightedFeedbackId || ''}
              onChange={v=>onHighlightFeedback(v || null)} className="max-w-[156px]"
              options={[{value:'',label:'按反馈筛选'},...feedbackEvents.map(fb=>({
                value:fb.id,label:fb.id+' · '+(fb.body.text || fb.body.winner || fb.body.kind)
              }))]}/>
            {highlightedFeedbackId && (
              <button
                type="button"
                onClick={() => onHighlightFeedback(null)}
                className="rounded p-1 text-ink-3 hover:bg-hover hover:text-ink cursor-pointer"
                aria-label="清除因果高亮"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>}

          {comparePick && (
            <span className="text-green font-medium">
              已选 {comparePick} · 按住 Shift 再选一个版本对照
            </span>
          )}
        </div>}

        <div className="inline-flex rounded-md border border-line bg-surface p-[3px]">
          {([['process','运行过程'],['graph','继承关系'],['list','列表']] as const).map(([key,label]) => (
            (key !== 'process' || hasRuns) && <button type="button" key={key}
              aria-pressed={key === display}
              className="cursor-pointer rounded px-2.5 py-1 text-ink-2 hover:text-ink aria-pressed:bg-hover-2 aria-pressed:text-ink"
              onClick={() => {if (highlightedFeedbackId) onHighlightFeedback(null); setView(key)}}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {activeImpact && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-accent-tint px-4 py-1.5 text-[13px] text-accent-ink">
          <span>
            因果链高亮 · <code className="font-mono">{activeImpact.feedbackId}</code> 影响{' '}
            <strong className="font-mono">{activeImpact.affectedNodeIds.size}</strong> 个版本、
            <strong className="font-mono">{activeImpact.affectedTaskIds.size}</strong> 项任务（状态：{activeImpact.latestState}）
          </span>
          <button type="button" onClick={() => onHighlightFeedback(null)} className="font-medium underline cursor-pointer">
            退出高亮
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-auto @[640px]/tree:flex-row @[640px]/tree:overflow-hidden">
        <div className={cn('relative min-h-[174px] min-w-0 shrink-0 bg-page @[640px]/tree:h-full @[640px]/tree:flex-1', process ? '@max-[640px]/tree:h-[56dvh]' : display==='list' ? '@max-[640px]/tree:max-h-[50dvh]' : imported ? '@max-[640px]/tree:h-[60dvh]' : '@max-[640px]/tree:h-[34dvh]')}>
          {visibleNodes.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-[13px] text-ink-2">
              <p>{canFork?'这个目标还没有方案版本。':'当前目标仅收集想法。'}</p>
              {canFork&&<Button size="sm" onClick={() => onCreateVersion({})}>
                <Plus className="size-3.5" />
                新建版本
              </Button>}
            </div>
          ) : process && snapshot ? (
            <RunTimeline snapshot={snapshot} summaries={summaries} selectedId={selectedNodeId} select={handleNodeClick} conversation={onConversation}/>
          ) : display === 'list' ? (
            <div className="h-full @max-[640px]/tree:max-h-[50dvh] space-y-1 overflow-y-auto p-3">
              {(imported ? visibleNodes.slice().reverse() : visibleNodes).map((n) => {
                const isCausal = activeImpact ? activeImpact.affectedNodeIds.has(n.id) : false;
                return (
                  <button
                    key={n.id}
                    type="button"
                    onClick={(e) => handleNodeClick(n.id, e.shiftKey)}
                    aria-pressed={selectedNodeId===n.id}
                    title={n.title}
                    className={cn(
                      'flex min-h-11 w-full items-center gap-3 rounded-md border px-3 py-2.5 text-left text-copy-13 transition-colors',
                      selectedNodeId === n.id ? 'border-line bg-surface shadow-btn' : 'border-transparent hover:bg-hover',
                      isCausal && 'text-accent-ink',
                    )}
                  >
                    <GitBranch size={15} className="shrink-0 text-ink-3"/>
                    <span className="min-w-0 flex-1 truncate font-medium">{n.title}</span>
                    <StatusPill className="w-20 shrink-0" tone={summaries.get(n.id)?.status.tone || 'neutral'}>
                      {summaries.get(n.id)?.status.label || n.status}
                    </StatusPill>
                  </button>
                );
              })}
            </div>
          ) : (
            <ReactFlow
              key={missionOnly?'mission':'project'}
              nodes={rfNodes}
              edges={rfEdges}
              nodeTypes={NODE_TYPES}
              fitView
              fitViewOptions={{ padding: 0.08, maxZoom: 1 }}
              minZoom={0.35}
              maxZoom={1.6}
              onNodeClick={(evt, node) => handleNodeClick(node.id, evt.shiftKey)}
            >

              <FitOnResize/>
              <Controls showInteractive={false} />
            </ReactFlow>
          )}
          {display === 'graph' && visibleNodes.some(n=>Object.keys(n.contributions || {}).length) && (
            <div className="pointer-events-none absolute right-5 bottom-4 hidden text-xs text-ink-3 lg:block">
              实线表示继承，虚线表示组合。{hasRuns && '运行顺序见「运行过程」。'}
            </div>
          )}
        </div>

        <aside className="flex w-full shrink-0 flex-col border-t border-line bg-surface @[640px]/tree:w-[304px] @[800px]/tree:w-[334px] @[1000px]/tree:w-[378px] @[640px]/tree:border-t-0 @[640px]/tree:border-l">
          <div className="flex border-b border-line px-5 text-[13px]">
            <button
              type="button"
              onClick={() => showIdeas(false)}
              className={cn(
                'border-b-2 py-3 mr-6 font-medium cursor-pointer',
                rightTab === 'inspector' ? 'border-[#171717] text-ink' : 'border-transparent text-ink-3 hover:text-ink',
              )}
            >
              版本详情
            </button>
            {canCollect && <button
              type="button"
              onClick={() => showIdeas(true)}
              className={cn(
                'border-b-2 py-3 font-medium cursor-pointer',
                rightTab === 'ideas' ? 'border-[#171717] text-ink' : 'border-transparent text-ink-3 hover:text-ink',
              )}
            >
              想法池 · {totalIdeas}
            </button>}
          </div>

          <div className="flex-1 px-4 py-4 text-sm @[640px]/tree:overflow-y-auto">
            {actionErr && (
              <div className="mb-3 rounded-[5px] border border-red/30 bg-red-tint px-2.5 py-1.5 text-red">
                {actionErr}
              </div>
            )}

            {!canCollect || rightTab === 'inspector' ? (
              !selectedSummary ? (
                <div className="py-12 text-center text-ink-3">选择一个版本查看详情</div>
              ) : (
                <div key={selectedSummary.node.id} className="flex flex-col divide-y divide-line">
                  <div className="flex flex-col gap-3 pb-4">
                    <div className="flex items-start justify-between gap-3">
                      <h3 title={selectedSummary.node.id} className="text-heading-14 text-ink">{selectedSummary.node.title}</h3>
                      <StatusPill className="shrink-0" tone={selectedSummary.status.tone || 'neutral'}>
                        {selectedSummary.status.label || selectedSummary.node.status}
                      </StatusPill>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-copy-13 text-ink-2 empty:hidden">
                      {selectedParent && <button title={selectedParent.title} className="truncate hover:underline" onClick={() => {
                        if(!scopedNodes.includes(selectedParent))setMissionOnly(false);
                        handleNodeClick(selectedParent.id,false);
                      }}>
                        继承自 {selectedParent.title.split(' · ')[0]}
                      </button>}
                      {selectedSummary.scores.length>0 && <span className="font-medium tabular-nums">{scoreCoverage(selectedSummary.scores)}</span>}
                    </div>
                    {selectedSummary.node.bet && <details className="text-ink-2"><summary className="text-[13px]">实验假设</summary><MarkdownView text={selectedSummary.node.bet}/></details>}
                    {selectedSummary.node.verdict && <details className="text-ink-2"><summary className="text-[13px]">实验结论</summary><MarkdownView text={selectedSummary.node.verdict}/></details>}
                    {onResearch && imported && <div className="flex flex-wrap gap-2">
                      <Button variant="outline" size="sm" onClick={()=>onResearch(selectedSummary.node.id,'overview')}>实验记录</Button>
                      {selectedSummary.node.metrics_source && <Button variant="outline" size="sm" onClick={()=>onResearch(selectedSummary.node.id,'charts')}>查看曲线</Button>}
                    </div>}
                    {Object.keys(selectedSummary.node.contributions || {}).length > 0 && (
                      <div className="flex flex-col gap-1 text-accent-ink">
                        {Object.entries(selectedSummary.node.contributions || {}).map(([src, desc]) => (
                          <span key={src}>
                            贡献来源 <code className="font-mono">{src}</code>：{desc}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {canFork&&<Button size="sm" onClick={() => onCreateVersion({parent:selectedSummary.node.id})}>
                        <GitBranch className="size-3"/>从此版本分支
                      </Button>}
                      {writable&&<Button size="sm" variant="outline" onClick={()=>onOrchestrate({kind:'run',node:selectedSummary.node.id})}>实验</Button>}
                      {!client?.preview&&<Button size="sm" variant="outline" onClick={()=>onExplore({nodes:[selectedSummary.node.id],ideas:[]})}>另建目标</Button>}
                      {visibleNodes.length >= 2 && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            const other = visibleNodes.find(n=>n.id===selectedSummary.node.parent) ?? visibleNodes.find(n => n.id !== selectedSummary.node.id);
                            if (other) onJumpToCompare(selectedSummary.node.id, other.id, false);
                          }}
                        >
                          <GitCompare className="size-3" />
                          对照
                        </Button>
                      )}
                    </div>
                  </div>

                  {selectedSummary.artifacts.length>0 && <div className="flex flex-col gap-3 py-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">产物</span>
                      {selectedSummary.artifacts.length>1&&<SelectField label="查看产物" className="max-w-[75%]"
                        value={activeInspectorArtifact?.id||''} onChange={setSelectedArtifactId}
                        options={selectedSummary.artifacts.map(a=>({value:a.id,label:a.body.label||a.body.name}))}/>}
                    </div>
                    {activeInspectorArtifact&&<ArtifactViewer artifact={activeInspectorArtifact} client={client} isDemo={isDemo} frameless/>}
                  </div>}
                  {/* Runs */}
                  {selectedSummary.tasks.length>0 && <div className="flex flex-col gap-2 py-4">
                    <div className="font-medium text-ink">运行记录 ({selectedSummary.tasks.length})</div>
                    <div className="divide-y divide-line-soft">
                        {selectedSummary.tasks.map((t) => (
                          <div key={t.id} className="flex flex-col gap-0.5 py-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-ink">{t.id}</span>
                              <StatusPill tone={TASK_STATE_META[t.state].tone}>
                                {TASK_STATE_META[t.state].label}
                              </StatusPill>
                            </div>
                            <p className="text-ink-2">{taskResult(t) || '—'}</p>
                            <span className="font-mono text-ink-3">{formatUnixTime(t.ended || t.started || t.created)}</span>
                          </div>
                        ))}
                      </div>
                  </div>}

                  {/* Evidence-backed verdict */}
                  {writable && <details className="py-4"><summary className="font-medium">记录结论</summary><form onSubmit={handleRecordVerdict} className="flex flex-col gap-2 pt-4">

                    <div className="flex flex-wrap gap-1">
                      {(['bet', 'kept', 'parked', 'dead'] as AutonomyNodeStatus[]).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => setVerdictStatus(st)}
                          className={cn(
                            'rounded-[4px] border px-2 py-0.5 cursor-pointer',
                            verdictStatus === st ? 'border-[#171717] bg-[#171717] text-white' : 'border-line text-ink-2',
                          )}
                        >
                          {NODE_STATUS_CN[st].label}
                        </button>
                      ))}
                    </div>
                    <input
                      type="text"
                      value={verdictReason}
                      onChange={(e) => setVerdictReason(e.target.value)}
                      placeholder="结论与适用边界（自动引用当前版本证据）"
                      className="h-9 rounded-md border border-line px-2 text-[13px]"
                    />
                    <Button size="sm" type="submit" disabled={verdictBusy || !verdictReason.trim()}>
                      保存结论
                    </Button>
                  </form></details>}
                </div>
              )
            ) : (
              <div className="flex flex-col divide-y divide-line">
                {/* Mechanism summary */}
                <div className="flex flex-col gap-2 pb-4">
                  <div className="font-medium text-ink">
                    {totalIdeas} 个想法 · {mechCount} 种机制
                    <Button variant="outline" size="sm" className="ml-3" onClick={onDraw ?? (()=>onOrchestrate({kind:'sample'}))}>抽卡</Button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      onClick={() => {setSparseOnly(false);setMechFilter('全部')}}
                      aria-pressed={!filterSparse && mechFilter === '全部'}
                      className={cn(
                        'rounded-[4px] border px-2 py-0.5 cursor-pointer',
                        !filterSparse && mechFilter === '全部' ? 'border-ink bg-ink text-surface' : 'border-line text-ink-2',
                      )}
                    >
                      全部 ({totalIdeas})
                    </button>
                    {sparse.size>0 && <button type="button" aria-pressed={filterSparse}
                      onClick={()=>setSparseOnly(!filterSparse)}
                      className="cursor-pointer rounded border border-line px-2 py-0.5 text-ink-2 aria-pressed:border-ink aria-pressed:bg-ink aria-pressed:text-surface">
                      单条待验证 ({sparse.size})
                    </button>}
                    {Object.entries(mechanisms).map(([mech, count]) => (
                      <button
                        key={mech}
                        type="button"
                        onClick={() => {setSparseOnly(false);setMechFilter(mech)}}
                        aria-pressed={!filterSparse && mechFilter===mech}
                        className={cn(
                          'rounded-[4px] border px-2 py-0.5 cursor-pointer [overflow-wrap:anywhere]',
                          !filterSparse && mechFilter === mech ? 'border-ink bg-ink text-surface' : 'border-line text-ink-2',
                        )}
                      >
                        {mech} ({count})
                      </button>
                    ))}
                  </div>
                </div>

                {pool&&<DrawHistory key={snapshot.mission.id} snapshot={snapshot} client={isDemo ? null : client} onSample={onOrchestrate}/>}
                {pool&&<MechanismReview snapshot={snapshot} save={onExecuteAction} onPrepare={onOrchestrate}/>}
                {pool&&<EvidenceReview snapshot={snapshot} save={onExecuteAction} onReview={onOrchestrate} onProbe={proposeProbe}/>}
                {pool&&<CompareIdeas snapshot={snapshot} save={onExecuteAction} request={probe} onPrepare={onOrchestrate}/>}
                {/* Flat idea list */}
                <div className="divide-y divide-line-soft pt-2">
                  {filteredIdeas.map((idea) => (
                    <div key={idea.id} className="flex flex-col gap-1 py-2.5">
                      <div className="flex items-center justify-between text-ink-3">
                        <span className="min-w-0 truncate">{[pool?.ideas[idea.id]?.mechanism||idea.body.mechanism||'未分类',authors.get(idea.source)?.model].filter(Boolean).join(' · ')}</span>
                        {!samplingPrefs.hidePriorVerdicts && <span className={cn('text-copy-13',
                          pool?.ideas[idea.id]?.status==='recheck'&&'text-orange',pool?.ideas[idea.id]?.status==='verified'&&'text-green')}>
                          {pool?.ideas[idea.id]?outcomeName[pool.ideas[idea.id].status]:idea.body.status}
                        </span>}
                      </div>
                      <p className="text-[13px] font-medium text-ink">{idea.body.text}</p>
                      {idea.body.prediction&&<p className="text-copy-13 text-ink-2">预测 · {idea.body.prediction}</p>}
                      {idea.body.probe && <p className="text-copy-13 text-ink-2">验证 · {idea.body.probe}</p>}
                      {!samplingPrefs.hidePriorVerdicts&&pool?.ideas[idea.id]?.text&&<p className="text-copy-13 text-ink-2">{pool.ideas[idea.id].text}</p>}
                      <div className="flex flex-wrap gap-3 pt-2 text-[13px]">
                        <button type="button" onClick={()=>onExplore({nodes:[],ideas:[idea.id]})}>以此新建目标</button>
                        <button type="button" onClick={()=>pool ? proposeProbe({ideas:[idea.id]}) : onOrchestrate({kind:'run',idea:idea.id})}>低成本验证</button>
                        <button
                          type="button"
                          disabled={!canFork} onClick={() => onCreateVersion({idea,parent:selectedNodeId??undefined})}
                          className="font-medium text-accent-ink hover:underline cursor-pointer"
                        >
                          分叉
                        </button>
                      </div>
                      {pool && <details className="pt-1 text-copy-13 text-ink-2 [overflow-wrap:anywhere]">
                        <summary className="cursor-pointer">想法详情与抽卡</summary>
                        <div className="mt-1 grid gap-1">
                          {idea.body.assumptions && <p>前提 · {idea.body.assumptions}</p>}
                          {idea.body.falsifier && <p>反证条件 · {idea.body.falsifier}</p>}
                          {idea.body.difference && <p>与已知路线的差异 · {idea.body.difference}</p>}
                          {authors.has(idea.source) && <>
                            <p>来源 · {authors.get(idea.source)?.model || '工具默认模型'} · {authors.get(idea.source)?.context}</p>
                            {client && !client.preview && !isDemo && <SentPrompt client={client} task={idea.source}/>}
                          </>}
                          {idea.body.sources?.map(ref=>{
                            const entry=eventsById.get(ref);
                            return <p key={ref}>引用 · {entry && materialLabel(entry) || ref}</p>;
                          })}
                        </div>
                        <div className="flex flex-wrap gap-2 pt-2">
                          {(['inherit','challenge','mutate','fuse','gap'] as const).map(approach=>
                            <Button type="button" key={approach} size="sm" variant="outline"
                              onClick={()=>onOrchestrate({kind:'sample',approach,ideas:[idea.id]})}>
                              {approaches[approach].name}
                            </Button>)}
                        </div>
                      </details>}
                    </div>
                  ))}
                </div>
                <details className="py-3 text-copy-13"><summary className="cursor-pointer font-medium">采样偏好</summary>
                <div className="flex flex-col gap-2.5 pt-3">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-ink">让负责人按需选择</span>
                    <label className="inline-flex items-center gap-1.5 text-ink-2">
                      <span>Auto</span>
                      <Switch
                        checked={samplingPrefs.auto}
                        onChange={(v) => setSamplingPrefs((p) => ({ ...p, auto: v }))}
                        label="默认自动"
                      />
                    </label>
                  </div>
                  {!samplingPrefs.auto && (
                    <div className="flex flex-col gap-2">
                      {(
                        [
                          ['independence', '独立程度'],
                          ['breadth', '广度'],
                          ['novelty', '创新倾向'],
                          ['depth', '深度'],
                        ] as const
                      ).map(([key, label]) => (
                        <label key={key} className="flex flex-col gap-0.5 text-ink-2">
                          <div className="flex justify-between">
                            <span>{label}</span>
                            <span className="font-mono text-ink">{samplingPrefs[key]}%</span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={samplingPrefs[key]}
                            onChange={(e) =>
                              setSamplingPrefs((p) => ({ ...p, [key]: Number(e.target.value) }))
                            }
                            className="w-full accent-[#171717]"
                          />
                        </label>
                      ))}
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => setSamplingPrefs((p) => ({ ...p, hidePriorVerdicts: !p.hidePriorVerdicts }))}
                      className="inline-flex items-center gap-1 text-ink-2 hover:text-ink cursor-pointer"
                    >
                      {samplingPrefs.hidePriorVerdicts ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                      <span>{samplingPrefs.hidePriorVerdicts ? '已隐藏判词' : '隐藏已有判词'}</span>
                    </button>
                    <Button size="sm" variant="outline" onClick={handleApplySamplingGuidance}>
                      同步给 Lead
                    </Button>
                  </div>
                  {samplingMsg && <span className="text-green">{samplingMsg}</span>}
                </div>

                </details>
                <details className="py-3 text-copy-13"><summary className="cursor-pointer font-medium">记录新想法</summary>
                <form onSubmit={handleAddIdea} className="flex flex-col gap-2 pt-3">
                  <input
                    type="text"
                    value={newIdeaText}
                    onChange={(e) => setNewIdeaText(e.target.value)}
                    placeholder="描述新机制或低成本证伪思路…"
                    className="h-9 rounded-md border border-line px-2"
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="text"
                      value={newIdeaMech}
                      onChange={(e) => setNewIdeaMech(e.target.value)}
                      placeholder="机制分类"
                      className="h-9 rounded-md border border-line px-2"
                    />
                    <input
                      type="text"
                      value={newIdeaProbe}
                      onChange={(e) => setNewIdeaProbe(e.target.value)}
                      placeholder="低成本验证（可选）"
                      className="h-9 rounded-md border border-line px-2"
                    />
                  </div>
                  <input type="text" value={newPrediction} onChange={e=>setNewPrediction(e.target.value)}
                    aria-label="想法预测" placeholder="可检验的预测（可选）" className="h-9 rounded-md border border-line px-2"/>
                  <details className="min-w-0">
                    <summary className="cursor-pointer text-ink-2">补充前提、反证和路线差异</summary>
                    <div className="mt-2 grid gap-2">
                      {[['assumptions','依赖的假设'],['falsifier','什么结果会推翻它'],['difference','与已知路线的差异']].map(([name,label])=>
                        <textarea key={name} name={name} aria-label={label} placeholder={label} rows={2} maxLength={32000}
                          className="min-w-0 rounded-md border border-line px-2 py-1.5"/>)}
                    </div>
                  </details>
                  <Button size="sm" type="submit" disabled={!newIdeaText.trim()}>
                    <Send className="size-3" />
                    写入想法池
                  </Button>
                </form>

                </details>
              </div>
            )}
          </div>
        </aside>
      </div>

    </div>
  );
}
