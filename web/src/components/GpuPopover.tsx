import { useId, useState } from 'react';
import { AlertCircle, ChevronDown, Download, RefreshCw } from 'lucide-react';
import { workerLabel } from '../lib/aliases';
import { Button } from './ui/button';
import type { DisplayTimezone } from '../lib/prefs';
import type { AliasGlossary, GpuDevice, GpuHistoryPoint, GpuProbeResponse } from '../types';

interface GpuPopoverProps {
  gpu: GpuProbeResponse | null;
  aliases?: AliasGlossary;
  loading: boolean;
  windowMin?: number;
  timezone?: DisplayTimezone;
  onRefresh: () => void;
  onRsync: () => Promise<void>;
  rsyncBusy: boolean;
  rsyncMsg: string | null;
}

interface TimePoint {
  ts: string;
  epoch: number;
  pct: number;
}

interface SparklineCardProps {
  label: string;
  valueText: string;
  color: string;
  points: TimePoint[];
  windowMin: number;
  timezone: DisplayTimezone;
}

function fmtClock(epochSec: number, timezone: DisplayTimezone): string {
  const opts: Intl.DateTimeFormatOptions = {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(timezone === 'local' ? {} : { timeZone: timezone }),
  };
  return new Intl.DateTimeFormat('zh-CN', opts).format(new Date(epochSec * 1000));
}

