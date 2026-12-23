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
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import dagre from 'dagre';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileSpreadsheet,
  FileText,
  GitBranch,
  GitCommit,
  Image as ImageIcon,
  Lightbulb,
  LineChart,
  Maximize2,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings2,
  Sparkles,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import {
  fetchScopedBrief,
  markDeliverableSynced,
  markPaperSynced,
  savePaperClaims,
  savePaperLinks,
} from '../api';
import { armLabel } from '../lib/aliases';
import { NODE_STATUS_META, SIGNAL_META, type PillTone } from '../lib/status';
import { loadProjectUiState, patchProjectUiState } from '../lib/uiState';
import { cn } from '../lib/utils';
import type {
  AliasGlossary,
  ClaimStatus,
  DeliverableStaleness,
  GpuProbeResponse,
  MetricSpec,
  PaperClaim,
  PaperDeliverable,
  PaperLink,
  PaperOverviewResponse,
  ResearchNode,
} from '../types';
import { SegmentedControl, StatusPill } from './ui/primitives';

interface StorylinePaperViewProps {
  projectName: string;
  nodes: ResearchNode[];
  activeNodeId: string | null;
  gpu: GpuProbeResponse | null;
  paper: PaperOverviewResponse | null;
  paperLoading: boolean;
  aliases?: AliasGlossary;
  onRefresh: () => void;
  onOpenSettings: () => void;
  onOpenPaperBrief: () => void;
  onSelectNode: (id: string) => void;
  onOpenOverview: (id: string) => void;
  onOpenCharts: (id: string) => void;
  onNewBranch: (parentId: string | null) => void;
}

const CLAIM_META: Record<ClaimStatus, { label: string; tone: PillTone }> = {
  draft: { label: '草稿', tone: 'neutral' },
  testing: { label: '验证中', tone: 'orange' },
  evidenced: { label: '已证实', tone: 'green' },
  needs_update: { label: '待更新', tone: 'orange' },
  refuted: { label: '被推翻', tone: 'red' },
};

const STALE_META: Record<DeliverableStaleness, { label: string; tone: PillTone }> = {
  synced: { label: '已同步', tone: 'green' },
  stale: { label: '待回写', tone: 'orange' },
  running: { label: '进行中', tone: 'accent' },
  unbound: { label: '未绑定', tone: 'neutral' },
};

type ClaimNodeData = {
  kind: 'claim';
  claim: PaperClaim;
  isSelected: boolean;
  isDimmed: boolean;
};

type ExpNodeData = {
  kind: 'exp';
  node: ResearchNode;
  isSelected: boolean;
  isDimmed: boolean;
  isRunningGpu: boolean;
  gpuProgress?: string;
  primaryMetric?: { label: string; value: string } | null;
};

type DelivNodeData = {
  kind: 'deliv';
  deliv: PaperDeliverable;
  isSelected: boolean;
  isDimmed: boolean;
};

type GraphNodeData = ClaimNodeData | ExpNodeData | DelivNodeData;

const CLAIM_W = 264;
const CLAIM_H = 104;
const EXP_W = 264;
const EXP_H = 122;
const DELIV_W = 256;
const DELIV_H = 104;

function posStorageKey(projectName: string, mode: string) {
  return `labtree:storyline-pos:v1:${projectName || 'default'}:${mode}`;
}

function loadSavedPos(projectName: string, mode: string): Record<string, { x: number; y: number }> {
  try {
    const raw = window.localStorage.getItem(posStorageKey(projectName, mode));
    return raw ? (JSON.parse(raw) as Record<string, { x: number; y: number }>) : {};
  } catch {
    return {};
  }
}

