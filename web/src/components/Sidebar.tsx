import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronsUpDown, Eye, EyeOff, FolderPlus, Plus, RotateCcw, Search } from 'lucide-react';
import { armLabel, regimeLabel } from '../lib/aliases';
import { SWATCH_PALETTE } from '../lib/colors';
import { useHoverReadout } from '../lib/hoverStore';
import { cn } from '../lib/utils';
import { LabTreeLogo } from './LabTreeLogo';
import type {
  AliasGlossary,
  CurveSeries,
  NodeStatus,
  ProjectEntry,
  ResearchNode,
} from '../types';

export type NavView = 'overview' | 'charts' | 'storyline' | 'notes';
export type SeriesMode = 'grouped' | 'seeds';

interface SidebarProps {
  projectName: string;
  projectSubtitle?: string;
  currentRepoPath: string;
  projects: ProjectEntry[];
  onSwitchProject: (path: string) => Promise<void>;
  onOpenNewProject: () => void;
  onOpenNewNode: () => void;
  nodes: ResearchNode[];
  selectedNodeId: string | null;
  onSelectNode: (id: string) => void;
  seriesMode: SeriesMode;
  onSeriesModeChange: (m: SeriesMode) => void;
  series: CurveSeries[];
  hiddenIds: Set<string>;
  onToggleSeries: (id: string) => void;
  onSolo: (id: string) => void;
  hoveredId: string | null;
  onHoverSeries: (id: string | null) => void;
  colorMap: Map<string, string>;
  customColors?: Record<string, string>;
  onChangeSeriesColor?: (id: string, color: string | null) => void;
  aliases?: AliasGlossary;
}

const NODE_DOT: Record<NodeStatus, string> = {
  bet: 'bg-[#4e9553]',
  kept: 'bg-[#1c74dd]',
  dead: 'bg-[#c24d46]',
  parked: 'bg-[#dfb142]',
};

function orderNodes(nodes: ResearchNode[]): ResearchNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const children = new Map<string | null, ResearchNode[]>();
  for (const n of nodes) {
    const p = n.parent && byId.has(n.parent) ? n.parent : null;
    const list = children.get(p) ?? [];
    list.push(n);
    children.set(p, list);
  }
  const out: ResearchNode[] = [];
  const visit = (p: string | null) => {
    for (const c of children.get(p) ?? []) {
      out.push(c);
      visit(c.id);
    }
  };
  visit(null);
  return out;
}

function shortPath(p: string): string {
  return p.replace(/^\/Users\/[^/]+/, '~');
}

