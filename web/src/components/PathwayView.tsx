import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import dagre from 'dagre';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUpRight,
  BookOpen,
  FileSpreadsheet,
  GitBranch,
  Image as ImageIcon,
  LineChart,
  Plus,
  RotateCcw,
  X,
} from 'lucide-react';
import { armLabel } from '../lib/aliases';
import { NODE_STATUS_META, SIGNAL_META } from '../lib/status';
import { cn } from '../lib/utils';
import type {
  AliasGlossary,
  CurveResponse,
  GpuProbeResponse,
  MetricSpec,
  PaperLink,
  PaperOverviewResponse,
  ResearchNode,
} from '../types';
import { SegmentedControl, StatusPill } from './ui/primitives';

interface PathwayViewProps {
  projectName: string;
  nodes: ResearchNode[];
  activeNodeId: string | null;
  curves: CurveResponse | null;
  gpu: GpuProbeResponse | null;
  paper: PaperOverviewResponse | null;
  aliases?: AliasGlossary;
  oursPatterns?: string[];
  onSelectNode: (id: string) => void;
  onOpenOverview: (id: string) => void;
  onOpenCharts: (id: string) => void;
  onOpenPaper: () => void;
  onNewBranch: (parentId: string | null) => void;
}

type BranchItem = {
  id: string;
  wave?: string;
  arm: string;
  displayArm: string;
  stage: string;
  stageIdx: number;
  goal: string;
  extra: string;
  status: 'running' | 'done' | 'queued';
  progressText?: string;
  eta?: string;
  isOurs: boolean;
  metrics: { label: string; value: string }[];
  diffHparams: [string, string][];
  allHparams: Record<string, string | number | boolean>;
  command: string;
};

type RootAnchorData = {
  kind: 'root';
  node: ResearchNode;
  isSelected: boolean;
  isDimmed: boolean;
};

type BranchCardData = {
  kind: 'branch';
  item: BranchItem;
  isSelected: boolean;
  isDimmed: boolean;
};

type VersionNodeData = {
  kind: 'version';
  node: ResearchNode;
  isSelected: boolean;
  isDimmed: boolean;
  isRunningGpu: boolean;
  gpuProgress?: string;
  primaryMetric?: { label: string; value: string } | null;
};

type PaperNodeData = {
  kind: 'paper';
  link: PaperLink;
  isSelected: boolean;
  isDimmed: boolean;
  synced: boolean;
};

type PathwayNodeData = RootAnchorData | BranchCardData | VersionNodeData | PaperNodeData;

const CARD_W = 264;
const CARD_H = 122;
const BRANCH_H = 178;
const PAPER_W = 232;
const PAPER_H = 92;

function storageKey(projectName: string, scope: string) {
  return `labtree:pathway-pos:v2:${projectName || 'default'}:${scope}`;
}

function loadSavedPositions(projectName: string, scope: string): Record<string, { x: number; y: number }> {
  try {
    const raw = window.localStorage.getItem(storageKey(projectName, scope));
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, { x: number; y: number }>;
  } catch {
    return {};
  }
}

function savePositions(projectName: string, scope: string, pos: Record<string, { x: number; y: number }>) {
  try {
    window.localStorage.setItem(storageKey(projectName, scope), JSON.stringify(pos));
  } catch {
    // ignore
  }
}

function fmtMetricVal(val: number | null | undefined, spec: MetricSpec): string | null {
  if (val == null || Number.isNaN(val)) return null;
  if (spec.unit === '%') return `${val.toFixed(1)}%`;
  const abs = Math.abs(val);
  if (abs > 0 && abs < 0.001) return val.toExponential(1);
  if (abs < 1) return val.toFixed(2);
  return `${val.toFixed(1)}${spec.unit}`;
}

function extractPrimaryMetric(node: ResearchNode): { label: string; value: string } | null {
  const specs: MetricSpec[] = node.effective_metrics || node.metric_specs || [];
  const primary = specs.find((m) => m.primary) || specs.find((m) => m.in_table) || specs[0];
  if (!primary || !node.metrics || node.metrics.length === 0) return null;
  const ours = node.metrics.find((r) => r.is_ours) || node.metrics[node.metrics.length - 1];
  const val = fmtMetricVal(ours?.values?.[primary.key], primary);
  if (!val) return null;
  return { label: primary.label.replace(/\s*[↑↓]$/, ''), value: val };
}

function stageOrder(stage: string, isOurs: boolean): number {
  const s = stage.toLowerCase();
  const m = s.match(/(?:stage|阶段)\s*(\d+)/);
  if (m) return Number(m[1]);
  if (s.includes('基线') || s.includes('baseline') || s.includes('ref') || s.includes('触发')) return 1;
  if (s.includes('ablation') || s.includes('消融') || s.includes('对比')) return 2;
  if (isOurs || s.includes('main') || s.includes('主方法')) return 3;
  return 2;
}

