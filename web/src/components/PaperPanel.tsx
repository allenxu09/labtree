import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  FileText,
  GitCommitHorizontal,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import { fetchBrief, fetchPaper, markPaperSynced, savePaperLinks } from '../api';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import type { PaperLink, PaperOverviewResponse, ResearchNode } from '../types';

interface PaperPanelProps {
  nodes: ResearchNode[];
  activeNode: ResearchNode | null;
  onOpenSettings: () => void;
  onSelectNode: (nodeId: string) => void;
  onStateChanged: () => Promise<void>;
}

const SYNC_STYLE: Record<PaperOverviewResponse['sync'], { label: string; dot: string; box: string; text: string }> = {
  synced: { label: '已对齐', dot: 'bg-[#4e9553]', box: 'bg-[#f1f8f2] border-[#d5e4d9]', text: 'text-[#2b6130]' },
  pending: { label: '待回写', dot: 'bg-[#dfb142]', box: 'bg-[#fffbf0] border-[#f2e2b8]', text: 'text-[#7c580b]' },
  updated: { label: '论文已推进', dot: 'bg-[#1C74DD]', box: 'bg-[#F0F7FF] border-[#D6E8FF]', text: 'text-[#1C74DD]' },
  linked: { label: '已关联', dot: 'bg-[#6B7280]', box: 'bg-[#F8F9FA] border-[#E5E8EB]', text: 'text-[#374151]' },
  untracked: { label: '未配置', dot: 'bg-[#9CA3AF]', box: 'bg-[#F8F9FA] border-[#E5E8EB]', text: 'text-[#6B7280]' },
};

