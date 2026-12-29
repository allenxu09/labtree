import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronRight, RotateCcw, Search, X } from 'lucide-react';
import { compactVersion, groupMajorVersions } from '../autonomy/lineage';
import { armLabel, regimeLabel } from '../lib/aliases';
import type { chartActivity } from '../lib/chartView';
import { CHART_PALETTE } from '../lib/colors';
import { useHoverReadout } from '../lib/hoverStore';
import { cn } from '../lib/utils';
import type {
  AliasGlossary,
  CurveSeries,
  GpuWorker,
  NodeStatus,
  ResearchNode,
} from '../types';

export type NavView = 'versions' | 'briefing' | 'runs' | 'evaluations' | 'compute' | 'artifacts' | 'settings' | 'new-mission' | 'logs' | 'tasks' | 'explore' | 'compare' | 'overview' | 'charts' | 'storyline';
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

function RunningDot({ worker }: { worker: GpuWorker }) {
  const progress = worker.step != null && worker.total_steps > 0 ? `${worker.step}/${worker.total_steps} 步` : '';
  const status = ['运行中', progress, worker.eta].filter(Boolean).join(' · ');
  return <span role="img" aria-label={status} title={status}
    className="mx-0.5 size-[7px] shrink-0 rounded-full bg-green ring-[3px] ring-green/15 motion-safe:animate-pulse"/>;
}

export interface SeriesListProps {
  seriesMode: SeriesMode;
  onSeriesModeChange: (m: SeriesMode) => void;
  series: CurveSeries[];
  activity: ReturnType<typeof chartActivity>;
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

export const ChartSeriesPanel = memo(function ChartSeriesPanel({
  seriesMode,
  onSeriesModeChange,
  series,
  activity,
  hiddenIds,
  onToggleSeries,
  onSolo,
  hoveredId,
  onHoverSeries,
  colorMap,
  customColors,
  onChangeSeriesColor,
  aliases,
  onClose,
}: SeriesListProps & { onClose: () => void }) {
  const [search, setSearch] = useState('');
  // Keep the initial selection at the top without moving rows under the pointer.
  const [initialHidden, setInitialHidden] = useState<Set<string> | null>(null);
  const order = initialHidden ?? hiddenIds;
  function toggle(id: string) {
    setInitialHidden(order);
    onHoverSeries(null);
    onToggleSeries(id);
  }
  const hiddenCount = series.filter(s => hiddenIds.has(s.id)).length;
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

  const query = search.trim().toLowerCase();
  const waiting = activity?.filter(a => !a.seriesId &&
    [a.title, a.subtitle, a.worker.name].join(' ').toLowerCase().includes(query)) ?? [];
  const filtered = useMemo(() => {
    const running = new Set(activity?.map(a => a.seriesId));
    const rank = (s: CurveSeries) => running.has(s.id) ? 0 : order.has(s.id) ? 2 : 1;
    return series.filter(s => {
      if (!query) return true;
      const text = `${armLabel(s.arm, aliases)} ${s.display_suffix || ''} ${regimeLabel(s.regime, aliases)} ${s.arm}`.toLowerCase();
      return text.includes(query);
    }).sort((a, b) => rank(a) - rank(b));
  }, [series, query, aliases, activity, order]);

  const seriesRow = (s: CurveSeries) => {
    const visible = !hiddenIds.has(s.id);
    const running = activity?.find(a => a.seriesId === s.id);
    const previous = activity?.find(a => a.previous?.id === s.id)?.previous;
    const color = colorMap.get(s.id) || '#528d59';
    const regText = multiRegime && s.regime ? regimeLabel(s.regime, aliases) : '';
    const label = `${armLabel(s.arm, aliases)}${s.display_suffix || ''}`;
    const name = [label, regText].filter(Boolean).join(' · ');
    const liveVal = hoverReadout?.values[s.id];

    return (
      <div
        key={s.id}
        onMouseEnter={() => onHoverSeries(visible ? s.id : null)}
        onMouseLeave={() => onHoverSeries(null)}
        className={cn(
          'group/series flex w-full items-center gap-1 rounded-md pr-1 hover:bg-hover',
          hoveredId === s.id && 'bg-hover',
        )}
      >
        <label className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md py-1 pl-2 text-[13px] select-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-accent"
          title={name}>
          <input type="checkbox" checked={visible}
            onChange={() => toggle(s.id)}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.click(); }}
            className="size-3.5 shrink-0 cursor-pointer accent-accent focus-visible:outline-none"/>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className={cn('truncate', visible ? 'font-medium text-ink' : 'text-ink-2')}>{label}</span>
              {running && <RunningDot worker={running.worker}/>}
            </span>
            {regText && <span className="block truncate text-xs text-ink-3">{regText}</span>}
          </span>
          {previous && <span className="shrink-0 text-xs text-ink-3">Seed {previous.seed}</span>}
        </label>
        {liveVal !== undefined ? (
          <span className="shrink-0 font-mono text-[13px] font-semibold tabular-nums" style={{ color }}>
            {fmtHoverVal(liveVal, hoverReadout?.unit || '')}
          </span>
        ) : (
          <button type="button" title="临时只看此曲线，保留原来的选择" aria-label={`只看 ${name}`}
            onClick={() => { setInitialHidden(order); onHoverSeries(null); onSolo(s.id); }}
            className="shrink-0 rounded px-1.5 py-1 text-xs text-accent-ink hover:bg-accent-tint [@media(hover:hover)]:invisible group-hover/series:visible group-focus-within/series:visible">
            只看
          </button>
        )}
        <button
          type="button"
          title="更改曲线颜色"
          aria-label={`更改曲线颜色 ${name}`}
          onClick={(e) => {
            if (!onChangeSeriesColor) return;
            const rect = e.currentTarget.getBoundingClientRect();
            setColorPicker((cur) =>
              cur?.id === s.id
                ? null
                : {
                    id: s.id,
                    top: Math.min(rect.top - 8, window.innerHeight - 258),
                    left: rect.left > 216 ? rect.left - 204 : Math.min(rect.right + 8, window.innerWidth - 208),
                  },
            );
          }}
          className="grid size-7 shrink-0 place-items-center rounded-md hover:bg-hover-2"
        >
          <span className="flex h-0.5 w-4 items-center justify-center rounded-full" style={{ backgroundColor: color, opacity: visible ? 1 : 0.4 }}>
            <span className="size-2 rounded-full bg-inherit"/>
          </span>
        </button>
      </div>
    );
  };

