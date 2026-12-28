import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, GripVertical, ListFilter, Maximize2, RotateCcw, Search, Spline, X } from 'lucide-react';
import { Dialog } from '@base-ui/react/dialog';
import { motion, useDragControls, useReducedMotionConfig } from 'motion/react';
import {
  CartesianGrid,
  Customized,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ChartSeriesPanel, type SeriesListProps } from './Sidebar';
import { Button } from './ui/button';
import { emaSmooth, inspectChart, isMetricSmoothed, type ChartPin } from '../lib/chartInspection';
import type { Observation } from '../lib/observation';
import type { ObservationSelection } from './ObservationActions';
import { ChartBrush, type InspectChart } from './ChartSelection';
import { metricLabel } from '../lib/experimentData';
import { armLabel, regimeLabel } from '../lib/aliases';
import { publishHoverReadout } from '../lib/hoverStore';
import { cn } from '../lib/utils';
import type { ChartView, CurvePoint, CurveResponse, CurveSeries, MetricSpec, ResearchNode } from '../types';

interface SwanChartsProps extends SeriesListProps {
  node: ResearchNode;
  runs: CurveResponse['runs'];
  runSeries?: CurveSeries[];
  source?: string | null;
  onSelection?: ObservationSelection;
  onViewport?: (metrics:string[])=>void;
  restoreObservation?: Observation | null;
  view: ChartView;
  onViewChange: (patch: ChartView) => void;
  metrics: MetricSpec[];
  loading: boolean;
  onRestore?: () => void;
  defaultSmoothing?: number;
  chartColumns?: 2 | 3;
  expandedChartKey?: string | null;
  onExpandedChartChange?: (key: string | null) => void;
  onToggleMetricSmooth?: (metricKey: string, smooth: boolean) => void;
}

interface SeriesStats {
  id: string;
  label: string;
  color: string;
  last: number;
  delta: number | null;
  smoothed: boolean;
  min: number;
  max: number;
  mean: number;
  count: number;
}