function SparklineCard({ label, valueText, color, points, windowMin, timezone }: SparklineCardProps) {
  const gradId = useId();
  const clipId = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const w = 180;
  const h = 44;
  const padY = 4;
  const innerH = h - padY * 2;
  const windowSec = Math.max(60, windowMin * 60);

  const latestEpoch = points.length > 0 ? points[points.length - 1].epoch : Date.now() / 1000;
  const windowEnd = latestEpoch;
  const windowStart = windowEnd - windowSec;

  const windowed: TimePoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (pt.epoch >= windowStart) {
      if (windowed.length === 0 && i > 0) {
        windowed.push(points[i - 1]);
      }
      windowed.push(pt);
    }
  }
  const activePoints = windowed.length > 0 ? windowed : points.slice(-1);

  const coords = activePoints.map((pt) => {
    const ratio = (pt.epoch - windowStart) / windowSec;
    const x = ratio * w;
    const clamped = Math.min(100, Math.max(0, pt.pct));
    const y = padY + innerH - (clamped / 100) * innerH;
    return { x, y, pt };
  });

  const linePath =
    coords.length === 1
      ? `M ${(coords[0].x - 8).toFixed(1)} ${coords[0].y.toFixed(1)} L ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`
      : coords
          .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
          .join(' ');
  const areaPath =
    coords.length === 1
      ? `${linePath} L ${coords[0].x.toFixed(1)} ${h} L ${(coords[0].x - 8).toFixed(1)} ${h} Z`
      : coords.length > 1
        ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${h} L ${coords[0].x.toFixed(1)} ${h} Z`
        : '';
  const activeCoord =
    hoverIdx != null && coords[hoverIdx]
      ? coords[hoverIdx]
      : coords.length > 0
        ? coords[coords.length - 1]
        : null;

  return (
    <div className="rounded-md border border-[#E5E8EB] bg-[#FAFAFB]/70 px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-2 tabular-nums">
        <span className="text-[12.5px] text-[#6B7280]">{label}</span>
        <span className="text-[13.5px] font-semibold text-[#111827]">
          {hoverIdx != null && activePoints[hoverIdx]
            ? `${Math.round(activePoints[hoverIdx].pct)}%`
            : valueText}
        </span>
      </div>
      <div className="mt-1.5 relative">
        <svg
          viewBox={`0 0 ${w} ${h}`}
          className="h-[44px] w-full overflow-visible"
          preserveAspectRatio="none"
          onMouseLeave={() => setHoverIdx(null)}
          onMouseMove={(e) => {
            if (coords.length === 0) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const targetX = Math.min(w, Math.max(0, ((e.clientX - rect.left) / rect.width) * w));
            let bestIdx = 0;
            let bestDist = Infinity;
            for (let i = 0; i < coords.length; i++) {
              const d = Math.abs(coords[i].x - targetX);
              if (d < bestDist) {
                bestDist = d;
                bestIdx = i;
              }
            }
            setHoverIdx(bestIdx);
          }}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.22" />
              <stop offset="100%" stopColor={color} stopOpacity="0.01" />
            </linearGradient>
            <clipPath id={clipId}>
              <rect x="0" y="0" width={w} height={h} />
            </clipPath>
          </defs>
          <line
            x1="0"
            y1={h / 2}
            x2={w}
            y2={h / 2}
            stroke="#E5E8EB"
            strokeWidth="1"
            strokeDasharray="2 3"
          />
          <g clipPath={`url(#${clipId})`}>
            {areaPath && <path d={areaPath} fill={`url(#${gradId})`} />}
            {linePath && (
              <path
                d={linePath}
                fill="none"
                stroke={color}
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </g>
          {activeCoord && activeCoord.x >= 0 && (
            <circle
              cx={activeCoord.x}
              cy={activeCoord.y}
              r="3"
              fill={color}
              stroke="#ffffff"
              strokeWidth="1.5"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        <div className="mt-1 flex items-center justify-between text-[10.5px] text-[#9CA3AF] tabular-nums">
          <span>{fmtClock(windowStart, timezone)}</span>
          <span>
            {hoverIdx != null && activePoints[hoverIdx]
              ? activePoints[hoverIdx].ts
              : `${fmtClock(windowEnd, timezone)} · ${windowMin}m`}
          </span>
        </div>
      </div>
    </div>
  );
}

function formatShortCheckedAt(checkedAt?: string): string {
  if (!checkedAt) return '';
  return checkedAt.replace(/^\d{4}-/, '');
}

function shortGpuName(rawName?: string | null, fallback?: string | null): string {
  const fb = fallback && fallback.toLowerCase() !== 'auto' ? fallback : 'GPU';
  if (!rawName || !rawName.trim()) return fb;
  const cleaned = rawName
    .trim()
    .replace(/^(?:NVIDIA|AMD)\s+/i, '')
    .replace(/^GeForce\s+/i, '')
    .replace(/^Tesla\s+/i, '')
    .replace(/[- ](?:SXM\d*|PCIE|NVL|HBM\d*)(?:[- ]\d+GB)?.*$/i, '')
    .replace(/[- ]\d+GB.*$/i, '')
    .trim();
  return cleaned || fb;
}

export function GpuPopover({
  gpu,
  aliases,
  loading,
  windowMin = 10,
  timezone = 'Asia/Shanghai',
  onRefresh,
  onRsync,
  rsyncBusy,
  rsyncMsg,
}: GpuPopoverProps) {
  const [open, setOpen] = useState(false);

  if (!gpu?.configured) return null;
  const d = gpu.data;
  const gpus: GpuDevice[] = Array.isArray(d?.gpus) && d.gpus.length > 0 ? d.gpus : [];
  const isMultiGpu = gpus.length > 1;

  const memUsedGb = d?.mem_used_mib != null ? Math.round(d.mem_used_mib / 1024) : null;
  const memTotalGb = d?.mem_total_mib != null ? Math.round(d.mem_total_mib / 1024) : null;
  const memGb = memUsedGb != null && memTotalGb != null ? `${memUsedGb}/${memTotalGb}G` : null;
  const memPct =
    d?.mem_used_mib != null && d?.mem_total_mib
      ? Math.min(100, Math.round((d.mem_used_mib / d.mem_total_mib) * 100))
      : null;
  const utilPct = d?.gpu_util != null ? Math.min(100, Math.max(0, Math.round(d.gpu_util))) : null;

  const history: GpuHistoryPoint[] = gpu.history || [];
  const nowSec = Date.now() / 1000;
  const utilPoints: TimePoint[] = history
    .filter((pt) => pt.util != null)
    .map((pt, idx) => ({
      ts: pt.ts,
      epoch: pt.epoch ?? nowSec - (history.length - idx) * 30,
      pct: Number(pt.util),
    }));
  if (utilPoints.length === 0 && utilPct != null) {
    utilPoints.push({ ts: formatShortCheckedAt(gpu.checked_at), epoch: nowSec, pct: utilPct });
  }

  const memPoints: TimePoint[] = history
    .filter((pt) => pt.mem_pct != null)
    .map((pt, idx) => ({
      ts: pt.ts,
      epoch: pt.epoch ?? nowSec - (history.length - idx) * 30,
      pct: Number(pt.mem_pct),
    }));
  if (memPoints.length === 0 && memPct != null) {
    memPoints.push({ ts: formatShortCheckedAt(gpu.checked_at), epoch: nowSec, pct: memPct });
  }

  const liveShort = shortGpuName(gpus[0]?.name || d?.gpu_name, gpu.label);
  const pillLabel = isMultiGpu
    ? `${gpus.length}×${liveShort} avg ${utilPct ?? '—'}%`
    : d
      ? `${liveShort} ${utilPct ?? '—'}%`
      : liveShort;

  const headerName = isMultiGpu
    ? `${gpus.length}× ${gpus[0]?.name || d?.gpu_name || gpu.label}`
    : d?.gpu_name || gpu.label;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-8 items-center gap-2 rounded-md border border-[#E5E8EB] bg-white px-2.5 text-[13px] font-medium text-[#1F2937] hover:bg-[#F9FAFB] cursor-pointer tabular-nums whitespace-nowrap"
      >
        {gpu.ok ? (
          <span className="h-2 w-2 rounded-full bg-[#4e9553]" />
        ) : (
          <AlertCircle className="h-3.5 w-3.5 text-amber-500" />
        )}
        <span>
          {pillLabel}
          {memGb ? ` · ${memGb}` : ''}
        </span>
        <ChevronDown className="h-3.5 w-3.5 text-[#9CA3AF]" />
      </button>

      {open && (
        <div className="absolute right-0 z-40 mt-1.5 w-[460px] max-w-[94vw] rounded-xl border border-[#E5E8EB] bg-white p-4 shadow-lg space-y-3.5 @max-[980px]/overview:left-0 @max-[980px]/overview:right-auto @max-[980px]/overview:max-w-[calc(100cqw-24px)]">
          {/* Header */}
          <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#F0F2F5]">
            <div className="min-w-0">
              <div className="text-[14.5px] font-semibold text-[#111827] whitespace-nowrap truncate">
                {headerName}
              </div>
              <div className="mt-0.5 text-[12.5px] text-[#6B7280] tabular-nums whitespace-nowrap">
                {formatShortCheckedAt(gpu.checked_at)}
                {d?.temp_c != null ? ` · ${isMultiGpu ? 'max ' : ''}${d.temp_c}°C` : ''}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {gpu.has_rsync && (
                <Button variant="outline" size="sm" disabled={rsyncBusy} onClick={onRsync}>
                  <Download className="h-3.5 w-3.5" />
                  {rsyncBusy ? 'Syncing…' : 'Sync'}
                </Button>
              )}
              <Button variant="default" size="sm" disabled={loading} onClick={onRefresh}>
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </Button>
            </div>
          </div>

          {rsyncMsg && (
            <div className="rounded-md bg-[#f1f8f2] px-3 py-1.5 text-[12.5px] text-[#2b6130]">
              {rsyncMsg}
            </div>
          )}

          {!rsyncMsg && (gpu.sync_running || gpu.auto_sync) && (
            <div className="flex items-center justify-between text-[12px] text-[#6B7280] tabular-nums">
              <span>
                {gpu.sync_running
                  ? '检测到新进度，正在后台自动同步…'
                  : gpu.auto_sync?.ok
                    ? `${gpu.auto_sync.auto ? '自动同步' : '已同步'} · ${gpu.auto_sync.reason}`
                    : `同步失败 · ${gpu.auto_sync?.reason || ''}`}
              </span>
              {!gpu.sync_running && gpu.auto_sync?.at && (
                <span className="text-[#9CA3AF]">
                  {formatShortCheckedAt(gpu.auto_sync.at).replace(/\s*UTC\+8$/, '')}
                </span>
              )}
            </div>
          )}

          {/* True Time-Linear Sparklines */}
          {(utilPoints.length > 0 || memPoints.length > 0) && (
            <div className="grid grid-cols-2 gap-3">
              {utilPoints.length > 0 && (
                <SparklineCard
                  label={isMultiGpu ? '平均利用率' : '利用率'}
                  valueText={`${utilPct ?? Math.round(utilPoints[utilPoints.length - 1].pct)}%`}
                  color="#4e9553"
                  points={utilPoints}
                  windowMin={windowMin}
                  timezone={timezone}
                />
              )}
              {memPoints.length > 0 && (
                <SparklineCard
                  label={isMultiGpu ? '总显存' : '显存'}
                  valueText={memGb || `${Math.round(memPoints[memPoints.length - 1].pct)}%`}
                  color="#1C74DD"
                  points={memPoints}
                  windowMin={windowMin}
                  timezone={timezone}
                />
              )}
            </div>
          )}

          {/* Multi-GPU Compact Per-Card Breakdown (shown automatically when >= 2 GPUs) */}
          {isMultiGpu && (
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium text-[#6B7280]">各卡状态</div>
              <div className="max-h-40 overflow-y-auto rounded-md border border-[#E5E8EB] divide-y divide-[#F0F2F5] bg-[#FAFAFB]/60">
                {gpus.map((g) => {
                  const u = g.util != null ? Math.min(100, Math.max(0, Math.round(g.util))) : 0;
                  const mu = g.mem_used_mib != null ? Math.round(g.mem_used_mib / 1024) : null;
                  const mt = g.mem_total_mib != null ? Math.round(g.mem_total_mib / 1024) : null;
                  return (
                    <div
                      key={g.index}
                      className="flex items-center justify-between gap-3 px-3 py-1.5 text-[12.5px] tabular-nums"
                    >
                      <span className="w-12 shrink-0 font-mono text-[#6B7280]">GPU {g.index}</span>
                      <div className="flex-1 h-1.5 overflow-hidden rounded-full bg-[#E5E8EB]">
                        <div className="h-full rounded-full bg-[#4e9553]" style={{ width: `${u}%` }} />
                      </div>
                      <span className="w-10 text-right font-medium text-[#111827]">{u}%</span>
                      <span className="w-16 text-right text-[#555555]">
                        {mu != null && mt != null ? `${mu}/${mt}G` : '—'}
                      </span>
                      <span className="w-10 text-right text-[#8C939D]">
                        {g.temp_c != null ? `${g.temp_c}°C` : '—'}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Active Running Processes */}
          <div className="space-y-2">
            <div className="text-[12.5px] font-medium text-[#6B7280]">
              当前运行进程{d?.workers?.length ? ` (${d.workers.length})` : ''}
            </div>
            {d?.workers && d.workers.length > 0 ? (
              d.workers.map((w) => {
                const pct =
                  w.step != null && w.total_steps > 0
                    ? Math.min(100, Math.round((w.step / w.total_steps) * 100))
                    : 0;
                const wl = workerLabel(w.name, aliases);
                return (
                  <div
                    key={w.pid}
                    className="rounded-md border border-[#E5E8EB] bg-[#FAFAFB] px-3 py-2.5"
                    title={w.name}
                  >
                    <div className="flex items-center justify-between gap-2 text-[13.5px]">
                      <div className="min-w-0 flex items-center gap-2">
                        <span className="truncate font-medium text-[#111827]">{wl.title}</span>
                        {w.gpu_ids && w.gpu_ids.length > 0 && (
                          <span className="shrink-0 rounded bg-[#EFEFF1] px-1.5 py-0.5 font-mono text-[11px] text-[#555555]">
                            GPU {w.gpu_ids.join(',')}
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 tabular-nums text-[#374151]">
                        {w.step ?? '?'}/{w.total_steps}
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#E5E8EB]">
                      <div
                        className="h-full rounded-full bg-[#111827] transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    {w.eval_clean != null && (
                      <div className="mt-1.5 text-[12.5px] text-[#6B7280] tabular-nums">
                        eval@{w.eval_step}: {w.eval_clean}% / {w.eval_hack ?? 0}%
                      </div>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="rounded-md border border-dashed border-[#E5E8EB] px-3 py-4 text-center text-[13px] text-[#9CA3AF]">
                当前无运行进程
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