/* ── Custom Node Cards ── */

function RootAnchorNode({ data }: NodeProps<Node<RootAnchorData>>) {
  const { node, isSelected, isDimmed } = data;
  const badge = node.status === 'dead' ? NODE_STATUS_META.dead : SIGNAL_META[node.signal];

  return (
    <div
      className={cn(
        'w-[264px] rounded-[12px] bg-surface px-4 py-3.5 text-left border-l-[3px] border-l-ink transition-all duration-150 cursor-pointer',
        isSelected
          ? 'shadow-[0_0_0_2px_var(--accent),0_6px_20px_rgba(28,116,221,0.12)]'
          : 'shadow-card hover:shadow-raised',
        isDimmed && 'opacity-35',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-mono text-[12px] font-medium text-ink-2">{node.id}</span>
        <StatusPill tone={badge.tone} className="h-5 px-2 text-[12px]">
          {badge.label}
        </StatusPill>
      </div>
      <div className="mt-1.5 line-clamp-2 text-[14px] font-semibold leading-snug text-ink">
        {node.title}
      </div>
      <div className="mt-2 truncate text-[12px] text-ink-2">
        {[node.benchmark, node.model].filter(Boolean).join(' · ') || '实验起点'}
      </div>
      <Handle
        type="source"
        position={Position.Right}
        className="!h-2.5 !w-2.5 !border-2 !border-white !bg-ink"
      />
    </div>
  );
}

function BranchCardNode({ data }: NodeProps<Node<BranchCardData>>) {
  const { item, isSelected, isDimmed } = data;
  const pill =
    item.status === 'running'
      ? { label: item.progressText || '运行中', tone: 'green' as const, pulse: true }
      : item.status === 'done'
        ? { label: '已完成', tone: 'neutral' as const, pulse: false }
        : { label: '排队中', tone: 'neutral' as const, pulse: false };

  return (
    <div
      className={cn(
        'w-[264px] rounded-[12px] bg-surface px-3.5 py-3 text-left transition-all duration-150 cursor-pointer',
        isSelected
          ? 'shadow-[0_0_0_2px_var(--accent),0_6px_20px_rgba(28,116,221,0.12)]'
          : 'shadow-card hover:shadow-raised',
        item.isOurs && !isSelected && 'border-l-[3px] border-l-green',
        item.status === 'queued' && !isSelected && 'bg-inset/70 border border-dashed border-line-strong shadow-none',
        isDimmed && 'opacity-35',
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!h-2.5 !w-2.5 !border-2 !border-white !bg-line-strong"
      />

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {item.wave && (
            <span className="rounded bg-inset px-1.5 py-0.5 font-mono text-[11.5px] font-semibold text-ink-2">
              {item.wave}
            </span>
          )}
          <span className="truncate text-[12px] text-ink-2">{item.stage}</span>
        </div>
        <StatusPill tone={pill.tone} pulse={pill.pulse} className="h-5 px-2 text-[11.5px]">
          {pill.label}
        </StatusPill>
      </div>

      <div className="mt-1.5 truncate text-[13.5px] font-semibold text-ink">{item.displayArm}</div>

      {item.metrics.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[12px] tabular-nums">
          {item.metrics.slice(0, 3).map((m) => (
            <span key={m.label} className="text-ink-2">
              {m.label} <strong className="font-semibold text-ink">{m.value}</strong>
            </span>
          ))}
        </div>
      )}

      {item.diffHparams.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {item.diffHparams.slice(0, 3).map(([k, v]) => (
            <span
              key={k}
              className="max-w-[115px] truncate rounded bg-accent-tint/70 px-1.5 py-0.5 font-mono text-[11.5px] text-accent-ink"
            >
              {k}={v}
            </span>
          ))}
        </div>
      )}

      <Handle
        type="source"
        position={Position.Right}
        className="!h-2.5 !w-2.5 !border-2 !border-white !bg-line-strong"
      />
    </div>
  );
}

function VersionCardNode({ data }: NodeProps<Node<VersionNodeData>>) {
  const { node, isSelected, isDimmed, isRunningGpu, gpuProgress, primaryMetric } = data;
  const isDead = node.status === 'dead';
  const badge = isDead ? NODE_STATUS_META.dead : SIGNAL_META[node.signal] || SIGNAL_META.waiting;

  return (
    <div
      className={cn(
        'w-[264px] rounded-[12px] bg-surface px-4 py-3 text-left transition-all duration-150 cursor-pointer',
        isSelected
          ? 'shadow-[0_0_0_2px_var(--accent),0_6px_20px_rgba(28,116,221,0.12)]'
          : 'shadow-card hover:shadow-raised',
        isDead && !isSelected && 'bg-inset/80 border border-dashed border-line-strong shadow-none',
        isDimmed && 'opacity-35',
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!h-2.5 !w-2.5 !border-2 !border-white !bg-line-strong"
      />
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-mono text-[12px] font-medium text-ink-2">{node.id}</span>
        <StatusPill tone={badge.tone} pulse={isRunningGpu} className="h-5 px-2 text-[12px]">
          {badge.label}
        </StatusPill>
      </div>
      <div
        className={cn(
          'mt-1.5 line-clamp-2 text-[13.5px] font-semibold leading-snug',
          isDead ? 'text-ink-2 line-through decoration-ink-3/60' : 'text-ink',
        )}
      >
        {node.title}
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 text-[12px] text-ink-2">
        <span className="truncate">
          {[node.benchmark, node.model].filter(Boolean).join(' · ') || '—'}
        </span>
        {primaryMetric && (
          <span className="shrink-0 font-mono font-semibold tabular-nums text-ink">
            {primaryMetric.value}
          </span>
        )}
      </div>
      {isRunningGpu && gpuProgress && (
        <div className="mt-2 flex items-center gap-1.5 rounded-md bg-green-tint/70 px-2 py-0.5 font-mono text-[12px] text-green">
          <span className="size-1.5 rounded-full bg-green animate-pulse shrink-0" />
          <span className="truncate">{gpuProgress}</span>
        </div>
      )}
      <Handle
        type="source"
        position={Position.Right}
        className="!h-2.5 !w-2.5 !border-2 !border-white !bg-line-strong"
      />
    </div>
  );
}

function PaperAssetCardNode({ data }: NodeProps<Node<PaperNodeData>>) {
  const { link, isSelected, isDimmed, synced } = data;
  const Icon = link.kind === 'figure' ? ImageIcon : link.kind === 'section' ? BookOpen : FileSpreadsheet;

  return (
    <div
      className={cn(
        'w-[232px] rounded-[12px] bg-surface px-3.5 py-2.5 text-left transition-all duration-150 cursor-pointer border-l-[3px] border-l-accent',
        isSelected
          ? 'shadow-[0_0_0_2px_var(--accent),0_6px_20px_rgba(28,116,221,0.12)]'
          : 'shadow-card hover:shadow-raised',
        isDimmed && 'opacity-35',
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!h-2.5 !w-2.5 !border-2 !border-white !bg-accent"
      />
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-accent-ink">
          <Icon className="h-3.5 w-3.5" />
          论文产出
        </span>
        <StatusPill tone={synced ? 'green' : 'orange'} className="h-5 px-2 text-[11.5px]">
          {synced ? '已同步' : '待更新'}
        </StatusPill>
      </div>
      <div className="mt-1 truncate text-[13px] font-semibold text-ink">{link.target}</div>
      {link.file && (
        <div className="mt-0.5 truncate font-mono text-[12px] text-ink-2">{link.file}</div>
      )}
    </div>
  );
}

const NODE_TYPES = {
  root: RootAnchorNode,
  branch: BranchCardNode,
  version: VersionCardNode,
  paper: PaperAssetCardNode,
};

function layoutWithDagre(rawNodes: Node<PathwayNodeData>[], rawEdges: Edge[]) {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'LR', ranksep: 76, nodesep: 34, marginx: 32, marginy: 32 });

  const nodeHeight = (type?: string) =>
    type === 'paper' ? PAPER_H : type === 'branch' ? BRANCH_H : CARD_H;

  for (const n of rawNodes) {
    const isPaper = n.type === 'paper';
    g.setNode(n.id, { width: isPaper ? PAPER_W : CARD_W, height: nodeHeight(n.type) });
  }
  for (const e of rawEdges) {
    g.setEdge(e.source, e.target);
  }
  dagre.layout(g);

  return rawNodes.map((n) => {
    const pos = g.node(n.id);
    const w = n.type === 'paper' ? PAPER_W : CARD_W;
    const h = nodeHeight(n.type);
    return {
      ...n,
      position: { x: pos.x - w / 2, y: pos.y - h / 2 },
    };
  });
}

export function PathwayView({
  projectName,
  nodes,
  activeNodeId,
  curves,
  gpu,
  paper,
  aliases,
  oursPatterns,
  onSelectNode,
  onOpenOverview,
  onOpenCharts,
  onOpenPaper,
  onNewBranch,
}: PathwayViewProps) {
  const [graphMode, setGraphMode] = useState<'branches' | 'versions'>('branches');
  const [showPaperNodes, setShowPaperNodes] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const activeNode = useMemo(
    () => nodes.find((n) => n.id === activeNodeId) || nodes[nodes.length - 1] || null,
    [nodes, activeNodeId],
  );

  const posScope = graphMode === 'branches' ? `branches:${activeNode?.id || 'none'}` : 'versions';
  const [savedPos, setSavedPos] = useState<Record<string, { x: number; y: number }>>(() =>
    loadSavedPositions(projectName, posScope),
  );

  useEffect(() => {
    setSavedPos(loadSavedPositions(projectName, posScope));
    setSelectedId(null);
  }, [projectName, posScope]);

  // Build sub-branch items for the active node (Waves + Metrics + Runs)
  const branchItems: BranchItem[] = useMemo(() => {
    if (!activeNode) return [];
    const specs = (activeNode.effective_metrics || activeNode.metric_specs || []).filter((m) => m.in_table);
    const gpuMatchesNode = Boolean(gpu?.data?.node_id && gpu.data.node_id === activeNode.id);
    const gpuWaves = gpuMatchesNode ? gpu?.data?.waves || [] : [];
    const liveWorkers = gpuMatchesNode ? gpu?.data?.workers || [] : [];

    type RawEntry = {
      id: string;
      wave?: string;
      arm: string;
      stage: string;
      goal: string;
      extra: string;
      status: 'running' | 'done' | 'queued';
      progressText?: string;
      eta?: string;
      isOurs: boolean;
      values: Record<string, number | null>;
      hparams: Record<string, string | number | boolean>;
      command: string;
    };

    const entries: RawEntry[] = [];
    if (gpuWaves.length > 0) {
      for (const w of gpuWaves) {
        const arm = w.arm || w.wave || 'run';
        const metricRow = activeNode.metrics.find(
          (m) => m.arm === arm || armLabel(m.arm, aliases) === armLabel(arm, aliases),
        );
        const worker = liveWorkers.find((wk) =>
          (wk.name || '').toLowerCase().includes(arm.toLowerCase()),
        );
        const isOurs = Boolean(
          metricRow?.is_ours ||
            (oursPatterns || []).some((p) => p && arm.toLowerCase().includes(p.toLowerCase())),
        );
        const st: 'running' | 'done' | 'queued' = worker
          ? 'running'
          : w.done >= w.total && w.total > 0
            ? 'done'
            : 'queued';
        entries.push({
          id: `b::${w.wave || arm}`,
          wave: w.wave,
          arm,
          stage: w.stage || metricRow?.stage || (isOurs ? '主方法' : '对比分支'),
          goal: w.goal || metricRow?.goal || '',
          extra: w.extra || metricRow?.extra || '',
          status: st,
          progressText: worker ? `${worker.step ?? 0}/${worker.total_steps}` : undefined,
          eta: worker?.eta || w.eta || undefined,
          isOurs,
          values: metricRow?.values || {},
          hparams: { ...(metricRow?.hparams || {}), ...(w.hparams || {}) },
          command: w.command || metricRow?.command || '',
        });
      }
    } else if (activeNode.metrics.length > 0) {
      activeNode.metrics.forEach((m, idx) => {
        const isOurs = Boolean(
          m.is_ours ||
            (oursPatterns || []).some((p) => p && m.arm.toLowerCase().includes(p.toLowerCase())),
        );
        entries.push({
          id: `b::${m.arm}-${idx}`,
          wave: `W${idx + 1}`,
          arm: m.arm,
          stage: m.stage || (isOurs ? '主方法' : '对比分支'),
          goal: m.goal || m.note || '',
          extra: m.extra || '',
          status: 'done',
          isOurs,
          values: m.values || {},
          hparams: m.hparams || {},
          command: m.command || '',
        });
      });
    } else if (curves?.runs && curves.runs.length > 0) {
      curves.runs.slice(0, 12).forEach((r, idx) => {
        const isOurs = Boolean(
          (oursPatterns || []).some((p) => p && r.arm.toLowerCase().includes(p.toLowerCase())),
        );
        entries.push({
          id: `b::${r.id}`,
          wave: `R${idx + 1}`,
          arm: r.arm,
          stage: isOurs ? '主方法' : '实验运行',
          goal: '',
          extra: r.seed ? `seed ${r.seed}` : '',
          status: r.completed ? 'done' : 'running',
          progressText: !r.completed ? `step ${r.last_step}` : undefined,
          isOurs,
          values: r.values || {},
          hparams: r.config || {},
          command: r.command || '',
        });
      });
    }

    // Compute differing hyperparam keys across branches
    const keyVals = new Map<string, Set<string>>();
    for (const e of entries) {
      for (const [k, v] of Object.entries(e.hparams)) {
        const s = keyVals.get(k) ?? new Set<string>();
        s.add(String(v));
        keyVals.set(k, s);
      }
    }
    const diffKeys = new Set(
      Array.from(keyVals.entries())
        .filter(([, vals]) => vals.size > 1)
        .map(([k]) => k),
    );

    return entries.map((e) => {
      const mList: { label: string; value: string }[] = [];
      for (const sp of specs) {
        const txt = fmtMetricVal(e.values[sp.key], sp);
        if (txt) {
          mList.push({ label: sp.label.replace(/\s*[↑↓]$/, '').split(' ')[0], value: txt });
        }
      }
      const diffs: [string, string][] = Object.entries(e.hparams)
        .filter(([k]) => diffKeys.has(k))
        .map(([k, v]) => [k, String(v)]);
      return {
        id: e.id,
        wave: e.wave,
        arm: e.arm,
        displayArm: armLabel(e.arm, aliases),
        stage: e.stage,
        stageIdx: stageOrder(e.stage, e.isOurs),
        goal: e.goal,
        extra: e.extra,
        status: e.status,
        progressText: e.progressText,
        eta: e.eta,
        isOurs: e.isOurs,
        metrics: mList,
        diffHparams: diffs,
        allHparams: e.hparams,
        command: e.command,
      };
    });
  }, [activeNode, gpu, curves, aliases, oursPatterns]);

  const activePaperLinks = useMemo(() => {
    if (!showPaperNodes || !paper?.links) return [];
    if (graphMode === 'branches' && activeNode) {
      return paper.links.filter((lk) => lk.node_id === activeNode.id);
    }
    const ids = new Set(nodes.map((n) => n.id));
    return paper.links.filter((lk) => lk.node_id && ids.has(lk.node_id));
  }, [showPaperNodes, paper, graphMode, activeNode, nodes]);

  const liveGpuNodeId = gpu?.data?.node_id || null;
  const liveWorker = gpu?.data?.workers?.[0] || null;
  const gpuProgressText = liveWorker
    ? `${liveWorker.step ?? 0}/${liveWorker.total_steps}${liveWorker.eta ? ` · ${liveWorker.eta}` : ''}`
    : gpu?.data?.eta || undefined;

  const { computedNodes, computedEdges } = useMemo(() => {
    const rawNodes: Node<PathwayNodeData>[] = [];
    const rawEdges: Edge[] = [];

    if (graphMode === 'branches' && activeNode) {
      const rootId = `root::${activeNode.id}`;
      rawNodes.push({
        id: rootId,
        type: 'root',
        position: { x: 0, y: 0 },
        data: {
          kind: 'root',
          node: activeNode,
          isSelected: selectedId === rootId,
          isDimmed: false,
        },
      });

      // Group branches by stageIdx so baselines fan out from root, ablations/ours branch off baselines
      const stages = [...new Set(branchItems.map((b) => b.stageIdx))].sort((a, b) => a - b);
      const firstStage = stages[0];
      const stage1Anchor = branchItems.find((b) => b.stageIdx === firstStage);

      for (const b of branchItems) {
        const parentId =
          b.stageIdx === firstStage || !stage1Anchor || b.id === stage1Anchor.id
            ? rootId
            : stage1Anchor.id;
        rawNodes.push({
          id: b.id,
          type: 'branch',
          position: { x: 0, y: 0 },
          data: {
            kind: 'branch',
            item: b,
            isSelected: selectedId === b.id,
            isDimmed: Boolean(selectedId && selectedId !== b.id && selectedId !== parentId && selectedId !== rootId),
          },
        });
        rawEdges.push({
          id: `e-${parentId}-${b.id}`,
          source: parentId,
          target: b.id,
          type: 'smoothstep',
          className: b.status === 'running' ? 'edge-flowing' : undefined,
          style: {
            stroke:
              b.status === 'running' || selectedId === b.id
                ? 'var(--accent)'
                : b.isOurs
                  ? 'var(--green)'
                  : 'var(--line-strong)',
            strokeWidth: b.status === 'running' || selectedId === b.id || b.isOurs ? 1.8 : 1.35,
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 13,
            height: 13,
            color: b.status === 'running' || selectedId === b.id ? '#1C74DD' : '#CBD5E1',
          },
        });
      }

      // Connect our main branches (or last branch / root) to linked Paper Assets
      const mainBranches = branchItems.filter((b) => b.isOurs);
      const sourcesForPaper =
        mainBranches.length > 0
          ? mainBranches.map((b) => b.id)
          : branchItems.length > 0
            ? [branchItems[branchItems.length - 1].id]
            : [rootId];

      activePaperLinks.forEach((lk, idx) => {
        const pid = `paper::${idx}`;
        const synced = activeNode.status !== 'bet' && activeNode.signal === 'good';
        rawNodes.push({
          id: pid,
          type: 'paper',
          position: { x: 0, y: 0 },
          data: {
            kind: 'paper',
            link: lk,
            isSelected: selectedId === pid,
            isDimmed: false,
            synced,
          },
        });
        for (const src of sourcesForPaper) {
          rawEdges.push({
            id: `e-${src}-${pid}`,
            source: src,
            target: pid,
            type: 'smoothstep',
            style: { stroke: '#93C5FD', strokeWidth: 1.5, strokeDasharray: '5 4' },
            markerEnd: { type: MarkerType.ArrowClosed, width: 12, height: 12, color: '#1C74DD' },
          });
        }
      });
    } else {
      // Macro cross-version evolution tree
      const ids = new Set(nodes.map((n) => n.id));
      for (const n of nodes) {
        rawNodes.push({
          id: n.id,
          type: 'version',
          position: { x: 0, y: 0 },
          data: {
            kind: 'version',
            node: n,
            isSelected: selectedId === n.id,
            isDimmed: false,
            isRunningGpu: Boolean(n.id === liveGpuNodeId && (gpu?.data?.workers?.length || 0) > 0),
            gpuProgress: n.id === liveGpuNodeId ? gpuProgressText : undefined,
            primaryMetric: extractPrimaryMetric(n),
          },
        });
        if (n.parent && ids.has(n.parent)) {
          const isFlowing = n.status === 'bet' && n.id === liveGpuNodeId;
          rawEdges.push({
            id: `e-${n.parent}-${n.id}`,
            source: n.parent,
            target: n.id,
            type: 'smoothstep',
            className: isFlowing ? 'edge-flowing' : undefined,
            style: {
              stroke: selectedId === n.id ? 'var(--accent)' : 'var(--line-strong)',
              strokeWidth: selectedId === n.id ? 2 : 1.5,
            },
            markerEnd: { type: MarkerType.ArrowClosed, width: 13, height: 13, color: '#CBD5E1' },
          });
        }
      }
      activePaperLinks.forEach((lk, idx) => {
        const pid = `paper::${idx}`;
        const srcNode = nodes.find((n) => n.id === lk.node_id);
        rawNodes.push({
          id: pid,
          type: 'paper',
          position: { x: 0, y: 0 },
          data: {
            kind: 'paper',
            link: lk,
            isSelected: selectedId === pid,
            isDimmed: false,
            synced: Boolean(srcNode && srcNode.status !== 'bet' && srcNode.signal === 'good'),
          },
        });
        rawEdges.push({
          id: `e-${lk.node_id}-${pid}`,
          source: lk.node_id,
          target: pid,
          type: 'smoothstep',
          style: { stroke: '#93C5FD', strokeWidth: 1.5, strokeDasharray: '5 4' },
          markerEnd: { type: MarkerType.ArrowClosed, width: 12, height: 12, color: '#1C74DD' },
        });
      });
    }

    const autoLaid = layoutWithDagre(rawNodes, rawEdges);
    const merged = autoLaid.map((n) =>
      savedPos[n.id] ? { ...n, position: savedPos[n.id] } : n,
    );
    return { computedNodes: merged, computedEdges: rawEdges };
  }, [
    graphMode,
    activeNode,
    branchItems,
    nodes,
    activePaperLinks,
    selectedId,
    liveGpuNodeId,
    gpu,
    gpuProgressText,
    savedPos,
  ]);

  const [rfNodes, setRfNodes, onNodesChange] = useNodesState(computedNodes);
  const [rfEdges, setRfEdges, onEdgesChange] = useEdgesState(computedEdges);

  useEffect(() => {
    setRfNodes(computedNodes);
  }, [computedNodes, setRfNodes]);

  useEffect(() => {
    setRfEdges(computedEdges);
  }, [computedEdges, setRfEdges]);

  const handleNodeDragStop = useCallback(
    (_: unknown, node: Node) => {
      setSavedPos((prev) => {
        const next = {
          ...prev,
          [node.id]: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
        };
        savePositions(projectName, posScope, next);
        return next;
      });
    },
    [projectName, posScope],
  );

  const handleResetLayout = () => {
    setSavedPos({});
    savePositions(projectName, posScope, {});
  };

  const selectedBranch = useMemo(
    () => branchItems.find((b) => b.id === selectedId) || null,
    [branchItems, selectedId],
  );
  const selectedVersion = useMemo(() => {
    if (!selectedId) return null;
    if (selectedId.startsWith('root::')) return activeNode;
    return nodes.find((n) => n.id === selectedId) || null;
  }, [selectedId, nodes, activeNode]);
  const selectedPaper = useMemo(() => {
    if (!selectedId || !selectedId.startsWith('paper::')) return null;
    return activePaperLinks[Number(selectedId.replace('paper::', ''))] || null;
  }, [selectedId, activePaperLinks]);

  const hasCustomLayout = Object.keys(savedPos).length > 0;

  return (
    <div className="relative h-[calc(100vh-56px)] w-full overflow-hidden dotted-canvas">
      {/* Top Floating Bar */}
      <div className="pointer-events-none absolute top-3.5 left-4 right-4 z-20 flex flex-wrap items-center justify-between gap-3">
        <div className="pointer-events-auto flex items-center gap-2 rounded-full bg-surface/95 p-1 shadow-card backdrop-blur-sm">
          <SegmentedControl
            size="sm"
            options={[
              {
                value: 'branches',
                label: `实验分支 (${branchItems.length})`,
              },
              {
                value: 'versions',
                label: `版本演化 (${nodes.length})`,
              },
            ]}
            value={graphMode}
            onChange={setGraphMode}
          />
          <button
            type="button"
            onClick={() => setShowPaperNodes((v) => !v)}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-colors cursor-pointer',
              showPaperNodes
                ? 'bg-accent-tint text-accent-ink'
                : 'text-ink-2 hover:bg-hover hover:text-ink',
            )}
          >
            <BookOpen className="h-3.5 w-3.5" />
            论文依赖
          </button>
        </div>

        <div className="pointer-events-auto flex items-center gap-2">
          {hasCustomLayout && (
            <button
              type="button"
              onClick={handleResetLayout}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-surface px-3 text-[12.5px] font-medium text-ink-2 shadow-btn hover:text-ink cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              自动排列
            </button>
          )}
          <button
            type="button"
            onClick={() => onNewBranch(activeNode?.id || null)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 text-[12.5px] font-medium text-white shadow-btn hover:opacity-90 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            新建版本分支
          </button>
        </div>
      </div>

      {/* Interactive DAG Canvas */}
      <ReactFlow
        key={posScope}
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={NODE_TYPES}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeDragStop={handleNodeDragStop}
        onNodeClick={(_, node) => {
          setSelectedId(node.id);
          if (node.type === 'version') onSelectNode(node.id);
        }}
        onPaneClick={() => setSelectedId(null)}
        fitView
        fitViewOptions={{ padding: 0.18, maxZoom: 1.05 }}
        minZoom={0.35}
        maxZoom={1.6}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.1} color="#D8DEE6" />
        <Controls showInteractive={false} position="bottom-left" />
      </ReactFlow>

      {/* Slide-out Inspector Drawer */}
      <AnimatePresence>
        {(selectedBranch || selectedVersion || selectedPaper) && (
          <motion.aside
            key={selectedId}
            initial={{ opacity: 0, x: 24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 24 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="absolute top-14 right-4 bottom-4 z-30 flex w-[348px] flex-col overflow-hidden rounded-[14px] bg-surface shadow-overlay"
          >
            {selectedBranch ? (
              <>
                <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {selectedBranch.wave && (
                        <span className="rounded bg-inset px-1.5 py-0.5 font-mono text-[12px] font-semibold text-ink-2">
                          {selectedBranch.wave}
                        </span>
                      )}
                      <span className="text-[12px] text-ink-2">{selectedBranch.stage}</span>
                    </div>
                    <h3 className="mt-1 text-[15px] font-semibold text-ink">
                      {selectedBranch.displayArm}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedId(null)}
                    className="rounded-md p-1 text-ink-3 hover:bg-hover hover:text-ink cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-4 text-[13px]">
                  {selectedBranch.goal && (
                    <div className="space-y-1">
                      <div className="text-[12px] font-medium text-ink-3">分支目的</div>
                      <p className="leading-relaxed text-ink">{selectedBranch.goal}</p>
                    </div>
                  )}

                  {selectedBranch.metrics.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[12px] font-medium text-ink-3">核心指标</div>
                      <div className="grid grid-cols-2 gap-2">
                        {selectedBranch.metrics.map((m) => (
                          <div key={m.label} className="rounded-lg bg-inset px-3 py-2">
                            <div className="text-[12px] text-ink-2">{m.label}</div>
                            <div className="mt-0.5 font-mono text-[14px] font-semibold tabular-nums text-ink">
                              {m.value}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {Object.keys(selectedBranch.allHparams).length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[12px] font-medium text-ink-3">超参配置</div>
                      <div className="divide-y divide-line-soft rounded-lg border border-line">
                        {Object.entries(selectedBranch.allHparams).map(([k, v]) => (
                          <div
                            key={k}
                            className="flex items-center justify-between gap-2 px-3 py-1.5 font-mono text-[12px]"
                          >
                            <span className="text-ink-2">{k}</span>
                            <span className="truncate font-medium text-ink">{String(v)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {activeNode && (
                  <div className="flex items-center gap-2 border-t border-line bg-inset/50 px-4 py-3">
                    <button
                      type="button"
                      onClick={() => onOpenCharts(activeNode.id)}
                      className="flex-1 inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-ink text-[12.5px] font-medium text-white hover:opacity-90 cursor-pointer"
                    >
                      <LineChart className="h-3.5 w-3.5" />
                      查看训练曲线
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenOverview(activeNode.id)}
                      className="inline-flex h-8 items-center justify-center gap-1 rounded-lg bg-surface px-3 text-[12.5px] font-medium text-ink shadow-btn hover:bg-hover cursor-pointer"
                    >
                      概览
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </>
            ) : selectedVersion ? (
              <>
                <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[12px] text-ink-2">{selectedVersion.id}</span>
                      <StatusPill
                        tone={
                          selectedVersion.status === 'dead'
                            ? NODE_STATUS_META.dead.tone
                            : SIGNAL_META[selectedVersion.signal].tone
                        }
                        className="h-5 px-2 text-[12px]"
                      >
                        {selectedVersion.status === 'dead'
                          ? NODE_STATUS_META.dead.label
                          : SIGNAL_META[selectedVersion.signal].label}
                      </StatusPill>
                    </div>
                    <h3 className="mt-1 text-[15px] font-semibold text-ink">
                      {selectedVersion.title}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedId(null)}
                    className="rounded-md p-1 text-ink-3 hover:bg-hover hover:text-ink cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-3.5 text-[13px]">
                  {selectedVersion.verdict && (
                    <div className="space-y-1">
                      <div className="text-[12px] font-medium text-ink-3">
                        {selectedVersion.status === 'dead' ? '终止原因' : '当前结论'}
                      </div>
                      <p className="leading-relaxed text-ink">{selectedVersion.verdict}</p>
                    </div>
                  )}
                  {selectedVersion.pass_criteria && (
                    <div className="space-y-1">
                      <div className="text-[12px] font-medium text-ink-3">过关标准</div>
                      <p className="rounded-lg bg-inset px-3 py-2 leading-relaxed text-ink">
                        {selectedVersion.pass_criteria}
                      </p>
                    </div>
                  )}
                  {selectedVersion.bet && (
                    <div className="space-y-1">
                      <div className="text-[12px] font-medium text-ink-3">实验假设</div>
                      <p className="leading-relaxed text-ink-2">{selectedVersion.bet}</p>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 border-t border-line bg-inset/50 px-4 py-3">
                  <button
                    type="button"
                    onClick={() => {
                      onSelectNode(selectedVersion.id);
                      setGraphMode('branches');
                    }}
                    className="flex-1 inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-ink text-[12.5px] font-medium text-white hover:opacity-90 cursor-pointer"
                  >
                    <GitBranch className="h-3.5 w-3.5" />
                    展开其实验分支
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenOverview(selectedVersion.id)}
                    className="inline-flex h-8 items-center justify-center gap-1 rounded-lg bg-surface px-3 text-[12.5px] font-medium text-ink shadow-btn hover:bg-hover cursor-pointer"
                  >
                    概览
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </>
            ) : selectedPaper ? (
              <>
                <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5">
                  <div className="min-w-0">
                    <div className="text-[12px] font-medium text-accent-ink">论文产出</div>
                    <h3 className="mt-1 text-[15px] font-semibold text-ink">
                      {selectedPaper.target}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedId(null)}
                    className="rounded-md p-1 text-ink-3 hover:bg-hover hover:text-ink cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-3 text-[13px]">
                  {selectedPaper.file && (
                    <div className="flex items-center justify-between text-[12.5px]">
                      <span className="text-ink-3">源文件</span>
                      <span className="font-mono text-ink">{selectedPaper.file}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="text-ink-3">来源节点</span>
                    <span className="font-mono text-accent-ink">{selectedPaper.node_id}</span>
                  </div>
                  {selectedPaper.note && (
                    <p className="rounded-lg bg-inset px-3 py-2 text-ink-2">{selectedPaper.note}</p>
                  )}
                </div>
                <div className="border-t border-line bg-inset/50 px-4 py-3">
                  <button
                    type="button"
                    onClick={onOpenPaper}
                    className="w-full inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-ink text-[12.5px] font-medium text-white hover:opacity-90 cursor-pointer"
                  >
                    前往论文视图
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </>
            ) : null}
          </motion.aside>
        )}
      </AnimatePresence>
    </div>
  );
}