function fmtNum(val: number, unit: string): string {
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

function fmtDelta(delta: number, unit: string): { dir: 'up' | 'down' | 'flat'; text: string } {
  if (!Number.isFinite(delta)) return { dir: 'flat', text: '—' };
  const abs = Math.abs(delta);
  if (unit === '%') {
    if (abs < 0.05) return { dir: 'flat', text: '—' };
    return { dir: delta > 0 ? 'up' : 'down', text: `${abs.toFixed(1)} pt` };
  }
  const formatted = fmtNum(abs, unit);
  const numericPart = unit ? formatted.slice(0, formatted.length - unit.length) : formatted;
  if (abs < 1e-6 || /^0(\.0+)?$/.test(numericPart)) {
    return { dir: 'flat', text: '—' };
  }
  return { dir: delta > 0 ? 'up' : 'down', text: formatted };
}

function formatYAxisTick(val: number, unit: string): string {
  if (!Number.isFinite(val)) return '';
  const abs = Math.abs(val);
  let s: string;
  if (abs === 0) {
    s = '0';
  } else if (abs >= 10000) {
    s = `${(val / 1000).toFixed(0)}k`;
  } else if (abs >= 1000) {
    s = `${Number((val / 1000).toFixed(1))}k`;
  } else if (abs >= 20 || (unit === 's' && abs >= 10)) {
    s = String(Math.round(val));
  } else if (abs >= 1) {
    s = String(Number(val.toFixed(1)));
  } else if (abs < 0.001) {
    s = val.toExponential(1).replace(/\.0e/, 'e');
  } else if (abs < 0.01) {
    s = String(Number(val.toFixed(4)));
  } else {
    s = String(Number(val.toFixed(3)));
  }
  return `${s}${unit}`;
}

function computeYDomain(
  rows: Record<string, number>[],
  seriesIds: string[],
  logScale: boolean,
  unit: string,
  extraVals: number[] = [],
): [number | 'auto', number | 'auto'] {
  if (logScale) return ['auto', 'auto'];
  let min = Infinity;
  let max = -Infinity;
  for (const ev of extraVals) {
    if (typeof ev === 'number' && Number.isFinite(ev)) {
      if (ev < min) min = ev;
      if (ev > max) max = ev;
    }
  }
  for (const r of rows) {
    for (const id of seriesIds) {
      const v = r[id];
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
      const rv = r[`raw__${id}`];
      if (typeof rv === 'number' && Number.isFinite(rv)) {
        if (rv < min) min = rv;
        if (rv > max) max = rv;
      }
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return ['auto', 'auto'];
  if (min === max) {
    if (max === 0) return [0, unit === '%' ? 1 : 0.01];
    const pad = Math.abs(max) * 0.15;
    return [min >= 0 ? Math.max(0, min - pad) : min - pad, max + pad];
  }
  const span = max - min;
  const pad = span * 0.12;
  const lo = min >= 0 ? Math.max(0, min - pad) : min - pad;
  const hi = max + pad;
  return [lo, hi];
}

interface BaselineRef {
  id: string;
  label: string;
  shortLabel: string;
  color: string;
  value: number;
}

/** Promote step-0 single-point baseline runs into horizontal dashed reference lines when trajectories exist. */
function splitBaselineRefs(
  series: CurveSeries[],
  visibleIds: Set<string>,
  metricKey: string,
  colorMap: Map<string, string>,
  labelFn: (s: CurveSeries) => string,
): { baselines: BaselineRef[]; curveIds: Set<string> } {
  const step0Candidates: CurveSeries[] = [];
  const multiOrLater: CurveSeries[] = [];
  for (const s of series) {
    if (!visibleIds.has(s.id)) continue;
    const pts = s.metrics[metricKey] || [];
    if (pts.length === 0) continue;
    if (pts.length === 1 && pts[0].step === 0) {
      step0Candidates.push(s);
    } else {
      multiOrLater.push(s);
    }
  }
  if (step0Candidates.length === 0 || multiOrLater.length === 0) {
    return { baselines: [], curveIds: visibleIds };
  }
  const curveIds = new Set(multiOrLater.map((s) => s.id));
  const baselines: BaselineRef[] = step0Candidates.map((s) => {
    const lbl = labelFn(s);
    const shortLabel = lbl.split(/\s+/)[0] || 'Base';
    return {
      id: s.id,
      label: lbl,
      shortLabel,
      color: colorMap.get(s.id) || '#528d59',
      value: s.metrics[metricKey][0].value,
    };
  });
  return { baselines, curveIds };
}

function computeSeriesStats(
  series: CurveSeries[],
  visibleIds: Set<string>,
  metricKey: string,
  colorMap: Map<string, string>,
  labelFn: (s: CurveSeries) => string,
  effSmooth: number,
): SeriesStats[] {
  const out: SeriesStats[] = [];
  for (const s of series) {
    if (!visibleIds.has(s.id)) continue;
    const pts = s.metrics[metricKey] || [];
    if (pts.length === 0) continue;
    const rawVals = pts.map((p) => p.value);
    const useSmooth = effSmooth > 0.01 && pts.length > 2;
    const dispVals = useSmooth ? emaSmooth(pts, effSmooth).map((p) => p.value) : rawVals;
    const last = dispVals[dispVals.length - 1];
    const prev = dispVals.length >= 2 ? dispVals[dispVals.length - 2] : null;
    const min = Math.min(...rawVals);
    const max = Math.max(...rawVals);
    const mean = rawVals.reduce((a, b) => a + b, 0) / rawVals.length;
    out.push({
      id: s.id,
      label: labelFn(s),
      color: colorMap.get(s.id) || '#528d59',
      last,
      delta: prev != null ? last - prev : null,
      smoothed: useSmooth,
      min,
      max,
      mean,
      count: rawVals.length,
    });
  }
  return out;
}

function buildRows(
  series: CurveSeries[],
  visibleIds: Set<string>,
  metricKey: string,
  smoothing: number,
  isEval: boolean,
  logScale: boolean,
) {
  const map = new Map<number, Record<string, number>>();
  const applySmooth = !isEval && smoothing > 0.01;
  for (const s of series) {
    if (!visibleIds.has(s.id)) continue;
    const raw = s.metrics[metricKey] || [];
    const pts = applySmooth ? emaSmooth(raw, smoothing) : raw;
    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i];
      if (logScale && pt.value <= 0) continue;
      const row = map.get(pt.step) ?? { step: pt.step };
      row[s.id] = pt.value;
      if (applySmooth && raw[i] && (!logScale || raw[i].value > 0)) {
        row[`raw__${s.id}`] = raw[i].value;
      }
      map.set(pt.step, row);
    }
  }
  return Array.from(map.values()).sort((a, b) => a.step - b.step);
}

function renderSplitTitle(ch: MetricSpec) {
  // Show crisp muted prefix + bold leaf if label has "·" or key has "/"
  const dotIdx = ch.label.indexOf('·');
  if (dotIdx > 0) {
    return (
      <span>
        <span className="font-normal text-ink-3">{ch.label.slice(0, dotIdx).trim()} · </span>
        <span className="font-semibold text-ink">{ch.label.slice(dotIdx + 1).trim()}</span>
      </span>
    );
  }
  const slashIdx = ch.key.lastIndexOf('/');
  if (slashIdx > 0 && ch.label === ch.key) {
    return (
      <span className="font-mono">
        <span className="font-normal text-ink-3">{ch.key.slice(0, slashIdx + 1)}</span>
        <span className="font-semibold text-ink">{ch.key.slice(slashIdx + 1)}</span>
      </span>
    );
  }
  return <span className="font-semibold text-ink">{ch.label}</span>;
}

const CHART_MARGIN = { top: 6, right: 8, left: 0, bottom: 0 };
const AXIS_TICK_STYLE = { fontSize: 11, fill: 'var(--ink-3)' };
const TOOLTIP_CURSOR = { stroke: '#9CA3AF', strokeWidth: 1, strokeDasharray: '3 3' };
const ACTIVE_DOT_STYLE = { r: 4 };

// Hit-test the grid slots, not the moving cards. A sibling sliding under the
// pointer must not trigger another reorder.
function chartSlot(grid: HTMLElement, point: { x: number; y: number }) {
  const rect = grid.getBoundingClientRect();
  const x = point.x - rect.left;
  const y = point.y - rect.top;
  if (x < 0 || y < 0 || x > rect.width || y > rect.height) return -1;
  let nearest = -1;
  let row = Infinity;
  let col = Infinity;
  for (let i = 0; i < grid.children.length; i++) {
    const card = grid.children[i] as HTMLElement;
    const dy = Math.abs(y - card.offsetTop - card.offsetHeight / 2);
    const dx = Math.abs(x - card.offsetLeft - card.offsetWidth / 2);
    if (dy < row || (dy === row && dx < col)) {
      nearest = i;
      row = dy;
      col = dx;
    }
  }
  return nearest;
}

function moveChart(charts: MetricSpec[], key: string, to: number) {
  const from = charts.findIndex(ch => ch.key === key);
  if (from < 0 || to < 0 || to >= charts.length || from === to) return charts;
  const next = [...charts];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

type ChartMove = { groupId: string; key: string; to: number };

interface PlotProps {
  ch: MetricSpec;
  series: CurveSeries[];
  visibleSeries: CurveSeries[];
  visibleIds: Set<string>;
  hoveredId: string | null;
  colorMap: Map<string, string>;
  seriesLabel: (s: CurveSeries) => string;
  smoothing: number;
  logScale: boolean;
  flashedMap: Map<string, number>;
  onToggleSmooth: (ch: MetricSpec) => void;
  onInspect: InspectChart;
}

function ChartCard({ groupId, isDragged, slot, onExpand, onPreview, onDrop, ...plot }: PlotProps & {
  groupId: string;
  isDragged: boolean;
  slot: number;
  onExpand: (key: string) => void;
  onPreview: (move: ChartMove) => void;
  onDrop: (move: ChartMove) => void;
}) {
  const { ch } = plot;
  const card = useRef<HTMLDivElement>(null);
  const controls = useDragControls();
  const reduceMotion = useReducedMotionConfig();
  const gesture = useRef<'idle' | 'dragging' | 'cancelled'>('idle');

  useEffect(() => {
    if (!isDragged) return;
    function cancel() {
      gesture.current = 'cancelled';
      controls.stop();
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') cancel(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', cancel);
    };
  }, [isDragged, controls]);

  return (
    <motion.div
      ref={card}
      data-chart-metric={ch.key}
      role="button"
      aria-label={'放大图表 '+ch.label}
      tabIndex={0}
      layout="position"
      layoutDependency={slot}
      transition={{ layout: { duration: 0.2, ease: [0.23, 1, 0.32, 1] } }}
      drag
      dragControls={controls}
      dragListener={false}
      dragMomentum={false}
      dragSnapToOrigin
      dragElastic={!reduceMotion}
      dragTransition={reduceMotion ? undefined : { bounceStiffness: 720, bounceDamping: 48 }}
      onPointerDown={e => {
        const target = e.target as Element;
        if (!e.isPrimary || e.button !== 0 || target.closest('button')) return;
        gesture.current = 'idle';
        if (e.pointerType === 'touch' && !target.closest('[data-chart-grip]')) return;
        controls.start(e, { distanceThreshold: 5 });
      }}
      onDragStart={() => {
        gesture.current = 'dragging';
        plot.onInspect(ch);
        publishHoverReadout(null);
      }}
      onDrag={(_, { point }) => {
        const grid = card.current?.parentElement;
        if (!grid) return;
        const to = chartSlot(grid, point);
        if (!isDragged || to !== slot) onPreview({ groupId, key: ch.key, to });
        const viewport = grid.closest<HTMLElement>('[data-chart-scroll]');
        if (to < 0 || !viewport) return;
        const { top, bottom } = viewport.getBoundingClientRect();
        const bounds = grid.getBoundingClientRect();
        if (point.y < top + 40 && bounds.top < top) viewport.scrollTop -= Math.min(10, (top + 40 - point.y) / 4);
        if (point.y > bottom - 40 && bounds.bottom > bottom) viewport.scrollTop += Math.min(10, (point.y - bottom + 40) / 4);
      }}
      onDragEnd={(e, { point }) => {
        const grid = card.current?.parentElement;
        const cancelled = e.type === 'pointercancel' || gesture.current === 'cancelled';
        onDrop({ groupId, key: ch.key, to: grid && !cancelled ? chartSlot(grid, point) : -1 });
      }}
      onClick={e => { if (gesture.current === 'idle' || !e.detail) onExpand(ch.key); }}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onExpand(ch.key);
        }
      }}
      className={cn(
        'group relative min-w-0 cursor-pointer select-none rounded-lg border border-line bg-surface px-2 pt-3 pb-2 transition-[border-color,box-shadow] duration-150 hover:border-line-strong @[850px]/charts:px-3',
        isDragged && 'z-10 cursor-grabbing border-accent/50 shadow-overlay [&>*]:pointer-events-none [&_.recharts-tooltip-wrapper]:hidden',
      )}
    >
      <ChartPlot {...plot} />
    </motion.div>
  );
}