  return (
    <section id="chart-series-panel" aria-label="实验筛选"
      className="absolute right-3 top-0 z-20 flex max-h-[min(30rem,calc(100%-1rem))] w-[min(344px,calc(100%-1.5rem))] flex-col overflow-y-auto rounded-xl bg-surface p-2 shadow-overlay animate-pop-in @[850px]/charts:right-5"
      onKeyDown={e => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        if (colorPicker) setColorPicker(null);
        else onClose();
      }}>
      <div className="mb-2 flex shrink-0 items-center gap-2 pl-1.5">
        <span className="mr-auto text-[13px] font-medium text-ink">已选 <span className="ml-1 tabular-nums text-ink-2">{series.length-hiddenCount}/{series.length}</span></span>
        <div className="inline-flex rounded-md bg-hover-2 p-0.5 text-[12px]">
          <button
            type="button"
            aria-pressed={seriesMode === 'grouped'}
            onClick={() => { setInitialHidden(null); onSeriesModeChange('grouped'); }}
            className={cn(
              'rounded px-2 py-0.5 font-medium transition cursor-pointer',
              seriesMode === 'grouped' ? 'bg-surface text-ink shadow-2xs' : 'text-ink-2',
            )}
          >
            均值
          </button>
          <button
            type="button"
            aria-pressed={seriesMode === 'seeds'}
            onClick={() => { setInitialHidden(null); onSeriesModeChange('seeds'); }}
            className={cn(
              'rounded px-2 py-0.5 font-medium transition cursor-pointer',
              seriesMode === 'seeds' ? 'bg-surface text-ink shadow-2xs' : 'text-ink-2',
            )}
          >
            单 Seed
          </button>
        </div>
        <button type="button" aria-label="关闭实验筛选" title="关闭实验筛选" onClick={onClose}
          className="grid size-7 shrink-0 place-items-center rounded-md text-ink-2 hover:bg-hover hover:text-ink">
          <X size={16}/>
        </button>
      </div>

