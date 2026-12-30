import { SelectField } from '../ui/controls';
import { metricName, metricValue, scoreCoverage, taskInstruction, taskResult } from '../../autonomy/activity';
import { buildIterations, type Iteration } from '../../autonomy/iteration';
import { RunTimeline } from './RunTimeline';
import { DrawHistory } from './DrawHistory';
import { useEffect, useMemo, useRef, useState } from 'react';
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
  ChartLine,
  GitBranch,
  GitCompare,
  MessageSquarePlus,
  X,
} from 'lucide-react';
import type { AutonomyClient } from '../../autonomy/client';
import {
  collapseSubNodesForGraph,
  compactRunLabel,
  compactVersion,
  humanizeRunSummary,
  nodesForGoal,
  computeFeedbackImpact,
  formatUnixTime,
  NODE_STATUS_CN,
  TASK_STATE_META,
} from '../../autonomy/lineage';
import type {
  AutonomyCommand,
  AutonomyNode,
  AutonomyNodeStatus,
  FeedbackBody,
  JournalEvent,
  MissionSnapshot,
} from '../../autonomy/types';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { StatusPill } from '../ui/primitives';
import type { ProbeSelection } from '../../autonomy/probe';
import { MarkdownView } from './MarkdownView';
import { CompareIdeas, EvidenceReview } from './EvidenceReview';
import { ArtifactViewer } from './ArtifactViewer';

interface CausalTreeViewProps {
  ideas:boolean;
  showIdeas:(value:boolean)=>void;
  nodes: AutonomyNode[];
  imported: boolean;
  onResearch?: (id:string, page:'charts'|'overview')=>void;
  snapshot: MissionSnapshot | null;
  client: AutonomyClient | null;
  isDemo: boolean;
  lastVisitedSec: number;
  selectedNodeId: string | null;
  onSelectNode: (id: string) => void;
  onTask: (task: string) => void;
  onRun?: (id: string) => void;
  onReference?: (ids: string[], prompt: string) => void;
  onDraw?: () => void;
  onQuote?: (id:string) => void;
  onExplore:(scope:{nodes:string[]; ideas:string[]})=>void;
  highlightedFeedbackId: string | null;
  onHighlightFeedback: (id: string | null) => void;
  onJumpToCompare: (leftId: string, rightId: string, blind?: boolean) => void;
  onExecuteAction: (cmd: AutonomyCommand,key?:string) => Promise<{ id: string }>;
}

interface TreeNodeData extends Record<string, unknown> {
  summary: Iteration;
  onRun?: (id: string) => void;
  collapsedCount?: number;
  selected: boolean;
  dimmed: boolean;
  causalHighlighted: boolean;
  shiftComparePicked: boolean;
}

function MetricRow({metric, detail=false}: {metric:NonNullable<Iteration['metric']>; detail?:boolean}) {
  return (
    <div className="flex min-w-0 items-baseline gap-2 text-[13px] tabular-nums" title={metric.key + ' · ' + metric.source}>
      <span className="mr-auto truncate text-ink-2">{metric.label}</span>
      {detail && metric.parent && <span className="text-ink-3">{metric.parent} →</span>}
      <strong className="font-mono font-medium text-ink">{metric.value}</strong>
      {metric.delta && <span title={'相对父版本 ' + metric.parent} className={cn('font-mono font-medium',
        metric.improved == null ? 'text-ink-3' : metric.improved ? 'text-green' : 'text-red')}>
        {metric.delta}
      </span>}
    </div>
  );
}

const CARD_WIDTH = 264;