const ChartPlot = memo(function ChartPlot({
  ch,
  series,
  visibleSeries,
  visibleIds,
  hoveredId,
  colorMap,
  seriesLabel,
  smoothing,
  logScale,
  flashedMap,
  onToggleSmooth,
  onInspect,
}: PlotProps) {
  const isEval = ch.group.toLowerCase().includes('eval');
  const chartSmooth = isMetricSmoothed(ch);
  const chartRaw = !chartSmooth;
  const effSmooth = chartSmooth ? smoothing : 0;

  const { baselines, curveIds } = useMemo(
    () => splitBaselineRefs(series, visibleIds, ch.key, colorMap, seriesLabel),
    [series, visibleIds, ch.key, colorMap, seriesLabel],
  );

  const plottedSeries = useMemo(
    () => visibleSeries.filter((s) => curveIds.has(s.id)),
    [visibleSeries, curveIds],
  );

  const data = useMemo(
    () => buildRows(series, curveIds, ch.key, effSmooth, false, logScale),
    [series, curveIds, ch.key, effSmooth, logScale],
  );

  const stats = useMemo(
    () => computeSeriesStats(series, curveIds, ch.key, colorMap, seriesLabel, effSmooth),
    [series, curveIds, ch.key, colorMap, seriesLabel, effSmooth],
  );

  const lastStepBySeries = useMemo(() => {
    const m = new Map<string, number>();
    for (const row of data) {
      for (const s of plottedSeries) {
        if (row[s.id] !== undefined) m.set(s.id, row.step);
      }
    }
    return m;
  }, [data, plottedSeries]);

  const baselineVals = useMemo(
    () => baselines.map((b) => b.value).filter((v) => !logScale || v > 0),
    [baselines, logScale],
  );

  const yDomain = useMemo(
    () =>
      computeYDomain(
        data,
        plottedSeries.map((s) => s.id),
        logScale,
        ch.unit,
        baselineVals,
      ),
    [data, plottedSeries, logScale, ch.unit, baselineVals],
  );

  const shownStats = stats.slice(0, 4);
  const twoColumns = shownStats.length === 4;

  return (
    <>
      <div data-chart-grip className="mb-1 flex min-h-9 touch-none cursor-grab items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1">
          <GripVertical size={12} className="absolute left-0 text-ink-3 opacity-0 transition-opacity group-hover:opacity-100 [@media(hover:none)]:opacity-100" />
          <span className="line-clamp-2 break-words text-left text-[13px] font-medium leading-5 text-ink" title={ch.label}>
            {metricLabel(ch.label)}
          </span>
          {smoothing > 0.01 && (
            <button type="button" aria-label={ch.label+' 平滑'} aria-pressed={chartSmooth}
              onClick={(e) => {e.stopPropagation(); onToggleSmooth(ch)}}
              title={chartRaw ? '当前原始值，点击平滑' : '已平滑，点击还原'}
              className={cn('grid size-5 shrink-0 place-items-center rounded text-ink-3 hover:bg-hover hover:text-ink',
                chartRaw && '[@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100')}>
              <Spline size={13}/>
            </button>
          )}
        </div>
        <div className={cn('grid shrink-0 gap-x-1.5 @[850px]/charts:gap-x-3 gap-y-0.5 text-right text-[12px] leading-4 tabular-nums',
          twoColumns && 'grid-flow-col grid-rows-2')}>
          {shownStats.map((st) => {
            const flashTs = flashedMap.get(`${ch.key}::${st.id}`);
            const d = st.delta != null ? fmtDelta(st.delta, ch.unit) : null;
            const delta = d && d.dir !== 'flat' ? (d.dir === 'up' ? '↑ ' : '↓ ') + d.text : '持平';
            const detail = st.label + (d ? ' · 较上一步' + delta : '');
            return <span key={st.id} title={detail}
              className="flex items-center justify-end gap-1.5 font-medium text-ink">
              <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{backgroundColor: st.color}}/>
              <span key={flashTs} className={cn('rounded',flashTs && 'animate-metric-flash')}>{fmtNum(st.last, ch.unit)}</span>
            </span>;
          })}
        </div>
      </div>

      {/* Subtle expand hint on hover */}
      <span
        className="pointer-events-none absolute right-2 bottom-1.5 opacity-0 group-hover:opacity-100 transition-opacity text-[#9CA3AF]"
        title="点击放大查看"
      >
        <Maximize2 className="h-3 w-3" />
      </span>

      <div className="relative h-[156px] w-full">
        {data.length === 0 ? (
          <div className="flex h-full items-center justify-center text-[12px] text-[#9CA3AF]">
            {logScale ? '无正值数据 (log)' : '—'}
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={data}
              margin={CHART_MARGIN}
              onMouseMove={(state) => {
                const payload = state?.activePayload as
                  | { dataKey?: string; value?: number }[]
                  | undefined;
                const step = state?.activeLabel;
                if (!payload || payload.length === 0 || step == null) return;
                const values: Record<string, number> = {};
                for (const item of payload) {
                  if (
                    item.dataKey != null &&
                    !String(item.dataKey).startsWith('raw__') &&
                    typeof item.value === 'number'
                  ) {
                    values[String(item.dataKey)] = item.value;
                  }
                }
                publishHoverReadout({
                  step: Number(step),
                  metricLabel: metricLabel(ch.label),
                  unit: ch.unit,
                  values,
                });
              }}
              onMouseLeave={() => publishHoverReadout(null)}
            >
              <CartesianGrid vertical={false} stroke="#F2F4F7" />
              <XAxis
                dataKey="step"
                minTickGap={48}
                interval="preserveStartEnd"
                height={18}
                tick={AXIS_TICK_STYLE}
                tickLine={false}
                axisLine={false}
              />
              <YAxis
                scale={logScale ? 'log' : 'auto'}
                domain={yDomain}
                tickCount={4}
                width={44}
                tickFormatter={(v) => formatYAxisTick(Number(v), ch.unit)}
                tick={AXIS_TICK_STYLE}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                cursor={TOOLTIP_CURSOR}
                content={({ active, payload, label, viewBox }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const items = payload.filter(
                    (item) =>
                      item.dataKey != null &&
                      !String(item.dataKey).startsWith('raw__') &&
                      typeof item.value === 'number',
                  );
                  if (items.length === 0) return null;
                  return (
                    <div style={{ maxWidth:viewBox?.width }} className="rounded-md border border-[#E5E8EB] bg-white/95 px-2.5 py-1.5 shadow-sm font-mono text-[11px] tabular-nums">
                      <div className="mb-1 text-[#6B7280]">step {label}</div>
                      <div className="space-y-0.5">
                        {items.map((item) => (
                          <div
                            key={String(item.dataKey)}
                            className="flex items-center justify-between gap-3 leading-4"
                          >
                            <span className="flex min-w-0 items-center gap-1.5 text-[#4B5563]">
                              <span
                                className="h-1.5 w-1.5 rounded-full shrink-0"
                                style={{ backgroundColor: item.color || '#528d59' }}
                              />
                              <span className="max-w-[140px] truncate">{item.name}</span>
                            </span>
                            <span className="shrink-0 whitespace-nowrap font-semibold text-[#111827]">
                              {fmtNum(Number(item.value), ch.unit)}
                            </span>
                          </div>
                        ))}
                        {baselines.map((b) => (
                          <div
                            key={`tip-b-${b.id}`}
                            className="flex items-center justify-between gap-3 border-t border-[#F0F2F5] pt-0.5 leading-4 text-[#6B7280]"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                className="inline-block w-2 border-t border-dashed shrink-0"
                                style={{ borderColor: b.color }}
                              />
                              <span className="max-w-[140px] truncate">{b.shortLabel}</span>
                            </span>
                            <span>{fmtNum(b.value, ch.unit)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                }}
              />
              {baselines
                .filter((b) => !logScale || b.value > 0)
                .map((b) => (
                  <ReferenceLine
                    key={`ref-${b.id}`}
                    y={b.value}
                    stroke={b.color}
                    strokeDasharray="4 4"
                    strokeWidth={1.35}
                    strokeOpacity={0.8}
                    label={{
                      value: `${b.shortLabel} ${fmtNum(b.value, ch.unit)}`,
                      position: 'insideTopRight',
                      fill: b.color,
                      fontSize: 10,
                      fontFamily: 'ui-monospace, monospace',
                    }}
                  />
                ))}
              {effSmooth > 0.01 &&
                plottedSeries.map((s) => (
                  <Line
                    key={`raw__${s.id}`}
                    type="linear"
                    dataKey={`raw__${s.id}`}
                    stroke={colorMap.get(s.id)}
                    strokeWidth={1}
                    strokeOpacity={hoveredId && hoveredId !== s.id ? 0.05 : 0.16}
                    dot={false}
                    activeDot={false}
                    connectNulls
                    isAnimationActive={false}
                  />
                ))}
              {plottedSeries.map((s) => {
                const dimmed = hoveredId !== null && hoveredId !== s.id;
                const focused = hoveredId === s.id;
                const endStep = lastStepBySeries.get(s.id);
                const col = colorMap.get(s.id) || '#528d59';
                const flashTs = flashedMap.get(`${ch.key}::${s.id}`);
                return (
                  <Line
                    key={s.id}
                    type="monotone"
                    dataKey={s.id}
                    name={seriesLabel(s)}
                    stroke={col}
                    strokeWidth={focused ? 2.6 : 1.65}
                    strokeOpacity={dimmed ? 0.16 : 1}
                    dot={(dotProps: { cx?: number; cy?: number; payload?: { step?: number } }) => {
                      if (dotProps.cx == null || dotProps.cy == null) return <g key="empty" />;
                      const isLast = dotProps.payload?.step === endStep;
                      if (isLast) {
                        return (
                          <g key={`end-${s.id}-${flashTs || 0}`}>
                            {flashTs && (
                              <circle
                                cx={dotProps.cx}
                                cy={dotProps.cy}
                                r={4}
                                fill={col}
                                className="animate-live-ripple"
                              />
                            )}
                            <circle
                              cx={dotProps.cx}
                              cy={dotProps.cy}
                              r={3.2}
                              fill={col}
                              stroke="#ffffff"
                              strokeWidth={1.2}
                            />
                          </g>
                        );
                      }
                      if (isEval) {
                        return (
                          <circle
                            key={`ev-${s.id}-${dotProps.payload?.step}`}
                            cx={dotProps.cx}
                            cy={dotProps.cy}
                            r={2.5}
                            fill={col}
                          />
                        );
                      }
                      return <g key={`none-${dotProps.payload?.step}`} />;
                    }}
                    activeDot={ACTIVE_DOT_STYLE}
                    connectNulls
                    isAnimationActive={false}
                  />
                );
              })}
              <Customized component={<ChartBrush rows={data} ids={plottedSeries.map(s => s.id)} metric={ch} onInspect={onInspect}/>}/>
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
    </>
  );
});

export const SwanCharts = memo(function SwanCharts({
  node, runs, runSeries, source, onSelection, onViewport, restoreObservation,
  view,
  onViewChange,
  metrics,
  series,
  activity,
  hiddenIds,
  hoveredId,
  colorMap,
  aliases,
  loading,
  onRestore,
  defaultSmoothing = 0.5,
  chartColumns = 3,
  expandedChartKey: controlledExpandedKey,
  onExpandedChartChange,
  onToggleMetricSmooth,
  ...seriesControls
}: SwanChartsProps) {
  const [chartSearch, setChartSearch] = useState('');
  const seriesToggle = useRef<HTMLButtonElement>(null);
  const { seriesPanelOpen: seriesOpen = false, smoothing = defaultSmoothing,
    scaleMode = 'linear', collapsedGroups = [], orders: customOrders = {} } = view;
  function showSeries(open: boolean) {
    onViewChange({ seriesPanelOpen: open });
    if (!open) {
      seriesControls.onHoverSeries(null);
      seriesToggle.current?.focus({ preventScroll: true });
    }
  }
  const [internalExpandedKey, setInternalExpandedKey] = useState<string | null>(null);
  const expandedChartKey =
    controlledExpandedKey !== undefined ? controlledExpandedKey : internalExpandedKey;
  const setExpandedChartKey = useCallback(
    (next: string | null) => {
      if (onExpandedChartChange) onExpandedChartChange(next);
      else setInternalExpandedKey(next);
    },
    [onExpandedChartChange],
  );
  const [dragging, setDragging] = useState<ChartMove | null>(null);

  // Track live metric updates to softly highlight changed values & ripple end-dots
  const prevLastValsRef = useRef<Map<string, number>>(new Map());
  const [flashedMap, setFlashedMap] = useState<Map<string, number>>(new Map());

  useEffect(() => {
    const nextFlash = new Map<string, number>();
    const now = Date.now();
    for (const s of series) {
      for (const [mkey, pts] of Object.entries(s.metrics)) {
        if (!pts || pts.length === 0) continue;
        const lastVal = pts[pts.length - 1].value;
        const k = `${mkey}::${s.id}`;
        const prev = prevLastValsRef.current.get(k);
        if (prev !== undefined && prev !== lastVal) {
          nextFlash.set(k, now);
        }
        prevLastValsRef.current.set(k, lastVal);
      }
    }
    if (nextFlash.size > 0) {
      setFlashedMap((prev) => {
        const merged = new Map(prev);
        nextFlash.forEach((ts, k) => merged.set(k, ts));
        return merged;
      });
    }
  }, [series]);

  const expandedChart = useMemo(
    () => (expandedChartKey ? metrics.find((m) => m.key === expandedChartKey) || null : null),
    [expandedChartKey, metrics],
  );

  const toggleGroupCollapsed = (id: string) => {
    onViewChange({ collapsedGroups: collapsedGroups.includes(id)
      ? collapsedGroups.filter(group => group !== id) : [...collapsedGroups, id] });
  };

  const toggleChartSmooth = useCallback(
    (ch: MetricSpec) => {
      const currentlySmooth = isMetricSmoothed(ch);
      onToggleMetricSmooth?.(ch.key, !currentlySmooth);
    },
    [onToggleMetricSmooth],
  );

  const visibleSeries = useMemo(
    () => series.filter((s) => !hiddenIds.has(s.id)),
    [series, hiddenIds],
  );
  const visibleIds = useMemo(() => new Set(visibleSeries.map((s) => s.id)), [visibleSeries]);
  const multiRegime = useMemo(() => new Set(series.map((s) => s.regime)).size > 1, [series]);

  const seriesLabel = useCallback(
    (s: CurveSeries) => {
      const regPrefix = multiRegime && s.regime ? `[${regimeLabel(s.regime, aliases)}] ` : '';
      return `${regPrefix}${armLabel(s.arm, aliases)}${s.display_suffix || ''}`;
    },
    [multiRegime, aliases],
  );

  const logScale = scaleMode === 'log';
  const scope = JSON.stringify([node.id, source, seriesControls.seriesMode, [...visibleIds].sort(), chartSearch, collapsedGroups]);
  const previous = useRef<{
    key: string; point: ChartPin; metric: string; smoothing: number; logScale: boolean; notify: ObservationSelection;
  }>();
  const clear = useCallback(() => {
    previous.current?.notify();
    previous.current = undefined;
  }, []);
  useEffect(() => clear, [scope, clear]);
  const inspect = useCallback<InspectChart>((metric, point) => {
    if (!point) return clear();
    if (!onSelection) return;
    const mode = seriesControls.seriesMode === 'seeds' && visibleSeries.some(s => s.seed !== undefined) ? 'seeds' : 'grouped';
    const result = inspectChart({ node, metric, mode, runs, runSeries, source, visible:visibleSeries,
      smoothing:isMetricSmoothed(metric) ? smoothing : 0, logScale, label:seriesLabel }, point);
    const item = result?.observation;
    if (!item) return clear();
    const key = JSON.stringify({ ...item, observedAt:undefined });
    if (key === previous.current?.key) return;
    previous.current = {key, point, metric:metric.key, smoothing:item.smoothing ?? 0, logScale, notify:onSelection};
    onSelection(item);
  }, [node,source,seriesControls.seriesMode,visibleSeries,runs,runSeries,smoothing,logScale,seriesLabel,clear,onSelection]);
  useEffect(() => {
    const last = previous.current;
    if (!last) return;
    const metric = metrics.find(m => m.key === last.metric);
    if (!metric) return clear();
    if (last.logScale !== logScale || last.smoothing !== (isMetricSmoothed(metric) ? smoothing : 0)) {
      inspect(metric, last.point);
    }
  }, [metrics, smoothing, logScale, inspect, clear]);

  const groups = useMemo(() => {
    const q = chartSearch.trim().toLowerCase();
    // Auto-detected train metrics share the sole training section in training-only logs.
    // Use all metrics so searching cannot change section identity or its saved order.
    const namedGroups = new Set(metrics.map(m => m.group).filter(group => group !== 'train'));
    const [group] = namedGroups;
    const trainGroup = namedGroups.size === 1 && group?.startsWith('train ·') ? group : 'train';
    const map = new Map<string, MetricSpec[]>();
    for (const c of metrics) {
      const g = c.group === 'train' ? trainGroup : c.group || 'metrics';
      const list = map.get(g) ?? [];
      list.push(c);
      map.set(g, list);
    }
    return Array.from(map, ([id, all]) => {
      const order = customOrders[id];
      if (order?.length) {
        const rank = new Map(order.map((key, i) => [key, i]));
        all.sort((a, b) => (rank.get(a.key) ?? order.length) - (rank.get(b.key) ?? order.length));
      }
      const charts = q ? all.filter(m => `${m.label} ${m.key} ${m.group}`.toLowerCase().includes(q)) : all;
      return { id, all, charts };
    }).filter(group => group.charts.length);
  }, [chartSearch, customOrders, metrics]);

  const scrollArea=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const root=scrollArea.current;
    if(!root||!onViewport||loading)return;
    const plots=Array.from(root.querySelectorAll<HTMLElement>('[data-chart-metric]'));
    const visible=new Set<Element>();
    if(!plots.length){onViewport([]);return}
    const observer=new IntersectionObserver(entries=>{
      for(const e of entries){
        if(e.intersectionRatio>=0.15)visible.add(e.target);
        else visible.delete(e.target);
      }
      onViewport(plots.filter(p=>visible.has(p)).map(p=>p.dataset.chartMetric!));
    },{root,threshold:0.15});
    plots.forEach(p=>observer.observe(p));
    return ()=>observer.disconnect();
  },[onViewport,groups,scope,loading]);

  const previewMove = useCallback((move: ChartMove) => {
    setDragging(prev => prev?.key === move.key && prev.to === move.to ? prev : move);
  }, []);

  const dropChart = useCallback(({ groupId, key, to }: ChartMove) => {
    setDragging(null);
    const group = groups.find(g => g.id === groupId);
    if (!group) return;
    const next = moveChart(group.charts, key, to);
    if (next === group.charts) return;
    // Searching should only reorder the visible slots.
    const visible = new Set(group.charts);
    let i = 0;
    const order = group.all.map(ch => visible.has(ch) ? next[i++].key : ch.key);
    onViewChange({ orders: { ...customOrders, [groupId]: order } });
  }, [groups, customOrders, onViewChange]);

  const resetGroupOrder = (groupId: string) => {
    const orders = { ...customOrders };
    delete orders[groupId];
    onViewChange({ orders });
  };

  return (
    <div className="@container/charts flex h-full flex-col bg-page">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-3 @[850px]/charts:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <div className="inline-flex rounded-lg bg-hover-2 p-[3px] text-[13px]">
            {(['linear', 'log'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onViewChange({ scaleMode: m })}
                aria-pressed={scaleMode === m}
                className={cn(
                  'h-[26px] rounded-[5px] px-2.5 font-medium transition',
                  scaleMode === m ? 'bg-surface text-ink shadow-sm' : 'text-ink-2 hover:text-ink',
                )}
              >
                {m==='linear'?'线性':'对数'}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-2 text-[12.5px] text-[#6B7280]">
            <span>平滑</span>
            <input
              type="range"
              min={0}
              max={0.9}
              step={0.1}
              value={smoothing}
              onChange={(e) => onViewChange({ smoothing: parseFloat(e.target.value) })}
              aria-label="平滑系数" className="h-1 w-16 accent-ink cursor-pointer @lg/charts:w-24"
            />
            <span className="w-7 text-right font-mono tabular-nums text-[#8C939D]">
              {smoothing <= 0.01 ? '关' : smoothing.toFixed(1)}
            </span>
          </label>
        </div>

        {onRestore && (
          <button
            type="button"
            onClick={onRestore}
            aria-label={'聚焦 ' + visibleSeries.length + ' 条 · 恢复原选择'}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-accent-tint px-2.5 text-[12.5px] text-accent-ink hover:bg-hover-2 cursor-pointer"
          >
            <RotateCcw className="size-3.5" />
            <span className="hidden @[850px]/charts:inline">聚焦 {visibleSeries.length} 条 · 恢复原选择</span>
            <span className="@[850px]/charts:hidden">恢复选择</span>
          </button>
        )}
        <div className="ml-auto flex w-full min-w-0 items-center gap-2 @[600px]/charts:max-w-[310px] @[600px]/charts:flex-1">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" />
            <input
              type="text"
              value={chartSearch}
              onChange={(e) => setChartSearch(e.target.value)}
              placeholder="搜索指标" aria-label="搜索指标"
              className="h-8 w-full rounded-md border border-line bg-surface pl-8 pr-2.5 text-[13px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
            />
          </div>
          <Button ref={seriesToggle} type="button" variant="outline" aria-label="实验筛选"
            aria-expanded={seriesOpen} aria-controls={seriesOpen ? 'chart-series-panel' : undefined}
            title="实验筛选" onClick={() => showSeries(!seriesOpen)}
            onKeyDown={e => { if (e.key === 'Escape' && seriesOpen) showSeries(false); }}
            className="shrink-0 border-line px-2.5 shadow-btn aria-expanded:bg-hover-2">
            <ListFilter size={15}/> 实验
            <span className="tabular-nums text-ink-2">{visibleSeries.length}/{series.length}</span>
          </Button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1">
        {seriesOpen && <ChartSeriesPanel {...seriesControls} series={series} activity={activity} hiddenIds={hiddenIds}
          hoveredId={hoveredId} colorMap={colorMap} aliases={aliases} onClose={() => showSeries(false)}/>}
        <motion.div layoutScroll ref={scrollArea} data-chart-scroll onScroll={clear} className="h-full space-y-5 overflow-x-hidden overflow-y-auto px-3 pt-1 pb-4 [overflow-anchor:none] @[850px]/charts:px-5">
        {loading ? (
          <div className="py-16 text-center text-[13.5px] text-[#9CA3AF]">正在载入图表…</div>
        ) : series.length === 0 || groups.length === 0 ? (
          <div className="py-16 text-center text-[13.5px] text-[#9CA3AF]">
            {chartSearch.trim() ? '无匹配指标' : '这个版本没有逐步曲线'}
          </div>
        ) : (
          groups.map((grp) => {
            const isOpen = !collapsedGroups.includes(grp.id);
            const charts = dragging?.groupId === grp.id
              ? moveChart(grp.charts, dragging.key, dragging.to) : grp.charts;
            return (
              <section key={grp.id} className="space-y-2">
                <div className="flex min-h-6 items-center justify-between">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => toggleGroupCollapsed(grp.id)}
                    className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#374151] cursor-pointer"
                  >
                    {isOpen ? (
                      <ChevronDown className="h-3.5 w-3.5 text-[#8C939D]" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-[#8C939D]" />
                    )}
                    <span title={grp.id}>{grp.id==='train' && groups.some(g=>g.id.startsWith('train ·')) ?
                      '其他训练指标' : grp.id.replace(/^(eval|train)\s*·\s*/i,'')}</span>
                    <span className="rounded-full bg-[#F3F4F6] px-1.5 py-0.2 text-[11px] font-medium text-[#6B7280] tabular-nums">
                      {grp.charts.length}
                    </span>
                  </button>
                  {customOrders[grp.id] && (
                    <button
                      type="button"
                      onClick={() => resetGroupOrder(grp.id)}
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[12px] text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#111827] transition-colors cursor-pointer"
                    >
                      <RotateCcw className="h-3 w-3" />
                      重置排序
                    </button>
                  )}
                </div>

                {isOpen && (
                  <div
                    className={cn(
                      'relative grid grid-cols-1 gap-2 @[850px]/charts:gap-2.5 @[490px]/charts:grid-cols-2',
                      chartColumns === 3 && '@[680px]/charts:grid-cols-3',
                    )}
                  >
                    {charts.map((ch, slot) => (
                      <ChartCard
                        key={ch.key}
                        ch={ch}
                        groupId={grp.id}
                        slot={slot}
                        series={series}
                        visibleSeries={visibleSeries}
                        visibleIds={visibleIds}
                        hoveredId={hoveredId}
                        colorMap={colorMap}
                        seriesLabel={seriesLabel}
                        smoothing={smoothing}
                        logScale={logScale}
                        flashedMap={flashedMap}
                        isDragged={dragging?.groupId === grp.id && dragging?.key === ch.key}
                        onToggleSmooth={toggleChartSmooth}
                        onInspect={inspect}
                        onExpand={setExpandedChartKey}
                        onPreview={previewMove}
                        onDrop={dropChart}
                      />
                    ))}
                  </div>
                )}
              </section>
            );
          })
        )}
        </motion.div>
      </div>

      <Dialog.Root open={!!expandedChart} onOpenChange={open => { if (!open) setExpandedChartKey(null); }}>
        <Dialog.Portal>
          <Dialog.Backdrop className="lt-backdrop backdrop-blur-[1.5px]"/>
          <Dialog.Popup data-chart-dialog className="lt-layer lt-modal" style={{ width: 'min(94vw,1120px)', maxHeight: '94dvh' }}>
            {expandedChart && <ExpandedChart
              key={JSON.stringify([node.id, expandedChart.key, seriesControls.seriesMode, restoreObservation?.observedAt, !visibleSeries.length])}
              ch={expandedChart} visibleSeries={visibleSeries} seriesLabel={seriesLabel} onInspect={inspect}
              colorMap={colorMap} smoothing={smoothing} logScale={logScale}
              onViewChange={onViewChange} toggleChartSmooth={toggleChartSmooth}
              restoreObservation={restoreObservation?.node === node.id ? restoreObservation : undefined}
            />}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
});

function ExpandedChart({
  ch, visibleSeries: series, colorMap, seriesLabel, smoothing, logScale,
  onViewChange, toggleChartSmooth, restoreObservation, onInspect,
}: Pick<SwanChartsProps, 'onViewChange' | 'restoreObservation'>
  & Pick<PlotProps, 'ch' | 'visibleSeries' | 'colorMap' | 'seriesLabel' | 'smoothing' | 'logScale' | 'onInspect'>
  & { toggleChartSmooth: PlotProps['onToggleSmooth'] }) {
  const isEval = ch.group.toLowerCase().includes('eval');
  const chartRaw = !isMetricSmoothed(ch);
  const effSmooth = chartRaw ? 0 : smoothing;
  const scaleMode = logScale ? 'log' : 'linear';
  const visibleIds = new Set(series.map(s => s.id));
  const [pin, setPin] = useState<ChartPin | undefined>(() => {
    const ref = restoreObservation;
    if (!ref || ref.metric !== ch.key || !ref.steps?.length) return;
    const [start,end = start] = ref.steps;
    const focus = ref.series?.[0];
    return { start, end, focus:focus && visibleIds.has(focus) ? focus : undefined };
  });
  const cursor = useRef(pin);
  const select = (point?: ChartPin) => {
    cursor.current = point;
    setPin(point);
    onInspect(ch,point);
  };
  const { baselines, curveIds } = splitBaselineRefs(series, visibleIds, ch.key, colorMap, seriesLabel);
  const plottedSeries = series.filter(s => curveIds.has(s.id));
  const data = buildRows(series, curveIds, ch.key, effSmooth, false, logScale);
  const stats = computeSeriesStats(series, visibleIds, ch.key, colorMap, seriesLabel, effSmooth);
  const baselineIdSet = new Set(baselines.map(b => b.id));
  const baselineVals = baselines.map(b => b.value).filter(v => !logScale || v > 0);
  const lastStepBySeries = new Map<string, number>();
  for (const row of data) {
    for (const s of plottedSeries) {
      if (row[s.id] !== undefined) lastStepBySeries.set(s.id, row.step);
    }
  }

  return (
    <div className="p-3 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Dialog.Title className="flex min-w-0 items-baseline gap-2 text-sm leading-snug">
          <span className="truncate">{renderSplitTitle(ch)}</span>
        </Dialog.Title>

        <div className="flex items-center gap-2.5 shrink-0 max-sm:w-full">
          {smoothing > 0.01 && (
            <div className="inline-flex rounded-md border border-line bg-surface p-0.5 text-[12px]">
              {(
                [
                  [false, '平滑'],
                  [true, '原始'],
                ] as const
              ).map(([isRawOpt, label]) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={chartRaw === isRawOpt}
                  onClick={() => {
                    if (chartRaw !== isRawOpt) toggleChartSmooth(ch);
                  }}
                  className={cn(
                    'rounded px-2.5 py-0.5 font-mono cursor-pointer transition-colors',
                    chartRaw === isRawOpt ? 'bg-ink text-surface' : 'text-ink-2 hover:text-ink',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <div className="inline-flex rounded-md border border-line bg-surface p-0.5 text-[12px]">
            {(['linear', 'log'] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={scaleMode === m}
                onClick={() => onViewChange({ scaleMode: m })}
                className={cn(
                  'rounded px-2.5 py-0.5 font-mono cursor-pointer transition-colors',
                  scaleMode === m ? 'bg-ink text-surface' : 'text-ink-2 hover:text-ink',
                )}
              >
                {m==='linear'?'线性':'对数'}
              </button>
            ))}
          </div>
          <Dialog.Close
            aria-label="关闭图表"
            className="ml-auto rounded-md p-1.5 text-ink-2 hover:bg-hover hover:text-ink cursor-pointer"
          >
            <X className="h-4 w-4" />
          </Dialog.Close>
        </div>
      </div>

      {stats.length > 0 && (
        <div className="my-4 max-h-[32dvh] overflow-auto">
          <table aria-label="曲线统计" className="w-full whitespace-nowrap text-right text-[13px] tabular-nums text-ink-2">
            <thead className="sticky top-0 z-10 bg-surface text-xs text-ink-3">
              <tr>
                {['实验','最新值','变化','最小值','最大值','均值','点数'].map(label=>
                  <th scope="col" key={label} className="border-b border-line py-1.5 pl-5 font-medium first:pl-0 first:text-left">{label}</th>)}
              </tr>
            </thead>
            <tbody>
              {stats.map(st=>{
                const d = st.delta != null ? fmtDelta(st.delta, ch.unit) : null;
                const baseline = baselineIdSet.has(st.id);
                return <tr key={st.id} className="hover:bg-hover">
                  <th scope="row" title={st.label} className="py-1.5 text-left font-normal">
                    <div className="flex min-w-36 max-w-[min(42vw,480px)] items-center gap-2">
                      {baseline ? <span className="w-3 shrink-0 border-t-2 border-dashed" style={{borderColor:st.color}}/> :
                        <span className="size-2 shrink-0 rounded-full" style={{backgroundColor:st.color}}/>}
                      <span className="truncate">{st.label}</span>
                      {baseline && <span className="text-xs text-ink-3">基线</span>}
                    </div>
                  </th>
                  <td className="pl-5 font-medium text-ink">{fmtNum(st.last,ch.unit)}</td>
                  <td className="pl-5" title={st.smoothed ? '平滑后较上一步变化' : '较上一步变化'}>
                    {d && d.dir!=='flat' ? (d.dir==='up'?'↑ ':'↓ ')+d.text : '—'}
                  </td>
                  <td className="pl-5">{fmtNum(st.min,ch.unit)}</td>
                  <td className="pl-5">{fmtNum(st.max,ch.unit)}</td>
                  <td className="pl-5">{fmtNum(st.mean,ch.unit)}</td>
                  <td className="pl-5">{st.count}</td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="relative h-[min(45dvh,440px)] w-full touch-pan-y select-none pt-1"
        tabIndex={0} role="group" aria-label={ch.label + ' 曲线，左右键移动，按住 Shift 选择区间，删除键取消'}
        onKeyDown={e => {
          if (!data.length || e.metaKey || e.ctrlKey || e.altKey) return;
          if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); select(); return; }
          if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
          e.preventDefault();
          const current = cursor.current;
          const step = e.key === 'Home' ? data[0].step : e.key === 'End' ? data.at(-1)!.step :
            e.key === 'ArrowLeft' ? data.filter(r => r.step < (current?.start ?? Infinity)).at(-1)?.step :
              data.find(r => r.step > (current?.end ?? -Infinity))?.step;
          if (step == null) return;
          const anchor = e.shiftKey && current ? (step < current.start ? current.end : current.start) : step;
          select({start:Math.min(anchor,step), end:Math.max(anchor,step), focus:current?.focus});
        }}>
        {data.length === 0 ? (
          <div className="flex h-full items-center justify-center text-[13.5px] text-[#9CA3AF]">
            {logScale ? '无正值数据 (log)' : '暂无数据'}
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={data}
              margin={{ top: 12, right: 20, left: 4, bottom: 4 }}
            >
              <CartesianGrid vertical={false} stroke="#F2F4F7" />
              <XAxis
                dataKey="step"
                type="number"
                domain={['dataMin', 'dataMax']}
                minTickGap={38}
                tick={{ fontSize: 12, fill: '#8C939D', fontFamily: 'ui-monospace, monospace' }}
                tickLine={false}
                axisLine={false}
              />
              <YAxis
                scale={logScale ? 'log' : 'auto'}
                domain={computeYDomain(
                  data,
                  plottedSeries.map((s) => s.id),
                  logScale,
                  ch.unit,
                  baselineVals,
                )}
                width={60}
                tickFormatter={(v) => formatYAxisTick(Number(v), ch.unit)}
                tick={{ fontSize: 12, fill: '#8C939D', fontFamily: 'ui-monospace, monospace' }}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                cursor={{ stroke: '#9CA3AF', strokeWidth: 1 }}
                content={({ active, payload, label, viewBox }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const items = payload.filter(
                    (item) =>
                      item.dataKey != null &&
                      !String(item.dataKey).startsWith('raw__') &&
                      typeof item.value === 'number',
                  );
                  if (items.length === 0) return null;
                  return (
                    <div style={{ maxWidth:viewBox?.width }} className="rounded-md border border-[#E5E8EB] bg-white/95 px-3 py-2 shadow-sm font-mono text-[12px] tabular-nums">
                      <div className="mb-1 text-[#6B7280]">step {label}</div>
                      <div className="space-y-1">
                        {items.map((item) => (
                          <div
                            key={String(item.dataKey)}
                            className="flex items-center justify-between gap-2 leading-4 sm:gap-5"
                          >
                            <span className="flex min-w-0 items-center gap-1.5 text-[#4B5563]">
                              <span
                                className="h-2 w-2 rounded-full shrink-0"
                                style={{ backgroundColor: item.color || '#528d59' }}
                              />
                              <span className="max-w-[220px] truncate">{item.name}</span>
                            </span>
                            <span className="shrink-0 whitespace-nowrap font-semibold text-[#111827]">
                              {fmtNum(Number(item.value), ch.unit)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                }}
              />
              {baselines
                .filter((b) => !logScale || b.value > 0)
                .map((b) => (
                  <ReferenceLine
                    key={`mref-${b.id}`}
                    y={b.value}
                    stroke={b.color}
                    strokeDasharray="5 4"
                    strokeWidth={1.5}
                    strokeOpacity={0.85}
                    label={{
                      value: `${b.label}  ${fmtNum(b.value, ch.unit)}`,
                      position: 'insideTopRight',
                      fill: b.color,
                      fontSize: 11.5,
                      fontFamily: 'ui-monospace, monospace',
                    }}
                  />
                ))}
              {effSmooth > 0.01 &&
                plottedSeries.map((s) => (
                    <Line
                      key={`mraw__${s.id}`}
                      type="linear"
                      dataKey={`raw__${s.id}`}
                      stroke={colorMap.get(s.id)}
                      strokeWidth={1}
                      strokeOpacity={0.18}
                      dot={false}
                      activeDot={false}
                      connectNulls
                      isAnimationActive={false}
                    />
                  ))}
                {plottedSeries.map((s) => {
                  const col = colorMap.get(s.id) || '#528d59';
                  const endStep = lastStepBySeries.get(s.id);
                  return (
                    <Line
                      key={`m-${s.id}`}
                      type="linear"
                      dataKey={s.id}
                      name={seriesLabel(s)}
                      stroke={col}
                      strokeWidth={1.6}
                      dot={(dotProps: { cx?: number; cy?: number; payload?: { step?: number } }) => {
                        if (dotProps.cx == null || dotProps.cy == null) return <g key="empty" />;
                        const isLast = dotProps.payload?.step === endStep;
                        if (isLast) {
                          return (
                            <circle
                              key={`mend-${s.id}`}
                              cx={dotProps.cx}
                              cy={dotProps.cy}
                              r={3.2}
                              fill={col}
                              stroke="#ffffff"
                              strokeWidth={1.2}
                            />
                          );
                        }
                        if (isEval) {
                          return (
                            <circle
                              key={`mev-${s.id}-${dotProps.payload?.step}`}
                              cx={dotProps.cx}
                              cy={dotProps.cy}
                              r={2.4}
                              fill={col}
                            />
                          );
                        }
                        return <g key={`mnone-${dotProps.payload?.step}`} />;
                      }}
                      activeDot={{ r: 4, stroke: '#ffffff', strokeWidth: 1.2 }}
                      connectNulls
                      isAnimationActive={!pin}
                      animationDuration={220}
                      animationEasing="ease-out"
                    />
                  );
                })}
              <Customized component={<ChartBrush rows={data} ids={plottedSeries.map(s => s.id)}
                pin={pin} metric={ch} onPick={select}
                onInspect={(metric,point) => { cursor.current = point; onInspect(metric,point); }}/>}/>
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}