      <div className="group/search relative mx-1 mb-2 shrink-0">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="搜索实验" placeholder="搜索实验"
          className="h-8 w-full rounded-md border border-line bg-surface pl-8 pr-2.5 text-[13px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
        />
        {hoverReadout && !search && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-between gap-2 rounded-md bg-surface px-2.5 text-[13px] text-accent-ink tabular-nums group-focus-within/search:hidden">
            <span className="truncate font-medium">{hoverReadout.metricLabel}</span>
            <span className="shrink-0 font-medium">Step {hoverReadout.step}</span>
          </div>
        )}
      </div>

      <div className="min-h-9 space-y-0.5 overflow-y-auto overscroll-contain">
        {waiting.map(({ worker, title, subtitle }) => (
          <label key={worker.pid} title={`${worker.name} · 暂无对应曲线`}
            className="flex min-h-9 items-center gap-2.5 px-2 py-1 text-[13px]">
            <input type="checkbox" disabled className="size-3.5 shrink-0"/>
            <span className="min-w-0 break-words">{[title, subtitle].filter(Boolean).join(' · ')}</span>
            <RunningDot worker={worker}/>
          </label>
        ))}
        {!waiting.length && !filtered.length ? (
          <div className="py-8 text-center text-[13px] text-[#9CA3AF]">{search.trim() ? '无匹配实验' : '暂无曲线'}</div>
        ) : (
          filtered.map(seriesRow)
        )}
      </div>

      {colorPicker && onChangeSeriesColor && (() => {
        const curColor = colorMap.get(colorPicker.id) || CHART_PALETTE[0];
        const isCustom = Boolean(customColors?.[colorPicker.id]);
        return createPortal(
          <div
            ref={pickerRef}
            style={{ top: Math.max(12, colorPicker.top), left: colorPicker.left }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-[70] max-h-[calc(100dvh-24px)] w-[196px] overflow-y-auto rounded-xl border border-line bg-surface p-2.5 shadow-overlay"
          >
            <div className="grid grid-cols-6 gap-1.5">
              {CHART_PALETTE.map((hex) => {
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
                      'grid size-6 place-items-center rounded-full transition-transform hover:scale-110',
                      active && 'ring-2 ring-offset-1 ring-ink ring-offset-surface',
                    )}
                    style={{ backgroundColor: hex }}
                    title={hex}
                  >
                    {active && <Check className="h-3.5 w-3.5 text-white drop-shadow" />}
                  </button>
                );
              })}
            </div>
            <div className="mt-2.5 flex items-center justify-between border-t border-line pt-2">
              <label className="inline-flex items-center gap-1.5 text-xs text-ink-2 cursor-pointer hover:text-ink">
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
                  className="inline-flex items-center gap-1 text-xs text-ink-2 hover:text-ink cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  重置
                </button>
              )}
            </div>
          </div>,
          document.body,
        );
      })()}
    </section>
  );
});

