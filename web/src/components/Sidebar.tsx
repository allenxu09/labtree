import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Eye, EyeOff, Plus, RotateCcw, Search } from 'lucide-react';
import { armLabel, regimeLabel } from '../lib/aliases';
import { SWATCH_PALETTE } from '../lib/colors';
import { useHoverReadout } from '../lib/hoverStore';
import { cn } from '../lib/utils';
import type {
  AliasGlossary,
  CurveSeries,
  NodeStatus,
  ResearchNode,
} from '../types';

export type NavView = 'runs' | 'evaluations' | 'compute' | 'artifacts' | 'conversation' | 'settings' | 'new-mission' | 'dispatch' | 'pulse' | 'logs' | 'tasks' | 'explore' | 'compare' | 'overview' | 'charts' | 'storyline' | 'notes';
export type SeriesMode = 'grouped' | 'seeds';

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

export const SidebarSeriesSection = memo(function SidebarSeriesSection({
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
    <div className="flex min-h-0 flex-1 flex-col pt-3">
      <div className="mb-2.5 flex items-center justify-between px-1.5">
        <span className="text-[13px] font-medium text-ink-3">实验曲线</span>
        <div className="inline-flex rounded-md bg-hover-2 p-0.5 text-[12px]">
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
        <div className="relative mb-2 px-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索实验名"
            className="h-8 w-full rounded-md border border-line bg-white pl-9 pr-3 text-[13.5px] text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#1C74DD] focus:outline-none"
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
                  'group/series relative flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-left transition-colors cursor-pointer',
                  hovered ? 'bg-[#F3F4F6]' : 'hover:bg-hover',
                  !visible && 'opacity-45',
                )}
              >
                {visible ? (
                  <Eye className="h-4 w-4 shrink-0 text-ink-3" />
                ) : (
                  <EyeOff className="h-4 w-4 shrink-0 text-ink-3" />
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
                    <div className="truncate text-[12px] text-ink-3">{regText}</div>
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
                    className="shrink-0 font-mono font-semibold tabular-nums text-[13px]"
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
              <label className="inline-flex items-center gap-1.5 text-xs text-[#6B7280] cursor-pointer hover:text-[#111827]">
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
                  className="inline-flex items-center gap-1 text-xs text-[#6B7280] hover:text-[#111827] cursor-pointer"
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

export function NodePicker({ nodes, selectedNodeId, onSelectNode, onOpenNewNode }: {
  nodes: ResearchNode[];
  selectedNodeId: string | null;
  onSelectNode: (id: string) => void;
  onOpenNewNode?: () => void;
}) {
  const ordered = useMemo(() => orderNodes(nodes), [nodes]);
  const current = nodes.find(n => n.id === selectedNodeId);
  const picker = useRef<HTMLDetailsElement>(null);
  function close() {
    if (!picker.current) return;
    picker.current.open = false;
    picker.current.querySelector('summary')?.focus();
  }
  return (
    <details ref={picker} className="relative min-w-0 flex-1"
      onBlur={e=>{if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open=false}}
      onKeyDown={e=>{if(e.key==='Escape') close()}}>
      <summary className="flex h-8 w-fit max-w-full list-none items-center gap-2 rounded-md px-2 font-medium hover:bg-hover [&::-webkit-details-marker]:hidden"
        title={current?.title} aria-label={'切换版本，当前 '+(current?.title || '无')}>
        {current&&<span className={cn('size-2 shrink-0 rounded-full', NODE_DOT[current.status])}/>}
        <span className="truncate">{current?.title || '选择版本'}</span>
        <ChevronDown size={14} className="text-ink-3"/>
      </summary>
      <div className="lt-menu left-0 w-[min(440px,45vw)]">
        {ordered.map(n=><button key={n.id} className="lt-menu-item" title={n.title} aria-current={n.id===selectedNodeId?'true':undefined}
          onClick={()=>{close();onSelectNode(n.id)}}>
          <span className={cn('size-2 shrink-0 rounded-full', NODE_DOT[n.status])}/>
          <span className="min-w-0 flex-1 truncate">{n.title}</span>
          {n.id===selectedNodeId&&<Check size={15}/>}
        </button>)}
        {onOpenNewNode&&<div className="mt-1 border-t border-line pt-1">
          <button className="lt-menu-item" onClick={()=>{close();onOpenNewNode()}}><Plus size={15}/>新建演化节点</button>
        </div>}
      </div>
    </details>
  );
}
