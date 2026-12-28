import { useId, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { AlertCircle, ArrowUpRight, ChevronDown, Cpu, Download, RefreshCw } from 'lucide-react';
import { armLabel, workerLabel } from '../lib/aliases';
import { Button } from './ui/button';
import type { DisplayTimezone } from '../lib/prefs';
import type { AliasGlossary, GpuDevice, GpuHistoryPoint, GpuProbeResponse } from '../types';

interface GpuPopoverProps {
  gpu: GpuProbeResponse | null;
  inline?: boolean;
  onViewCompute?: () => void;
  aliases?: AliasGlossary;
  loading: boolean;
  windowMin?: number;
  timezone?: DisplayTimezone;
  onRefresh: () => void;
  onRsync: () => Promise<void>;
  rsyncBusy: boolean;
  syncError: string | null;
}

interface TimePoint {
  epoch: number;
  memoryGb?: number | null;
  pct: number;
}

interface SparklineCardProps {
  label: string;
  valueText: string;
  color: string;
  points: TimePoint[];
  windowMin: number;
  timezone: DisplayTimezone;
  cursor: number | null;
  onCursor: (time:number | null) => void;
}

function fmtClock(epochSec: number, timezone: DisplayTimezone, seconds = false): string {
  const opts: Intl.DateTimeFormatOptions = {
    hour: '2-digit',
    minute: '2-digit',
    second: seconds ? '2-digit' : undefined,
    hour12: false,
    ...(timezone === 'local' ? {} : { timeZone: timezone }),
  };
  return new Intl.DateTimeFormat('zh-CN', opts).format(new Date(epochSec * 1000));
}

function SparklineCard({ label, valueText, color, points, windowMin, timezone, cursor, onCursor }: SparklineCardProps) {
  const gradId = useId();
  const clipId = useId();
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
  const active = cursor == null ? null : coords.find(c => c.pt.epoch === cursor && c.x >= 0);

  return (
    <div className="min-w-0 rounded-md border border-line bg-page px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-2 text-copy-13 tabular-nums">
        <span className="text-ink-2">{label}</span>
        <span className="whitespace-nowrap font-medium">{valueText}</span>
      </div>
      <div className="mt-1.5 relative">
        <svg
          viewBox={`0 0 ${w} ${h}`}
          className="h-[44px] w-full overflow-visible"
          preserveAspectRatio="none"
          onMouseLeave={() => onCursor(null)}
          onMouseMove={(e) => {
            if (coords.length === 0) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const targetX = Math.min(w, Math.max(0, ((e.clientX - rect.left) / rect.width) * w));
            let bestIdx = coords[0].x < 0 ? 1 : 0;
            let bestDist = Infinity;
            for (let i = bestIdx; i < coords.length; i++) {
              const d = Math.abs(coords[i].x - targetX);
              if (d < bestDist) {
                bestDist = d;
                bestIdx = i;
              }
            }
            onCursor(coords[bestIdx]?.pt.epoch ?? null);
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
            stroke="var(--line-strong)"
            vectorEffect="non-scaling-stroke"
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
        </svg>
        {active && <span aria-hidden className="pointer-events-none absolute top-0 h-11 w-px bg-ink/15"
          style={{left:(active.x/w)*100+'%'}}>
          <span className="absolute left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-surface"
            style={{top:(active.y/h)*100+'%',backgroundColor:color}}/>
        </span>}
        <div className="mt-1 flex justify-between gap-2 text-xs tabular-nums text-ink-3">
          {active ? <>
            <span>{fmtClock(active.pt.epoch, timezone, true)}</span>
            <span className="text-ink-2">{active.pt.memoryGb != null ? active.pt.memoryGb+' GB' : Math.round(active.pt.pct)+'%'}</span>
          </> : <>
            <span>{fmtClock(windowStart, timezone)}</span>
            <span>{fmtClock(windowEnd, timezone)}</span>
          </>}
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
  gpu, inline, onViewCompute,
  aliases,
  loading,
  windowMin = 10,
  timezone = 'Asia/Shanghai',
  onRefresh,
  onRsync,
  rsyncBusy,
  syncError,
}: GpuPopoverProps) {
  const [cursor, setCursor] = useState<number|null>(null);
  if (!gpu?.configured) return loading ? <span role="status" className="text-copy-13 text-ink-3">连接 GPU…</span> : null;
  const d = gpu.data;
  const gpus: GpuDevice[] = Array.isArray(d?.gpus) && d.gpus.length > 0 ? d.gpus : [];
  const isMultiGpu = gpus.length > 1;

  const memUsedGb = d?.mem_used_mib != null ? Math.round(d.mem_used_mib / 1024 * 10) / 10 : null;
  const memTotalGb = d?.mem_total_mib != null ? Math.round(d.mem_total_mib / 1024) : null;
  const memGb = memUsedGb != null && memTotalGb != null ? memUsedGb+'/'+memTotalGb+' GB' : null;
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
      epoch: pt.epoch ?? nowSec - (history.length - idx) * 30,
      pct: Number(pt.util),
    }));
  if (utilPoints.length === 0 && utilPct != null) {
    utilPoints.push({ epoch: nowSec, pct: utilPct });
  }

  const memPoints: TimePoint[] = history
    .filter((pt) => pt.mem_pct != null)
    .map((pt, idx) => ({
      epoch: pt.epoch ?? nowSec - (history.length - idx) * 30,
      pct: Number(pt.mem_pct),
      memoryGb: pt.mem_used_gb,
    }));
  if (memPoints.length === 0 && memPct != null) {
    memPoints.push({ epoch: nowSec, pct: memPct, memoryGb: memUsedGb });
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

  const workers = d?.workers ?? [];
  const processes = d?.processes?.filter(proc => !workers.some(w => String(w.pid)===String(proc.pid))) ?? [];
  const waves = d?.waves ?? [];
  const syncing = rsyncBusy || gpu.sync_running;
  const version = d?.node_id?.match(/^v\d+(?=[._-]|$)/i)?.[0];
  const panel = (
    <div className={inline ? 'rounded-lg border border-line bg-surface p-4 space-y-4' : 'space-y-3'}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-heading-14">
            <span className="truncate" title={headerName}>{headerName}</span>
            <span className={gpu.ok ? 'shrink-0 text-xs font-normal text-green' : 'shrink-0 text-xs font-normal text-orange'}>
              {gpu.ok?'在线':'无法连接'}
            </span>
          </div>
          <div className="mt-0.5 text-xs text-ink-2 tabular-nums">
            {formatShortCheckedAt(gpu.checked_at)}
            {d?.temp_c != null && ' · '+(isMultiGpu?'最高 ':'')+d.temp_c+'°C'}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {gpu.has_rsync && (
            <Button variant="outline" size="sm" disabled={!!syncing} onClick={onRsync}
              title="将远程实验数据同步到本地">
              <Download size={14}/>{syncing ? '同步中…' : '同步'}
            </Button>
          )}
          <Button size="sm" disabled={loading} onClick={onRefresh} title="重新读取 GPU 状态">
            <RefreshCw size={14} className={loading?'animate-spin':''}/>刷新
          </Button>
        </div>
      </div>
      {!gpu.ok && <p role="alert" className="break-words text-copy-13 text-orange">{gpu.error || '暂时无法读取 GPU 状态'}</p>}
      {syncError && <p role="alert" className="break-words text-copy-13 text-red">{syncError}</p>}
      {!syncError && (syncing || gpu.auto_sync) && <div role="status" className="flex justify-between gap-2 border-t border-line pt-2 text-xs text-ink-2 tabular-nums">
        <span className={!syncing && !gpu.auto_sync?.ok ? 'text-orange' : undefined}>
          {syncing ? '正在同步实验数据…' : !gpu.auto_sync?.ok ? '同步失败' :
            gpu.auto_sync.auto ? '自动同步 · '+gpu.auto_sync.reason : '已同步实验数据'}
        </span>
        {!syncing && gpu.auto_sync?.at && <span>{formatShortCheckedAt(gpu.auto_sync.at).replace(/\s*UTC\+8$/,'')}</span>}
      </div>}

      {(utilPoints.length > 0 || memPoints.length > 0) && (
        <div className="grid grid-cols-1 gap-3 min-[430px]:grid-cols-2">
          {utilPoints.length > 0 && (
            <SparklineCard
              label={isMultiGpu ? '平均利用率' : '利用率'}
              valueText={`${utilPct ?? Math.round(utilPoints[utilPoints.length - 1].pct)}%`}
              color="#4e9553"
              points={utilPoints}
              windowMin={windowMin}
              timezone={timezone} cursor={cursor} onCursor={setCursor}
            />
          )}
          {memPoints.length > 0 && (
            <SparklineCard
              label={isMultiGpu ? '总显存' : '显存'}
              valueText={memGb || `${Math.round(memPoints[memPoints.length - 1].pct)}%`}
              color="#1C74DD"
              points={memPoints}
              windowMin={windowMin}
              timezone={timezone} cursor={cursor} onCursor={setCursor}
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

      {gpu.ok && <section aria-label="当前运行任务" className="grid gap-2 text-copy-13">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-label-13">当前运行任务</h3>
          {onViewCompute && <Popover.Close onClick={onViewCompute} className="inline-flex items-center gap-1 text-ink-2 hover:text-ink">
            查看算力<ArrowUpRight size={14}/>
          </Popover.Close>}
        </div>
        {!workers.length && !processes.length && <div className="rounded-md border border-dashed border-line py-4 text-center text-ink-2">
          {utilPct || d?.mem_used_mib ? '整卡有负载，暂未匹配到任务' : '暂无运行任务'}
        </div>}
        {workers.map(w=>{
          const wl = workerLabel(w.name,aliases);
          const progress = w.step != null && w.total_steps > 0;
          return <div key={w.pid} className="grid min-w-0 gap-1.5 rounded-md border border-line p-2.5 tabular-nums">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-medium" title={w.name}>{wl.title}</span>
              {progress && <span>{w.step}/{w.total_steps}</span>}
            </div>
            {progress && <progress className="h-1 w-full accent-ink" aria-label={wl.title} value={w.step!} max={w.total_steps}/>}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-2">
              {wl.subtitle && <span>{wl.subtitle}</span>}
              <span>PID {w.pid}</span>
              {!!w.gpu_ids?.length && <span>GPU {w.gpu_ids.join(', ')}</span>}
              {w.etime && <span>已运行 {w.etime}</span>}
              {w.eta && <span>{w.eta}</span>}
              {w.eval_clean != null && <span>eval@{w.eval_step} · {w.eval_clean}% / {w.eval_hack ?? '—'}%</span>}
            </div>
          </div>
        })}
        {processes.map(proc=><div key={proc.pid} className="flex min-w-0 items-center gap-3 rounded-md border border-line px-3 py-2 tabular-nums">
          <span className="min-w-0 flex-1 truncate font-medium" title={proc.name}>{proc.name}</span>
          <span className="shrink-0 text-xs text-ink-2">PID {proc.pid}</span>
          {proc.mem_used_mib != null && <span className="shrink-0">{(proc.mem_used_mib / 1024).toFixed(1)} GB</span>}
        </div>)}
        {!!processes.length && <p className="text-xs text-ink-2">以上 GPU 进程尚未关联到项目任务。</p>}
      </section>}
      {gpu.ok && !!waves.length && <details className="group border-t border-line text-copy-13">
        <summary className="flex cursor-pointer list-none items-center gap-2 pt-3 [&::-webkit-details-marker]:hidden">
          <ChevronDown size={14} className="-rotate-90 text-ink-2 group-open:rotate-0"/>
          <span className="font-medium">{version && version+' · '}远端任务</span>
          <span className="ml-auto text-ink-2 tabular-nums">已完成 {d?.done_total ?? waves.filter(w=>w.done>=w.total).length} / {d?.total_runs ?? waves.length}</span>
        </summary>
        <div className="mt-2 max-h-56 divide-y divide-line overflow-y-auto overscroll-contain">
          {waves.map(w=><div key={w.wave+'-'+w.arm} className="flex items-center gap-3 py-2 pr-1">
            <span className="shrink-0 text-xs text-ink-3">{w.wave}</span>
            <span className="min-w-0 flex-1 truncate" title={w.stage || w.arm}>{armLabel(w.arm,aliases) || w.stage}</span>
            <span className={w.done>=w.total?'shrink-0 text-green':'shrink-0 text-ink-2'}>{w.done>=w.total?'已完成':w.done+' / '+w.total}</span>
          </div>)}
        </div>
      </details>}
      {gpu.ok && !waves.length && d?.total_runs!=null && d.done_total!=null &&
        <p className="text-copy-13 text-ink-2">远端任务 · 已完成 {d.done_total} / {d.total_runs}</p>}
    </div>
  );

  if (inline) return panel;
  return <Popover.Root onOpenChange={()=>setCursor(null)}>
    <Popover.Trigger aria-label="GPU 监控" title={gpu.ok ? pillLabel + (memGb ? ' · '+memGb : '') : 'GPU 监控异常'}
      className="lt-top-button gap-1.5! text-[13px]! text-ink-2 tabular-nums">
      {gpu.ok ? <Cpu size={15} className="text-green"/> : <AlertCircle size={15} className="text-orange"/>}
      <span className="max-[580px]:hidden md:max-[920px]:hidden">{gpu.ok ? pillLabel : 'GPU 未连接'}</span>
      <ChevronDown size={13} className="text-ink-3 max-sm:hidden"/>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner align="end" sideOffset={8} collisionPadding={10} className="z-[80]">
        <Popover.Popup aria-label="GPU 监控" className="lt-popup w-[450px] max-w-[calc(100vw-20px)] overscroll-contain p-4!">
          {panel}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}