export function PaperPanel({
  nodes,
  activeNode,
  onOpenSettings,
  onSelectNode,
  onStateChanged,
}: PaperPanelProps) {
  const [paper, setPaper] = useState<PaperOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [copiedBrief, setCopiedBrief] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [syncingMark, setSyncingMark] = useState(false);

  const [addingLink, setAddingLink] = useState(false);
  const [newTarget, setNewTarget] = useState('');
  const [newFile, setNewFile] = useState('');
  const [newNodeId, setNewNodeId] = useState(activeNode?.id || '');
  const [newNote, setNewNote] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setPaper(await fetchPaper());
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, activeNode?.id, activeNode?.paper_sha]);

  const handleCopyPaperBrief = async () => {
    const targetId = activeNode?.id || nodes[nodes.length - 1]?.id;
    if (!targetId) return;
    const br = await fetchBrief(targetId, 'paper');
    await navigator.clipboard.writeText(br.markdown);
    setCopiedBrief(true);
    window.setTimeout(() => setCopiedBrief(false), 1800);
  };

  const handleMarkSynced = async () => {
    if (!activeNode) return;
    setSyncingMark(true);
    try {
      await markPaperSynced(activeNode.id);
      await onStateChanged();
      await load();
    } finally {
      setSyncingMark(false);
    }
  };

  const handleAddLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paper || !newTarget.trim()) return;
    const next: PaperLink[] = [
      ...paper.links,
      {
        target: newTarget.trim(),
        file: newFile.trim(),
        node_id: newNodeId,
        note: newNote.trim(),
      },
    ];
    await savePaperLinks(next);
    setNewTarget('');
    setNewFile('');
    setNewNote('');
    setAddingLink(false);
    await load();
  };

  const handleRemoveLink = async (idx: number) => {
    if (!paper) return;
    const next = paper.links.filter((_, i) => i !== idx);
    await savePaperLinks(next);
    await load();
  };

  const copyQuick = async (key: string, val: string) => {
    await navigator.clipboard.writeText(val);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
  };

  if (!paper) {
    return <div className="w-full px-8 py-16 text-center text-[14px] text-[#9CA3AF]">加载论文状态…</div>;
  }

  const st = SYNC_STYLE[paper.sync] || SYNC_STYLE.untracked;
  const nodeTitleMap = new Map(nodes.map((n) => [n.id, n.title]));

  return (
    <div className="w-full px-8 py-6 space-y-6">
      {/* Header & Actions */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <BookOpen className="h-5 w-5 text-[#1C74DD] shrink-0" />
            <h1 className="text-[20px] font-semibold tracking-tight text-[#111827]">论文与实验联动</h1>
            {paper.head?.sha && (
              <span className="rounded-md border border-[#E5E8EB] bg-[#F8F9FA] px-2 py-0.5 font-mono text-[12.5px] text-[#374151]">
                {paper.head.sha}
              </span>
            )}
            {paper.dirty_files.length > 0 && (
              <span className="rounded-md border border-[#F2E2B8] bg-[#FFFBF0] px-2 py-0.5 text-[12px] font-medium text-[#7c580b]">
                {paper.dirty_files.length} 个未提交改动
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeNode && paper.exists && (
              <Button variant="outline" size="sm" onClick={handleCopyPaperBrief}>
                {copiedBrief ? (
                  <Check className="h-3.5 w-3.5 text-[#4e9553]" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 text-[#1C74DD]" />
                )}
                {copiedBrief ? '已复制 Paper Brief' : 'Copy Paper Brief'}
              </Button>
            )}
            {activeNode && paper.head?.sha && paper.sync !== 'synced' && (
              <Button variant="outline" size="sm" disabled={syncingMark} onClick={handleMarkSynced}>
                <Check className="h-3.5 w-3.5" />
                {syncingMark ? '标记中…' : `标记已对齐 ${activeNode.id.split('-')[0]}`}
              </Button>
            )}
            <Button variant="ghost" size="icon" onClick={load} disabled={loading} title="刷新论文仓库状态">
              <RefreshCw className={cn('h-4 w-4 text-[#555555]', loading && 'animate-spin')} />
            </Button>
          </div>
        </div>

        {/* Sync Banner */}
        <div className={cn('flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-[13.5px]', st.box)}>
          <div className="flex items-center gap-2.5 min-w-0">
            <span className={cn('inline-flex items-center gap-1.5 font-semibold shrink-0', st.text)}>
              <span className={cn('h-2 w-2 rounded-full', st.dot)} />
              {st.label}
            </span>
            <span className="text-[#111827]">{paper.sync_note}</span>
          </div>
          {paper.path ? (
            <button
              type="button"
              onClick={() => copyQuick('paper-path', paper.path)}
              className="inline-flex items-center gap-1 font-mono text-[12px] text-[#555555] hover:text-[#111827] cursor-pointer"
              title="点击复制论文仓库路径"
            >
              <span>{paper.path.replace(/^\/Users\/[^/]+/, '~')}</span>
              {copiedKey === 'paper-path' ? (
                <Check className="h-3 w-3 text-[#4e9553]" />
              ) : (
                <Copy className="h-3 w-3 text-[#9CA3AF]" />
              )}
            </button>
          ) : (
            <Button variant="outline" size="sm" onClick={onOpenSettings}>
              <Settings className="h-3.5 w-3.5" />
              配置论文仓库
            </Button>
          )}
        </div>
      </div>

      {/* Section / Table / Figure <-> Experiment Node Mapping */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[15.5px] font-semibold text-[#111827]">章节 / 图表与实验映射</h2>
            <span className="rounded-full bg-[#F3F4F6] px-2 py-0.5 text-[12.5px] font-medium text-[#6B7280] tabular-nums">
              {paper.links.length}
            </span>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setNewNodeId(activeNode?.id || nodes[nodes.length - 1]?.id || '');
              setAddingLink((v) => !v);
            }}
          >
            {addingLink ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
            {addingLink ? '取消' : '添加映射'}
          </Button>
        </div>

        {addingLink && (
          <form
            onSubmit={handleAddLink}
            className="grid grid-cols-1 sm:grid-cols-12 gap-2 rounded-lg border border-[#E5E8EB] bg-[#FAFAFB] p-3 text-[13px]"
          >
            <input
              type="text"
              required
              value={newTarget}
              onChange={(e) => setNewTarget(e.target.value)}
              placeholder="目标位置（如 Table 1 · Main Results）"
              className="sm:col-span-3 h-8 rounded border border-[#E5E8EB] bg-white px-2.5 focus:border-[#1C74DD] focus:outline-none"
            />
            <input
              type="text"
              value={newFile}
              onChange={(e) => setNewFile(e.target.value)}
              placeholder="LaTeX 文件（如 sections/exp.tex）"
              className="sm:col-span-3 h-8 rounded border border-[#E5E8EB] bg-white px-2.5 font-mono text-[12px] focus:border-[#1C74DD] focus:outline-none"
            />
            <select
              value={newNodeId}
              onChange={(e) => setNewNodeId(e.target.value)}
              className="sm:col-span-3 h-8 rounded border border-[#E5E8EB] bg-white px-2 focus:border-[#1C74DD] focus:outline-none"
            >
              <option value="">选择关联节点</option>
              {nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.title}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={newNote}
              onChange={(e) => setNewNote(e.target.value)}
              placeholder="备注（可选）"
              className="sm:col-span-2 h-8 rounded border border-[#E5E8EB] bg-white px-2.5 focus:border-[#1C74DD] focus:outline-none"
            />
            <Button type="submit" size="sm" className="sm:col-span-1 h-8">
              保存
            </Button>
          </form>
        )}

        {paper.links.length > 0 ? (
          <div className="overflow-x-auto rounded-lg border border-[#E5E8EB] bg-white">
            <table className="w-full text-left text-[13.5px]">
              <thead className="border-b border-[#E5E8EB] bg-[#FAFAFB] text-[12.5px] text-[#6B7280]">
                <tr>
                  <th className="py-2 pl-4 pr-3 font-medium">论文章节 / 图表</th>
                  <th className="py-2 pr-3 font-medium">文件</th>
                  <th className="py-2 pr-3 font-medium">对应实验节点</th>
                  <th className="py-2 pr-3 font-medium">说明</th>
                  <th className="w-10 py-2 pr-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0F2F5]">
                {paper.links.map((lk, idx) => (
                  <tr key={`${lk.target}-${idx}`} className="group hover:bg-[#FAFAFB]">
                    <td className="py-2.5 pl-4 pr-3 font-medium text-[#111827]">{lk.target}</td>
                    <td className="py-2.5 pr-3 font-mono text-[12.5px] text-[#555555]">
                      {lk.file || '—'}
                    </td>
                    <td className="py-2.5 pr-3">
                      {lk.node_id ? (
                        <button
                          type="button"
                          onClick={() => onSelectNode(lk.node_id)}
                          className="rounded bg-[#F0F7FF] border border-[#D6E8FF] px-2 py-0.5 text-[12.5px] font-medium text-[#1C74DD] hover:bg-[#E1EFFE] cursor-pointer"
                        >
                          {nodeTitleMap.get(lk.node_id) || lk.node_id}
                        </button>
                      ) : (
                        <span className="text-[#9CA3AF]">—</span>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 text-[#555555]">{lk.note || '—'}</td>
                    <td className="py-2.5 pr-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleRemoveLink(idx)}
                        className="opacity-0 group-hover:opacity-100 text-[#9CA3AF] hover:text-[#c24d46] cursor-pointer"
                        title="移除映射"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-[#E5E8EB] bg-[#FAFAFB] px-5 py-6 text-center text-[13px] text-[#8C939D]">
            暂无章节/图表映射——点击右上角「添加映射」将论文里的 Table / Figure 绑定到对应实验节点，Copy Paper Brief 时会自动带给写作 Agent。
          </div>
        )}
      </section>

      {/* Two-Column Details: Left (PDF + Sections + Figures), Right (Recent Commits + Reviews) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="space-y-5">
          {/* PDFs */}
          {paper.pdfs.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-[14.5px] font-semibold text-[#111827]">最新编译 PDF</h3>
              <div className="divide-y divide-[#F0F2F5] rounded-lg border border-[#E5E8EB] bg-white">
                {paper.pdfs.map((pdf) => (
                  <div key={pdf.path} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="h-4 w-4 text-[#c24d46] shrink-0" />
                      <span className="font-mono font-medium text-[#111827] truncate">{pdf.name}</span>
                      <span className="text-[12px] text-[#8C939D] tabular-nums">{pdf.size_kb} KB</span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 text-[12px] text-[#8C939D] tabular-nums">
                      <span>{pdf.updated_at}</span>
                      <button
                        type="button"
                        onClick={() => copyQuick(`pdf-${pdf.name}`, pdf.path)}
                        className="text-[#1C74DD] hover:underline cursor-pointer"
                      >
                        {copiedKey === `pdf-${pdf.name}` ? '已复制' : '复制路径'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* LaTeX Sections */}
          {paper.sections.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-[14.5px] font-semibold text-[#111827]">LaTeX 源文件与章节</h3>
              <div className="divide-y divide-[#F0F2F5] rounded-lg border border-[#E5E8EB] bg-white">
                {paper.sections.map((sec) => (
                  <div key={sec.file} className="px-4 py-2.5 text-[13px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-medium text-[#111827]">{sec.file}</span>
                      <span className="text-[12px] text-[#8C939D] tabular-nums">{sec.updated_at}</span>
                    </div>
                    {sec.titles.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {sec.titles.map((t) => (
                          <span
                            key={t}
                            className="rounded bg-[#F3F4F6] px-2 py-0.5 text-[12px] text-[#4B5563]"
                          >
                            {t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Figures */}
          {paper.figures.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-[14.5px] font-semibold text-[#111827]">插图资产</h3>
              <div className="divide-y divide-[#F0F2F5] rounded-lg border border-[#E5E8EB] bg-white max-h-60 overflow-y-auto">
                {paper.figures.map((fig) => (
                  <div key={fig.path} className="flex items-center justify-between gap-3 px-4 py-2 text-[13px]">
                    <div className="flex items-center gap-2 min-w-0">
                      <ImageIcon className="h-3.5 w-3.5 text-[#1C74DD] shrink-0" />
                      <span className="font-mono text-[#111827] truncate">{fig.name}</span>
                      <span className="text-[11.5px] text-[#9CA3AF] shrink-0">{fig.dir}</span>
                    </div>
                    <span className="text-[12px] text-[#8C939D] tabular-nums shrink-0">{fig.updated_at}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>

        <div className="space-y-5">
          {/* Recent Git Commits */}
          {paper.commits.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-[14.5px] font-semibold text-[#111827]">最近论文提交</h3>
              <div className="divide-y divide-[#F0F2F5] rounded-lg border border-[#E5E8EB] bg-white">
                {paper.commits.map((c) => (
                  <div key={c.sha} className="flex items-baseline justify-between gap-3 px-4 py-2.5 text-[13px]">
                    <div className="flex items-baseline gap-2 min-w-0">
                      <GitCommitHorizontal className="h-3.5 w-3.5 text-[#9CA3AF] shrink-0 translate-y-0.5" />
                      <span className="font-mono text-[12px] text-[#1C74DD] shrink-0">{c.sha}</span>
                      <span className="text-[#111827] truncate" title={c.subject}>
                        {c.subject}
                      </span>
                    </div>
                    <span className="text-[12px] text-[#8C939D] tabular-nums shrink-0">{c.at}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Cross-Node Review / Debate Log */}
          {paper.reviews.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-[14.5px] font-semibold text-[#111827]">审稿与红队结论</h3>
              <div className="divide-y divide-[#F0F2F5] rounded-lg border border-[#E5E8EB] bg-white">
                {paper.reviews.map((r, i) => (
                  <div key={`${r.node_id}-${i}`} className="px-4 py-3 space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[13px]">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[11.5px] font-medium text-[#4B5563]">
                          {r.by}
                        </span>
                        <span className="font-medium text-[#111827] truncate">{r.topic}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onSelectNode(r.node_id)}
                        className="shrink-0 font-mono text-[11.5px] text-[#1C74DD] hover:underline cursor-pointer"
                      >
                        {r.node_id}
                      </button>
                    </div>
                    <p className="text-[12.5px] leading-relaxed text-[#555555] max-w-[78ch]">
                      {r.takeaway}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