function fmtHoverVal(val: number, unit: string): string {
  if (!Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  let s: string;
  if (unit === '%') {
    s = val.toFixed(1);
  } else if (abs >= 1000) {
    s = `${(val / 1000).toFixed(2)}k`;
  } else if (unit === 's' && abs >= 10) {
    s = String(Math.round(val));
  } else if (abs === 0) {
    s = '0';
  } else if (abs < 0.001) {
    s = val.toExponential(2);
  } else if (abs < 0.01) {
    s = val.toFixed(4);
  } else if (abs < 1) {
    s = val.toFixed(3);
  } else {
    s = val.toFixed(2);
  }
  return `${s}${unit}`;
}

interface SeriesListProps {
  seriesMode: SeriesMode;
  onSeriesModeChange: (m: SeriesMode) => void;
  series: CurveSeries[];
  hiddenIds: Set<string>;
  onToggleSeries: (id: string) => void;
  onSolo: (id: string) => void;
  hoveredId: string | null;
  onHoverSeries: (id: string | null) => void;
  colorMap: Map<string, string>;
  customColors?: Record<string, string>;
  onChangeSeriesColor?: (id: string, color: string | null) => void;
  aliases?: AliasGlossary;
}

const SidebarSeriesSection = memo(function SidebarSeriesSection({
  seriesMode,
  onSeriesModeChange,
  series,
  hiddenIds,
  onToggleSeries,
  onSolo,
  hoveredId,
  onHoverSeries,
  colorMap,
  customColors,
  onChangeSeriesColor,
  aliases,
}: SeriesListProps) {
  const [search, setSearch] = useState('');
  const [colorPicker, setColorPicker] = useState<{ id: string; top: number; left: number } | null>(
    null,
  );
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const hoverReadout = useHoverReadout();
  const multiRegime = useMemo(() => new Set(series.map((s) => s.regime)).size > 1, [series]);

  useEffect(() => {
    if (!colorPicker) return;
    const onDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setColorPicker(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setColorPicker(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [colorPicker]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return series;
    return series.filter((s) => {
      const text = `${armLabel(s.arm, aliases)} ${s.display_suffix || ''} ${regimeLabel(s.regime, aliases)} ${s.arm}`.toLowerCase();
      return text.includes(q);
    });
  }, [series, search, aliases]);

  return (
    <div className="flex min-h-0 flex-1 flex-col px-3 pt-4">
      <div className="mb-2.5 flex items-center justify-between px-2">
        <span className="text-[12.5px] font-medium text-[#8C939D]">实验曲线</span>
        <div className="inline-flex rounded-md bg-[#F3F4F6] p-0.5 text-[12px]">
          <button
            type="button"
            onClick={() => onSeriesModeChange('grouped')}
            className={cn(
              'rounded px-2 py-0.5 font-medium transition cursor-pointer',
              seriesMode === 'grouped' ? 'bg-white text-[#111827] shadow-2xs' : 'text-[#6B7280]',
            )}
          >
            均值
          </button>
          <button
            type="button"
            onClick={() => onSeriesModeChange('seeds')}
            className={cn(
              'rounded px-2 py-0.5 font-medium transition cursor-pointer',
              seriesMode === 'seeds' ? 'bg-white text-[#111827] shadow-2xs' : 'text-[#6B7280]',
            )}
          >
            单 Seed
          </button>
        </div>
      </div>

      {/* Live Crosshair Readout Bar when hovering any chart */}
      {hoverReadout ? (
        <div className="mb-2.5 mx-1 flex items-center justify-between rounded-lg border border-[#D6E8FF] bg-[#F0F7FF] px-3 py-1.5 text-[13px] text-[#1C74DD] tabular-nums">
          <span className="truncate font-medium">{hoverReadout.metricLabel}</span>
          <span className="shrink-0 font-semibold">Step {hoverReadout.step}</span>
        </div>
      ) : (
        <div className="relative mb-3 px-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索实验名"
            className="h-9 w-full rounded-lg border border-[#E5E8EB] bg-white pl-9 pr-3 text-[13.5px] text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#1C74DD] focus:outline-none"
          />
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto space-y-0.5 pb-4">
        {filtered.length === 0 ? (
          <div className="py-8 text-center text-[13px] text-[#9CA3AF]">当前版本暂无实验曲线</div>
        ) : (
          filtered.map((s) => {
            const visible = !hiddenIds.has(s.id);
            const hovered = hoveredId === s.id;
            const color = colorMap.get(s.id) || '#528d59';
            const regText = multiRegime && s.regime ? regimeLabel(s.regime, aliases) : '';
            const label = `${armLabel(s.arm, aliases)}${s.display_suffix || ''}`;
            const liveVal = hoverReadout?.values[s.id];

            return (
              <div
                key={s.id}
                role="button"
                tabIndex={0}
                onClick={() => onToggleSeries(s.id)}
                onKeyDown={(e) => {
                  if (e.currentTarget === e.target && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    onToggleSeries(s.id);
                  }
                }}
                onMouseEnter={() => onHoverSeries(s.id)}
                onMouseLeave={() => onHoverSeries(null)}
                title={`${label}${regText ? ` · ${regText}` : ''}`}
                className={cn(
                  'group/series relative flex min-h-[40px] w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer',
                  hovered ? 'bg-[#F3F4F6]' : 'hover:bg-[#F9FAFB]',
                  !visible && 'opacity-45',
                )}
              >
                {visible ? (
                  <Eye className="h-4 w-4 shrink-0 text-[#4B8BF5]" />
                ) : (
                  <EyeOff className="h-4 w-4 shrink-0 text-[#C0C4CC]" />
                )}
                <button
                  type="button"
                  title="点击更改曲线颜色"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!onChangeSeriesColor) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    setColorPicker((cur) =>
                      cur?.id === s.id
                        ? null
                        : {
                            id: s.id,
                            top: Math.min(rect.top - 8, window.innerHeight - 210),
                            left: Math.min(rect.right + 12, window.innerWidth - 220),
                          },
                    );
                  }}
                  className="flex h-5 w-5 -mx-1 shrink-0 items-center justify-center rounded-full hover:bg-black/5 cursor-pointer"
                >
                  <span
                    className="h-3 w-3 rounded-full transition-transform hover:scale-125"
                    style={{ backgroundColor: visible ? color : '#D1D5DB' }}
                  />
                </button>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] text-[#1F2937]">{label}</div>
                  {regText && (
                    <div className="truncate text-[12px] text-[#8C939D]">{regText}</div>
                  )}
                </div>
                <button
                  type="button"
                  title="临时只看此曲线，保留原来的选择"
                  aria-label={`只看 ${label} ${regText}`.trim()}
                  onClick={(e) => { e.stopPropagation(); onSolo(s.id); }}
                  className="absolute right-2 rounded border border-[#D6E8FF] bg-white px-1.5 py-1 text-[12px] text-[#1C74DD] opacity-0 group-hover/series:opacity-100 focus-visible:opacity-100 cursor-pointer"
                >
                  只看
                </button>
                {liveVal !== undefined && (
                  <span
                    className="shrink-0 font-mono font-semibold tabular-nums text-[12.5px]"
                    style={{ color }}
                  >
                    {fmtHoverVal(liveVal, hoverReadout?.unit || '')}
                  </span>
                )}
              </div>
            );
          })
        )}
      </div>

      {colorPicker && onChangeSeriesColor && (() => {
        const curColor = colorMap.get(colorPicker.id) || SWATCH_PALETTE[0];
        const isCustom = Boolean(customColors?.[colorPicker.id]);
        return (
          <div
            ref={pickerRef}
            style={{ top: Math.max(12, colorPicker.top), left: colorPicker.left }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-[70] w-[196px] rounded-xl border border-[#E5E8EB] bg-white p-2.5 shadow-overlay"
          >
            <div className="grid grid-cols-4 gap-2">
              {SWATCH_PALETTE.map((hex) => {
                const active = curColor.toLowerCase() === hex.toLowerCase();
                return (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => {
                      onChangeSeriesColor(colorPicker.id, hex);
                      setColorPicker(null);
                    }}
                    className={cn(
                      'flex h-7 w-7 items-center justify-center rounded-full transition-transform hover:scale-110 cursor-pointer',
                      active && 'ring-2 ring-offset-2 ring-[#111827]',
                    )}
                    style={{ backgroundColor: hex }}
                    title={hex}
                  >
                    {active && <Check className="h-3.5 w-3.5 text-white drop-shadow" />}
                  </button>
                );
              })}
            </div>
            <div className="mt-2.5 flex items-center justify-between border-t border-[#F0F2F5] pt-2">
              <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[#6B7280] cursor-pointer hover:text-[#111827]">
                <input
                  type="color"
                  value={curColor.startsWith('#') ? curColor : '#2563EB'}
                  onChange={(e) => onChangeSeriesColor(colorPicker.id, e.target.value)}
                  className="h-4 w-4 cursor-pointer rounded border-0 bg-transparent p-0"
                />
                <span>自定义</span>
              </label>
              {isCustom && (
                <button
                  type="button"
                  onClick={() => {
                    onChangeSeriesColor(colorPicker.id, null);
                    setColorPicker(null);
                  }}
                  className="inline-flex items-center gap-1 text-[11.5px] text-[#6B7280] hover:text-[#111827] cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  重置
                </button>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
});

export const Sidebar = memo(function Sidebar({
  projectName,
  projectSubtitle,
  currentRepoPath,
  projects,
  onSwitchProject,
  onOpenNewProject,
  onOpenNewNode,
  nodes,
  selectedNodeId,
  onSelectNode,
  seriesMode,
  onSeriesModeChange,
  series,
  hiddenIds,
  onToggleSeries,
  onSolo,
  hoveredId,
  onHoverSeries,
  colorMap,
  customColors,
  onChangeSeriesColor,
  aliases,
}: SidebarProps) {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switchingPath, setSwitchingPath] = useState<string | null>(null);
  const ordered = useMemo(() => orderNodes(nodes), [nodes]);

  const handleSelectProject = async (path: string) => {
    if (path === currentRepoPath) {
      setSwitcherOpen(false);
      return;
    }
    setSwitchingPath(path);
    try {
      await onSwitchProject(path);
      setSwitcherOpen(false);
    } finally {
      setSwitchingPath(null);
    }
  };

  return (
    <aside className="flex h-screen w-[280px] shrink-0 flex-col border-r border-[#E5E8EB] bg-white select-none">
      {/* Brand + Multi-Project Switcher */}
      <div className="relative shrink-0 px-3 pt-2.5 pb-2">
        <button
          type="button"
          onClick={() => setSwitcherOpen((v) => !v)}
          className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-[#F3F4F6] transition-colors cursor-pointer"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <LabTreeLogo className="h-7 w-7 shrink-0" />
            <div className="min-w-0">
              <div className="truncate text-[15.5px] font-semibold tracking-tight text-[#111827] leading-tight">
                {projectName}
              </div>
              {projectSubtitle && (
                <div className="truncate text-[11.5px] text-[#8C939D] leading-tight mt-0.5">
                  {projectSubtitle}
                </div>
              )}
            </div>
          </div>
          <ChevronsUpDown className="h-4 w-4 shrink-0 text-[#9CA3AF]" />
        </button>

        {switcherOpen && (
          <div className="absolute left-3 right-3 top-full z-50 mt-1 rounded-xl border border-[#E5E8EB] bg-white p-1.5 shadow-lg">
            <div className="px-2.5 py-1 text-[11.5px] font-medium text-[#8C939D]">切换科研项目</div>
            <div className="max-h-56 overflow-y-auto space-y-0.5">
              {projects.map((p) => {
                const isCur = p.path === currentRepoPath;
                return (
                  <button
                    key={p.path}
                    type="button"
                    disabled={switchingPath === p.path}
                    onClick={() => handleSelectProject(p.path)}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer',
                      isCur ? 'bg-[#F3F4F6]' : 'hover:bg-[#F9FAFB]',
                    )}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[13.5px] font-medium text-[#111827]">
                          {p.name}
                        </span>
                        <span className="text-[11.5px] text-[#9CA3AF] tabular-nums">
                          {p.node_count} 节点
                        </span>
                      </div>
                      <div className="truncate font-mono text-[11px] text-[#8C939D]">
                        {shortPath(p.path)}
                      </div>
                    </div>
                    {isCur && <Check className="h-4 w-4 shrink-0 text-[#1C74DD]" />}
                  </button>
                );
              })}
            </div>
            <div className="mt-1 border-t border-[#F0F2F5] pt-1">
              <button
                type="button"
                onClick={() => {
                  setSwitcherOpen(false);
                  onOpenNewProject();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium text-[#1C74DD] hover:bg-[#F0F7FF] transition-colors cursor-pointer"
              >
                <FolderPlus className="h-4 w-4" />
                <span>新建科研项目</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Top Section: Evolution Tree */}
      <div className="shrink-0 px-3 pb-4 pt-1">
        <div className="flex items-center justify-between px-2.5 pb-1.5">
          <span className="text-[12.5px] font-medium text-[#8C939D]">版本演化</span>
          <button
            type="button"
            onClick={onOpenNewNode}
            title="新建演化节点"
            className="rounded p-0.5 text-[#8C939D] hover:bg-[#F3F4F6] hover:text-[#111827] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {ordered.length === 0 ? (
          <button
            type="button"
            onClick={onOpenNewNode}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-[#E5E8EB] py-3 text-[13px] text-[#6B7280] hover:border-[#1C74DD] hover:text-[#1C74DD] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>创建第一个版本节点</span>
          </button>
        ) : (
          <nav className="space-y-0.5">
            {ordered.map((n, idx) => {
              const active = n.id === selectedNodeId;
              return (
                <div key={n.id} className="relative">
                  {idx > 0 && n.parent && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-1.5 left-[17px] h-2.5 border-l border-[#E5E8EB]"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => onSelectNode(n.id)}
                    title={`${n.title}${n.benchmark ? ` · ${n.benchmark}` : ''}`}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13.5px] transition-colors cursor-pointer',
                      active
                        ? 'bg-[#F3F4F6] font-medium text-[#111827]'
                        : n.status === 'dead'
                          ? 'text-[#6B7280] hover:bg-[#F9FAFB] hover:text-[#111827]'
                          : 'text-[#374151] hover:bg-[#F9FAFB] hover:text-[#111827]',
                    )}
                  >
                    <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', NODE_DOT[n.status])} />
                    <span className="truncate">{n.title}</span>
                  </button>
                </div>
              );
            })}
          </nav>
        )}
      </div>

      <div className="mx-4 border-t border-[#F0F2F5]" />

      {/* Bottom Section: Experiments List + Live Hover Readout (isolated subscription) */}
      <SidebarSeriesSection
        seriesMode={seriesMode}
        onSeriesModeChange={onSeriesModeChange}
        series={series}
        hiddenIds={hiddenIds}
        onToggleSeries={onToggleSeries}
        onSolo={onSolo}
        hoveredId={hoveredId}
        onHoverSeries={onHoverSeries}
        colorMap={colorMap}
        customColors={customColors}
        onChangeSeriesColor={onChangeSeriesColor}
        aliases={aliases}
      />
    </aside>
  );
});