function savePos(projectName: string, mode: string, pos: Record<string, { x: number; y: number }>) {
  try {
    window.localStorage.setItem(posStorageKey(projectName, mode), JSON.stringify(pos));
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

function extractPrimaryMetric(node: ResearchNode | undefined): { label: string; value: string } | null {
  if (!node || !node.metrics || node.metrics.length === 0) return null;
  const specs: MetricSpec[] = node.effective_metrics || node.metric_specs || [];
  const primary = specs.find((m) => m.primary) || specs.find((m) => m.in_table) || specs[0];
  if (!primary) return null;
  const ours = node.metrics.find((r) => r.is_ours) || node.metrics[node.metrics.length - 1];
  const val = fmtMetricVal(ours?.values?.[primary.key], primary);
  if (!val) return null;
  return { label: primary.label.replace(/\s*[↑↓]$/, ''), value: val };
}

/* ── Custom Coupled DAG Nodes ── */

function ClaimCardNode({ data }: NodeProps<Node<ClaimNodeData>>) {
  const { claim, isSelected, isDimmed } = data;
  const cm = CLAIM_META[claim.status] || CLAIM_META.draft;
  return (
    <div
      className={cn(
        'w-[264px] rounded-[12px] bg-surface px-3.5 py-3 text-left border-l-[3px] border-l-ink transition-all duration-150 cursor-pointer',
        isSelected
          ? 'shadow-[0_0_0_2px_var(--accent),0_6px_20px_rgba(28,116,221,0.12)]'
          : 'shadow-card hover:shadow-raised',
        claim.status === 'refuted' && !isSelected && 'bg-inset/80 opacity-80',
        isDimmed && 'opacity-30',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-mono text-[12px] font-semibold text-ink-2">
          <Lightbulb className="h-3.5 w-3.5 text-orange" />
          {claim.id}
          {claim.section && <span className="font-normal text-ink-3">· {claim.section}</span>}
        </span>
        <StatusPill tone={cm.tone} className="h-5 px-2 text-[11.5px]">
          {cm.label}
        </StatusPill>
      </div>
      <div
        className={cn(
          'mt-1.5 line-clamp-2 text-[13px] font-semibold leading-snug',
          claim.status === 'refuted' ? 'text-ink-2 line-through' : 'text-ink',
        )}
      >
        {claim.title}
      </div>
      <Handle
        type="source"
        position={Position.Right}
        className="!h-3 !w-3 !border-2 !border-white !bg-ink hover:!bg-accent transition-colors"
      />
    </div>
  );
}

function ExpCardNode({ data }: NodeProps<Node<ExpNodeData>>) {
  const { node, isSelected, isDimmed, isRunningGpu, gpuProgress, primaryMetric } = data;
  const isDead = node.status === 'dead';
  const badge = isDead ? NODE_STATUS_META.dead : SIGNAL_META[node.signal] || SIGNAL_META.waiting;

  return (
    <div
      className={cn(
        'w-[264px] rounded-[12px] bg-surface px-3.5 py-3 text-left transition-all duration-150 cursor-pointer',
        isSelected
          ? 'shadow-[0_0_0_2px_var(--accent),0_6px_20px_rgba(28,116,221,0.12)]'
          : 'shadow-card hover:shadow-raised',
        isDead && !isSelected && 'bg-inset/80 border border-dashed border-line-strong shadow-none',
        isDimmed && 'opacity-30',
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!h-3 !w-3 !border-2 !border-white !bg-line-strong hover:!bg-accent transition-colors"
      />
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-mono text-[12px] font-medium text-ink-2">{node.id}</span>
        <StatusPill tone={badge.tone} pulse={isRunningGpu} className="h-5 px-2 text-[11.5px]">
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
        <div className="mt-1.5 flex items-center gap-1.5 rounded bg-green-tint/70 px-2 py-0.5 font-mono text-[11.5px] text-green">
          <span className="size-1.5 rounded-full bg-green animate-pulse shrink-0" />
          <span className="truncate">{gpuProgress}</span>
        </div>
      )}
      <Handle
        type="source"
        position={Position.Right}
        className="!h-3 !w-3 !border-2 !border-white !bg-line-strong hover:!bg-accent transition-colors"
      />
    </div>
  );
}

function DelivCardNode({ data }: NodeProps<Node<DelivNodeData>>) {
  const { deliv, isSelected, isDimmed } = data;
  const sm = STALE_META[deliv.staleness] || STALE_META.unbound;
  const Icon =
    deliv.kind === 'figure' ? ImageIcon : deliv.kind === 'section' ? BookOpen : FileSpreadsheet;
  const isStale = deliv.staleness === 'stale';
  const isUnbound = deliv.staleness === 'unbound';

  return (
    <div
      className={cn(
        'w-[256px] rounded-[12px] bg-surface px-3.5 py-3 text-left transition-all duration-150 cursor-pointer border-l-[3px]',
        isStale
          ? 'border-l-orange bg-orange-tint/20'
          : isUnbound
            ? 'border-l-line-strong border border-dashed border-line-strong shadow-none bg-inset/60'
            : 'border-l-accent',
        isSelected
          ? 'shadow-[0_0_0_2px_var(--accent),0_6px_20px_rgba(28,116,221,0.12)]'
          : !isUnbound && 'shadow-card hover:shadow-raised',
        isDimmed && 'opacity-30',
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        className={cn(
          '!h-3 !w-3 !border-2 !border-white transition-colors',
          isStale ? '!bg-orange' : '!bg-accent',
        )}
      />
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ink-2">
          <Icon className={cn('h-3.5 w-3.5', isStale ? 'text-orange' : 'text-accent')} />
          {deliv.short_name}
        </span>
        <StatusPill tone={sm.tone} pulse={isStale} className="h-5 px-2 text-[11.5px]">
          {sm.label}
        </StatusPill>
      </div>
      <div className="mt-1.5 line-clamp-2 text-[13px] font-semibold leading-snug text-ink">
        {deliv.caption || deliv.target}
      </div>
      <div className="mt-1.5 truncate font-mono text-[11.5px] text-ink-3">
        {deliv.file || deliv.label || '—'}
      </div>
    </div>
  );
}

const NODE_TYPES = {
  claim: ClaimCardNode,
  exp: ExpCardNode,
  deliv: DelivCardNode,
};

function layoutGraph(
  rawNodes: Node<GraphNodeData>[],
  rawEdges: Edge[],
  mode: 'storyline' | 'evolution',
) {
  if (mode === 'storyline') {
    // Clean deterministic 3-column spatial layout: Hypotheses (x=40) -> Experiments (x=410) -> Paper Deliverables (x=780)
    const claims = rawNodes.filter((n) => n.type === 'claim');
    const exps = rawNodes.filter((n) => n.type === 'exp');
    const delivs = rawNodes.filter((n) => n.type === 'deliv');

    const positioned: Node<GraphNodeData>[] = [];
    claims.forEach((n, i) => {
      positioned.push({ ...n, position: { x: 40, y: 40 + i * (CLAIM_H + 28) } });
    });
    exps.forEach((n, i) => {
      positioned.push({ ...n, position: { x: 410, y: 40 + i * (EXP_H + 24) } });
    });
    delivs.forEach((n, i) => {
      positioned.push({ ...n, position: { x: 780, y: 40 + i * (DELIV_H + 24) } });
    });
    return positioned;
  }

  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'LR', ranksep: 78, nodesep: 30, marginx: 36, marginy: 36 });

  const dim = (t?: string) =>
    t === 'claim'
      ? { w: CLAIM_W, h: CLAIM_H }
      : t === 'deliv'
        ? { w: DELIV_W, h: DELIV_H }
        : { w: EXP_W, h: EXP_H };

  for (const n of rawNodes) {
    const d = dim(n.type);
    g.setNode(n.id, { width: d.w, height: d.h });
  }
  for (const e of rawEdges) g.setEdge(e.source, e.target);
  dagre.layout(g);

  return rawNodes.map((n) => {
    const p = g.node(n.id);
    const d = dim(n.type);
    return { ...n, position: { x: p.x - d.w / 2, y: p.y - d.h / 2 } };
  });
}

export function StorylinePaperView({
  projectName,
  nodes,
  activeNodeId,
  gpu,
  paper,
  paperLoading,
  aliases,
  onRefresh,
  onOpenSettings,
  onOpenPaperBrief,
  onSelectNode,
  onOpenOverview,
  onOpenCharts,
  onNewBranch,
}: StorylinePaperViewProps) {
  const [subView, setSubViewState] = useState<'dag' | 'matrix' | 'preview'>(
    () => loadProjectUiState(projectName).storylineSubView || 'dag',
  );
  const [dagMode, setDagModeState] = useState<'storyline' | 'evolution'>(
    () => loadProjectUiState(projectName).storylineDagMode || 'storyline',
  );
  const setSubView = useCallback(
    (v: 'dag' | 'matrix' | 'preview') => {
      setSubViewState(v);
      patchProjectUiState(projectName, { storylineSubView: v });
    },
    [projectName],
  );
  const setDagMode = useCallback(
    (m: 'storyline' | 'evolution') => {
      setDagModeState(m);
      patchProjectUiState(projectName, { storylineDagMode: m });
    },
    [projectName],
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [savedPos, setSavedPos] = useState<Record<string, { x: number; y: number }>>(() =>
    loadSavedPos(projectName, loadProjectUiState(projectName).storylineDagMode || 'storyline'),
  );

  // Add Claim modal/bar
  const [addingClaim, setAddingClaim] = useState(false);
  const [newClaimId, setNewClaimId] = useState('');
  const [newClaimTitle, setNewClaimTitle] = useState('');
  const [newClaimSection, setNewClaimSection] = useState('');
  const [newClaimNode, setNewClaimNode] = useState(activeNodeId || '');

  // Scoped Brief copy feedback
  const [briefCopiedId, setBriefCopiedId] = useState<string | null>(null);
  const [briefBusy, setBriefBusy] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  // PDF / Figure Preview state
  const [previewMode, setPreviewMode] = useState<'pdf' | 'figures'>('pdf');
  const [selectedPdfIdx, setSelectedPdfIdx] = useState(0);
  const [lightboxItem, setLightboxItem] = useState<{
    name: string;
    url: string;
    isPdf: boolean;
  } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  useEffect(() => {
    setSavedPos(loadSavedPos(projectName, dagMode));
    setSelectedId(null);
  }, [projectName, dagMode]);

  const claims: PaperClaim[] = paper?.claims || [];
  const deliverables: PaperDeliverable[] = paper?.deliverables || [];
  const links: PaperLink[] = paper?.links || [];
  const pdfs = paper?.pdfs || [];
  const activePdf = pdfs[Math.min(selectedPdfIdx, Math.max(0, pdfs.length - 1))] || null;
  const staleCount = paper?.stale_count ?? deliverables.filter((d) => d.staleness === 'stale').length;

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const liveGpuNodeId = gpu?.data?.node_id || null;
  const liveWorker = gpu?.data?.workers?.[0] || null;
  const gpuProgressText = liveWorker
    ? `${liveWorker.step ?? 0}/${liveWorker.total_steps}${liveWorker.eta ? ` · ${liveWorker.eta}` : ''}`
    : gpu?.data?.eta || undefined;

  // Persist helper: bind claim <-> exp
  const bindClaimToNode = useCallback(
    async (claimId: string, nodeId: string, unlink = false) => {
      const next = claims.map((c) => {
        if (c.id !== claimId) return c;
        const set = new Set(c.node_ids);
        if (unlink) set.delete(nodeId);
        else set.add(nodeId);
        return { ...c, node_ids: Array.from(set) };
      });
      await savePaperClaims(next);
      onRefresh();
    },
    [claims, onRefresh],
  );

  // Persist helper: bind exp -> deliverable (auto-creates/updates PaperLink)
  const bindNodeToDeliverable = useCallback(
    async (deliv: PaperDeliverable, nodeId: string, unlink = false) => {
      const next = [...links];
      const existingIdx = deliv.manual_index;
      if (existingIdx != null && next[existingIdx]) {
        const cur = next[existingIdx];
        const ids = new Set<string>([
          ...(cur.node_id ? [cur.node_id] : []),
          ...(cur.node_ids || []),
        ]);
        if (unlink) ids.delete(nodeId);
        else ids.add(nodeId);
        const arr = Array.from(ids);
        next[existingIdx] = {
          ...cur,
          node_id: arr[0] || '',
          node_ids: arr,
        };
      } else if (!unlink) {
        next.push({
          target: deliv.target,
          kind: deliv.kind,
          label: deliv.label,
          file: deliv.file,
          node_id: nodeId,
          node_ids: [nodeId],
          claim_ids: deliv.claim_ids || [],
          note: deliv.note || '',
        });
      }
      await savePaperLinks(next);
      onRefresh();
    },
    [links, onRefresh],
  );

  // Compute lineage set for highlighting when a card is selected
  const lineageSet = useMemo(() => {
    if (!selectedId) return null;
    const set = new Set<string>([selectedId]);
    if (selectedId.startsWith('claim::')) {
      const cid = selectedId.slice(7);
      const cl = claims.find((c) => c.id === cid);
      for (const nid of cl?.node_ids || []) {
        set.add(`exp::${nid}`);
        for (const d of deliverables) {
          if (d.node_ids.includes(nid)) set.add(`deliv::${d.id}`);
        }
      }
    } else if (selectedId.startsWith('exp::')) {
      const nid = selectedId.slice(5);
      for (const cl of claims) {
        if (cl.node_ids.includes(nid)) set.add(`claim::${cl.id}`);
      }
      for (const d of deliverables) {
        if (d.node_ids.includes(nid)) set.add(`deliv::${d.id}`);
      }
      // Also walk parent/child in evolution mode
      if (dagMode === 'evolution') {
        let cur = nodeMap.get(nid);
        while (cur?.parent) {
          set.add(`exp::${cur.parent}`);
          cur = nodeMap.get(cur.parent);
        }
        const q = [nid];
        while (q.length) {
          const pid = q.shift()!;
          for (const n of nodes) {
            if (n.parent === pid && !set.has(`exp::${n.id}`)) {
              set.add(`exp::${n.id}`);
              q.push(n.id);
            }
          }
        }
      }
    } else if (selectedId.startsWith('deliv::')) {
      const did = selectedId.slice(7);
      const d = deliverables.find((x) => x.id === did);
      for (const nid of d?.node_ids || []) {
        set.add(`exp::${nid}`);
        for (const cl of claims) {
          if (cl.node_ids.includes(nid)) set.add(`claim::${cl.id}`);
        }
      }
    }
    return set;
  }, [selectedId, claims, deliverables, dagMode, nodeMap, nodes]);

  const { computedNodes, computedEdges } = useMemo(() => {
    const rawNodes: Node<GraphNodeData>[] = [];
    const rawEdges: Edge[] = [];

    if (dagMode === 'storyline') {
      // Column 1: Claims
      for (const cl of claims) {
        const id = `claim::${cl.id}`;
        rawNodes.push({
          id,
          type: 'claim',
          position: { x: 0, y: 0 },
          data: {
            kind: 'claim',
            claim: cl,
            isSelected: selectedId === id,
            isDimmed: Boolean(lineageSet && !lineageSet.has(id)),
          },
        });
      }

      // Column 2: Active + bound experiments (prioritize non-dead or bound)
      const boundNodeIds = new Set<string>([
        ...claims.flatMap((c) => c.node_ids),
        ...deliverables.flatMap((d) => d.node_ids),
      ]);
      const shownNodes = nodes.filter(
        (n) => n.status !== 'dead' || boundNodeIds.has(n.id) || n.id === activeNodeId,
      );
      const expList = shownNodes.length > 0 ? shownNodes : nodes;
      for (const n of expList) {
        const id = `exp::${n.id}`;
        rawNodes.push({
          id,
          type: 'exp',
          position: { x: 0, y: 0 },
          data: {
            kind: 'exp',
            node: n,
            isSelected: selectedId === id,
            isDimmed: Boolean(lineageSet && !lineageSet.has(id)),
            isRunningGpu: Boolean(n.id === liveGpuNodeId && (gpu?.data?.workers?.length || 0) > 0),
            gpuProgress: n.id === liveGpuNodeId ? gpuProgressText : undefined,
            primaryMetric: extractPrimaryMetric(n),
          },
        });
      }

      // Column 3: Paper Deliverables (show up to 10 cleanest tables/figures)
      for (const d of deliverables.slice(0, 10)) {
        const id = `deliv::${d.id}`;
        rawNodes.push({
          id,
          type: 'deliv',
          position: { x: 0, y: 0 },
          data: {
            kind: 'deliv',
            deliv: d,
            isSelected: selectedId === id,
            isDimmed: Boolean(lineageSet && !lineageSet.has(id)),
          },
        });
      }

      const expIdSet = new Set(expList.map((n) => n.id));
      // Claim -> Experiment edges
      for (const cl of claims) {
        const src = `claim::${cl.id}`;
        for (const nid of cl.node_ids) {
          if (!expIdSet.has(nid)) continue;
          const tgt = `exp::${nid}`;
          const lit = !lineageSet || (lineageSet.has(src) && lineageSet.has(tgt));
          rawEdges.push({
            id: `ce::${cl.id}::${nid}`,
            source: src,
            target: tgt,
            type: 'smoothstep',
            style: {
              stroke: lit && lineageSet ? 'var(--accent)' : 'var(--line-strong)',
              strokeWidth: lit && lineageSet ? 2 : 1.5,
              opacity: lit ? 1 : 0.25,
            },
            markerEnd: {
              type: MarkerType.ArrowClosed,
              width: 13,
              height: 13,
              color: lit && lineageSet ? '#1C74DD' : '#CBD5E1',
            },
          });
        }
      }

      // Experiment -> Paper Deliverable edges (highlight STALE in amber!)
      for (const d of deliverables.slice(0, 10)) {
        const tgt = `deliv::${d.id}`;
        const isStale = d.staleness === 'stale';
        const isRunning = d.staleness === 'running';
        for (const nid of d.node_ids) {
          if (!expIdSet.has(nid)) continue;
          const src = `exp::${nid}`;
          const lit = !lineageSet || (lineageSet.has(src) && lineageSet.has(tgt));
          rawEdges.push({
            id: `ed::${nid}::${d.id}`,
            source: src,
            target: tgt,
            type: 'smoothstep',
            className: isRunning || isStale ? 'edge-flowing' : undefined,
            style: {
              stroke: isStale
                ? 'var(--orange)'
                : lit && lineageSet
                  ? 'var(--accent)'
                  : '#93C5FD',
              strokeWidth: isStale || (lit && lineageSet) ? 2 : 1.5,
              strokeDasharray: isStale ? '6 4' : undefined,
              opacity: lit ? 1 : 0.22,
            },
            markerEnd: {
              type: MarkerType.ArrowClosed,
              width: 13,
              height: 13,
              color: isStale ? '#D97706' : '#1C74DD',
            },
          });
        }
      }
    } else {
      // Evolution mode: all research versions + parent edges + bound deliverables
      const ids = new Set(nodes.map((n) => n.id));
      for (const n of nodes) {
        const id = `exp::${n.id}`;
        rawNodes.push({
          id,
          type: 'exp',
          position: { x: 0, y: 0 },
          data: {
            kind: 'exp',
            node: n,
            isSelected: selectedId === id,
            isDimmed: Boolean(lineageSet && !lineageSet.has(id)),
            isRunningGpu: Boolean(n.id === liveGpuNodeId && (gpu?.data?.workers?.length || 0) > 0),
            gpuProgress: n.id === liveGpuNodeId ? gpuProgressText : undefined,
            primaryMetric: extractPrimaryMetric(n),
          },
        });
        if (n.parent && ids.has(n.parent)) {
          const src = `exp::${n.parent}`;
          const lit = !lineageSet || (lineageSet.has(src) && lineageSet.has(id));
          rawEdges.push({
            id: `ev::${n.parent}::${n.id}`,
            source: src,
            target: id,
            type: 'smoothstep',
            className: n.status === 'bet' && n.id === liveGpuNodeId ? 'edge-flowing' : undefined,
            style: {
              stroke: lit && lineageSet ? 'var(--accent)' : 'var(--line-strong)',
              strokeWidth: lit && lineageSet ? 2 : 1.5,
              opacity: lit ? 1 : 0.25,
            },
            markerEnd: { type: MarkerType.ArrowClosed, width: 13, height: 13, color: '#CBD5E1' },
          });
        }
      }
      for (const d of deliverables.filter((x) => x.node_ids.length > 0)) {
        const tgt = `deliv::${d.id}`;
        rawNodes.push({
          id: tgt,
          type: 'deliv',
          position: { x: 0, y: 0 },
          data: {
            kind: 'deliv',
            deliv: d,
            isSelected: selectedId === tgt,
            isDimmed: Boolean(lineageSet && !lineageSet.has(tgt)),
          },
        });
        for (const nid of d.node_ids) {
          if (!ids.has(nid)) continue;
          const isStale = d.staleness === 'stale';
          rawEdges.push({
            id: `ed::${nid}::${d.id}`,
            source: `exp::${nid}`,
            target: tgt,
            type: 'smoothstep',
            className: isStale ? 'edge-flowing' : undefined,
            style: {
              stroke: isStale ? 'var(--orange)' : '#93C5FD',
              strokeWidth: isStale ? 2 : 1.5,
              strokeDasharray: '5 4',
            },
            markerEnd: {
              type: MarkerType.ArrowClosed,
              width: 12,
              height: 12,
              color: isStale ? '#D97706' : '#1C74DD',
            },
          });
        }
      }
    }

    const laid = layoutGraph(rawNodes, rawEdges, dagMode);
    const merged = laid.map((n) => (savedPos[n.id] ? { ...n, position: savedPos[n.id] } : n));
    return { computedNodes: merged, computedEdges: rawEdges };
  }, [
    dagMode,
    claims,
    nodes,
    deliverables,
    activeNodeId,
    selectedId,
    lineageSet,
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

  // Direct Drag-to-Wire handler on the canvas!
  const handleConnect = useCallback(
    async (conn: Connection) => {
      if (!conn.source || !conn.target) return;
      if (conn.source.startsWith('claim::') && conn.target.startsWith('exp::')) {
        await bindClaimToNode(conn.source.slice(7), conn.target.slice(5), false);
      } else if (conn.source.startsWith('exp::') && conn.target.startsWith('deliv::')) {
        const deliv = deliverables.find((d) => d.id === conn.target!.slice(7));
        if (deliv) await bindNodeToDeliverable(deliv, conn.source.slice(5), false);
      }
    },
    [bindClaimToNode, bindNodeToDeliverable, deliverables],
  );

  const handleNodeDragStop = useCallback(
    (_: unknown, node: Node) => {
      setSavedPos((prev) => {
        const next = {
          ...prev,
          [node.id]: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
        };
        savePos(projectName, dagMode, next);
        return next;
      });
    },
    [projectName, dagMode],
  );

  const handleCopyScopedBrief = async (kind: 'claim' | 'deliverable' | 'node', id: string) => {
    setBriefBusy(true);
    try {
      const res = await fetchScopedBrief(kind, id);
      await navigator.clipboard.writeText(res.markdown);
      setBriefCopiedId(`${kind}:${id}`);
      window.setTimeout(() => setBriefCopiedId(null), 1800);
    } finally {
      setBriefBusy(false);
    }
  };

  const handleAddClaim = async () => {
    if (!newClaimTitle.trim()) return;
    const cid = newClaimId.trim() || `H${claims.length + 1}`;
    const next: PaperClaim[] = [
      ...claims.filter((c) => c.id !== cid),
      {
        id: cid,
        title: newClaimTitle.trim(),
        section: newClaimSection.trim(),
        node_ids: newClaimNode ? [newClaimNode] : [],
        status: 'testing',
        note: '',
      },
    ];
    await savePaperClaims(next);
    setNewClaimId('');
    setNewClaimTitle('');
    setNewClaimSection('');
    setAddingClaim(false);
    onRefresh();
  };

  const handleUpdateClaimStatus = async (claimId: string, status: ClaimStatus) => {
    const next = claims.map((c) => (c.id === claimId ? { ...c, status } : c));
    await savePaperClaims(next);
    onRefresh();
  };

  const handleDeleteClaim = async (claimId: string) => {
    await savePaperClaims(claims.filter((c) => c.id !== claimId));
    setSelectedId(null);
    onRefresh();
  };

  const handleMarkDeliverableSynced = async (deliv: PaperDeliverable) => {
    setSyncingId(deliv.id);
    try {
      await markDeliverableSynced({
        deliverable_id: deliv.id,
        label: deliv.label,
        target: deliv.target,
        file: deliv.file,
        node_ids: deliv.node_ids,
      });
      onRefresh();
    } finally {
      setSyncingId(null);
    }
  };

  const selectedClaim =
    selectedId?.startsWith('claim::')
      ? claims.find((c) => c.id === selectedId.slice(7)) || null
      : null;
  const selectedExp =
    selectedId?.startsWith('exp::')
      ? nodes.find((n) => n.id === selectedId.slice(5)) || null
      : null;
  const selectedDeliv =
    selectedId?.startsWith('deliv::')
      ? deliverables.find((d) => d.id === selectedId.slice(7)) || null
      : null;

  const hasCustomPos = Object.keys(savedPos).length > 0;

  return (
    <div className="flex h-[calc(100vh-56px)] flex-col overflow-hidden bg-surface">
      {/* Unified Top Workspace Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-line bg-surface px-4 py-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <SegmentedControl
            size="sm"
            options={[
              { value: 'dag', label: '依赖画布' },
              { value: 'matrix', label: `证据矩阵 (${deliverables.length})` },
              { value: 'preview', label: `PDF / 插图 (${pdfs.length + (paper?.figures.length || 0)})` },
            ]}
            value={subView}
            onChange={setSubView}
          />

          {subView === 'dag' && (
            <SegmentedControl
              size="sm"
              options={[
                { value: 'storyline', label: '论点主线' },
                { value: 'evolution', label: '版本演化' },
              ]}
              value={dagMode}
              onChange={setDagMode}
            />
          )}

          {staleCount > 0 && (
            <StatusPill tone="orange" pulse className="h-6 text-[12px]">
              {staleCount} 项待回写
            </StatusPill>
          )}
        </div>

        <div className="flex items-center gap-2">
          {subView === 'dag' && hasCustomPos && (
            <button
              type="button"
              onClick={() => {
                setSavedPos({});
                savePos(projectName, dagMode, {});
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-surface px-2.5 text-[12.5px] font-medium text-ink-2 shadow-btn hover:text-ink cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              自动排列
            </button>
          )}

          <button
            type="button"
            onClick={() => setAddingClaim((v) => !v)}
            className="inline-flex h-8 items-center gap-1 rounded-lg bg-surface px-3 text-[12.5px] font-medium text-ink shadow-btn hover:bg-hover cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            新建论点
          </button>

          <button
            type="button"
            onClick={onOpenPaperBrief}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 text-[12.5px] font-medium text-white hover:opacity-90 cursor-pointer"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Paper Brief
          </button>

          {paper?.configured && paper.exists && (
            <button
              type="button"
              onClick={async () => {
                await markPaperSynced(activeNodeId || undefined);
                onRefresh();
              }}
              title="标记当前节点与论文最新提交已对齐"
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-surface px-2.5 text-[12.5px] font-medium text-ink-2 shadow-btn hover:text-ink cursor-pointer"
            >
              <Check className="h-3.5 w-3.5 text-green" />
              对齐提交
            </button>
          )}

          <button
            type="button"
            onClick={onRefresh}
            title="刷新"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-surface text-ink-2 shadow-btn hover:text-ink cursor-pointer"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', paperLoading && 'animate-spin')} />
          </button>
        </div>
      </div>

      {/* Inline Add Hypothesis Bar */}
      <AnimatePresence>
        {addingClaim && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.16 }}
            className="shrink-0 overflow-hidden border-b border-line bg-inset/80 px-4 py-2.5"
          >
            <div className="grid grid-cols-1 gap-2 md:grid-cols-12">
              <input
                type="text"
                value={newClaimId}
                onChange={(e) => setNewClaimId(e.target.value)}
                placeholder={`编号 (默认 H${claims.length + 1})`}
                className="h-8 rounded-md bg-surface px-2.5 font-mono text-[12.5px] shadow-hairline focus:outline-none md:col-span-2"
              />
              <input
                type="text"
                value={newClaimTitle}
                onChange={(e) => setNewClaimTitle(e.target.value)}
                placeholder="核心科学论点 / Hypothesis，如：正交投影在保持精度的同时消除路由坍缩"
                className="h-8 rounded-md bg-surface px-2.5 text-[13px] shadow-hairline focus:outline-none focus:ring-2 focus:ring-accent/30 md:col-span-5"
              />
              <input
                type="text"
                value={newClaimSection}
                onChange={(e) => setNewClaimSection(e.target.value)}
                placeholder="章节 (Sec 4.1)"
                className="h-8 rounded-md bg-surface px-2.5 text-[12.5px] shadow-hairline focus:outline-none md:col-span-2"
              />
              <select
                value={newClaimNode}
                onChange={(e) => setNewClaimNode(e.target.value)}
                className="h-8 rounded-md bg-surface px-2 font-mono text-[12px] shadow-hairline focus:outline-none md:col-span-2"
              >
                <option value="">关联实验节点…</option>
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.id}
                  </option>
                ))}
              </select>
              <div className="flex items-center gap-1.5 md:col-span-1">
                <button
                  type="button"
                  onClick={handleAddClaim}
                  className="h-8 flex-1 rounded-md bg-ink text-[12.5px] font-medium text-white hover:opacity-90 cursor-pointer"
                >
                  添加
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Workspace Area */}
      {subView === 'dag' ? (
        <div className="relative flex-1 overflow-hidden dotted-canvas">
          {/* Column Header Guide Labels in Storyline Mode */}
          {dagMode === 'storyline' && (
            <div className="pointer-events-none absolute top-3 left-4 z-10 flex items-center gap-3">
              <span className="rounded-full bg-surface/90 px-3 py-1 text-[12px] font-medium text-ink-2 shadow-hairline">
                论点 ({claims.length}) → 实验 ({nodes.length}) → 论文图表 ({deliverables.length})
              </span>
              {!paper?.configured && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="pointer-events-auto inline-flex items-center gap-1 rounded-full bg-accent-tint px-3 py-1 text-[12px] font-medium text-accent-ink hover:opacity-90 cursor-pointer"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                  绑定论文目录以自动扫描图表
                </button>
              )}
            </div>
          )}

          <ReactFlow
            key={`${projectName}-${dagMode}`}
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={NODE_TYPES}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={handleConnect}
            onNodeDragStop={handleNodeDragStop}
            onNodeClick={(_, node) => {
              setSelectedId(node.id);
              if (node.id.startsWith('exp::')) onSelectNode(node.id.slice(5));
            }}
            onPaneClick={() => setSelectedId(null)}
            fitView
            fitViewOptions={{ padding: 0.16, maxZoom: 1.0 }}
            minZoom={0.35}
            maxZoom={1.5}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1.1} color="#D8DEE6" />
            <Controls showInteractive={false} position="bottom-left" />
          </ReactFlow>

          {/* Right-Side Slide-Out Agent-Native Inspector */}
          <AnimatePresence>
            {(selectedClaim || selectedExp || selectedDeliv) && (
              <motion.aside
                key={selectedId}
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 24 }}
                transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                className="absolute top-3 right-3 bottom-3 z-30 flex w-[380px] flex-col overflow-hidden rounded-[14px] bg-surface shadow-overlay"
              >
                {selectedClaim ? (
                  <>
                    <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 font-mono text-[12px] text-ink-2">
                          <span className="font-semibold text-ink">{selectedClaim.id}</span>
                          {selectedClaim.section && <span>· {selectedClaim.section}</span>}
                        </div>
                        <h3 className="mt-1 text-[14.5px] font-semibold leading-snug text-ink">
                          {selectedClaim.title}
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedId(null)}
                        className="rounded p-1 text-ink-3 hover:bg-hover hover:text-ink cursor-pointer"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-4 text-[13px]">
                      <div className="space-y-1.5">
                        <div className="text-[12px] font-medium text-ink-3">论点验证状态</div>
                        <div className="flex flex-wrap gap-1.5">
                          {(Object.keys(CLAIM_META) as ClaimStatus[]).map((st) => (
                            <button
                              key={st}
                              type="button"
                              onClick={() => handleUpdateClaimStatus(selectedClaim.id, st)}
                              className={cn(
                                'rounded-full px-2.5 py-1 text-[12px] font-medium transition cursor-pointer',
                                selectedClaim.status === st
                                  ? 'bg-ink text-white'
                                  : 'bg-inset text-ink-2 hover:bg-hover-2',
                              )}
                            >
                              {CLAIM_META[st].label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[12px] font-medium text-ink-3">
                            关联实验证据 ({selectedClaim.node_ids.length})
                          </span>
                          <select
                            value=""
                            onChange={(e) => {
                              if (e.target.value) bindClaimToNode(selectedClaim.id, e.target.value, false);
                            }}
                            className="h-7 rounded-md bg-inset px-2 font-mono text-[12px] text-ink shadow-hairline cursor-pointer"
                          >
                            <option value="">+ 绑定实验…</option>
                            {nodes
                              .filter((n) => !selectedClaim.node_ids.includes(n.id))
                              .map((n) => (
                                <option key={n.id} value={n.id}>
                                  {n.id}
                                </option>
                              ))}
                          </select>
                        </div>

                        {selectedClaim.node_ids.length === 0 ? (
                          <div className="rounded-lg bg-inset px-3 py-3 text-[12.5px] text-ink-3">
                            在画布上从该论点拖线连接到任意实验卡片，或从上方下拉绑定。
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            {selectedClaim.node_ids.map((nid) => {
                              const n = nodeMap.get(nid);
                              const pm = extractPrimaryMetric(n);
                              return (
                                <div
                                  key={nid}
                                  className="flex items-center justify-between gap-2 rounded-lg bg-inset px-3 py-2"
                                >
                                  <button
                                    type="button"
                                    onClick={() => setSelectedId(`exp::${nid}`)}
                                    className="min-w-0 text-left hover:text-accent-ink cursor-pointer"
                                  >
                                    <div className="font-mono text-[12px] font-semibold text-ink">
                                      {nid}
                                    </div>
                                    {pm && (
                                      <div className="font-mono text-[12px] text-ink-2">
                                        {pm.label}: <strong className="text-ink">{pm.value}</strong>
                                      </div>
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => bindClaimToNode(selectedClaim.id, nid, true)}
                                    title="解除绑定"
                                    className="rounded p-1 text-ink-3 hover:text-red cursor-pointer"
                                  >
                                    <Unlink className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 border-t border-line bg-inset/50 px-4 py-3">
                      <button
                        type="button"
                        disabled={briefBusy}
                        onClick={() => handleCopyScopedBrief('claim', selectedClaim.id)}
                        className="flex-1 inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-ink text-[12.5px] font-medium text-white hover:opacity-90 cursor-pointer"
                      >
                        {briefCopiedId === `claim:${selectedClaim.id}` ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-green-tint" />
                            已复制论点包
                          </>
                        ) : (
                          <>
                            <Sparkles className="h-3.5 w-3.5" />
                            复制给 Agent
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteClaim(selectedClaim.id)}
                        title="删除论点"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-surface text-ink-3 shadow-btn hover:text-red cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </>
                ) : selectedExp ? (
                  <>
                    <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[12px] text-ink-2">{selectedExp.id}</span>
                          <StatusPill
                            tone={
                              selectedExp.status === 'dead'
                                ? NODE_STATUS_META.dead.tone
                                : SIGNAL_META[selectedExp.signal].tone
                            }
                            className="h-5 px-2 text-[11.5px]"
                          >
                            {selectedExp.status === 'dead'
                              ? NODE_STATUS_META.dead.label
                              : SIGNAL_META[selectedExp.signal].label}
                          </StatusPill>
                        </div>
                        <h3 className="mt-1 text-[14.5px] font-semibold leading-snug text-ink">
                          {selectedExp.title}
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedId(null)}
                        className="rounded p-1 text-ink-3 hover:bg-hover hover:text-ink cursor-pointer"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-4 text-[13px]">
                      {selectedExp.verdict && (
                        <div className="space-y-1">
                          <div className="text-[12px] font-medium text-ink-3">
                            {selectedExp.status === 'dead' ? '终止原因' : '当前结论'}
                          </div>
                          <p className="leading-relaxed text-ink">{selectedExp.verdict}</p>
                        </div>
                      )}
                      {selectedExp.pass_criteria && (
                        <div className="space-y-1">
                          <div className="text-[12px] font-medium text-ink-3">过关标准</div>
                          <p className="rounded-lg bg-inset px-3 py-2 text-ink">
                            {selectedExp.pass_criteria}
                          </p>
                        </div>
                      )}
                      {selectedExp.metrics.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[12px] font-medium text-ink-3">实测结果</div>
                          <div className="divide-y divide-line-soft rounded-lg border border-line text-[12px]">
                            {selectedExp.metrics.slice(0, 6).map((r, i) => {
                              const specs = (
                                selectedExp.effective_metrics ||
                                selectedExp.metric_specs ||
                                []
                              ).filter((m) => m.in_table);
                              return (
                                <div key={i} className="flex items-center justify-between gap-2 px-3 py-1.5">
                                  <span className={cn('truncate', r.is_ours ? 'font-semibold text-ink' : 'text-ink-2')}>
                                    {armLabel(r.arm, aliases)}
                                  </span>
                                  <span className="shrink-0 font-mono tabular-nums text-ink">
                                    {specs
                                      .slice(0, 2)
                                      .map((sp) => fmtMetricVal(r.values[sp.key], sp) || '—')
                                      .join(' / ')}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 border-t border-line bg-inset/50 px-4 py-3">
                      <button
                        type="button"
                        onClick={() => handleCopyScopedBrief('node', selectedExp.id)}
                        className="flex-1 inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-ink text-[12.5px] font-medium text-white hover:opacity-90 cursor-pointer"
                      >
                        {briefCopiedId === `node:${selectedExp.id}` ? (
                          <>
                            <Check className="h-3.5 w-3.5" />
                            已复制
                          </>
                        ) : (
                          <>
                            <Sparkles className="h-3.5 w-3.5" />
                            复制给 Agent
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenOverview(selectedExp.id)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg bg-surface px-2.5 text-[12.5px] font-medium text-ink shadow-btn hover:bg-hover cursor-pointer"
                      >
                        概览
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenCharts(selectedExp.id)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-surface text-ink-2 shadow-btn hover:text-ink cursor-pointer"
                        title="查看图表"
                      >
                        <LineChart className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onNewBranch(selectedExp.id)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-surface text-ink-2 shadow-btn hover:text-ink cursor-pointer"
                        title="派生新版本分支"
                      >
                        <GitBranch className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </>
                ) : selectedDeliv ? (
                  <>
                    <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[12px] font-medium text-accent-ink">
                            {selectedDeliv.short_name}
                          </span>
                          <StatusPill
                            tone={STALE_META[selectedDeliv.staleness].tone}
                            className="h-5 px-2 text-[11.5px]"
                          >
                            {STALE_META[selectedDeliv.staleness].label}
                          </StatusPill>
                        </div>
                        <h3 className="mt-1 text-[14.5px] font-semibold leading-snug text-ink">
                          {selectedDeliv.caption || selectedDeliv.target}
                        </h3>
                        <div className="mt-1 font-mono text-[12px] text-ink-3">
                          {selectedDeliv.file}
                          {selectedDeliv.label ? ` · \\label{${selectedDeliv.label}}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedId(null)}
                        className="rounded p-1 text-ink-3 hover:bg-hover hover:text-ink cursor-pointer"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-4 text-[13px]">
                      {/* Staleness banner */}
                      {selectedDeliv.staleness === 'stale' && (
                        <div className="flex items-start gap-2 rounded-lg bg-orange-tint px-3 py-2.5 text-[12.5px] text-orange">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                          <span>{selectedDeliv.staleness_reason}</span>
                        </div>
                      )}

                      {/* Bound upstream experiments + live verified numbers */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[12px] font-medium text-ink-3">
                            上游实验来源 ({selectedDeliv.node_ids.length})
                          </span>
                          <select
                            value=""
                            onChange={(e) => {
                              if (e.target.value)
                                bindNodeToDeliverable(selectedDeliv, e.target.value, false);
                            }}
                            className="h-7 rounded-md bg-inset px-2 font-mono text-[12px] text-ink shadow-hairline cursor-pointer"
                          >
                            <option value="">+ 关联实验…</option>
                            {nodes
                              .filter((n) => !selectedDeliv.node_ids.includes(n.id))
                              .map((n) => (
                                <option key={n.id} value={n.id}>
                                  {n.id}
                                </option>
                              ))}
                          </select>
                        </div>

                        {selectedDeliv.node_ids.length === 0 ? (
                          <div className="rounded-lg bg-inset px-3 py-3 text-[12.5px] text-ink-3">
                            在画布上从任意实验卡片拖线连接到该图表，或从上方下拉关联。
                          </div>
                        ) : (
                          selectedDeliv.node_ids.map((nid) => {
                            const n = nodeMap.get(nid);
                            const specs = (n?.effective_metrics || n?.metric_specs || []).filter(
                              (m) => m.in_table,
                            );
                            return (
                              <div key={nid} className="rounded-lg border border-line overflow-hidden">
                                <div className="flex items-center justify-between bg-inset/70 px-3 py-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setSelectedId(`exp::${nid}`)}
                                    className="font-mono text-[12px] font-semibold text-accent-ink hover:underline cursor-pointer"
                                  >
                                    {nid}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => bindNodeToDeliverable(selectedDeliv, nid, true)}
                                    title="解除关联"
                                    className="rounded p-0.5 text-ink-3 hover:text-red cursor-pointer"
                                  >
                                    <Unlink className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                                {n && n.metrics.length > 0 && (
                                  <div className="divide-y divide-line-soft text-[12px]">
                                    {n.metrics.slice(0, 5).map((r, ri) => (
                                      <div
                                        key={ri}
                                        className="flex items-center justify-between gap-2 px-3 py-1.5"
                                      >
                                        <span
                                          className={cn(
                                            'truncate',
                                            r.is_ours ? 'font-semibold text-ink' : 'text-ink-2',
                                          )}
                                        >
                                          {armLabel(r.arm, aliases)}
                                        </span>
                                        <span className="shrink-0 font-mono tabular-nums text-ink">
                                          {specs
                                            .slice(0, 2)
                                            .map((sp) => fmtMetricVal(r.values[sp.key], sp) || '—')
                                            .join(' / ')}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>

                      {activePdf && (
                        <button
                          type="button"
                          onClick={() =>
                            setLightboxItem({ name: activePdf.name, url: activePdf.url, isPdf: true })
                          }
                          className="w-full inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-inset text-[12.5px] font-medium text-ink hover:bg-hover-2 cursor-pointer"
                        >
                          <FileText className="h-3.5 w-3.5 text-ink-2" />
                          预览 {activePdf.name}
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2 border-t border-line bg-inset/50 px-4 py-3">
                      <button
                        type="button"
                        disabled={briefBusy}
                        onClick={() => handleCopyScopedBrief('deliverable', selectedDeliv.id)}
                        className="flex-1 inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-ink text-[12.5px] font-medium text-white hover:opacity-90 cursor-pointer"
                      >
                        {briefCopiedId === `deliverable:${selectedDeliv.id}` ? (
                          <>
                            <Check className="h-3.5 w-3.5" />
                            已复制回写数据包
                          </>
                        ) : (
                          <>
                            <Sparkles className="h-3.5 w-3.5" />
                            复制给写作 Agent
                          </>
                        )}
                      </button>
                      {selectedDeliv.staleness === 'stale' && (
                        <button
                          type="button"
                          disabled={syncingId === selectedDeliv.id}
                          onClick={() => handleMarkDeliverableSynced(selectedDeliv)}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-surface px-3 text-[12.5px] font-medium text-green shadow-btn hover:bg-green-tint/40 cursor-pointer"
                        >
                          <Check className="h-3.5 w-3.5" />
                          已回写
                        </button>
                      )}
                    </div>
                  </>
                ) : null}
              </motion.aside>
            )}
          </AnimatePresence>
        </div>
      ) : subView === 'matrix' ? (
        /* Structured Evidence Matrix View */
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5 animate-fade-up">
          <div className="overflow-hidden rounded-[10px] bg-surface shadow-card">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-line bg-inset/60 text-[12px] font-medium text-ink-2">
                    <th className="px-4 py-2.5">论文图表 / 章节</th>
                    <th className="px-4 py-2.5 w-[170px]">源文件</th>
                    <th className="px-4 py-2.5 w-[210px]">绑定实验节点</th>
                    <th className="px-4 py-2.5 w-[110px]">同步状态</th>
                    <th className="px-4 py-2.5 w-[150px] text-right">Agent 同步</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft text-[13px]">
                  {deliverables.map((d) => {
                    const sm = STALE_META[d.staleness];
                    const copied = briefCopiedId === `deliverable:${d.id}`;
                    return (
                      <tr key={d.id} className="hover:bg-hover/60 transition-colors">
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-ink line-clamp-1">{d.target}</div>
                          <div className="font-mono text-[12px] text-ink-3">
                            {d.label || d.staleness_reason}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[12px] text-ink-2">
                          {d.file || '—'}
                        </td>
                        <td className="px-4 py-2.5">
                          <select
                            value={d.node_ids[0] || ''}
                            onChange={(e) => {
                              if (e.target.value) bindNodeToDeliverable(d, e.target.value, false);
                            }}
                            className="h-7 w-full max-w-[180px] rounded-md bg-inset px-2 font-mono text-[12px] text-ink shadow-hairline cursor-pointer"
                          >
                            <option value="">选择节点…</option>
                            {nodes.map((n) => (
                              <option key={n.id} value={n.id}>
                                {n.id}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusPill tone={sm.tone} pulse={d.staleness === 'stale'} className="h-5 px-2 text-[12px]">
                            {sm.label}
                          </StatusPill>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => handleCopyScopedBrief('deliverable', d.id)}
                            className="inline-flex h-7 items-center gap-1 rounded-md bg-surface px-2.5 text-[12px] font-medium text-ink shadow-btn hover:bg-hover cursor-pointer"
                          >
                            {copied ? (
                              <>
                                <Check className="h-3 w-3 text-green" />
                                已复制
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3 text-ink-2" />
                                复制数据包
                              </>
                            )}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Collapsible Git Commits & Reviews */}
          {paper && (
            <div className="overflow-hidden rounded-[10px] bg-surface shadow-hairline">
              <button
                type="button"
                onClick={() => setHistoryOpen((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-2.5 text-[13px] font-medium text-ink-2 hover:bg-hover/60 cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  {historyOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                  提交历史与审查结论 ({paper.commits.length} 提交 · {paper.reviews.length} 审查)
                </span>
                <span className="font-mono text-[12px] text-ink-3">{paper.head?.sha || ''}</span>
              </button>
              {historyOpen && (
                <div className="grid grid-cols-1 gap-5 border-t border-line p-4 lg:grid-cols-2">
                  <div className="divide-y divide-line-soft rounded-lg border border-line">
                    {paper.commits.map((c) => (
                      <div key={c.sha} className="flex items-center justify-between gap-2 px-3 py-2 text-[12.5px]">
                        <span className="flex items-center gap-2 min-w-0">
                          <GitCommit className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                          <span className="font-mono text-accent-ink">{c.sha}</span>
                          <span className="truncate text-ink">{c.subject}</span>
                        </span>
                        <span className="shrink-0 font-mono text-[12px] text-ink-3">{c.at}</span>
                      </div>
                    ))}
                  </div>
                  <div className="divide-y divide-line-soft rounded-lg border border-line">
                    {paper.reviews.slice(0, 6).map((r, i) => (
                      <div key={i} className="px-3 py-2 space-y-1 text-[12.5px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-ink truncate">{r.topic}</span>
                          <span className="font-mono text-[12px] text-accent-ink">{r.node_id}</span>
                        </div>
                        <p className="line-clamp-2 text-ink-2">{r.takeaway}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        /* Live PDF & Figure Gallery View */
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4 animate-fade-up">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl
              size="sm"
              options={[
                { value: 'pdf', label: `PDF 阅读 (${pdfs.length})` },
                { value: 'figures', label: `插图画廊 (${paper?.figures.length || 0})` },
              ]}
              value={previewMode}
              onChange={setPreviewMode}
            />
            {previewMode === 'pdf' && activePdf && (
              <div className="flex items-center gap-2">
                {pdfs.length > 1 && (
                  <select
                    value={selectedPdfIdx}
                    onChange={(e) => setSelectedPdfIdx(Number(e.target.value))}
                    className="h-8 rounded-lg bg-surface px-2.5 font-mono text-[12px] shadow-btn"
                  >
                    {pdfs.map((p, i) => (
                      <option key={p.path} value={i}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setLightboxItem({ name: activePdf.name, url: activePdf.url, isPdf: true })
                  }
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-surface px-3 text-[12.5px] font-medium text-ink shadow-btn hover:bg-hover cursor-pointer"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                  全屏
                </button>
              </div>
            )}
          </div>

          {previewMode === 'pdf' ? (
            activePdf ? (
              <div className="overflow-hidden rounded-[12px] bg-surface shadow-card">
                <iframe
                  title={activePdf.name}
                  src={`${activePdf.url}#view=FitH`}
                  className="h-[calc(100vh-172px)] w-full border-0 bg-canvas"
                />
              </div>
            ) : (
              <div className="py-16 text-center text-[13.5px] text-ink-3">未找到已编译 PDF</div>
            )
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {(paper?.figures || []).map((fig) => (
                <div
                  key={fig.path}
                  onClick={() =>
                    setLightboxItem({ name: fig.name, url: fig.url, isPdf: fig.is_pdf })
                  }
                  className="group overflow-hidden rounded-[10px] bg-surface shadow-card hover:shadow-raised transition-shadow cursor-pointer"
                >
                  <div className="flex h-40 items-center justify-center overflow-hidden bg-page p-2">
                    {fig.is_image ? (
                      <img
                        src={fig.url}
                        alt={fig.name}
                        loading="lazy"
                        className="max-h-full max-w-full object-contain transition-transform duration-200 group-hover:scale-[1.03]"
                      />
                    ) : (
                      <div className="flex flex-col items-center gap-1.5 text-ink-2">
                        <FileText className="h-7 w-7 text-red/80" />
                        <span className="font-mono text-[12px]">PDF 矢量图</span>
                      </div>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t border-line-soft px-3 py-2">
                    <span className="truncate font-mono text-[12px] font-medium text-ink">
                      {fig.name}
                    </span>
                    <span className="shrink-0 font-mono text-[11.5px] text-ink-3">
                      {fig.updated_at}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Fullscreen PDF / Figure Lightbox */}
      <AnimatePresence>
        {lightboxItem && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setLightboxItem(null)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-6 backdrop-blur-[2px]"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.97 }}
              transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="flex h-[88vh] w-full max-w-[1160px] flex-col overflow-hidden rounded-[14px] bg-surface shadow-overlay"
            >
              <div className="flex items-center justify-between border-b border-line px-5 py-3">
                <span className="font-mono text-[13px] font-medium text-ink">
                  {lightboxItem.name}
                </span>
                <button
                  type="button"
                  onClick={() => setLightboxItem(null)}
                  className="rounded-md p-1 text-ink-3 hover:bg-hover hover:text-ink cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex-1 overflow-auto bg-page p-4 flex items-center justify-center">
                {lightboxItem.isPdf ? (
                  <iframe
                    title={lightboxItem.name}
                    src={`${lightboxItem.url}#view=FitH`}
                    className="h-full w-full rounded-lg border border-line bg-white"
                  />
                ) : (
                  <img
                    src={lightboxItem.url}
                    alt={lightboxItem.name}
                    className="max-h-full max-w-full rounded-lg object-contain shadow-card"
                  />
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
