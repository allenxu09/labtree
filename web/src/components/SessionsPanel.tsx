import { useCallback, useMemo, useState } from 'react';
import { Check, Copy, Plus, RefreshCw, Search, X } from 'lucide-react';
import { fetchSessions, linkNodeSession, unlinkNodeSession } from '../api';
import { cn } from '../lib/utils';
import type { ResearchNode, SessionItem, SessionRecord, SessionsResponse } from '../types';

interface SessionsPanelProps {
  readOnly?: boolean;
  node: ResearchNode;
  onLinked: () => Promise<void>;
}

type RoleFilter = 'all' | 'work' | 'paper' | 'review';

function badgeForRecord(source: string, role: string): { label: string; cls: string } {
  const src = (source || '').toLowerCase();
  if (role === 'paper') {
    return { label: '论文写作', cls: 'bg-[#F5F3FF] text-[#6D28D9] border-[#E4DDFF]' };
  }
  if (src === 'agy' || src === 'antigravity') {
    return { label: 'Antigravity', cls: 'bg-[#F0F7FF] text-[#1C74DD] border-[#D6E8FF]' };
  }
  if (src === 'codex') {
    const isReview = role === 'review' || role.includes('审查');
    return isReview
      ? { label: 'Codex 审查', cls: 'bg-[#FFFBF0] text-[#92620e] border-[#F2E2B8]' }
      : { label: 'Codex', cls: 'bg-[#F5F3FF] text-[#6D28D9] border-[#E4DDFF]' };
  }
  if (src === 'claude') {
    return { label: 'Claude', cls: 'bg-[#f1f8f2] text-[#2b6130] border-[#d5e4d9]' };
  }
  return { label: src ? src.toUpperCase() : 'SESSION', cls: 'bg-[#F3F4F6] text-[#4B5563] border-[#E5E8EB]' };
}

function classifyRole(rec: SessionRecord): 'work' | 'paper' | 'review' {
  if (rec.role === 'paper') return 'paper';
  if (rec.role === 'review') return 'review';
  return 'work';
}

function shortId(id: string): string {
  const stripped = id.replace(/^(antigravity|codex|claude|kimi|pi|kiro):/, '');
  return stripped.slice(0, 12);
}

function formatCreatedAt(ts: string): string {
  if (!ts) return '';
  return ts.replace(/^\d{4}-/, '').replace(/:\d{2}\s*UTC\+8$/, '');
}

