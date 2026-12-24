import { metricName, metricValue, firstMetric } from '../../autonomy/activity';
import { RunTimeline } from './RunTimeline';
import { useEffect, useMemo, useState } from 'react';
import {
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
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
  buildNodeSummaries,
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
import { MarkdownView } from './MarkdownView';
import { ArtifactViewer } from './ArtifactViewer';

interface CausalTreeViewProps {
  nodes: AutonomyNode[];
  snapshot: MissionSnapshot | null;
  client: AutonomyClient | null;
  isDemo: boolean;
  lastVisitedSec: number;
  selectedNodeId: string | null;
  onSelectNode: (id: string) => void;
  onConversation: (task?: string) => void;
  onExplore:(scope:{nodes:string[]; ideas:string[]})=>void;
  onOrchestrate:(preset:OrchestratePreset)=>void;
  highlightedFeedbackId: string | null;
  onHighlightFeedback: (id: string | null) => void;
  onJumpToCompare: (leftId: string, rightId: string, blind?: boolean) => void;
  onExecuteAction: (cmd: AutonomyCommand) => Promise<{ id: string }>;
}

interface TreeNodeData extends Record<string, unknown> {
  summary: NodeSummary;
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
        'w-[236px] rounded-md border bg-surface px-3 py-2.5 text-left transition-[border-color,opacity] duration-150',
        selected ? 'border-ink shadow-btn' : 'border-line',
        causalHighlighted && 'border-accent ring-2 ring-accent/20',
        shiftComparePicked && 'border-green ring-2 ring-green/20',
        dimmed && 'opacity-30',
      )}
    >
      <Handle type="target" position={Position.Top} className="!size-2 !border-line-strong !bg-surface" />
      <Handle type="source" position={Position.Bottom} className="!size-2 !border-line-strong !bg-surface" />

      <div className="flex items-center justify-between gap-2 text-[13px]">
        <span className="min-w-0 truncate font-mono text-ink-3">{node.id}</span>
        <StatusPill tone={statusMeta.tone}>{statusMeta.label}</StatusPill>
      </div>

      <div className="mt-1 line-clamp-2 text-sm font-medium leading-snug text-ink">{node.title}</div>

      <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-line-soft pt-1.5 text-[13px] tabular-nums">
        {metricPairs.length > 0 ? (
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
          <span className="text-ink-3">待评测</span>
        )}
        {contribCount > 0 && <span className="shrink-0 font-medium text-accent-ink">+{contribCount} 融合</span>}
      </div>
    </div>
  );
}

const NODE_TYPES = { causalNode: CausalNodeCard };

function layoutGraph(
  nodes: AutonomyNode[],
  summaries: Map<string, NodeSummary>,
  opts: {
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
  for (const n of nodes) {
    g.setNode(n.id, { width: 236, height: 104 });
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
    const pos = g.node(n.id) || { x: 0, y: 0 };
    const summary = summaries.get(n.id)!;
    const isCausal = opts.causalNodes ? opts.causalNodes.has(n.id) : false;
    const dimmed =
      (opts.causalNodes != null && !isCausal) ||
      (opts.sinceLens && !summary.hasChangesSince && summary.runningCount === 0);
    return {
      id: n.id,
      type: 'causalNode',
      position: { x: pos.x - 118, y: pos.y - 52 },
      data: {
        summary,
        selected: opts.selectedNodeId === n.id,
        dimmed,
        causalHighlighted: isCausal,
        shiftComparePicked: opts.comparePick === n.id,
      },
    };
  });

  return { rfNodes, rfEdges };
}