function CausalNodeCard({ data }: NodeProps<Node<TreeNodeData>>) {
  const { summary, selected, dimmed, causalHighlighted, shiftComparePicked } = data;
  const { node, metric, status, runningCount, ideas, notes } = summary;
  const activeRun = summary.tasks.find(t => t.kind === 'run' && (t.state === 'starting' || t.state === 'running'));
  const change = node.bet || node.verdict;
  const contributions = Object.keys(node.contributions ?? {}).filter(id=>id!==node.parent && id!==node.id).length;
  const rebuttals = notes.filter(n=>n.rebuttal).length;
  const cap = compactVersion(node.title, node.id);

  return (
    <div style={{width:CARD_WIDTH}} className={cn(
      'cursor-pointer rounded-lg border bg-surface px-3.5 py-3 text-left transition-[border-color,opacity]',
      selected ? 'border-ink shadow-btn' : 'border-line hover:border-ink-3',
      causalHighlighted && 'border-accent ring-2 ring-accent/20',
      shiftComparePicked && 'border-green ring-2 ring-green/20',
      dimmed && 'opacity-30',
    )}>
      <Handle type="target" position={Position.Top} className="!size-2 !border-line-strong !bg-surface" />
      <Handle type="source" position={Position.Bottom} className="!size-2 !border-line-strong !bg-surface" />
      <div className="flex items-center justify-between gap-2">
        <span title={node.id} className="truncate rounded bg-inset px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink-2">{node.id}</span>
        <StatusPill className="shrink-0 text-xs" tone={status.tone}>{status.label}</StatusPill>
      </div>
      <div title={node.title} className="mt-2 truncate text-sm font-semibold leading-5 text-ink">{cap.name}</div>
      {change && <p title={change} className="mt-1 truncate text-[13px] leading-5 text-ink-2">{change}</p>}
      <div className="mt-2 border-t border-line-soft pt-2">
        {metric ? <MetricRow metric={metric}/> :
          <span className="text-xs text-ink-3">{summary.queuedCount ? summary.queuedCount+' 排队中'
            : node.metrics_source ? '实验曲线' : '暂无评分'}</span>}
      </div>
      <div className="mt-2 flex flex-wrap gap-1 text-[11px] leading-5 text-ink-2 empty:hidden [&>span]:rounded [&>span]:px-1.5">
        {activeRun && data.onRun ? <button type="button" title={taskInstruction(activeRun)}
          className="nodrag max-w-full truncate rounded bg-green-tint px-1.5 text-green hover:underline"
          onClick={event => { event.stopPropagation(); data.onRun?.(activeRun.id); }}>
          运行中 · {taskInstruction(activeRun) || activeRun.id}
        </button> : runningCount > 0 && <span className="bg-green-tint text-green">{runningCount} 运行中</span>}
        {contributions > 0 && <span className="bg-accent-tint text-accent-ink">+{contributions} 融合</span>}
        {(data.collapsedCount ?? 0) > 0 && <span className="bg-inset text-ink-2">含 {data.collapsedCount} 子分支</span>}
        {ideas.size > 0 && <span className="bg-hover">{ideas.size} 想法</span>}
        {rebuttals > 0 && <span className="bg-hover">{rebuttals} 反驳</span>}
      </div>
    </div>
  );
}

const NODE_TYPES = { causalNode: CausalNodeCard };

function layoutGraph(
  nodes: AutonomyNode[],
  summaries: Map<string, Iteration>,
  opts: {
    selectedNodeId: string | null;
    sinceLens: boolean;
    causalNodes: Set<string> | null;
    comparePick: string | null;
    onRun?: (id: string) => void;
    collapsedCountByNode?: Map<string, number>;
    resolveVisible?: (id: string | null | undefined) => string | null;
  },
): { rfNodes: Node<TreeNodeData>[]; rfEdges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'TB', ranksep: 48, nodesep: 36 });

  const idSet = new Set(nodes.map((n) => n.id));
  const resolve = (id: string | null | undefined) => {
    if (!id) return null;
    if (idSet.has(id)) return id;
    return opts.resolveVisible ? opts.resolveVisible(id) : null;
  };
  for (const n of nodes) {
    g.setNode(n.id, { width: CARD_WIDTH, height: 184 });
  }

  const rfEdges: Edge[] = [];
  const seenEdges = new Set<string>();
  for (const n of nodes) {
    const parentTarget = resolve(n.parent);
    if (parentTarget && parentTarget !== n.id && !seenEdges.has(`${parentTarget}->${n.id}`)) {
      seenEdges.add(`${parentTarget}->${n.id}`);
      g.setEdge(parentTarget, n.id);
      const isCausal = opts.causalNodes ? opts.causalNodes.has(parentTarget) && opts.causalNodes.has(n.id) : false;
      rfEdges.push({
        id: `p-${parentTarget}-${n.id}`,
        source: parentTarget,
        target: n.id,
        type: 'smoothstep',
        markerEnd: { type: MarkerType.ArrowClosed, width: 12, height: 12, color: isCausal ? 'var(--accent)' : 'var(--ink-3)' },
        style: {
          stroke: isCausal ? 'var(--accent)' : 'var(--ink-3)',
          strokeWidth: isCausal ? 2 : 1.4,
          opacity: opts.causalNodes && !isCausal ? 0.22 : 1,
        },
      });
    }
    for (const [srcId] of Object.entries(n.contributions || {})) {
      const resolvedSrc = resolve(srcId);
      if (!resolvedSrc || resolvedSrc === parentTarget || resolvedSrc === n.id || seenEdges.has(`${resolvedSrc}->${n.id}`)) continue;
      seenEdges.add(`${resolvedSrc}->${n.id}`);
      g.setEdge(resolvedSrc, n.id);
      const isCausal = opts.causalNodes ? opts.causalNodes.has(resolvedSrc) && opts.causalNodes.has(n.id) : false;
      rfEdges.push({
        id: `c-${resolvedSrc}-${n.id}`,
        source: resolvedSrc,
        target: n.id,
        type: 'smoothstep',
        markerEnd: { type: MarkerType.ArrowClosed, width: 12, height: 12, color: 'var(--accent)' },
        label: opts.selectedNodeId === n.id || opts.selectedNodeId === resolvedSrc ? '融合' : undefined,
        labelStyle: { fill:'var(--accent-ink)', fontSize:11, fontWeight:500 },
        labelBgStyle: { fill:'var(--surface)', stroke:'var(--line)' },
        labelBgPadding: [7,4],
        labelBgBorderRadius: 10,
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
        onRun: opts.onRun,
        collapsedCount: opts.collapsedCountByNode?.get(n.id),
        selected: opts.selectedNodeId === n.id,
        dimmed,
        causalHighlighted: isCausal,
        shiftComparePicked: opts.comparePick === n.id,
      },
    };
  });

  return { rfNodes, rfEdges };
}

