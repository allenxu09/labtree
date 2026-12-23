import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, GripVertical, Maximize2, RotateCcw, Search, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { armLabel, regimeLabel } from '../lib/aliases';
import { cn } from '../lib/utils';
import type { AliasGlossary, CurvePoint, CurveSeries, HoverReadout, MetricSpec } from '../types';

interface SwanChartsProps {
  projectName?: string;
  metrics: MetricSpec[];
  series: CurveSeries[];
  hiddenIds: Set<string>;
  hoveredId: string | null;
  colorMap: Map<string, string>;
  aliases?: AliasGlossary;
  loading: boolean;
  defaultSmoothing?: number;
  chartColumns?: 2 | 3;
  onToggleMetricSmooth?: (metricKey: string, smooth: boolean) => void;
  onHoverReadout: (readout: HoverReadout | null) => void;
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

function emaSmooth(points: CurvePoint[], alpha: number): CurvePoint[] {
  if (alpha <= 0.01 || points.length <= 2) return points;
  let prev = points[0].value;
  return points.map((p, i) => {
    if (i === 0) return p;
    prev = alpha * prev + (1 - alpha) * p.value;
    return { ...p, value: prev };
  });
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

function isMetricSmoothed(ch: MetricSpec): boolean {
  if (typeof ch.smooth === 'boolean') return ch.smooth;
  return !ch.group.toLowerCase().includes('eval');
}

function chartOrderKey(projectName: string) {
  return `labtree:chart-order:v1:${projectName || 'default'}`;
}

function loadChartOrders(projectName: string): Record<string, string[]> {
  try {
    const raw = window.localStorage.getItem(chartOrderKey(projectName));
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, string[]>;
  } catch {
    return {};
  }
}

function saveChartOrders(projectName: string, orders: Record<string, string[]>) {
  try {
    window.localStorage.setItem(chartOrderKey(projectName), JSON.stringify(orders));
  } catch {
    // ignore
  }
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
        <span className="font-normal text-[#8C939D]">{ch.label.slice(0, dotIdx).trim()} · </span>
        <span className="font-semibold text-[#111827]">{ch.label.slice(dotIdx + 1).trim()}</span>
      </span>
    );
  }
  const slashIdx = ch.key.lastIndexOf('/');
  if (slashIdx > 0 && ch.label === ch.key) {
    return (
      <span className="font-mono">
        <span className="font-normal text-[#8C939D]">{ch.key.slice(0, slashIdx + 1)}</span>
        <span className="font-semibold text-[#111827]">{ch.key.slice(slashIdx + 1)}</span>
      </span>
    );
  }
  return <span className="font-semibold text-[#111827]">{ch.label}</span>;
}