export function NodePicker({ nodes, selectedNodeId, onSelectNode }: {
  nodes: ResearchNode[];
  selectedNodeId: string | null;
  onSelectNode: (id: string) => void;
}) {
  const ordered = useMemo(() => orderNodes(nodes), [nodes]);
  const groups = useMemo(() => groupMajorVersions(nodes), [nodes]);
  const current = nodes.find(n => n.id === selectedNodeId);
  const picker = useRef<HTMLDetailsElement>(null);
  const labels = ordered.map(n => n.title.match(/^v\d{1,2}(?=\s|·|$)/i)?.[0]);
  const numbered = ordered.length > 1 && ordered.length <= 8 && labels.every(Boolean)
    && new Set(labels).size === ordered.length;
  const currentLabel = labels[ordered.findIndex(n=>n.id===selectedNodeId)];
  const currentCap = current ? compactVersion(current.title, current.id) : null;
  const shortTitle = currentCap?.name;
  function close() {
    if (!picker.current) return;
    picker.current.open = false;
    picker.current.querySelector('summary')?.focus();
  }
  const hasCurves = (n: ResearchNode) => Boolean(n.metrics_source || (n.curve_summary?.runs ?? 0) > 0);
  const renderNodeRow = (n: ResearchNode, nested = false) => {
    const cap = compactVersion(n.title, n.id);
    const curves = hasCurves(n);
    return (
      <button
        key={n.id}
        className={cn('lt-menu-item', nested && 'pl-6 text-xs')}
        title={n.title}
        aria-current={n.id === selectedNodeId ? 'true' : undefined}
        onClick={() => { close(); onSelectNode(n.id); }}
      >
        <span className={cn('size-2 shrink-0 rounded-full', NODE_DOT[n.status])} />
        {!nested && cap.tag && (
          <span className="shrink-0 rounded bg-inset px-1.5 py-0.5 font-mono text-[11px] font-semibold text-ink-2">
            {cap.tag}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate">{cap.name}</span>
        {nested && <code className="shrink-0 font-mono text-[11px] text-ink-3">{n.id}</code>}
        {curves && <span className="shrink-0 rounded bg-accent-tint px-1.5 py-0.5 text-[10px] font-medium text-accent-ink">曲线</span>}
        {n.id === selectedNodeId && <Check size={15} className="shrink-0" />}
      </button>
    );
  };
  return (
    <div className="@container/versions relative flex min-w-0 flex-1 items-center gap-1">
      {numbered && <nav aria-label="切换版本" className="hidden shrink-0 items-center gap-px rounded-lg bg-hover-2 p-[3px] @[302px]/versions:flex">
        {ordered.map((n,i)=><button key={n.id} type="button" title={n.title} aria-label={n.title}
          aria-current={n.id===current?.id?'true':undefined} onClick={()=>{if (n.id!==current?.id) onSelectNode(n.id)}}
          className="h-[26px] w-8 rounded-[5px] text-[13px] font-medium tabular-nums text-ink-3 transition-colors hover:text-ink aria-current:bg-surface aria-current:text-ink aria-current:shadow-sm">
          {labels[i]}
        </button>)}
      </nav>}
      <details ref={picker} className="min-w-0 flex-1"
        onBlur={e=>{if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open=false}}
        onKeyDown={e=>{if(e.key==='Escape') close()}}>
        <summary className="flex h-8 w-fit max-w-full list-none items-center gap-2 rounded-md px-2 font-medium hover:bg-hover [&::-webkit-details-marker]:hidden"
          title={current?.title} aria-label={'切换版本，当前 '+(current?.title || '无')}>
          {numbered && <span className="truncate whitespace-nowrap text-[13px] @[302px]/versions:hidden">
            版本 {currentLabel}
          </span>}
          {!numbered && currentCap && <>
            {currentCap.tag && <span className="shrink-0 rounded bg-inset px-1.5 py-0.5 font-mono text-[11px] font-semibold text-ink-2">{currentCap.tag}</span>}
            <span className="truncate text-[13px]">{currentCap.name}</span>
          </>}
          {!numbered && !currentCap && <span className="truncate text-[13px]">选择版本</span>}
          {numbered && <span className="hidden truncate text-[13px] @[418px]/versions:inline">{shortTitle}</span>}
          {!numbered && groups.length > 1 && <span className="lt-select-count" title={`共 ${groups.length} 个大版本（${nodes.length} 个节点）`}>{groups.length}</span>}
          <ChevronDown size={14} className="shrink-0 text-ink-3"/>
        </summary>
        <div className="lt-menu left-0 max-h-[70dvh] w-[min(380px,82vw)] overflow-y-auto text-copy-13">
          {groups.map(({ key, primary, children }) => {
            const childSelected = children.some(c => c.id === selectedNodeId);
            return (
              <div key={key} className="border-b border-line-soft last:border-b-0 py-0.5">
                {renderNodeRow(primary, false)}
                {children.length > 0 && (
                  <details open={childSelected} className="group/sub">
                    <summary className="flex cursor-pointer list-none items-center gap-1.5 py-1 pl-6 pr-2.5 text-[11.5px] text-ink-3 hover:text-ink [&::-webkit-details-marker]:hidden">
                      <ChevronRight size={12} className="shrink-0 transition-transform group-open/sub:rotate-90" />
                      <span>{key} 子分支 · {children.length} 个</span>
                    </summary>
                    <div className="pb-1">
                      {children.map(child => renderNodeRow(child, true))}
                    </div>
                  </details>
                )}
              </div>
            );
          })}
        </div>
      </details>
    </div>
  );
}
