import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Maximize2, Search, X } from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { armLabel, regimeLabel } from '../lib/aliases';
import { cn } from '../lib/utils';
import type { AliasGlossary, CurvePoint, CurveSeries, HoverReadout, MetricSpec } from '../types';

interface SwanChartsProps {
  metrics: MetricSpec[];
  series: CurveSeries[];
  hiddenIds: Set<string>;
  hoveredId: string | null;
  colorMap: Map<string, string>;
  aliases?: AliasGlossary;
  loading: boolean;
  defaultSmoothing?: number;
  onHoverReadout: (readout: HoverReadout | null) => void;
}

interface SeriesStats {
  id: string;
  label: string;
  color: string;
  last: number;
  delta: number | null;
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
    return { ...p, value: Math.round(prev * 1000) / 1000 };
  });
}

function fmtNum(val: number, unit: string): string {
  const abs = Math.abs(val);
  let s: string;
  if (unit === '%') {
    s = val.toFixed(1);
  } else if (abs >= 1000) {
    s = `${(val / 1000).toFixed(2)}k`;
  } else if (abs < 0.01 && abs > 0) {
    s = val.toFixed(4);
  } else if (abs < 1) {
    s = val.toFixed(3);
  } else {
    s = val.toFixed(2);
  }
  return `${s}${unit}`;
}