export function SwanCharts({
  projectName = 'default',
  metrics,
  series,
  hiddenIds,
  hoveredId,
  colorMap,
  aliases,
  loading,
  defaultSmoothing = 0.5,
  chartColumns = 3,
  onToggleMetricSmooth,
  onHoverReadout,
}: SwanChartsProps) {
  const [chartSearch, setChartSearch] = useState('');
  const [smoothing, setSmoothing] = useState(defaultSmoothing);
  const [scaleMode, setScaleMode] = useState<'linear' | 'log'>('linear');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [expandedChartKey, setExpandedChartKey] = useState<string | null>(null);
  const [customOrders, setCustomOrders] = useState<Record<string, string[]>>(() =>
    loadChartOrders(projectName),
  );
  const [dragging, setDragging] = useState<{ groupId: string; key: string } | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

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

  useEffect(() => {
    setCustomOrders(loadChartOrders(projectName));
  }, [projectName]);

  const toggleChartSmooth = (ch: MetricSpec) => {
    const currentlySmooth = isMetricSmoothed(ch);
    onToggleMetricSmooth?.(ch.key, !currentlySmooth);
  };

  useEffect(() => {
    setSmoothing(defaultSmoothing);
  }, [defaultSmoothing]);

  useEffect(() => {
    if (!expandedChartKey) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setExpandedChartKey(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expandedChartKey]);

  const visibleSeries = useMemo(
    () => series.filter((s) => !hiddenIds.has(s.id)),
    [series, hiddenIds],
  );
  const visibleIds = useMemo(() => new Set(visibleSeries.map((s) => s.id)), [visibleSeries]);
  const multiRegime = useMemo(() => new Set(series.map((s) => s.regime)).size > 1, [series]);

  const seriesLabel = (s: CurveSeries) => {
    const regPrefix = multiRegime && s.regime ? `[${regimeLabel(s.regime, aliases)}] ` : '';
    return `${regPrefix}${armLabel(s.arm, aliases)}${s.display_suffix || ''}`;
  };

  const filteredCharts = metrics.filter((m) => {
    const q = chartSearch.trim().toLowerCase();
    if (!q) return true;
    return `${m.label} ${m.key} ${m.group}`.toLowerCase().includes(q);
  });

  const groups = useMemo(() => {
    const map = new Map<string, MetricSpec[]>();
    for (const c of filteredCharts) {
      const g = c.group || 'metrics';
      const list = map.get(g) ?? [];
      list.push(c);
      map.set(g, list);
    }
    return Array.from(map.entries()).map(([id, charts]) => {
      const order = customOrders[id];
      if (!order || order.length === 0) return { id, charts };
      const idxMap = new Map(order.map((k, i) => [k, i]));
      const sorted = [...charts].sort((a, b) => {
        const ia = idxMap.has(a.key) ? idxMap.get(a.key)! : 9999;
        const ib = idxMap.has(b.key) ? idxMap.get(b.key)! : 9999;
        return ia - ib;
      });
      return { id, charts: sorted };
    });
  }, [filteredCharts, customOrders]);

  const handleReorder = (groupId: string, currentKeys: string[], fromKey: string, toKey: string) => {
    if (fromKey === toKey) return;
    const list = [...currentKeys];
    const fromIdx = list.indexOf(fromKey);
    const toIdx = list.indexOf(toKey);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    setCustomOrders((prev) => {
      const next = { ...prev, [groupId]: list };
      saveChartOrders(projectName, next);
      return next;
    });
  };

  const resetGroupOrder = (groupId: string) => {
    setCustomOrders((prev) => {
      const next = { ...prev };
      delete next[groupId];
      saveChartOrders(projectName, next);
      return next;
    });
  };

  const logScale = scaleMode === 'log';

  return (
    <div className="flex flex-col bg-white">
      {/* Crisp Editorial Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#F0F2F5] px-4 py-2">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <div className="inline-flex rounded border border-[#E5E8EB] bg-white p-0.5 text-[12px]">
            {(['linear', 'log'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setScaleMode(m)}
                className={cn(
                  'rounded px-2.5 py-0.5 font-mono transition cursor-pointer',
                  scaleMode === m
                    ? 'bg-[#111827] font-medium text-white'
                    : 'text-[#6B7280] hover:text-[#111827]',
                )}
              >
                {m}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-2 text-[12.5px] text-[#6B7280]">
            <span>smoothing</span>
            <input
              type="range"
              min={0}
              max={0.9}
              step={0.1}
              value={smoothing}
              onChange={(e) => setSmoothing(parseFloat(e.target.value))}
              className="h-1.5 w-24 accent-[#111827] cursor-pointer"
            />
            <span className="w-7 text-right font-mono tabular-nums text-[#8C939D]">
              {smoothing <= 0.01 ? 'off' : smoothing.toFixed(1)}
            </span>
          </label>
        </div>

        <div className="relative w-56">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9CA3AF]" />
          <input
            type="text"
            value={chartSearch}
            onChange={(e) => setChartSearch(e.target.value)}
            placeholder="搜索指标…"
            className="h-8 w-full rounded-md border border-[#E5E8EB] bg-white pl-8 pr-2.5 text-[13px] text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#1C74DD] focus:outline-none"
          />
        </div>
      </div>

      <div className="px-4 py-3 space-y-3.5">
        {loading ? (
          <div className="py-16 text-center text-[13.5px] text-[#9CA3AF]">正在载入图表…</div>
        ) : series.length === 0 || groups.length === 0 ? (
          <div className="py-16 text-center text-[13.5px] text-[#9CA3AF]">
            当前版本尚未产出曲线数据
          </div>
        ) : (
          groups.map((grp) => {
            const isOpen = !collapsed[grp.id];
            return (
              <section key={grp.id} className="space-y-2">
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => setCollapsed((p) => ({ ...p, [grp.id]: !p[grp.id] }))}
                    className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#374151] cursor-pointer"
                  >
                    {isOpen ? (
                      <ChevronDown className="h-3.5 w-3.5 text-[#8C939D]" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-[#8C939D]" />
                    )}
                    <span>{grp.id}</span>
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
                      'grid grid-cols-1 gap-2.5 lg:grid-cols-2',
                      chartColumns === 3 ? 'xl:grid-cols-3' : 'xl:grid-cols-2',
                    )}
                  >
                    {grp.charts.map((ch) => {
                      const isEval = ch.group.toLowerCase().includes('eval');
                      const chartSmooth = isMetricSmoothed(ch);
                      const chartRaw = !chartSmooth;
                      const effSmooth = chartSmooth ? smoothing : 0;
                      const { baselines, curveIds } = splitBaselineRefs(
                        series,
                        visibleIds,
                        ch.key,
                        colorMap,
                        seriesLabel,
                      );
                      const plottedSeries = visibleSeries.filter((s) => curveIds.has(s.id));
                      const data = buildRows(series, curveIds, ch.key, effSmooth, false, logScale);
                      const stats = computeSeriesStats(
                        series,
                        curveIds,
                        ch.key,
                        colorMap,
                        seriesLabel,
                        effSmooth,
                      );
                      const lastStepBySeries = new Map<string, number>();
                      for (const row of data) {
                        for (const s of plottedSeries) {
                          if (row[s.id] !== undefined) lastStepBySeries.set(s.id, row.step);
                        }
                      }
                      const baselineVals = baselines
                        .map((b) => b.value)
                        .filter((v) => !logScale || v > 0);
                      const isDragged = dragging?.groupId === grp.id && dragging?.key === ch.key;
                      const isDropTarget =
                        dragging?.groupId === grp.id &&
                        dragging?.key !== ch.key &&
                        dragOverKey === ch.key;

                      return (
                        <div
                          key={ch.key}
                          role="button"
                          tabIndex={0}
                          draggable
                          onDragStart={(e) => {
                            setDragging({ groupId: grp.id, key: ch.key });
                            e.dataTransfer.effectAllowed = 'move';
                            e.dataTransfer.setData('text/plain', ch.key);
                          }}
                          onDragOver={(e) => {
                            if (dragging?.groupId !== grp.id) return;
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'move';
                            if (dragOverKey !== ch.key) setDragOverKey(ch.key);
                          }}
                          onDragLeave={() => {
                            if (dragOverKey === ch.key) setDragOverKey(null);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            if (dragging && dragging.groupId === grp.id) {
                              handleReorder(
                                grp.id,
                                grp.charts.map((c) => c.key),
                                dragging.key,
                                ch.key,
                              );
                            }
                            setDragging(null);
                            setDragOverKey(null);
                          }}
                          onDragEnd={() => {
                            setDragging(null);
                            setDragOverKey(null);
                          }}
                          onClick={() => setExpandedChartKey(ch.key)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') setExpandedChartKey(ch.key);
                          }}
                          className={cn(
                            'group relative rounded-[8px] border bg-white px-3 pt-2.5 pb-1.5 transition-colors duration-150 cursor-pointer',
                            isDropTarget
                              ? 'border-[#1C74DD] ring-1 ring-[#1C74DD]/30 bg-accent-tint/15'
                              : 'border-[#EBEEF2] hover:border-[#CBD5E1]',
                            isDragged && 'opacity-45 scale-[0.98]',
                          )}
                        >
                          {/* Editorial Card Header: Left metric name + drag handle, Right compact last + delta */}
                          <div className="mb-1 flex items-start justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0 text-[12.5px] leading-snug">
                              <GripVertical className="h-3 w-3 shrink-0 -ml-1 text-[#CBD5E1] opacity-0 group-hover:opacity-100 transition-opacity cursor-grab" />
                              <span className="truncate">{renderSplitTitle(ch)}</span>
                              {smoothing > 0.01 && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleChartSmooth(ch);
                                  }}
                                  title={chartRaw ? '当前原始值 · 点击启用平滑并写入配置' : '当前平滑 · 点击切为原始值并写入配置'}
                                  className={cn(
                                    'shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-mono transition-opacity cursor-pointer',
                                    chartRaw
                                      ? 'bg-[#F3F4F6] text-[#374151] opacity-100'
                                      : 'text-[#9CA3AF] hover:bg-[#F3F4F6] hover:text-[#374151] opacity-0 group-hover:opacity-100',
                                  )}
                                >
                                  {chartRaw ? 'raw' : 'smooth'}
                                </button>
                              )}
                            </div>

                            {(() => {
                              const shownStats = stats.slice(0, 4);
                              const hasDeltaCol = shownStats.some((st) => st.delta != null);
                              return (
                                <div
                                  className={cn(
                                    'shrink-0 grid items-center gap-x-2 gap-y-0.5 text-right font-mono text-[11px] tabular-nums leading-tight',
                                    hasDeltaCol ? 'grid-cols-[auto_auto]' : 'grid-cols-1',
                                  )}
                                >
                                  {shownStats.map((st) => {
                                    const flashTs = flashedMap.get(`${ch.key}::${st.id}`);
                                    const d = st.delta != null ? fmtDelta(st.delta, ch.unit) : null;
                                    const deltaTitle = st.smoothed
                                      ? '平滑后较上一步变化'
                                      : '较上一步变化';
                                    return (
                                      <Fragment key={st.id}>
                                        <span
                                          key={flashTs ? `f-${flashTs}` : 'static'}
                                          className={cn(
                                            'inline-flex items-center justify-end gap-1.5 rounded px-1 -mx-1',
                                            flashTs && 'animate-metric-flash',
                                          )}
                                        >
                                          <span
                                            className="h-1.5 w-1.5 rounded-full shrink-0"
                                            style={{ backgroundColor: st.color }}
                                          />
                                          <span className="font-semibold text-[#111827]">
                                            {fmtNum(st.last, ch.unit)}
                                          </span>
                                        </span>
                                        {hasDeltaCol && (
                                          <span
                                            title={d ? deltaTitle : undefined}
                                            className="inline-flex items-center justify-end gap-0.5 text-[10px] text-[#8C939D]"
                                          >
                                            {d && d.dir !== 'flat' ? (
                                              <>
                                                <span className="text-[8.5px] leading-none">
                                                  {d.dir === 'up' ? '▲' : '▼'}
                                                </span>
                                                <span>{d.text}</span>
                                              </>
                                            ) : (
                                              <span className="text-[#CBD5E1]">—</span>
                                            )}
                                          </span>
                                        )}
                                      </Fragment>
                                    );
                                  })}
                                </div>
                              );
                            })()}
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
                                  margin={{ top: 6, right: 8, left: 0, bottom: 0 }}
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
                                    onHoverReadout({
                                      step: Number(step),
                                      metricLabel: ch.label,
                                      unit: ch.unit,
                                      values,
                                    });
                                  }}
                                  onMouseLeave={() => onHoverReadout(null)}
                                >
                                  <CartesianGrid vertical={false} stroke="#F2F4F7" />
                                  <XAxis
                                    dataKey="step"
                                    height={18}
                                    tick={{ fontSize: 10.5, fill: '#9CA3AF', fontFamily: 'ui-monospace, monospace' }}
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
                                    tickCount={4}
                                    width={44}
                                    tickFormatter={(v) => formatYAxisTick(Number(v), ch.unit)}
                                    tick={{ fontSize: 10.5, fill: '#9CA3AF', fontFamily: 'ui-monospace, monospace' }}
                                    tickLine={false}
                                    axisLine={false}
                                  />
                                  <Tooltip
                                    cursor={{ stroke: '#9CA3AF', strokeWidth: 1, strokeDasharray: '3 3' }}
                                    content={({ active, payload, label }) => {
                                      if (!active || !payload || payload.length === 0) return null;
                                      const items = payload.filter(
                                        (item) =>
                                          item.dataKey != null &&
                                          !String(item.dataKey).startsWith('raw__') &&
                                          typeof item.value === 'number',
                                      );
                                      if (items.length === 0) return null;
                                      return (
                                        <div className="rounded-md border border-[#E5E8EB] bg-white/95 px-2.5 py-1.5 shadow-sm font-mono text-[11px] tabular-nums">
                                          <div className="mb-1 text-[#6B7280]">step {label}</div>
                                          <div className="space-y-0.5">
                                            {items.map((item) => (
                                              <div
                                                key={String(item.dataKey)}
                                                className="flex items-center justify-between gap-3 leading-4"
                                              >
                                                <span className="flex items-center gap-1.5 text-[#4B5563]">
                                                  <span
                                                    className="h-1.5 w-1.5 rounded-full shrink-0"
                                                    style={{ backgroundColor: item.color || '#528d59' }}
                                                  />
                                                  <span className="max-w-[140px] truncate">{item.name}</span>
                                                </span>
                                                <span className="font-semibold text-[#111827]">
                                                  {fmtNum(Number(item.value), ch.unit)}
                                                </span>
                                              </div>
                                            ))}
                                            {baselines.map((b) => (
                                              <div
                                                key={`tip-b-${b.id}`}
                                                className="flex items-center justify-between gap-3 border-t border-[#F0F2F5] pt-0.5 leading-4 text-[#6B7280]"
                                              >
                                                <span className="flex items-center gap-1.5">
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
                                        type="monotone"
                                        dataKey={`raw__${s.id}`}
                                        stroke={colorMap.get(s.id)}
                                        strokeWidth={1}
                                        strokeOpacity={hoveredId && hoveredId !== s.id ? 0.05 : 0.16}
                                        dot={false}
                                        activeDot={false}
                                        connectNulls
                                        isAnimationActive={true}
                                        animationDuration={320}
                                        animationEasing="ease-out"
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
                                        activeDot={{ r: 4 }}
                                        connectNulls
                                        isAnimationActive={true}
                                        animationDuration={320}
                                        animationEasing="ease-out"
                                      />
                                    );
                                  })}
                                </LineChart>
                              </ResponsiveContainer>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })
        )}
      </div>

      {/* Click-to-Expand Full-Size Chart Lightbox Modal (MiMo editorial style) */}
      <AnimatePresence>
      {expandedChart && (() => {
        const ch = expandedChart;
        const isEval = ch.group.toLowerCase().includes('eval');
        const chartSmooth = isMetricSmoothed(ch);
        const chartRaw = !chartSmooth;
        const effSmooth = chartSmooth ? smoothing : 0;
        const { baselines, curveIds } = splitBaselineRefs(
          series,
          visibleIds,
          ch.key,
          colorMap,
          seriesLabel,
        );
        const plottedSeries = visibleSeries.filter((s) => curveIds.has(s.id));
        const data = buildRows(series, curveIds, ch.key, effSmooth, false, logScale);
        const stats = computeSeriesStats(series, visibleIds, ch.key, colorMap, seriesLabel, effSmooth);
        const baselineIdSet = new Set(baselines.map((b) => b.id));
        const baselineVals = baselines
          .map((b) => b.value)
          .filter((v) => !logScale || v > 0);
        const lastStepBySeries = new Map<string, number>();
        for (const row of data) {
          for (const s of plottedSeries) {
            if (row[s.id] !== undefined) lastStepBySeries.set(s.id, row.step);
          }
        }

        return (
          <motion.div
            key="chart-lightbox-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setExpandedChartKey(null)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-5 backdrop-blur-[1.5px]"
          >
            <motion.div
              key="chart-lightbox-card"
              initial={{ opacity: 0, scale: 0.96, y: 6 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 4 }}
              transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-[92vw] max-w-[1120px] rounded-[14px] bg-white px-7 py-6 shadow-overlay"
            >
              {/* Clean Editorial Modal Header (zero redundant subtitle noise) */}
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0 text-[16px] leading-snug truncate">
                  {renderSplitTitle(ch)}
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  {smoothing > 0.01 && (
                    <div className="inline-flex rounded-md border border-[#E5E8EB] bg-white p-0.5 text-[12px]">
                      {(
                        [
                          [false, 'smooth'],
                          [true, 'raw'],
                        ] as const
                      ).map(([isRawOpt, label]) => (
                        <button
                          key={label}
                          type="button"
                          onClick={() => {
                            if (chartRaw !== isRawOpt) toggleChartSmooth(ch);
                          }}
                          className={cn(
                            'rounded px-2.5 py-0.5 font-mono cursor-pointer transition-colors',
                            chartRaw === isRawOpt ? 'bg-[#111827] text-white' : 'text-[#6B7280] hover:text-[#111827]',
                          )}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="inline-flex rounded-md border border-[#E5E8EB] bg-white p-0.5 text-[12px]">
                    {(['linear', 'log'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setScaleMode(m)}
                        className={cn(
                          'rounded px-2.5 py-0.5 font-mono cursor-pointer transition-colors',
                          scaleMode === m ? 'bg-[#111827] text-white' : 'text-[#6B7280] hover:text-[#111827]',
                        )}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setExpandedChartKey(null)}
                    className="rounded-md p-1.5 text-[#9CA3AF] hover:bg-[#F3F4F6] hover:text-[#111827] cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Clean Static Per-Series Stats Rows (aligned CSS grid) */}
              {stats.length > 0 && (
                <div className="mt-4 mb-3.5 grid grid-cols-[minmax(180px,1fr)_auto_auto_auto_auto_auto_auto] items-center gap-x-5 gap-y-2 font-mono text-[12.5px] tabular-nums">
                  {stats.map((st) => {
                    const d = st.delta != null ? fmtDelta(st.delta, ch.unit) : null;
                    return (
                      <Fragment key={st.id}>
                        <div className="flex items-center gap-2 min-w-0 pr-2">
                          {baselineIdSet.has(st.id) ? (
                            <span
                              className="inline-block w-3 border-t-2 border-dashed shrink-0"
                              style={{ borderColor: st.color }}
                            />
                          ) : (
                            <span
                              className="h-2 w-2 rounded-full shrink-0"
                              style={{ backgroundColor: st.color }}
                            />
                          )}
                          <span className="truncate text-[#374151]">{st.label}</span>
                          {baselineIdSet.has(st.id) && (
                            <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[10.5px] text-[#6B7280] shrink-0">
                              base @0
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-2 whitespace-nowrap">
                          <span className="text-[#9CA3AF]">last</span>
                          <strong className="font-semibold text-[#111827]">{fmtNum(st.last, ch.unit)}</strong>
                        </div>
                        <div
                          className="flex items-center justify-between gap-2 whitespace-nowrap"
                          title={d ? (st.smoothed ? '平滑后较上一步变化' : '较上一步变化') : undefined}
                        >
                          <span className="text-[#9CA3AF]">Δ</span>
                          {d && d.dir !== 'flat' ? (
                            <span className="inline-flex items-center gap-0.5 text-[#374151]">
                              <span className="text-[9.5px] leading-none">
                                {d.dir === 'up' ? '▲' : '▼'}
                              </span>
                              <span>{d.text}</span>
                            </span>
                          ) : (
                            <span className="text-[#CBD5E1]">—</span>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-2 whitespace-nowrap">
                          <span className="text-[#9CA3AF]">min</span>
                          <span className="text-[#374151]">{fmtNum(st.min, ch.unit)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2 whitespace-nowrap">
                          <span className="text-[#9CA3AF]">max</span>
                          <span className="text-[#374151]">{fmtNum(st.max, ch.unit)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2 whitespace-nowrap">
                          <span className="text-[#9CA3AF]">mean</span>
                          <span className="text-[#374151]">{fmtNum(st.mean, ch.unit)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2 whitespace-nowrap">
                          <span className="text-[#9CA3AF]">points</span>
                          <span className="text-[#374151]">{st.count}</span>
                        </div>
                      </Fragment>
                    );
                  })}
                </div>
              )}

              {/* Large Interactive Chart with Solid Gray Crosshair + Crisp Floating Tooltip */}
              <div className="relative h-[440px] w-full pt-1">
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
                        content={({ active, payload, label }) => {
                          if (!active || !payload || payload.length === 0) return null;
                          const items = payload.filter(
                            (item) =>
                              item.dataKey != null &&
                              !String(item.dataKey).startsWith('raw__') &&
                              typeof item.value === 'number',
                          );
                          if (items.length === 0) return null;
                          return (
                            <div className="rounded-md border border-[#E5E8EB] bg-white/95 px-3 py-2 shadow-sm font-mono text-[12px] tabular-nums">
                              <div className="mb-1 text-[#6B7280]">step {label}</div>
                              <div className="space-y-1">
                                {items.map((item) => (
                                  <div
                                    key={String(item.dataKey)}
                                    className="flex items-center justify-between gap-5 leading-4"
                                  >
                                    <span className="flex items-center gap-1.5 text-[#4B5563]">
                                      <span
                                        className="h-2 w-2 rounded-full shrink-0"
                                        style={{ backgroundColor: item.color || '#528d59' }}
                                      />
                                      <span className="max-w-[220px] truncate">{item.name}</span>
                                    </span>
                                    <span className="font-semibold text-[#111827]">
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
                              isAnimationActive={true}
                              animationDuration={320}
                              animationEasing="ease-out"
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
                              isAnimationActive={true}
                              animationDuration={320}
                              animationEasing="ease-out"
                            />
                          );
                        })}
                    </LineChart>
                  </ResponsiveContainer>
                )}
              </div>
            </motion.div>
          </motion.div>
        );
      })()}
      </AnimatePresence>
    </div>
  );
}