export function CausalTreeView({
  nodes,
  snapshot,
  client,
  isDemo,
  lastVisitedSec,
  selectedNodeId,
  onSelectNode, onExplore, onOrchestrate, onConversation,
  highlightedFeedbackId,
  onHighlightFeedback,
  onJumpToCompare,
  onExecuteAction,
}: CausalTreeViewProps) {
  const [missionOnly,setMissionOnly] = useState(false);
  const [sinceLens, setSinceLens] = useState(false);
  const [view, setView] = useState<'process' | 'graph' | 'list'>();
  const hasRuns = !!snapshot?.tasks.some(t => t.kind==='run' && t.node);
  const display = highlightedFeedbackId ? 'graph' : view ?? (hasRuns ? 'process' : window.innerWidth < 768 ? 'list' : 'graph');
  const process = display === 'process' && hasRuns;
  const [rightTab, setRightTab] = useState<'inspector' | 'ideas'>('inspector');
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null);
  const [comparePick, setComparePick] = useState<string | null>(null);

  const [forkOpen, setForkOpen] = useState(false);
  const [forkId, setForkId] = useState('');
  const [forkTitle, setForkTitle] = useState('');
  const [forkParent, setForkParent] = useState<string>('');
  const [forkContribNode, setForkContribNode] = useState<string>('');
  const [forkContribText, setForkContribText] = useState('');
  const [forkBet, setForkBet] = useState('');
  const [forkIdeaId, setForkIdeaId] = useState<string | null>(null);
  const [forkBusy, setForkBusy] = useState(false);
  const [actionErr, setActionErr] = useState<string | null>(null);

  const [verdictStatus, setVerdictStatus] = useState<AutonomyNodeStatus>('kept');
  const [verdictReason, setVerdictReason] = useState('');
  const [verdictBusy, setVerdictBusy] = useState(false);

  const [mechFilter, setMechFilter] = useState<string>('全部');
  const [newIdeaText, setNewIdeaText] = useState('');
  const [newIdeaMech, setNewIdeaMech] = useState('');
  const [newIdeaProbe, setNewIdeaProbe] = useState('');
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
  // Keep canvas focused on nodes participating in the active mission when applicable
  const visibleNodes = useMemo(() => {
    if (!snapshot || !missionOnly) return nodes;
    const activeIds = new Set<string>(snapshot.mission.spec.scope?.nodes || []);
    for (const t of snapshot.tasks) {
      if (t.node) activeIds.add(t.node);
    }
    for (const ev of snapshot.events) {
      const b = ev.body as Record<string, unknown>;
      if (typeof b.node === 'string' && b.node) activeIds.add(b.node);
      if (typeof b.parent === 'string' && b.parent) activeIds.add(b.parent);
      if (b.contributions && typeof b.contributions === 'object') {
        for (const k of Object.keys(b.contributions as Record<string, unknown>)) activeIds.add(k);
      }
    }
    if (activeIds.size === 0) return nodes;
    const filtered = nodes.filter((n) => activeIds.has(n.id));
    return filtered.length > 0 ? filtered : nodes;
  }, [nodes, snapshot, missionOnly]);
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
      }),
    [visibleNodes, summaries, selectedNodeId, sinceLens, activeImpact, comparePick],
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
    setRightTab('inspector');
  };

  const openForkModal = (opts?: { parent?: string; idea?: JournalEvent<IdeaBody> }) => {
    setForkParent(opts?.parent ?? selectedNodeId ?? '');
    setForkIdeaId(opts?.idea?.id ?? null);
    setForkTitle(opts?.idea ? opts.idea.body.text.slice(0, 28) : '');
    setForkBet(opts?.idea?.body.prediction || '');
    setForkId(`node-${Date.now().toString(36).slice(-4)}`);
    setForkContribNode('');
    setForkContribText('');
    setActionErr(null);
    setForkOpen(true);
  };

  const handleCreateFork = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forkId.trim() || !forkTitle.trim()) return;
    setForkBusy(true);
    setActionErr(null);
    try {
      const contributions: Record<string, string> = {};
      if (forkContribNode && forkContribText.trim()) {
        contributions[forkContribNode] = forkContribText.trim();
      }
      await onExecuteAction({
        op: 'fork',
        node: forkId.trim(),
        title: forkTitle.trim(),
        parent: forkParent || null,
        contributions,
        idea: forkIdeaId,
        bet: forkBet.trim(),
      });
      setForkOpen(false);
      onSelectNode(forkId.trim());
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : '创建分叉失败');
    } finally {
      setForkBusy(false);
    }
  };

  const handleAddIdea = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newIdeaText.trim()) return;
    setActionErr(null);
    try {
      await onExecuteAction({
        op: 'idea',
        text: newIdeaText.trim(),
        mechanism: newIdeaMech.trim() || '未分类',
        probe: newIdeaProbe.trim(),
      });
      setNewIdeaText('');
      setNewIdeaProbe('');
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
      setActionErr('提交节点判词必须引用至少一条评分或产物证据');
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

  const writable = !!snapshot && !['draft','discussion'].includes(snapshot.mission.state);
  const mechanisms = snapshot?.mechanisms || {};
  const totalIdeas = snapshot?.ideas.length || 0;
  const mechCount = Object.keys(mechanisms).length;
  const filteredIdeas = (snapshot?.ideas || []).filter(
    (i) => mechFilter === '全部' || (i.body.mechanism || '未分类') === mechFilter,
  );

  if (!nodes.length && !writable) return (
    <div className="flex h-full flex-col items-center justify-center gap-4">
      <h1 className="text-heading-16">还没有实验节点</h1>
      {snapshot ? <p className="text-ink-2">在简报中启动探索后，可以从这里分叉。</p> :
        <Button onClick={()=>onExplore({nodes:[],ideas:[]})}>新建目标</Button>}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-page px-4 py-2.5 text-[13px] sm:px-6">
        <h1 className="mr-auto text-sm font-medium">{process ? '本次探索' : visibleNodes.length + ' 个节点'}</h1>
        {!process && writable && nodes.length>0 && <div className="flex items-center gap-2 max-lg:order-last max-lg:w-full">
          {!isDemo&&<select className="h-8 min-w-0 rounded-md border border-line px-2" aria-label="范围" value={missionOnly?'mission':'project'} onChange={(e)=>setMissionOnly(e.target.value==='mission')}>
            <option value="project">整个项目</option><option value="mission">本次探索</option>
          </select>}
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
            <select
              aria-label="选择反馈指令以高亮下游影响链"
              value={highlightedFeedbackId || ''}
              onChange={(e) => onHighlightFeedback(e.target.value || null)}
              className="h-8 min-w-0 max-w-[156px] rounded-md border border-line bg-surface px-2 text-[13px] text-ink cursor-pointer"
            >
              <option value="">按反馈筛选</option>
              {feedbackEvents.map((fb) => (
                <option key={fb.id} value={fb.id}>
                  {fb.id} · {(fb.body.text || fb.body.winner || fb.body.kind).slice(0, 22)}
                </option>
              ))}
            </select>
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
              已选 {comparePick} · 按住 Shift 再点另一节点进入对比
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
            <strong className="font-mono">{activeImpact.affectedNodeIds.size}</strong> 个节点、
            <strong className="font-mono">{activeImpact.affectedTaskIds.size}</strong> 项任务（状态：{activeImpact.latestState}）
          </span>
          <button type="button" onClick={() => onHighlightFeedback(null)} className="font-medium underline cursor-pointer">
            退出高亮
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-auto lg:flex-row lg:overflow-hidden">
        <div className={cn('relative min-h-[174px] min-w-0 shrink-0 bg-page lg:h-full lg:flex-1', process ? 'max-lg:h-[56dvh]' : 'max-lg:h-[34dvh]')}>
          {nodes.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-[13px] text-ink-2">
              <p>还没有实验节点</p>
              <Button size="sm" onClick={() => openForkModal()}>
                <Plus className="size-3.5" />
                创建首个节点
              </Button>
            </div>
          ) : process && snapshot ? (
            <RunTimeline snapshot={snapshot} summaries={summaries} selectedId={selectedNodeId} select={handleNodeClick} conversation={onConversation}/>
          ) : display === 'list' ? (
            <div className="h-full divide-y divide-line overflow-y-auto px-4">
              {visibleNodes.map((n) => {
                const isCausal = activeImpact ? activeImpact.affectedNodeIds.has(n.id) : false;
                return (
                  <button
                    key={n.id}
                    type="button"
                    onClick={(e) => handleNodeClick(n.id, e.shiftKey)}
                    className={cn(
                      'flex w-full flex-col gap-1 py-3 text-left cursor-pointer hover:bg-inset px-2',
                      selectedNodeId === n.id && 'bg-inset',
                      isCausal && 'text-accent-ink',
                    )}
                  >
                    <div className="flex items-center justify-between text-[13px]">
                      <span className="font-mono text-ink-3">{n.id}</span>
                      <StatusPill tone={summaries.get(n.id)?.status.tone || 'neutral'}>
                        {summaries.get(n.id)?.status.label || n.status}
                      </StatusPill>
                    </div>
                    <div className="text-[13px] font-medium text-ink">{n.title}</div>
                  </button>
                );
              })}
            </div>
          ) : (
            <ReactFlow
              nodes={rfNodes}
              edges={rfEdges}
              nodeTypes={NODE_TYPES}
              fitView
              fitViewOptions={{ padding: 0.08, maxZoom: 1 }}
              minZoom={0.35}
              maxZoom={1.6}
              onNodeClick={(evt, node) => handleNodeClick(node.id, evt.shiftKey)}
            >

              <Controls showInteractive={false} />
            </ReactFlow>
          )}
          {display === 'graph' && visibleNodes.length > 0 && (
            <div className="pointer-events-none absolute right-5 bottom-4 hidden text-xs text-ink-3 lg:block">
              实线表示继承，虚线表示组合。{hasRuns && '运行顺序见「运行过程」。'}
            </div>
          )}
        </div>

        <aside className="flex w-full shrink-0 flex-col border-t border-line bg-surface lg:w-[334px] xl:w-[378px] lg:border-t-0 lg:border-l">
          <div className="flex border-b border-line px-5 text-[13px]">
            <button
              type="button"
              onClick={() => setRightTab('inspector')}
              className={cn(
                'border-b-2 py-3 mr-6 font-medium cursor-pointer',
                rightTab === 'inspector' ? 'border-[#171717] text-ink' : 'border-transparent text-ink-3 hover:text-ink',
              )}
            >
              节点详情
            </button>
            {writable && <button
              type="button"
              onClick={() => setRightTab('ideas')}
              className={cn(
                'border-b-2 py-3 font-medium cursor-pointer',
                rightTab === 'ideas' ? 'border-[#171717] text-ink' : 'border-transparent text-ink-3 hover:text-ink',
              )}
            >
              想法池 · {totalIdeas}
            </button>}
          </div>

          <div className="flex-1 px-4 py-4 text-sm lg:overflow-y-auto">
            {actionErr && (
              <div className="mb-3 rounded-[5px] border border-red/30 bg-red-tint px-2.5 py-1.5 text-red">
                {actionErr}
              </div>
            )}

            {!writable || rightTab === 'inspector' ? (
              !selectedSummary ? (
                <div className="py-12 text-center text-ink-3">选择一个节点查看详情</div>
              ) : (
                <div className="flex flex-col divide-y divide-line">
                  <div className="flex flex-col gap-2 pb-4">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-ink-3">{selectedSummary.node.id}</span>
                      <StatusPill tone={selectedSummary.status.tone || 'neutral'}>
                        {selectedSummary.status.label || selectedSummary.node.status}
                      </StatusPill>
                    </div>
                    <h3 className="text-heading-14 text-ink">{selectedSummary.node.title}</h3>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-copy-13 text-ink-2">
                      {selectedSummary.node.parent && <button className="hover:underline" onClick={() => handleNodeClick(selectedSummary.node.parent!,false)}>
                        继承自 {selectedSummary.node.parent}
                      </button>}
                      <span className="font-medium tabular-nums">{firstMetric(selectedSummary.scores.at(-1)?.body)}</span>
                    </div>
                    {selectedSummary.node.bet && <details className="text-ink-2"><summary className="text-[13px]">实验假设</summary><MarkdownView text={selectedSummary.node.bet}/></details>}
                    {selectedSummary.node.verdict && <MarkdownView text={selectedSummary.node.verdict}/>}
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
                      <Button size="sm" onClick={()=>onExplore({nodes:[selectedSummary.node.id],ideas:[]})}>从这里探索</Button>
                      {writable && <>
                      <Button size="sm" variant="outline" onClick={()=>onOrchestrate({kind:'run',node:selectedSummary.node.id})}>实验</Button>
                      <Button size="sm" variant="outline" onClick={() => openForkModal({ parent: selectedSummary.node.id })}>
                        <GitBranch className="size-3" />
                        分叉
                      </Button>
                      </>}
                      {nodes.length >= 2 && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            const other = nodes.find((n) => n.id !== selectedSummary.node.id);
                            if (other) onJumpToCompare(selectedSummary.node.id, other.id, false);
                          }}
                        >
                          <GitCompare className="size-3" />
                          对照
                        </Button>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-col gap-3 py-4">
                    {selectedSummary.artifacts.length>0 && <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">产物</span>
                      {selectedSummary.artifacts.length>1&&<select className="h-8 max-w-[75%] truncate rounded-md border border-line px-2 text-[13px]" value={activeInspectorArtifact?.id||''} aria-label="查看产物" onChange={e=>setSelectedArtifactId(e.target.value)}>
                        {selectedSummary.artifacts.map(a=><option key={a.id} value={a.id}>{a.body.label||a.body.name}</option>)}
                      </select>}
                    </div>}
                    {activeInspectorArtifact&&<ArtifactViewer artifact={activeInspectorArtifact} client={client} isDemo={isDemo} frameless/>}
                  </div>
                  {/* Runs */}
                  <div className="flex flex-col gap-2 py-4">
                    <div className="font-medium text-ink">运行记录 ({selectedSummary.tasks.length})</div>
                    {selectedSummary.tasks.length === 0 ? (
                      <span className="text-ink-3">暂无运行</span>
                    ) : (
                      <div className="divide-y divide-line-soft">
                        {selectedSummary.tasks.map((t) => (
                          <div key={t.id} className="flex flex-col gap-0.5 py-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-ink">{t.id}</span>
                              <StatusPill tone={TASK_STATE_META[t.state].tone}>
                                {TASK_STATE_META[t.state].label}
                              </StatusPill>
                            </div>
                            <p className="text-ink-2">{t.summary || '—'}</p>
                            <span className="font-mono text-ink-3">{formatUnixTime(t.ended || t.started || t.created)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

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
                      placeholder="结论与适用边界（自动引用当前节点证据）"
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
                    <Button variant="outline" size="sm" className="ml-4" onClick={()=>onOrchestrate({kind:"sample"})}>批量采样</Button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      onClick={() => setMechFilter('全部')}
                      className={cn(
                        'rounded-[4px] border px-2 py-0.5 cursor-pointer',
                        mechFilter === '全部' ? 'border-[#171717] bg-[#171717] text-white' : 'border-line text-ink-2',
                      )}
                    >
                      全部 ({totalIdeas})
                    </button>
                    {Object.entries(mechanisms).map(([mech, count]) => (
                      <button
                        key={mech}
                        type="button"
                        onClick={() => setMechFilter(mech)}
                        className={cn(
                          'rounded-[4px] border px-2 py-0.5 cursor-pointer',
                          mechFilter === mech ? 'border-[#171717] bg-[#171717] text-white' : 'border-line text-ink-2',
                        )}
                      >
                        {mech} ({count})
                      </button>
                    ))}
                  </div>
                </div>

                {/* Soft sampling controls */}
                <div className="flex flex-col gap-2.5 py-4">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-ink">采样软偏好（传给 Lead）</span>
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

                {/* Add idea */}
                <form onSubmit={handleAddIdea} className="flex flex-col gap-2 py-4">
                  <div className="font-medium text-ink">记录新想法</div>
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
                  <Button size="sm" type="submit" disabled={!newIdeaText.trim()}>
                    <Send className="size-3" />
                    写入想法池
                  </Button>
                </form>

                {/* Flat idea list */}
                <div className="divide-y divide-line-soft pt-2">
                  {filteredIdeas.map((idea) => (
                    <div key={idea.id} className="flex flex-col gap-1 py-2.5">
                      <div className="flex items-center justify-between text-ink-3">
                        <span>{idea.body.mechanism || '未分类'}</span>
                        {!samplingPrefs.hidePriorVerdicts && <span className="font-mono">{idea.body.status}</span>}
                      </div>
                      <p className="text-[13px] font-medium text-ink">{idea.body.text}</p>
                      {idea.body.probe && <p className="text-ink-2">验证：{idea.body.probe}</p>}
                      <div className="flex flex-wrap gap-3 pt-2 text-[13px]">
                        <button type="button" onClick={()=>onExplore({nodes:[],ideas:[idea.id]})}>从想法探索</button>
                        <button type="button" onClick={()=>onOrchestrate({kind:'run',idea:idea.id})}>低成本验证</button>
                        <button
                          type="button"
                          onClick={() => openForkModal({ idea })}
                          className="font-medium text-accent-ink hover:underline cursor-pointer"
                        >
                          分叉
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Fork Modal */}
      {forkOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
          onClick={() => setForkOpen(false)}
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleCreateFork}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-[8px] border border-line bg-surface shadow-overlay"
          >
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <h3 className="text-heading-14 text-ink">分叉或组合方案节点</h3>
              <button type="button" onClick={() => setForkOpen(false)} className="rounded p-1 text-ink-3 hover:bg-hover cursor-pointer" aria-label="关闭">
                <X className="size-4" />
              </button>
            </div>
            <div className="flex flex-col gap-3 px-4 py-4 text-[13px]">
              <div className="grid grid-cols-2 gap-2.5">
                <label className="flex flex-col gap-1 font-medium text-ink">
                  新节点 ID
                  <input
                    type="text"
                    value={forkId}
                    onChange={(e) => setForkId(e.target.value)}
                    className="h-9 rounded-md border border-line px-2 font-mono font-normal"
                  />
                </label>
                <label className="flex flex-col gap-1 font-medium text-ink">
                  主父节点
                  <select
                    value={forkParent}
                    onChange={(e) => setForkParent(e.target.value)}
                    className="h-9 rounded-md border border-line bg-surface px-2 font-normal"
                  >
                    <option value="">无（独立新路线）</option>
                    {nodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.id} · {n.title}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="flex flex-col gap-1 font-medium text-ink">
                方案名称
                <input
                  type="text"
                  value={forkTitle}
                  onChange={(e) => setForkTitle(e.target.value)}
                  className="h-9 rounded-md border border-line px-2 font-normal"
                />
              </label>
              <div className="grid grid-cols-2 gap-2 border-t border-line pt-3">
                <select
                  value={forkContribNode}
                  onChange={(e) => setForkContribNode(e.target.value)}
                  className="h-9 rounded-md border border-line bg-surface px-2"
                >
                  <option value="">次级贡献来源（可选）</option>
                  {nodes
                    .filter((n) => n.id !== forkParent)
                    .map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.id}
                      </option>
                    ))}
                </select>
                <input
                  type="text"
                  value={forkContribText}
                  onChange={(e) => setForkContribText(e.target.value)}
                  placeholder="贡献说明（不自动 Git 合并）"
                  className="h-9 rounded-md border border-line px-2"
                />
              </div>
              <label className="flex flex-col gap-1 font-medium text-ink">
                核心假设
                <input
                  type="text"
                  value={forkBet}
                  onChange={(e) => setForkBet(e.target.value)}
                  className="h-9 rounded-md border border-line px-2 font-normal"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-line px-4 py-2.5">
              <Button type="button" variant="outline" onClick={() => setForkOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={forkBusy || !forkId.trim() || !forkTitle.trim()}>
                创建节点
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