function computeSeriesStats(
  series: CurveSeries[],
  visibleIds: Set<string>,
  metricKey: string,
  colorMap: Map<string, string>,
  labelFn: (s: CurveSeries) => string,
): SeriesStats[] {
  const out: SeriesStats[] = [];
  for (const s of series) {
    if (!visibleIds.has(s.id)) continue;
    const pts = s.metrics[metricKey] || [];
    if (pts.length === 0) continue;
    const vals = pts.map((p) => p.value);
    const last = vals[vals.length - 1];
    const prev = vals.length >= 2 ? vals[vals.length - 2] : null;
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    out.push({
      id: s.id,
      label: labelFn(s),
      color: colorMap.get(s.id) || '#528d59',
      last,
      delta: prev != null ? last - prev : null,
      min,
      max,
      mean,
      count: vals.length,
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
  metrics,
  series,
  hiddenIds,
  hoveredId,
  colorMap,
  aliases,
  loading,
  defaultSmoothing = 0.5,
  onHoverReadout,
}: SwanChartsProps) {
  const [chartSearch, setChartSearch] = useState('');
  const [smoothing, setSmoothing] = useState(defaultSmoothing);
  const [scaleMode, setScaleMode] = useState<'linear' | 'log'>('linear');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [expandedChart, setExpandedChart] = useState<MetricSpec | null>(null);

  useEffect(() => {
    setSmoothing(defaultSmoothing);
  }, [defaultSmoothing]);

  useEffect(() => {
    if (!expandedChart) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setExpandedChart(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expandedChart]);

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
    return Array.from(map.entries()).map(([id, charts]) => ({ id, charts }));
  }, [filteredCharts]);

  const logScale = scaleMode === 'log';

  return (
    <div className="flex flex-col bg-white">
      {/* Crisp Editorial Control Bar: Search + Linear/Log + Smoothing + Active Series Pills */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#F0F2F5] px-6 py-2.5">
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

      <div className="px-6 py-5 space-y-6">
        {loading ? (
          <div className="py-16 text-center text-[14px] text-[#9CA3AF]">正在载入图表…</div>
        ) : series.length === 0 || groups.length === 0 ? (
          <div className="py-16 text-center text-[14px] text-[#9CA3AF]">
            当前版本尚未产出曲线数据
          </div>
        ) : (
          groups.map((grp) => {
            const isOpen = !collapsed[grp.id];
            return (
              <section key={grp.id} className="space-y-3">
                <button
                  type="button"
                  onClick={() => setCollapsed((p) => ({ ...p, [grp.id]: !p[grp.id] }))}
                  className="inline-flex items-center gap-2 text-[13.5px] font-medium text-[#374151] cursor-pointer"
                >
                  {isOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 text-[#8C939D]" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-[#8C939D]" />
                  )}
                  <span>{grp.id}</span>
                  <span className="rounded-full bg-[#F3F4F6] px-2 py-0.5 text-[11.5px] font-medium text-[#6B7280] tabular-nums">
                    {grp.charts.length}
                  </span>
                </button>

                {isOpen && (
                  <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2 xl:grid-cols-3">
                    {grp.charts.map((ch) => {
                      const isEval = ch.group.toLowerCase().includes('eval');
                      const data = buildRows(series, visibleIds, ch.key, smoothing, isEval, logScale);
                      const stats = computeSeriesStats(
                        series,
                        visibleIds,
                        ch.key,
                        colorMap,
                        seriesLabel,
                      );
                      const lastStepBySeries = new Map<string, number>();
                      for (const row of data) {
                        for (const s of visibleSeries) {
                          if (row[s.id] !== undefined) lastStepBySeries.set(s.id, row.step);
                        }
                      }

                      return (
                        <div
                          key={ch.key}
                          role="button"
                          tabIndex={0}
                          onClick={() => setExpandedChart(ch)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') setExpandedChart(ch);
                          }}
                          className="group relative rounded-lg border border-[#EBEEF2] bg-white px-4 pt-3.5 pb-2.5 transition-colors hover:border-[#CBD5E1] cursor-pointer"
                        >
                          {/* Editorial Card Header: Left metric name, Right compact last + delta */}
                          <div className="mb-2 flex items-start justify-between gap-3">
                            <div className="min-w-0 text-[13px] leading-snug truncate">
                              {renderSplitTitle(ch)}
                            </div>

                            <div className="shrink-0 space-y-0.5 text-right font-mono text-[11.5px] tabular-nums leading-tight">
                              {stats.slice(0, 2).map((st) => (
                                <div key={st.id} className="flex items-center justify-end gap-1.5">
                                  <span
                                    className="h-1.5 w-1.5 rounded-full shrink-0"
                                    style={{ backgroundColor: st.color }}
                                  />
                                  <span className="font-semibold text-[#111827]">
                                    {fmtNum(st.last, ch.unit)}
                                  </span>
                                  {st.delta != null && Math.abs(st.delta) >= 0.0005 && (
                                    <span className="text-[10.5px] text-[#8C939D]">
                                      {st.delta > 0 ? '▲' : '▼'}
                                      {fmtNum(Math.abs(st.delta), ch.unit)}
                                    </span>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>

                          {/* Subtle expand hint on hover */}
                          <span
                            className="pointer-events-none absolute right-2.5 bottom-2.5 opacity-0 group-hover:opacity-100 transition-opacity text-[#9CA3AF]"
                            title="点击放大查看"
                          >
                            <Maximize2 className="h-3 w-3" />
                          </span>

                          <div className="relative h-[210px] w-full">
                            {data.length === 0 ? (
                              <div className="flex h-full items-center justify-center text-[13px] text-[#9CA3AF]">
                                {logScale ? '无正值数据 (log)' : '—'}
                              </div>
                            ) : (
                              <ResponsiveContainer width="100%" height="100%">
                                <LineChart
                                  data={data}
                                  margin={{ top: 8, right: 10, left: -16, bottom: 0 }}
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
                                    tick={{ fontSize: 11, fill: '#9CA3AF', fontFamily: 'ui-monospace, monospace' }}
                                    tickLine={false}
                                    axisLine={false}
                                  />
                                  <YAxis
                                    scale={logScale ? 'log' : 'auto'}
                                    domain={logScale ? ['auto', 'auto'] : ['auto', 'auto']}
                                    tick={{ fontSize: 11, fill: '#9CA3AF', fontFamily: 'ui-monospace, monospace' }}
                                    tickLine={false}
                                    axisLine={false}
                                    unit={ch.unit}
                                  />
                                  <Tooltip
                                    content={() => null}
                                    cursor={{ stroke: '#CBD5E1', strokeWidth: 1, strokeDasharray: '3 3' }}
                                  />
                                  {!isEval &&
                                    smoothing > 0.01 &&
                                    visibleSeries.map((s) => (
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
                                        isAnimationActive={false}
                                      />
                                    ))}
                                  {visibleSeries.map((s) => {
                                    const dimmed = hoveredId !== null && hoveredId !== s.id;
                                    const focused = hoveredId === s.id;
                                    const endStep = lastStepBySeries.get(s.id);
                                    const col = colorMap.get(s.id) || '#528d59';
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
                                              <circle
                                                key={`end-${s.id}`}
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
                                        isAnimationActive={false}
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
      {expandedChart && (() => {
        const ch = expandedChart;
        const isEval = ch.group.toLowerCase().includes('eval');
        const data = buildRows(series, visibleIds, ch.key, smoothing, isEval, logScale);
        const stats = computeSeriesStats(series, visibleIds, ch.key, colorMap, seriesLabel);
        const lastStepBySeries = new Map<string, number>();
        for (const row of data) {
          for (const s of visibleSeries) {
            if (row[s.id] !== undefined) lastStepBySeries.set(s.id, row.step);
          }
        }

        return (
          <div
            onClick={() => setExpandedChart(null)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-6 backdrop-blur-[1.5px]"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[900px] rounded-lg border border-[#E5E8EB] bg-white px-6 py-5 shadow-2xl"
            >
              {/* Compact Editorial Modal Header */}
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 space-y-0.5">
                  <div className="text-[14px] leading-snug">{renderSplitTitle(ch)}</div>
                  <div className="font-mono text-[11px] text-[#8C939D]">
                    {ch.key} · {ch.group}
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <div className="inline-flex rounded border border-[#E5E8EB] bg-white p-0.5 text-[11px]">
                    {(['linear', 'log'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setScaleMode(m)}
                        className={cn(
                          'rounded px-2 py-0.5 font-mono cursor-pointer',
                          scaleMode === m ? 'bg-[#111827] text-white' : 'text-[#6B7280]',
                        )}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setExpandedChart(null)}
                    className="rounded p-1 text-[#9CA3AF] hover:bg-[#F3F4F6] hover:text-[#111827] cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Clean Static Per-Series Stats Rows (last / Δ / min / max / mean / points) */}
              {stats.length > 0 && (
                <div className="mt-3.5 mb-3 space-y-1.5 font-mono text-[11px] tabular-nums">
                  {stats.map((st) => (
                    <div
                      key={st.id}
                      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1"
                    >
                      <div className="flex items-center gap-2 min-w-[160px] max-w-[260px]">
                        <span
                          className="h-1.5 w-1.5 rounded-full shrink-0"
                          style={{ backgroundColor: st.color }}
                        />
                        <span className="truncate text-[#4B5563]">{st.label}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[11px]">
                        <span>
                          <span className="text-[#9CA3AF] mr-1">last</span>
                          <strong className="font-semibold text-[#111827]">{fmtNum(st.last, ch.unit)}</strong>
                        </span>
                        {st.delta != null && (
                          <span>
                            <span className="text-[#9CA3AF] mr-1">Δ</span>
                            <span className="text-[#374151]">
                              {st.delta > 0 ? '▲' : st.delta < 0 ? '▼' : ''}
                              {fmtNum(Math.abs(st.delta), ch.unit)}
                            </span>
                          </span>
                        )}
                        <span>
                          <span className="text-[#9CA3AF] mr-1">min</span>
                          <span className="text-[#374151]">{fmtNum(st.min, ch.unit)}</span>
                        </span>
                        <span>
                          <span className="text-[#9CA3AF] mr-1">max</span>
                          <span className="text-[#374151]">{fmtNum(st.max, ch.unit)}</span>
                        </span>
                        <span>
                          <span className="text-[#9CA3AF] mr-1">mean</span>
                          <span className="text-[#374151]">{fmtNum(st.mean, ch.unit)}</span>
                        </span>
                        <span>
                          <span className="text-[#9CA3AF] mr-1">points</span>
                          <span className="text-[#374151]">{st.count}</span>
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Large Interactive Chart with Solid Gray Crosshair + Crisp Floating Tooltip */}
              <div className="relative h-[340px] w-full pt-1">
                {data.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-[12.5px] text-[#9CA3AF]">
                    {logScale ? '无正值数据 (log)' : '暂无数据'}
                  </div>
                ) : (
                  <>
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart
                        data={data}
                        margin={{ top: 10, right: 18, left: -6, bottom: 2 }}
                      >
                        <CartesianGrid vertical={false} stroke="#F2F4F7" />
                        <XAxis
                          dataKey="step"
                          type="number"
                          domain={['dataMin', 'dataMax']}
                          minTickGap={34}
                          tick={{ fontSize: 10.5, fill: '#8C939D', fontFamily: 'ui-monospace, monospace' }}
                          tickLine={false}
                          axisLine={false}
                        />
                        <YAxis
                          scale={logScale ? 'log' : 'auto'}
                          domain={['auto', 'auto']}
                          width={46}
                          tick={{ fontSize: 10.5, fill: '#8C939D', fontFamily: 'ui-monospace, monospace' }}
                          tickLine={false}
                          axisLine={false}
                          unit={ch.unit}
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
                              <div className="rounded-md border border-[#E5E8EB] bg-white/95 px-2.5 py-2 shadow-sm font-mono text-[11px] tabular-nums">
                                <div className="mb-1 text-[#6B7280]">step {label}</div>
                                <div className="space-y-0.5">
                                  {items.map((item) => (
                                    <div
                                      key={String(item.dataKey)}
                                      className="flex items-center justify-between gap-4 leading-4"
                                    >
                                      <span className="flex items-center gap-1.5 text-[#4B5563]">
                                        <span
                                          className="h-1.5 w-1.5 rounded-full shrink-0"
                                          style={{ backgroundColor: item.color || '#528d59' }}
                                        />
                                        <span className="max-w-[180px] truncate">{item.name}</span>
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
                        {!isEval &&
                          smoothing > 0.01 &&
                          visibleSeries.map((s) => (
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
                        {visibleSeries.map((s) => {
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
                              isAnimationActive={false}
                            />
                          );
                        })}
                      </LineChart>
                    </ResponsiveContainer>
                    <span className="pointer-events-none absolute left-1 bottom-1 font-mono text-[10px] text-[#9CA3AF]">
                      step
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
