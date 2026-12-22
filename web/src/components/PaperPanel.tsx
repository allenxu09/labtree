import { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileSpreadsheet,
  FileText,
  GitCommit,
  Image as ImageIcon,
  Maximize2,
  Plus,
  RefreshCw,
  Settings2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { markPaperSynced, savePaperClaims, savePaperLinks } from '../api';
import { PAPER_SYNC_META, SIGNAL_META } from '../lib/status';
import { cn } from '../lib/utils';
import type {
  PaperArtifact,
  PaperClaim,
  PaperLink,
  PaperOverviewResponse,
  ResearchNode,
} from '../types';
import { SegmentedControl, StatusPill } from './ui/primitives';

interface PaperPanelProps {
  paper: PaperOverviewResponse | null;
  loading: boolean;
  nodes: ResearchNode[];
  activeNode: ResearchNode | null;
  onRefresh: () => void;
  onOpenSettings: () => void;
  onOpenPaperBrief: () => void;
  onSelectNode: (id: string) => void;
}

const CLAIM_STATUS_META: Record<
  PaperClaim['status'],
  { label: string; tone: 'neutral' | 'green' | 'orange'; next: PaperClaim['status'] }
> = {
  draft: { label: '待佐证', tone: 'neutral', next: 'evidenced' },
  evidenced: { label: '已佐证', tone: 'green', next: 'needs_update' },
  needs_update: { label: '待更新', tone: 'orange', next: 'draft' },
};

function primaryMetricText(node: ResearchNode | undefined): string {
  if (!node || !node.metrics || node.metrics.length === 0) return '—';
  const specs = node.effective_metrics || node.metric_specs || [];
  const primary = specs.find((m) => m.primary) || specs.find((m) => m.in_table) || specs[0];
  if (!primary) return '—';
  const ours = node.metrics.find((r) => r.is_ours) || node.metrics[node.metrics.length - 1];
  const val = ours?.values?.[primary.key];
  if (val == null || Number.isNaN(val)) return '—';
  const num =
    primary.unit === '%'
      ? `${val.toFixed(1)}%`
      : Math.abs(val) < 1
        ? val.toFixed(3)
        : val.toFixed(1);
  return `${primary.label.replace(/\s*[↑↓]$/, '')} ${num}`;
}

export function PaperPanel({
  paper,
  loading,
  nodes,
  activeNode,
  onRefresh,
  onOpenSettings,
  onOpenPaperBrief,
  onSelectNode,
}: PaperPanelProps) {
  const [syncingMark, setSyncingMark] = useState(false);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [previewTab, setPreviewTab] = useState<'pdf' | 'figures' | 'outline'>('pdf');
  const [selectedPdfIdx, setSelectedPdfIdx] = useState(0);
  const [lightboxItem, setLightboxItem] = useState<{
    name: string;
    url: string;
    isPdf: boolean;
  } | null>(null);

  // Add Claim form
  const [addingClaim, setAddingClaim] = useState(false);
  const [claimTitle, setClaimTitle] = useState('');
  const [claimSection, setClaimSection] = useState('');
  const [claimNodeId, setClaimNodeId] = useState(activeNode?.id || '');

  // Add Custom Link form
  const [addingLink, setAddingLink] = useState(false);
  const [linkTarget, setLinkTarget] = useState('');
  const [linkKind, setLinkKind] = useState<'table' | 'figure' | 'section'>('table');
  const [linkFile, setLinkFile] = useState('');
  const [linkNodeId, setLinkNodeId] = useState(activeNode?.id || '');

  // Secondary collapsible drawer
  const [historyOpen, setHistoryOpen] = useState(false);

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const copyText = (val: string) => {
    navigator.clipboard.writeText(val);
    setCopiedPath(val);
    setTimeout(() => setCopiedPath(null), 1400);
  };

  if (loading && !paper) {
    return (
      <div className="px-6 py-16 text-center text-[13.5px] text-ink-3">正在载入论文信息…</div>
    );
  }

  if (!paper || !paper.configured || !paper.exists) {
    return (
      <div className="mx-auto max-w-2xl px-6 py-16 text-center">
        <div className="rounded-[14px] bg-surface p-8 shadow-card">
          <BookOpen className="mx-auto h-7 w-7 text-ink-3" />
          <div className="mt-3 text-[15px] font-semibold text-ink">
            {!paper?.configured ? '尚未关联论文仓库' : '论文仓库路径不存在'}
          </div>
          <p className="mt-1.5 text-[13px] text-ink-2">
            配置本地 LaTeX 论文目录后，自动解析章节、图表证据矩阵，并支持直接预览 PDF 与插图。
          </p>
          <button
            type="button"
            onClick={onOpenSettings}
            className="mt-5 inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink px-4 text-[13px] font-medium text-white hover:opacity-90 cursor-pointer"
          >
            <Settings2 className="h-3.5 w-3.5" />
            前往设置配置路径
          </button>
        </div>
      </div>
    );
  }

  const syncMeta = PAPER_SYNC_META[paper.sync] || PAPER_SYNC_META.linked;
  const links = paper.links || [];
  const claims = paper.claims || [];
  const artifacts = paper.artifacts || [];
  const pdfs = paper.pdfs || [];
  const activePdf = pdfs[Math.min(selectedPdfIdx, Math.max(0, pdfs.length - 1))] || null;

  // Build unified evidence rows: merge auto-scanned artifacts with manual links
  type EvidenceRow = {
    rowKey: string;
    target: string;
    kind: 'table' | 'figure' | 'section' | 'claim';
    label: string;
    caption: string;
    file: string;
    nodeId: string;
    manualIndex: number | null;
  };

  const evidenceRows: EvidenceRow[] = [];
  const matchedLinkIndices = new Set<number>();

  artifacts.forEach((art: PaperArtifact) => {
    const matchIdx = links.findIndex(
      (lk) =>
        (art.label && lk.label === art.label) ||
        lk.target.toLowerCase().includes(art.short_name.toLowerCase()) ||
        (art.label && lk.target.includes(art.label)),
    );
    const matched = matchIdx >= 0 ? links[matchIdx] : null;
    if (matchIdx >= 0) matchedLinkIndices.add(matchIdx);
    evidenceRows.push({
      rowKey: `art::${art.id}`,
      target: matched?.target || (art.caption ? `${art.short_name} · ${art.caption}` : art.short_name),
      kind: art.kind,
      label: art.label,
      caption: art.caption,
      file: art.file,
      nodeId: matched?.node_id || '',
      manualIndex: matchIdx >= 0 ? matchIdx : null,
    });
  });

  links.forEach((lk, idx) => {
    if (matchedLinkIndices.has(idx)) return;
    evidenceRows.push({
      rowKey: `lnk::${idx}`,
      target: lk.target,
      kind: lk.kind || 'table',
      label: lk.label || '',
      caption: lk.note || '',
      file: lk.file,
      nodeId: lk.node_id,
      manualIndex: idx,
    });
  });

  const handleBindRow = async (row: EvidenceRow, newNodeId: string) => {
    const next = [...links];
    if (row.manualIndex != null) {
      if (!newNodeId && row.rowKey.startsWith('art::')) {
        next.splice(row.manualIndex, 1);
      } else {
        next[row.manualIndex] = { ...next[row.manualIndex], node_id: newNodeId };
      }
    } else if (newNodeId) {
      next.push({
        target: row.target,
        kind: row.kind,
        label: row.label,
        file: row.file,
        node_id: newNodeId,
        note: '',
      });
    }
    await savePaperLinks(next);
    onRefresh();
  };

  const handleRemoveManualLink = async (manualIndex: number) => {
    const next = links.filter((_, i) => i !== manualIndex);
    await savePaperLinks(next);
    onRefresh();
  };

  const handleAddCustomLink = async () => {
    if (!linkTarget.trim()) return;
    const next: PaperLink[] = [
      ...links,
      {
        target: linkTarget.trim(),
        kind: linkKind,
        label: '',
        file: linkFile.trim(),
        node_id: linkNodeId,
        note: '',
      },
    ];
    await savePaperLinks(next);
    setLinkTarget('');
    setLinkFile('');
    setAddingLink(false);
    onRefresh();
  };

  const handleAddClaim = async () => {
    if (!claimTitle.trim()) return;
    const next: PaperClaim[] = [
      ...claims,
      {
        id: `c-${Date.now().toString(36)}`,
        title: claimTitle.trim(),
        section: claimSection.trim(),
        node_ids: claimNodeId ? [claimNodeId] : [],
        status: 'draft',
        note: '',
      },
    ];
    await savePaperClaims(next);
    setClaimTitle('');
    setClaimSection('');
    setAddingClaim(false);
    onRefresh();
  };

  const handleCycleClaim = async (idx: number) => {
    const next = claims.map((c, i) =>
      i === idx ? { ...c, status: CLAIM_STATUS_META[c.status].next } : c,
    );
    await savePaperClaims(next);
    onRefresh();
  };

  const handleDeleteClaim = async (idx: number) => {
    await savePaperClaims(claims.filter((_, i) => i !== idx));
    onRefresh();
  };

  const handleMarkSynced = async () => {
    setSyncingMark(true);
    try {
      await markPaperSynced(activeNode?.id);
      onRefresh();
    } finally {
      setSyncingMark(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1440px] px-6 py-5 space-y-6 animate-fade-up">
      {/* Top Status & Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-ink">论文主线</h2>
          <StatusPill tone={syncMeta.tone}>{syncMeta.label}</StatusPill>
          {paper.head?.sha && (
            <span className="rounded-md bg-inset px-2 py-0.5 font-mono text-[12px] text-ink-2">
              {paper.head.sha}
            </span>
          )}
          {paper.dirty_files.length > 0 && (
            <span className="rounded-md bg-orange-tint px-2 py-0.5 text-[12px] font-medium text-orange">
              {paper.dirty_files.length} 项未提交改动
            </span>
          )}
          <span className="hidden lg:inline truncate text-[13px] text-ink-2">{paper.sync_note}</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenPaperBrief}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-surface px-3 text-[12.5px] font-medium text-accent-ink shadow-btn hover:bg-accent-tint/50 transition-colors cursor-pointer"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Copy Paper Brief
          </button>
          <button
            type="button"
            onClick={handleMarkSynced}
            disabled={syncingMark}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-surface px-3 text-[12.5px] font-medium text-ink shadow-btn hover:bg-hover transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Check className="h-3.5 w-3.5 text-green" />
            {activeNode ? `对齐 ${activeNode.id.split('-')[0]}` : '标记已对齐'}
          </button>
          <button
            type="button"
            onClick={onRefresh}
            title="刷新"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-surface text-ink-2 shadow-btn hover:text-ink transition-colors cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Section 1: Core Claims / Storyline */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h3 className="text-[14px] font-semibold text-ink">核心论点</h3>
            <span className="rounded-full bg-inset px-2 py-0.5 font-mono text-[12px] text-ink-2 tabular-nums">
              {claims.length}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setAddingClaim((v) => !v)}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-surface px-2.5 text-[12.5px] font-medium text-ink-2 shadow-btn hover:text-ink cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            添加论点
          </button>
        </div>

        <AnimatePresence>
          {addingClaim && (
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.15 }}
              className="grid grid-cols-1 gap-2.5 rounded-[10px] bg-inset p-3 shadow-hairline md:grid-cols-12"
            >
              <input
                type="text"
                value={claimTitle}
                onChange={(e) => setClaimTitle(e.target.value)}
                placeholder="核心主张，如：正交投影在保持任务精度的同时将专家坍缩降至 3% 以下"
                className="h-8 rounded-md bg-surface px-2.5 text-[13px] shadow-hairline focus:outline-none focus:ring-2 focus:ring-accent/30 md:col-span-6"
              />
              <input
                type="text"
                value={claimSection}
                onChange={(e) => setClaimSection(e.target.value)}
                placeholder="对应章节，如：Sec 4.1"
                className="h-8 rounded-md bg-surface px-2.5 text-[13px] shadow-hairline focus:outline-none md:col-span-2"
              />
              <select
                value={claimNodeId}
                onChange={(e) => setClaimNodeId(e.target.value)}
                className="h-8 rounded-md bg-surface px-2.5 text-[13px] shadow-hairline focus:outline-none md:col-span-2"
              >
                <option value="">关联节点…</option>
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.id}
                  </option>
                ))}
              </select>
              <div className="flex items-center gap-1.5 md:col-span-2">
                <button
                  type="button"
                  onClick={handleAddClaim}
                  className="h-8 flex-1 rounded-md bg-ink text-[12.5px] font-medium text-white hover:opacity-90 cursor-pointer"
                >
                  保存
                </button>
                <button
                  type="button"
                  onClick={() => setAddingClaim(false)}
                  className="h-8 rounded-md bg-surface px-2.5 text-[12.5px] text-ink-2 shadow-btn cursor-pointer"
                >
                  取消
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {claims.length > 0 && (
          <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
            {claims.map((cl, idx) => {
              const sm = CLAIM_STATUS_META[cl.status] || CLAIM_STATUS_META.draft;
              return (
                <div
                  key={cl.id}
                  className="group flex items-start justify-between gap-3 rounded-[10px] bg-surface px-4 py-3 shadow-card"
                >
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleCycleClaim(idx)}
                        title="点击切换状态"
                        className="cursor-pointer"
                      >
                        <StatusPill tone={sm.tone} className="h-5 px-2 text-[12px]">
                          {sm.label}
                        </StatusPill>
                      </button>
                      {cl.section && (
                        <span className="font-mono text-[12px] text-ink-2">{cl.section}</span>
                      )}
                      {cl.node_ids.map((nid) => (
                        <button
                          key={nid}
                          type="button"
                          onClick={() => onSelectNode(nid)}
                          className="inline-flex items-center gap-0.5 rounded bg-accent-tint px-1.5 py-0.5 font-mono text-[12px] text-accent-ink hover:underline cursor-pointer"
                        >
                          {nid}
                          <ArrowUpRight className="h-3 w-3" />
                        </button>
                      ))}
                    </div>
                    <div className="text-[13.5px] font-medium leading-snug text-ink">{cl.title}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteClaim(idx)}
                    className="rounded p-1 text-ink-3 opacity-0 group-hover:opacity-100 hover:bg-red-tint hover:text-red transition cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 2: Evidence Matrix (Auto-parsed Tables & Figures ↔ Experiment Nodes) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h3 className="text-[14px] font-semibold text-ink">图表证据矩阵</h3>
            <span className="rounded-full bg-inset px-2 py-0.5 font-mono text-[12px] text-ink-2 tabular-nums">
              {evidenceRows.length}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setAddingLink((v) => !v)}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-surface px-2.5 text-[12.5px] font-medium text-ink-2 shadow-btn hover:text-ink cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            添加映射
          </button>
        </div>

        <AnimatePresence>
          {addingLink && (
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.15 }}
              className="grid grid-cols-1 gap-2.5 rounded-[10px] bg-inset p-3 shadow-hairline md:grid-cols-12"
            >
              <select
                value={linkKind}
                onChange={(e) => setLinkKind(e.target.value as 'table' | 'figure' | 'section')}
                className="h-8 rounded-md bg-surface px-2.5 text-[13px] shadow-hairline focus:outline-none md:col-span-2"
              >
                <option value="table">Table</option>
                <option value="figure">Figure</option>
                <option value="section">Section</option>
              </select>
              <input
                type="text"
                value={linkTarget}
                onChange={(e) => setLinkTarget(e.target.value)}
                placeholder="目标，如：Table 1 · Main Results"
                className="h-8 rounded-md bg-surface px-2.5 text-[13px] shadow-hairline focus:outline-none md:col-span-4"
              />
              <input
                type="text"
                value={linkFile}
                onChange={(e) => setLinkFile(e.target.value)}
                placeholder="文件，如：sections/experiments.tex"
                className="h-8 rounded-md bg-surface px-2.5 font-mono text-[12.5px] shadow-hairline focus:outline-none md:col-span-2"
              />
              <select
                value={linkNodeId}
                onChange={(e) => setLinkNodeId(e.target.value)}
                className="h-8 rounded-md bg-surface px-2.5 text-[13px] shadow-hairline focus:outline-none md:col-span-2"
              >
                <option value="">绑定实验节点…</option>
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.id}
                  </option>
                ))}
              </select>
              <div className="flex items-center gap-1.5 md:col-span-2">
                <button
                  type="button"
                  onClick={handleAddCustomLink}
                  className="h-8 flex-1 rounded-md bg-ink text-[12.5px] font-medium text-white hover:opacity-90 cursor-pointer"
                >
                  保存
                </button>
                <button
                  type="button"
                  onClick={() => setAddingLink(false)}
                  className="h-8 rounded-md bg-surface px-2.5 text-[12.5px] text-ink-2 shadow-btn cursor-pointer"
                >
                  取消
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="overflow-hidden rounded-[10px] bg-surface shadow-card">
          {evidenceRows.length === 0 ? (
            <div className="px-4 py-8 text-center text-[13px] text-ink-3">
              未检测到 LaTeX 图表环境，可点击右上角「添加映射」手动关联。
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-line bg-inset/60 text-[12px] font-medium text-ink-2">
                    <th className="px-4 py-2.5">论文图表 / 章节</th>
                    <th className="px-4 py-2.5 w-[180px]">源文件</th>
                    <th className="px-4 py-2.5 w-[210px]">绑定实验节点</th>
                    <th className="px-4 py-2.5 w-[180px]">核心指标</th>
                    <th className="px-4 py-2.5 w-[110px] text-right">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft text-[13px]">
                  {evidenceRows.map((row) => {
                    const boundNode = row.nodeId ? nodeMap.get(row.nodeId) : undefined;
                    const Icon =
                      row.kind === 'figure'
                        ? ImageIcon
                        : row.kind === 'section'
                          ? BookOpen
                          : FileSpreadsheet;
                    const statePill = !boundNode
                      ? { label: '未绑定', tone: 'neutral' as const }
                      : boundNode.status === 'bet'
                        ? { label: '待更新', tone: 'orange' as const }
                        : SIGNAL_META[boundNode.signal];

                    return (
                      <tr key={row.rowKey} className="group hover:bg-hover/60 transition-colors">
                        <td className="px-4 py-2.5">
                          <div className="flex items-start gap-2.5">
                            <Icon className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
                            <div className="min-w-0">
                              <div className="font-medium text-ink line-clamp-1">{row.target}</div>
                              {row.label && (
                                <div className="font-mono text-[12px] text-ink-3">{row.label}</div>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[12.5px] text-ink-2">
                          {row.file || '—'}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <select
                              value={row.nodeId}
                              onChange={(e) => handleBindRow(row, e.target.value)}
                              className="h-7 w-full max-w-[175px] rounded-md bg-inset px-2 font-mono text-[12px] text-ink shadow-hairline focus:outline-none focus:ring-2 focus:ring-accent/30 cursor-pointer"
                            >
                              <option value="">选择节点…</option>
                              {nodes.map((n) => (
                                <option key={n.id} value={n.id}>
                                  {n.id}
                                </option>
                              ))}
                            </select>
                            {boundNode && (
                              <button
                                type="button"
                                onClick={() => onSelectNode(boundNode.id)}
                                title="跳转到该实验节点"
                                className="rounded p-1 text-ink-3 hover:bg-hover-2 hover:text-accent-ink cursor-pointer"
                              >
                                <ArrowUpRight className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[12.5px] tabular-nums text-ink">
                          {primaryMetricText(boundNode)}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <StatusPill tone={statePill.tone} className="h-5 px-2 text-[12px]">
                              {statePill.label}
                            </StatusPill>
                            {row.manualIndex != null && row.rowKey.startsWith('lnk::') && (
                              <button
                                type="button"
                                onClick={() => handleRemoveManualLink(row.manualIndex!)}
                                className="rounded p-1 text-ink-3 opacity-0 group-hover:opacity-100 hover:text-red cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Section 3: Live PDF Preview / Figure Gallery / Clean Section Outline */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl
            options={[
              { value: 'pdf', label: `PDF 预览 (${pdfs.length})` },
              { value: 'figures', label: `插图画廊 (${paper.figures.length})` },
              { value: 'outline', label: `章节结构 (${paper.sections.length})` },
            ]}
            value={previewTab}
            onChange={setPreviewTab}
          />

          {previewTab === 'pdf' && activePdf && (
            <div className="flex items-center gap-2">
              {pdfs.length > 1 && (
                <select
                  value={selectedPdfIdx}
                  onChange={(e) => setSelectedPdfIdx(Number(e.target.value))}
                  className="h-8 rounded-lg bg-surface px-2.5 font-mono text-[12.5px] text-ink shadow-btn focus:outline-none"
                >
                  {pdfs.map((p, idx) => (
                    <option key={p.path} value={idx}>
                      {p.name} ({p.updated_at})
                    </option>
                  ))}
                </select>
              )}
              <span className="font-mono text-[12px] text-ink-2">
                {activePdf.size_kb} KB · {activePdf.updated_at}
              </span>
              <button
                type="button"
                onClick={() =>
                  setLightboxItem({ name: activePdf.name, url: activePdf.url, isPdf: true })
                }
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-surface px-3 text-[12.5px] font-medium text-ink shadow-btn hover:bg-hover cursor-pointer"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                全屏阅读
              </button>
            </div>
          )}
        </div>

        <AnimatePresence mode="wait">
          {previewTab === 'pdf' && (
            <motion.div
              key="pdf-pane"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16 }}
              className="overflow-hidden rounded-[12px] bg-surface shadow-card"
            >
              {activePdf ? (
                <iframe
                  title={activePdf.name}
                  src={`${activePdf.url}#view=FitH`}
                  className="h-[640px] w-full border-0 bg-canvas"
                />
              ) : (
                <div className="py-16 text-center text-[13.5px] text-ink-3">
                  当前论文目录下未找到已编译 PDF
                </div>
              )}
            </motion.div>
          )}

          {previewTab === 'figures' && (
            <motion.div
              key="figures-pane"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16 }}
            >
              {paper.figures.length === 0 ? (
                <div className="rounded-[12px] bg-surface py-14 text-center text-[13.5px] text-ink-3 shadow-card">
                  未在 `figures/` 目录检测到插图文件
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {paper.figures.map((fig) => (
                    <div
                      key={fig.path}
                      onClick={() =>
                        setLightboxItem({ name: fig.name, url: fig.url, isPdf: fig.is_pdf })
                      }
                      className="group overflow-hidden rounded-[10px] bg-surface shadow-card hover:shadow-raised transition-shadow cursor-pointer"
                    >
                      <div className="flex h-44 items-center justify-center overflow-hidden bg-page p-2">
                        {fig.is_image ? (
                          <img
                            src={fig.url}
                            alt={fig.name}
                            loading="lazy"
                            className="max-h-full max-w-full object-contain transition-transform duration-200 group-hover:scale-[1.03]"
                          />
                        ) : (
                          <div className="flex flex-col items-center gap-2 text-ink-2">
                            <FileText className="h-8 w-8 text-red/80" />
                            <span className="font-mono text-[12px]">PDF 矢量图 · 点击预览</span>
                          </div>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 border-t border-line-soft px-3 py-2.5">
                        <span className="truncate font-mono text-[12.5px] font-medium text-ink">
                          {fig.name}
                        </span>
                        <span className="shrink-0 font-mono text-[12px] text-ink-3">
                          {fig.updated_at}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          )}

          {previewTab === 'outline' && (
            <motion.div
              key="outline-pane"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16 }}
              className="overflow-hidden rounded-[12px] bg-surface shadow-card divide-y divide-line-soft"
            >
              {paper.sections.length === 0 ? (
                <div className="py-14 text-center text-[13.5px] text-ink-3">未扫描到有效章节</div>
              ) : (
                paper.sections.map((sec, i) => (
                  <div
                    key={sec.file}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-hover/50 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-6 font-mono text-[12px] text-ink-3 tabular-nums">
                        {String(i + 1).padStart(2, '0')}
                      </span>
                      <div className="min-w-0">
                        <div className="text-[13.5px] font-medium text-ink truncate">
                          {sec.titles.length > 0 ? sec.titles.join(' · ') : sec.file}
                        </div>
                        <div className="font-mono text-[12px] text-ink-3">{sec.file}</div>
                      </div>
                    </div>
                    <span className="font-mono text-[12px] text-ink-3">{sec.updated_at}</span>
                  </div>
                ))
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </section>

      {/* Secondary Collapsible Footer: Git Commits & Red-Team Notes */}
      <section className="overflow-hidden rounded-[10px] bg-surface shadow-hairline">
        <button
          type="button"
          onClick={() => setHistoryOpen((v) => !v)}
          className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-hover/60 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2 text-[13px] font-medium text-ink-2">
            {historyOpen ? (
              <ChevronDown className="h-4 w-4 text-ink-3" />
            ) : (
              <ChevronRight className="h-4 w-4 text-ink-3" />
            )}
            <span>提交历史与审查记录</span>
            <span className="font-mono text-[12px] text-ink-3">
              ({paper.commits.length} 提交 · {paper.reviews.length} 审查)
            </span>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              copyText(paper.path);
            }}
            className="inline-flex items-center gap-1 font-mono text-[12px] text-ink-3 hover:text-ink cursor-pointer"
          >
            {copiedPath === paper.path ? <Check className="h-3.5 w-3.5 text-green" /> : <Copy className="h-3.5 w-3.5" />}
            {paper.path.replace(/^\/Users\/[^/]+/, '~')}
          </button>
        </button>

        <AnimatePresence>
          {historyOpen && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
              className="overflow-hidden border-t border-line"
            >
              <div className="grid grid-cols-1 gap-6 p-4 lg:grid-cols-2">
                <div className="space-y-2">
                  <div className="text-[12.5px] font-semibold text-ink-2">最近论文提交</div>
                  <div className="divide-y divide-line-soft rounded-lg border border-line">
                    {paper.commits.map((c) => (
                      <div key={c.sha} className="flex items-center justify-between gap-3 px-3 py-2 text-[12.5px]">
                        <div className="flex items-center gap-2 min-w-0">
                          <GitCommit className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                          <span className="font-mono text-accent-ink shrink-0">{c.sha}</span>
                          <span className="truncate text-ink">{c.subject}</span>
                        </div>
                        <span className="shrink-0 font-mono text-[12px] text-ink-3">{c.at}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-[12.5px] font-semibold text-ink-2">审查与红队结论</div>
                  <div className="divide-y divide-line-soft rounded-lg border border-line">
                    {paper.reviews.length === 0 ? (
                      <div className="px-3 py-5 text-center text-[12.5px] text-ink-3">暂无记录</div>
                    ) : (
                      paper.reviews.slice(0, 6).map((rev, idx) => (
                        <div key={idx} className="px-3 py-2.5 space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[12.5px]">
                            <span className="font-medium text-ink truncate">{rev.topic}</span>
                            <button
                              type="button"
                              onClick={() => onSelectNode(rev.node_id)}
                              className="shrink-0 font-mono text-[12px] text-accent-ink hover:underline cursor-pointer"
                            >
                              {rev.node_id}
                            </button>
                          </div>
                          <p className="line-clamp-3 text-[12.5px] leading-relaxed text-ink-2">
                            {rev.takeaway}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </section>

      {/* Fullscreen Figure / PDF Lightbox Modal */}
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