function FitOnResize({ count }: { count: number }) {
  const width=useViewportStore(state=>state.width);
  const {fitView}=useReactFlow();
  useEffect(()=>{
    if(!width)return;
    const frame=requestAnimationFrame(()=>void fitView({padding:0.12,maxZoom:1}));
    return ()=>cancelAnimationFrame(frame);
  },[width,count,fitView]);
  return null;
}

export function CausalTreeView({
  nodes, imported, ideas, showIdeas, onResearch,
  snapshot,
  client,
  isDemo,
  lastVisitedSec,
  selectedNodeId: requestedNode,
  onSelectNode, onExplore, onReference, onTask, onRun, onDraw, onQuote,
  highlightedFeedbackId,
  onHighlightFeedback,
  onJumpToCompare,
  onExecuteAction,
}: CausalTreeViewProps) {
  const scopedNodes = useMemo(()=>nodesForGoal(nodes,snapshot),[nodes,snapshot]);
  const outside = !!requestedNode && nodes.some(n=>n.id===requestedNode) && !scopedNodes.some(n=>n.id===requestedNode);
  const [missionOnly,setMissionOnly] = useState(!imported && !outside);
  useEffect(()=>{if (outside) setMissionOnly(false)},[outside]);
  const [showShards, setShowShards] = useState(false);
  const [sinceLens, setSinceLens] = useState(false);
  const [view, setView] = useState<'process' | 'graph' | 'list'>();
  const hasRuns = !!snapshot?.tasks.some(t => t.kind==='run' && t.node);
  const display = highlightedFeedbackId ? 'graph' : view ?? (window.innerWidth < 768 ? 'list' : 'graph');
  const process = display === 'process' && hasRuns;
  const rightTab=ideas?'ideas':'inspector';
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null);
  const [comparePick, setComparePick] = useState<string | null>(null);

  const [actionErr, setActionErr] = useState<string | null>(null);

  const [verdictStatus, setVerdictStatus] = useState<AutonomyNodeStatus>('kept');
  const [verdictReason, setVerdictReason] = useState('');
  const [verdictBusy, setVerdictBusy] = useState(false);

  const [probe, proposeProbe] = useState<ProbeSelection>();
  const summaries = useMemo(
    () => buildIterations(nodes, snapshot, lastVisitedSec),
    [nodes, snapshot, lastVisitedSec],
  );
  const baseNodes = missionOnly ? scopedNodes : nodes;
  const keepIds = useMemo(() => {
    const keep = new Set<string>();
    if (requestedNode) keep.add(requestedNode);
    for (const n of baseNodes) {
      const s = summaries.get(n.id);
      if (s && (s.runningCount > 0 || s.scores.length > 0 || s.metric)) keep.add(n.id);
    }
    return keep;
  }, [baseNodes, summaries, requestedNode]);
  const collapsed = useMemo(
    () => collapseSubNodesForGraph(baseNodes, keepIds),
    [baseNodes, keepIds],
  );
  const hiddenShardCount = collapsed.hiddenCount;
  const visibleNodes = showShards || hiddenShardCount < 2 ? baseNodes : collapsed.visibleNodes;
  const selectedNodeId = visibleNodes.find(n=>n.id===requestedNode)?.id ?? visibleNodes.at(-1)?.id ?? scopedNodes[0]?.id ?? null;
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
        selectedNodeId,
        sinceLens,
        causalNodes: activeImpact ? activeImpact.affectedNodeIds : null,
        comparePick,
        onRun,
        collapsedCountByNode: showShards || hiddenShardCount < 2 ? undefined : collapsed.collapsedCountByNode,
        resolveVisible: showShards || hiddenShardCount < 2 ? undefined : collapsed.resolveVisible,
      }),
    [visibleNodes, summaries, selectedNodeId, sinceLens, activeImpact, comparePick, onRun, showShards, hiddenShardCount, collapsed],
  );

  const selectedSummary = selectedNodeId ? summaries.get(selectedNodeId) ?? null : null;
  const inspector = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if (rightTab === 'inspector' && inspector.current) inspector.current.scrollTop = 0;
  },[rightTab,selectedNodeId]);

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

  const writable = !client?.preview && !!snapshot && !['draft','discussion'].includes(snapshot.mission.state);
  const canCollect=!!snapshot&&!client?.preview&&snapshot.mission.state!=='draft';
  const totalIdeas = snapshot?.ideas.length || 0;
  if (!visibleNodes.length && !canCollect && !canSwitchScope) return (
    <div className="flex h-full flex-col items-center justify-center gap-4">
      <h1 className="text-heading-16">还没有方案版本</h1>
      {snapshot ? <p className="text-ink-2">Agent 创建的版本会显示在这里。</p> :
        <Button onClick={()=>onExplore({nodes:[],ideas:[]})}>新建目标</Button>}
    </div>
  );

  return (
    <div className="@container/tree flex h-full min-h-0 flex-col bg-surface">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-page px-4 py-2.5 text-[13px] sm:px-6">
        <h1 className="mr-auto text-sm font-medium">
          {process
            ? '运行过程'
            : !showShards && hiddenShardCount >= 2
              ? `${visibleNodes.length} 个主版本（已收起 ${hiddenShardCount} 子分支）`
              : `${visibleNodes.length} 个方案版本`}
        </h1>
        {!process && hiddenShardCount >= 2 && (
          <button
            type="button"
            onClick={() => setShowShards(v => !v)}
            className={cn(
              'h-8 shrink-0 rounded-md border px-2.5 text-xs font-medium cursor-pointer transition-colors',
              showShards
                ? 'border-ink bg-ink text-surface'
                : 'border-line bg-surface text-ink-2 hover:bg-hover hover:text-ink',
            )}
          >
            {showShards ? '仅看大版本' : `展开全部 ${baseNodes.length} 节点`}
          </button>
        )}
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
          {([['process','运行过程'],['graph','演化树'],['list','列表']] as const).map(([key,label]) => (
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
        <div className={cn('relative min-h-[174px] min-w-0 shrink-0 bg-page @[640px]/tree:h-full @[640px]/tree:flex-1', process ? '@max-[640px]/tree:h-[56dvh]' : display==='list' ? '@max-[640px]/tree:max-h-[50dvh]' : '@max-[640px]/tree:h-[56dvh]')}>
          {visibleNodes.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-[13px] text-ink-2">
              <p>{snapshot?.mission.spec.ideas_only?'当前目标仅收集想法。':'这个目标还没有方案版本。'}</p>
            </div>
          ) : process && snapshot ? (
            <RunTimeline snapshot={snapshot} summaries={summaries} selectedId={selectedNodeId} select={handleNodeClick} onTask={onTask}/>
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
              key={`${missionOnly?'mission':'project'}-${showShards?'all':'major'}`}
              nodes={rfNodes}
              edges={rfEdges}
              nodeTypes={NODE_TYPES}
              fitView
              fitViewOptions={{ padding: 0.12, maxZoom: 1 }}
              minZoom={0.35}
              maxZoom={1.6}
              onNodeClick={(evt, node) => handleNodeClick(node.id, evt.shiftKey)}
            >

              <FitOnResize count={rfNodes.length}/>
              <Controls position="top-left" showInteractive={false} />
            </ReactFlow>
          )}
          {display === 'graph' && rfEdges.length > 0 && (
            <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-1.5 rounded-full border border-line bg-surface/95 px-3 py-1.5 text-xs text-ink-2">
              <span className="w-4 border-t-[1.5px] border-ink-3" />实线 继承
              <span className="text-ink-3">·</span>
              <span className="w-4 border-t-[1.5px] border-dashed border-accent" />虚线 融合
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

          <div ref={inspector} className="min-w-0 flex-1 px-4 py-4 text-sm @[640px]/tree:overflow-y-auto">
            {actionErr && (
              <div className="mb-3 rounded-[5px] border border-red/30 bg-red-tint px-2.5 py-1.5 text-red">
                {actionErr}
              </div>
            )}

            {!canCollect || rightTab === 'inspector' ? <>
              {!selectedSummary ? (
                <div className="py-12 text-center text-ink-3">选择一个版本查看详情</div>
              ) : (
                <div key={selectedSummary.node.id} className="flex flex-col divide-y divide-line">
                  <div className="flex flex-col gap-3 pb-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <code className="inline-block rounded bg-inset px-1.5 py-0.5 text-xs text-ink-2">{selectedSummary.node.id}</code>
                        <h3 className="mt-1.5 break-words text-heading-14 text-ink" title={selectedSummary.node.title}>
                          {compactVersion(selectedSummary.node.title, selectedSummary.node.id).name}
                        </h3>
                      </div>
                      <StatusPill className="shrink-0" tone={selectedSummary.status.tone}>{selectedSummary.status.label}</StatusPill>
                    </div>
                    <div className="flex flex-wrap gap-2 empty:hidden">
                      {onRun && selectedSummary.tasks.some(t => t.kind === 'run') && (
                        <Button size="sm" onClick={() => {
                          const latestRun = [...selectedSummary.tasks].reverse().find(t => t.kind === 'run');
                          if (latestRun) onRun(latestRun.id);
                        }}>
                          看产物与进度
                        </Button>
                      )}
                      {onResearch && <Button variant="outline" size="sm" onClick={()=>onResearch(selectedSummary.node.id,'charts')}>
                        <ChartLine size={14}/>看曲线
                      </Button>}
                      {onReference && <Button variant="outline" size="sm" onClick={() =>
                        onReference([selectedSummary.node.id], '关于版本 ' + selectedSummary.node.id + '，')}>
                        <MessageSquarePlus size={14}/>带入对话
                      </Button>}
                    </div>
                    {selectedSummary.node.bet && (
                      selectedSummary.node.bet.length > 90 ? (
                        <details className="rounded-md bg-inset p-2.5 text-copy-13">
                          <summary className="cursor-pointer font-medium text-ink">
                            实验假设 · <span className="font-normal text-ink-2">{compactRunLabel(selectedSummary.node.bet, 28)}</span>
                          </summary>
                          <div className="mt-2"><MarkdownView text={selectedSummary.node.bet}/></div>
                        </details>
                      ) : <div>
                        <h4 className="mb-1 text-xs font-medium text-ink-3">实验假设</h4>
                        <MarkdownView text={selectedSummary.node.bet}/>
                      </div>
                    )}
                    {(selectedParent || selectedSummary.metric) && <div className="space-y-2 rounded-md border border-line bg-page p-3">
                      {selectedParent && <button title={selectedParent.title} className="block max-w-full truncate text-[13px] text-ink-2 hover:underline" onClick={() => {
                        if(!scopedNodes.includes(selectedParent))setMissionOnly(false);
                        handleNodeClick(selectedParent.id,false);
                      }}>
                        继承自 <code>{selectedParent.id}</code> · {selectedParent.title}
                      </button>}
                      {selectedSummary.metric && <>
                        <MetricRow metric={selectedSummary.metric} detail/>
                        <div className="truncate text-xs text-ink-3" title={selectedSummary.metric.source}>
                          {selectedSummary.metric.source}
                        </div>
                      </>}
                      {selectedParent && !selectedSummary.metric?.parent && <p className="text-xs text-ink-3">暂无可比的父版本指标</p>}
                      {selectedSummary.scores.length > 0 && <details className="text-xs text-ink-2">
                        <summary className="cursor-pointer">{selectedSummary.scores.length === 1 ? '评分明细' : scoreCoverage(selectedSummary.scores)}</summary>
                        {selectedSummary.scores.map(({id,body})=><div key={id} className="mt-2 break-words">
                          <code>{body.run}</code> · {body.protocol}
                          <p>{Object.entries(body.values).map(([key,value])=>metricName(key)+' '+metricValue(key,value)).join(' · ')}</p>
                          {body.text}
                        </div>)}
                      </details>}
                    </div>}
                    {selectedSummary.node.verdict && (
                      selectedSummary.node.verdict.length > 90 ? (
                        <details className="rounded-md bg-inset p-2.5 text-copy-13">
                          <summary className="cursor-pointer font-medium text-ink">
                            实验结论 · <span className="font-normal text-ink-2">{compactRunLabel(selectedSummary.node.verdict, 28)}</span>
                          </summary>
                          <div className="mt-2"><MarkdownView text={selectedSummary.node.verdict}/></div>
                        </details>
                      ) : <div>
                        <h4 className="mb-1 text-xs font-medium text-ink-3">实验结论</h4>
                        <MarkdownView text={selectedSummary.node.verdict}/>
                      </div>
                    )}
                    {Object.keys(selectedSummary.node.contributions || {}).length > 0 && (
                      <details className="rounded-md bg-inset p-2.5 text-xs text-ink-2">
                        <summary className="cursor-pointer font-medium text-accent-ink">
                          融合 {Object.keys(selectedSummary.node.contributions || {}).length} 个上游版本
                        </summary>
                        <div className="mt-2 flex flex-col gap-1.5">
                          {Object.entries(selectedSummary.node.contributions || {}).map(([src, desc]) => (
                            <div key={src} className="flex items-start gap-1.5">
                              <code className="shrink-0 rounded bg-surface px-1 py-0.5 font-mono text-[11px] text-ink">{src}</code>
                              <span className="min-w-0 flex-1">{compactRunLabel(desc, 36)}</span>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {onResearch && imported && <Button variant="outline" size="sm" onClick={()=>onResearch(selectedSummary.node.id,'overview')}>实验记录</Button>}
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

                  {selectedSummary.notes.length > 0 && <section className="space-y-3 py-4">
                    <h4 className="font-medium">观点与反驳 · {selectedSummary.notes.length}</h4>
                    {selectedSummary.notes.map(note=><p key={note.id} className="whitespace-pre-wrap break-words text-[13px] text-ink-2">
                      <span className={cn('mr-2 font-medium',note.rebuttal ? 'text-orange' : 'text-ink')}>{note.label}</span>
                      {note.text}
                    </p>)}
                  </section>}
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
                        {[...selectedSummary.tasks].reverse().map((t, idx) => (
                          <button key={t.id} type="button"
                            className="flex w-full flex-col gap-1 py-2 text-left text-xs hover:bg-inset"
                            onClick={() => t.kind === 'run' && onRun ? onRun(t.id) : onTask(t.id)}>
                            <span className="flex items-center gap-2">
                              <span className="rounded bg-inset px-1.5 py-0.5 font-mono text-[11px] font-semibold text-ink-2">
                                #{selectedSummary.tasks.length - idx}
                              </span>
                              <span className="min-w-0 flex-1 truncate font-medium text-ink">
                                {compactRunLabel(taskInstruction(t) || t.id, 20)}
                              </span>
                              <StatusPill tone={TASK_STATE_META[t.state].tone}>
                                {TASK_STATE_META[t.state].label}
                              </StatusPill>
                            </span>
                            <span className="flex items-center justify-between gap-2 text-ink-3">
                              <span className="truncate">{t.kind === 'run' ? humanizeRunSummary(t.summary, t.state) : compactRunLabel(taskResult(t) || '—', 24)}</span>
                              <span className="shrink-0 font-mono tabular-nums">{formatUnixTime(t.ended || t.started || t.created)}</span>
                            </span>
                          </button>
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
              )}
              {canCollect && snapshot.exploration && <div className="divide-y divide-line border-t border-line">
                <EvidenceReview snapshot={snapshot} save={onExecuteAction} onProbe={proposeProbe}/>
                <CompareIdeas snapshot={snapshot} save={onExecuteAction} request={probe} onReference={onReference}/>
              </div>}
            </> : (
              <DrawHistory key={snapshot.mission.id} snapshot={snapshot} client={isDemo ? null : client}
                onQuote={onQuote} onDraw={onDraw}/>
            )}
          </div>
        </aside>
      </div>

    </div>
  );
}