export function SessionsPanel({ node, onLinked, readOnly }: SessionsPanelProps) {
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerData, setPickerData] = useState<SessionsResponse | null>(null);
  const [pickerScope, setPickerScope] = useState<'project' | 'all'>('project');
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerLoading, setPickerLoading] = useState(false);

  const [manualId, setManualId] = useState('');
  const [manualTitle, setManualTitle] = useState('');
  const [manualRole, setManualRole] = useState<'work' | 'paper' | 'review'>('work');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const records: SessionRecord[] = useMemo(() => {
    if (node.session_records && node.session_records.length > 0) {
      return node.session_records;
    }
    return (node.sessions || []).map((sid) => ({
      id: sid,
      source: sid.includes(':') ? sid.split(':')[0] : 'other',
      role: 'work',
      title: '',
      created_at: '',
    }));
  }, [node.session_records, node.sessions]);

  const roleCounts = useMemo(() => {
    return {
      all: records.length,
      work: records.filter((r) => classifyRole(r) === 'work').length,
      paper: records.filter((r) => classifyRole(r) === 'paper').length,
      review: records.filter((r) => classifyRole(r) === 'review').length,
    };
  }, [records]);

  const visibleRecords = useMemo(() => {
    if (roleFilter === 'all') return records;
    return records.filter((r) => classifyRole(r) === roleFilter);
  }, [records, roleFilter]);

  const loadPicker = useCallback(async (nextScope: 'project' | 'all') => {
    setPickerLoading(true);
    try {
      setPickerData(await fetchSessions(nextScope));
    } catch {
      // ignore
    } finally {
      setPickerLoading(false);
    }
  }, []);

  const handleTogglePicker = () => {
    const next = !pickerOpen;
    setPickerOpen(next);
    if (next && !pickerData) {
      loadPicker(pickerScope);
    }
  };

  const handleAddFromPicker = async (item: SessionItem) => {
    setBusyId(item.canonical_id);
    try {
      const role = item.kind.includes('审查') ? 'review' : manualRole;
      await linkNodeSession(node.id, item.id, {
        source: item.source,
        role,
        title: item.title,
      });
      await onLinked();
      await loadPicker(pickerScope);
    } finally {
      setBusyId(null);
    }
  };

  const handleManualAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const sid = manualId.trim();
    if (!sid) return;
    setBusyId('manual');
    try {
      await linkNodeSession(node.id, sid, { role: manualRole, title: manualTitle.trim() });
      setManualId('');
      setManualTitle('');
      await onLinked();
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (sid: string) => {
    setBusyId(sid);
    try {
      await unlinkNodeSession(node.id, sid);
      await onLinked();
    } finally {
      setBusyId(null);
    }
  };

  const handleCopy = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1600);
    } catch {
      // ignore
    }
  };

  const pickerFiltered = useMemo(() => {
    const list = pickerData?.sessions || [];
    const q = pickerQuery.trim().toLowerCase();
    return list.filter((item) => {
      if (item.linked_nodes.includes(node.id)) return false;
      if (!q) return true;
      return `${item.title} ${item.id} ${item.kind}`.toLowerCase().includes(q);
    });
  }, [pickerData, pickerQuery, node.id]);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <h2 className="text-[15.5px] font-semibold text-[#111827]">本节点会话记录</h2>
            <span className="rounded-full bg-[#F3F4F6] px-2 py-0.5 text-[12.5px] font-medium text-[#6B7280] tabular-nums">
              {visibleRecords.length}
            </span>
          </div>

          {records.length > 0 && (
            <div className="inline-flex flex-wrap rounded-md border border-[#E5E8EB] bg-[#F8F9FA] p-0.5 text-[12px]">
              {(
                [
                  ['all', `全部 ${roleCounts.all}`],
                  ['work', `实验 ${roleCounts.work}`],
                  ...(roleCounts.paper > 0 ? [['paper', `论文 ${roleCounts.paper}`]] : []),
                  ['review', `审查 ${roleCounts.review}`],
                ] as [RoleFilter, string][]
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setRoleFilter(k)}
                  className={cn(
                    'rounded px-2 py-0.5 transition-colors cursor-pointer tabular-nums',
                    roleFilter === k
                      ? 'bg-white font-medium text-[#111827] shadow-2xs'
                      : 'text-[#6B7280] hover:text-[#111827]',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {!readOnly&&<button
          type="button"
          onClick={handleTogglePicker}
          className={cn(
            'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[12.5px] font-medium transition-colors cursor-pointer',
            pickerOpen
              ? 'border-[#D6E8FF] bg-[#F0F7FF] text-[#1C74DD]'
              : 'border-[#E5E8EB] bg-white text-[#374151] hover:bg-[#F9FAFB]',
          )}
        >
          {pickerOpen ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          <span>{pickerOpen ? '收起补录' : '补录会话'}</span>
        </button>}
      </div>

      {/* Strictly recorded sessions for THIS node ONLY + live running status */}
      {visibleRecords.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line-strong bg-inset p-5 text-center text-[13.5px] text-ink-2">
          {records.length === 0 ? (
            readOnly?'本节点没有关联会话。':'本节点还没有关联会话。可用「补录会话」添加已有记录。'
          ) : (
            '当前角色筛选下无会话记录'
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-[#E5E8EB] bg-white divide-y divide-[#F0F2F5]">
          {visibleRecords.map((rec) => {
            const bm = badgeForRecord(rec.source, rec.role);
            const isRunning = rec.run_state === 'running';
            return (
              <div
                key={rec.id}
                className="group flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 hover:bg-[#FAFAFB] transition-colors"
              >
                <div className="min-w-0 flex-auto flex flex-wrap items-center gap-2.5">
                  <span
                    className={cn(
                      'shrink-0 rounded border px-1.5 py-0.5 text-[11.5px] font-medium leading-none',
                      bm.cls,
                    )}
                  >
                    {bm.label}
                  </span>
                  {isRunning && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#edf7f0] px-2 py-0.5 text-[11px] font-medium text-[#1f6f3d]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#4e9553] animate-pulse" />
                      运行中
                    </span>
                  )}
                  {rec.archived && !isRunning && (
                    <span className="shrink-0 rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[11px] text-[#8C939D]">
                      归档
                    </span>
                  )}
                  <span
                    className="wrap-anywhere text-[13.5px] font-medium text-[#111827]"
                    title={rec.title || rec.id}
                  >
                    {rec.title || rec.id}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-3 text-[12px] text-[#8C939D] tabular-nums">
                  {rec.created_at && <span>{formatCreatedAt(rec.created_at)}</span>}
                  <button
                    type="button"
                    onClick={() => handleCopy(rec.id)}
                    className="inline-flex items-center gap-1 font-mono hover:text-[#1C74DD] cursor-pointer"
                    title={`点击复制完整 ID: ${rec.id}`}
                  >
                    <span>{shortId(rec.id)}</span>
                    {copiedId === rec.id ? (
                      <Check className="h-3 w-3 text-[#4e9553]" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>
                  {!readOnly&&<button
                    type="button"
                    disabled={busyId === rec.id}
                    onClick={() => handleRemove(rec.id)}
                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-[#9CA3AF] hover:text-[#c24d46] transition-opacity cursor-pointer"
                    title="从本节点移除记录"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Optional On-Demand Backfill Drawer */}
      {!readOnly && pickerOpen && (
        <div className="rounded-lg border border-[#E5E8EB] bg-[#FAFAFB] p-4 space-y-3">
          <form onSubmit={handleManualAdd} className="flex flex-wrap items-center gap-2">
            <select
              aria-label="会话角色"
              value={manualRole}
              onChange={(e) => setManualRole(e.target.value as 'work' | 'paper' | 'review')}
              className="h-8 rounded-md border border-[#E5E8EB] bg-white px-2 text-[12.5px] text-[#374151] focus:border-[#1C74DD] focus:outline-none"
            >
              <option value="work">实验</option>
              <option value="paper">论文</option>
              <option value="review">独立审查</option>
            </select>
            <input
              type="text"
              aria-label="会话 ID"
              value={manualId}
              onChange={(e) => setManualId(e.target.value)}
              placeholder="粘贴完整会话 ID"
              className="h-8 flex-1 min-w-[200px] rounded-md border border-[#E5E8EB] bg-white px-2.5 font-mono text-[12.5px] text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#1C74DD] focus:outline-none"
            />
            <input
              type="text"
              aria-label="会话说明"
              value={manualTitle}
              onChange={(e) => setManualTitle(e.target.value)}
              placeholder="简短说明（可选，留空自动查标题）"
              className="h-8 flex-1 min-w-[160px] rounded-md border border-[#E5E8EB] bg-white px-2.5 text-[12.5px] text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#1C74DD] focus:outline-none"
            />
            <button
              type="submit"
              disabled={!manualId.trim() || busyId === 'manual'}
              className="h-8 rounded-md bg-[#111827] px-3 text-[12.5px] font-medium text-white hover:bg-[#1F2937] disabled:opacity-40 cursor-pointer"
            >
              添加
            </button>
          </form>

          <div className="pt-2 border-t border-[#E5E8EB] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative flex-1 max-w-xs">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9CA3AF]" />
                <input
                  type="text"
                  aria-label="搜索历史会话"
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder="从本机历史挑选补录…"
                  className="h-7 w-full rounded border border-[#E5E8EB] bg-white pl-7 pr-2.5 text-[12.5px] text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#1C74DD] focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const next = pickerScope === 'project' ? 'all' : 'project';
                    setPickerScope(next);
                    loadPicker(next);
                  }}
                  className="rounded border border-[#E5E8EB] bg-white px-2 py-0.5 text-[12px] text-[#555555] hover:bg-[#F3F4F6] cursor-pointer"
                >
                  {pickerScope === 'all' ? '全部本机' : '仅本项目目录'}
                </button>
                <button
                  type="button"
                  onClick={() => loadPicker(pickerScope)}
                  disabled={pickerLoading}
                  className="rounded border border-[#E5E8EB] bg-white p-1 text-[#555555] hover:bg-[#F3F4F6] cursor-pointer"
                  title="刷新"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', pickerLoading && 'animate-spin')} />
                </button>
              </div>
            </div>

            <div className="max-h-56 overflow-y-auto rounded-md border border-[#E5E8EB] bg-white divide-y divide-[#F5F5F5]">
              {pickerLoading && !pickerData ? (
                <div className="py-5 text-center text-[12.5px] text-[#9CA3AF]">载入中…</div>
              ) : pickerFiltered.length === 0 ? (
                <div className="py-5 text-center text-[12.5px] text-[#9CA3AF]">无未登记的候选会话</div>
              ) : (
                pickerFiltered.slice(0, 25).map((item) => {
                  const bm = badgeForRecord(item.source, item.kind);
                  return (
                    <div
                      key={item.canonical_id}
                      className="flex items-center justify-between gap-3 px-3 py-2 text-[12.5px] hover:bg-[#FAFAFB]"
                    >
                      <div className="min-w-0 flex-1 flex items-center gap-2">
                        <span
                          className={cn(
                            'shrink-0 rounded border px-1.5 py-0.5 text-[11px] font-medium leading-none',
                            bm.cls,
                          )}
                        >
                          {bm.label}
                        </span>
                        <span className="truncate text-[#111827]" title={item.title}>
                          {item.title}
                        </span>
                        <span className="shrink-0 text-[11.5px] text-[#9CA3AF] tabular-nums">
                          {item.updated_at}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={busyId === item.canonical_id}
                        onClick={() => handleAddFromPicker(item)}
                        className="shrink-0 rounded border border-[#E5E8EB] bg-white px-2 py-0.5 text-[12px] text-[#1C74DD] hover:bg-[#F0F7FF] cursor-pointer"
                      >
                        + 补录
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
