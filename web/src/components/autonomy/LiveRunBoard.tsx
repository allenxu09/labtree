import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Columns2,
  Download,
  File as FileIcon,
  FolderOpen,
  Image as ImageIcon,
  LayoutGrid,
  LineChart as LineChartIcon,
  List,
  LoaderCircle,
  Search,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  AutonomyClient,
  LiveImageMeta,
  LiveRun,
  LiveRunCurve,
  LiveRunFile,
  LiveRunProgress,
} from '../../autonomy/client';
import { LIVE_TASK_STATES } from '../../autonomy/lineage';
import {
  fileStem,
  groupRunImages,
  parseFallbackCurve,
  parseFallbackImageMeta,
  parseFallbackProgress,
  progressSummary,
  readableLabel,
  type ImageComparisonRow,
  type RunImageItem,
} from '../../autonomy/liveArtifacts';
import type { TaskRow } from '../../autonomy/types';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';

const CURVE_COLORS = ['#005ff2', '#107d32', '#9a4500', '#7c3aed'];

const SPLIT_LABELS: Record<string, string> = {
  unseen: '未见题',
  seen: '已见题',
  test: '测试集',
  val: '验证集',
  train: '训练集',
};

function formatBadgeZh(raw: string): string {
  const [k, ...rest] = raw.split(':');
  const val = rest.join(':').trim();
  if (!val) return raw;
  const key = k.trim().toLowerCase();
  if (key === 'parts' || key === 'bricks') return `${val} 块`;
  if (key === 'stop') {
    const map: Record<string, string> = {
      eos: '正常结束',
      inventory_exhausted: '库存用尽',
      max_steps: '达上限停止',
      collision: '碰撞终止',
    };
    return map[val] || `停止: ${val}`;
  }
  if (key === 'valid' || key === 'passes') return val === 'yes' || val === 'true' ? '通过' : '未通过';
  if (key === 'score') return `得分 ${val}`;
  if (key === 'loss') return `损失 ${val}`;
  return raw;
}

function formatSplitZh(split: string): string {
  return SPLIT_LABELS[split.toLowerCase()] || split;
}

function formatEtaZh(eta?: string): string | undefined {
  if (!eta) return undefined;
  const m = eta.match(/^(\d+)\s*s\s+remaining/i);
  if (m) {
    const sec = Number(m[1]);
    return sec >= 60 ? `预计剩余 ${Math.ceil(sec / 60)} 分钟` : `预计剩余 ${sec} 秒`;
  }
  return eta;
}

function formatSize(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 ** 2).toFixed(1)} MB`;
}

export function useLiveRunData(task: TaskRow | null | undefined, client: AutonomyClient | null) {
  const [data, setData] = useState<LiveRun | null>(null);
  const [error, setError] = useState(false);
  const [fallbackProgress, setFallbackProgress] = useState<LiveRunProgress | null>(null);
  const [fallbackCurves, setFallbackCurves] = useState<LiveRunCurve[]>([]);
  const [fallbackMeta, setFallbackMeta] = useState<Record<string, LiveImageMeta>>({});
  const fetchedKeys = useRef<Set<string>>(new Set());

  const id = task?.id;
  const mission = task?.mission;
  const state = task?.state;
  const running = !!state && LIVE_TASK_STATES.has(state);

  useEffect(() => {
    setData(null);
    setError(false);
    setFallbackProgress(null);
    setFallbackCurves([]);
    setFallbackMeta({});
    fetchedKeys.current.clear();
  }, [id, mission]);

  useEffect(() => {
    if (!client || !id || !mission || client.preview) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function poll() {
      try {
        const result = await client!.liveRun(mission!, id!, signal);
        if (signal.aborted) return;
        setData(result);
        setError(false);
      } catch {
        if (signal.aborted) return;
        setError(true);
      }
      if (running && !signal.aborted) {
        timer = window.setTimeout(poll, 2500);
      }
    }
    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [client, mission, id, state, running]);

  // Graceful fallback when connected to an older backend that hasn't restarted with enriched live.py yet
  useEffect(() => {
    if (!client || !id || !mission || !data || client.preview) return;
    const controller = new AbortController();
    const { signal } = controller;

    async function hydrateFallbacks() {
      const files = data!.files ?? [];
      if (!data!.progress) {
        const progFile = files.find(f => f.relpath === 'progress.json' || f.relpath === 'probe_status.json');
        if (progFile) {
          const key = `prog:${progFile.path}:${progFile.mtime}`;
          if (!fetchedKeys.current.has(key)) {
            fetchedKeys.current.add(key);
            try {
              const blob = await client!.runFileBlob(mission!, id!, progFile.path, signal);
              const parsed = parseFallbackProgress(JSON.parse(await blob.text()));
              if (!signal.aborted && parsed) setFallbackProgress(parsed);
            } catch {
              // ignore optional fallback
            }
          }
        }
      }
      if (!data!.curves?.length) {
        const curveFiles = files
          .filter(f => f.kind === 'json' && !f.relpath.includes('/') && f.size <= 256 * 1024
            && !/progress|probe_status|config|manifest|\.done\.|preferences|traces/i.test(f.name))
          .slice(0, 4);
        const found: LiveRunCurve[] = [];
        for (const cf of curveFiles) {
          const key = `curve:${cf.path}:${cf.mtime}`;
          if (fetchedKeys.current.has(key)) continue;
          fetchedKeys.current.add(key);
          try {
            const blob = await client!.runFileBlob(mission!, id!, cf.path, signal);
            const parsed = parseFallbackCurve(fileStem(cf.name), cf.path, JSON.parse(await blob.text()));
            if (parsed) found.push(parsed);
          } catch {
            // ignore
          }
        }
        if (!signal.aborted && found.length) {
          setFallbackCurves(prev => {
            const byPath = new Map(prev.map(c => [c.path, c]));
            for (const c of found) byPath.set(c.path, c);
            return [...byPath.values()];
          });
        }
      }
      if (!data!.image_meta || !Object.keys(data!.image_meta).length) {
        const jsonByStem = new Map<string, LiveRunFile>();
        for (const f of files) {
          if (f.kind === 'json' && f.size <= 64 * 1024 && (f.relpath.startsWith('cases/') || f.relpath.startsWith('meta/'))) {
            jsonByStem.set(fileStem(f.name), f);
          }
        }
        const images = files.filter(f => f.kind === 'image').slice(0, 24);
        const updates: Record<string, LiveImageMeta> = {};
        for (const img of images) {
          const companion = jsonByStem.get(fileStem(img.name));
          if (!companion) continue;
          const key = `meta:${img.path}:${companion.mtime}`;
          if (fetchedKeys.current.has(key)) continue;
          fetchedKeys.current.add(key);
          try {
            const blob = await client!.runFileBlob(mission!, id!, companion.path, signal);
            const parsed = parseFallbackImageMeta(JSON.parse(await blob.text()));
            if (parsed) updates[img.path] = parsed;
          } catch {
            // ignore
          }
        }
        if (!signal.aborted && Object.keys(updates).length) {
          setFallbackMeta(prev => ({ ...prev, ...updates }));
        }
      }
    }

    void hydrateFallbacks();
    return () => controller.abort();
  }, [client, mission, id, data]);

  const progress = data?.progress ?? fallbackProgress;
  const curves = data?.curves?.length ? data.curves : fallbackCurves;
  const imageMeta = useMemo(
    () => ({ ...fallbackMeta, ...(data?.image_meta ?? {}) }),
    [fallbackMeta, data?.image_meta],
  );

  return { data, error, progress, curves, imageMeta };
}

function RunBlobImage({
  client,
  mission,
  taskId,
  file,
  alt,
  className,
}: {
  client: AutonomyClient;
  mission: string;
  taskId: string;
  file: LiveRunFile;
  alt: string;
  className?: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setFailed(false);
    client.runFileBlob(mission, taskId, file.path, controller.signal).then(blob => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [client, mission, taskId, file.path, file.mtime]);

  if (failed) {
    return (
      <div className={cn('grid place-items-center bg-inset text-xs text-ink-3', className)}>
        无法加载图片
      </div>
    );
  }
  if (!url) {
    return <div className={cn('lt-skeleton bg-inset', className)} aria-label="加载图片中" />;
  }
  return <img src={url} alt={alt} loading="lazy" className={cn('object-contain', className)} />;
}

function ProgressStrip({ progress }: { progress: LiveRunProgress }) {
  const summary = progressSummary(progress);
  return (
    <div className="space-y-2.5 rounded-lg border border-line bg-surface p-3.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-copy-13">
        <span className="inline-flex items-center gap-1.5 font-medium text-ink">
          <Sparkles size={14} className="text-accent" />
          阶段进度
        </span>
        {summary.activeLabel && (
          <span className="truncate font-mono text-xs text-ink-2">{summary.activeLabel}</span>
        )}
        <div className="ml-auto flex items-center gap-2.5 text-xs tabular-nums text-ink-2">
          {summary.currentStep != null && summary.totalSteps != null && (
            <span className="font-medium text-ink">
              {summary.currentStep} / {summary.totalSteps}
              {summary.percent != null && ` (${summary.percent}%)`}
            </span>
          )}
          {summary.eta && <span className="rounded bg-inset px-1.5 py-0.5 text-ink-2">{formatEtaZh(summary.eta)}</span>}
        </div>
      </div>

      {summary.percent != null && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-inset">
          <div
            className="h-full rounded-full bg-accent transition-[width] duration-300"
            style={{ width: `${summary.percent}%` }}
          />
        </div>
      )}

      {!!progress.waves?.length && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {progress.waves.map((wave, idx) => {
            const done = wave.status === 'done' || wave.status === 'completed';
            const running = wave.status === 'running';
            const failed = wave.status === 'failed' || wave.status === 'error';
            return (
              <span
                key={`${wave.name}-${idx}`}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium',
                  done && 'border-green/25 bg-green-tint text-green',
                  running && 'border-accent/35 bg-accent-tint text-accent-ink',
                  failed && 'border-red/30 bg-red-tint text-red',
                  !done && !running && !failed && 'border-line bg-inset text-ink-3',
                )}
              >
                {done ? <CheckCircle2 size={12} /> : running ? <LoaderCircle size={12} className="animate-spin" />
                  : failed ? <XCircle size={12} /> : <Circle size={11} />}
                <span className="font-mono opacity-75">{idx + 1}.</span>
                <span>{readableLabel(wave.name)}</span>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

function CurvesGrid({ curves }: { curves: LiveRunCurve[] }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 text-copy-13 font-medium text-ink">
        <LineChartIcon size={14} className="text-ink-2" />
        <span>训练与指标曲线 · {curves.length}</span>
      </div>
      <div className={cn('grid grid-cols-1 gap-3', curves.length > 1 && 'lg:grid-cols-2')}>
        {curves.map(curve => {
          const last = curve.points[curve.points.length - 1];
          const first = curve.points[0];
          const primary = curve.metrics[0];
          const startVal = first?.[primary];
          const endVal = last?.[primary];
          return (
            <div key={curve.path} className="rounded-lg border border-line bg-surface p-3.5">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <div className="min-w-0">
                  <h4 className="truncate text-sm font-medium text-ink" title={curve.name}>{curve.name}</h4>
                  <p className="text-xs text-ink-3 tabular-nums">
                    {curve.points.length} 点 · {curve.x_key} {first?.[curve.x_key]} → {last?.[curve.x_key]}
                  </p>
                </div>
                {primary && typeof endVal === 'number' && (
                  <div className="text-right text-xs tabular-nums">
                    <span className="text-ink-2">{primary} </span>
                    <strong className="font-mono text-sm text-ink">{endVal.toFixed(4)}</strong>
                    {typeof startVal === 'number' && (
                      <span className="ml-1.5 text-ink-3">(起 {startVal.toFixed(3)})</span>
                    )}
                  </div>
                )}
              </div>
              <div className="h-44 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={curve.points} margin={{ top: 6, right: 12, bottom: 2, left: -12 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--line-soft)" />
                    <XAxis
                      dataKey={curve.x_key}
                      tick={{ fontSize: 11, fill: 'var(--ink-3)' }}
                      tickLine={false}
                      axisLine={{ stroke: 'var(--line)' }}
                    />
                    <YAxis
                      tick={{ fontSize: 11, fill: 'var(--ink-3)' }}
                      tickLine={false}
                      axisLine={false}
                      width={46}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: 'var(--surface)',
                        borderColor: 'var(--line-strong)',
                        borderRadius: 8,
                        fontSize: 12,
                      }}
                    />
                    {curve.metrics.map((metric, idx) => (
                      <Line
                        key={metric}
                        type="monotone"
                        dataKey={metric}
                        stroke={CURVE_COLORS[idx % CURVE_COLORS.length]}
                        strokeWidth={1.8}
                        dot={false}
                        isAnimationActive={false}
                      />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ImageLightbox({
  client,
  mission,
  taskId,
  items,
  index,
  matrixRow,
  variants,
  onSelectIndex,
  onSelectFile,
  onClose,
}: {
  client: AutonomyClient;
  mission: string;
  taskId: string;
  items: RunImageItem[];
  index: number;
  matrixRow?: ImageComparisonRow;
  variants: string[];
  onSelectIndex: (idx: number) => void;
  onSelectFile: (path: string) => void;
  onClose: () => void;
}) {
  const current = items[index];
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowLeft' && index > 0) {
        onSelectIndex(index - 1);
      } else if (e.key === 'ArrowRight' && index < items.length - 1) {
        onSelectIndex(index + 1);
      } else if (matrixRow && /^[1-9]$/.test(e.key)) {
        const v = variants[Number(e.key) - 1];
        const target = v ? matrixRow.variants[v] : undefined;
        if (target) onSelectFile(target.file.path);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, items.length, matrixRow, variants, onClose, onSelectIndex, onSelectFile]);

  useEffect(() => {
    if (!current) return;
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setUrl(null);
    client.runFileBlob(mission, taskId, current.file.path, controller.signal).then(blob => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => {});
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [client, mission, taskId, current?.file.path, current?.file.mtime]);

  if (!current) return null;

  const title = current.caseId
    ? `${current.caseId}${current.variant ? ` · ${current.variant}` : ''}`
    : readableLabel(current.stem);

  const handleDownload = () => {
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = current.file.name;
    a.click();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[80] flex flex-col bg-black/80 p-3 backdrop-blur-[2px] sm:p-5"
      onClick={onClose}
    >
      <div
        className="mx-auto flex h-full max-h-[94dvh] w-full max-w-[1520px] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-overlay"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5 text-copy-13">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <strong className="truncate text-sm font-semibold text-ink">{title}</strong>
            {current.meta?.family && (
              <span className="rounded bg-inset px-2 py-0.5 text-xs font-medium text-ink-2">{current.meta.family}</span>
            )}
            {current.meta?.split && (
              <span className={cn(
                'rounded px-2 py-0.5 text-xs font-medium',
                current.meta.split === 'unseen' ? 'bg-orange-tint text-orange' : 'bg-inset text-ink-2',
              )}>
                {formatSplitZh(current.meta.split)}
              </span>
            )}
            <span className="truncate font-mono text-xs text-ink-3" title={current.file.relpath}>
              {current.file.relpath}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <span className="mr-1 text-xs tabular-nums text-ink-3">{index + 1} / {items.length}</span>
            <Button size="icon" variant="outline" aria-label="上一张" disabled={index <= 0}
              onClick={() => onSelectIndex(index - 1)}>
              <ChevronLeft size={15} />
            </Button>
            <Button size="icon" variant="outline" aria-label="下一张" disabled={index >= items.length - 1}
              onClick={() => onSelectIndex(index + 1)}>
              <ChevronRight size={15} />
            </Button>
            <Button size="sm" variant="outline" disabled={!url} onClick={handleDownload}>
              <Download size={14} />下载
            </Button>
            <Button size="icon" variant="ghost" aria-label="关闭大图" onClick={onClose}>
              <X size={16} />
            </Button>
          </div>
        </div>

        {matrixRow && variants.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-line bg-inset px-4 py-2 text-xs">
            <span className="mr-1 text-ink-3">同题切换 (数字键 1–{variants.length}):</span>
            {variants.map((v, vi) => {
              const target = matrixRow.variants[v];
              const active = current.variant === v;
              return (
                <button
                  key={v}
                  type="button"
                  disabled={!target}
                  onClick={() => target && onSelectFile(target.file.path)}
                  className={cn(
                    'rounded-md border px-2.5 py-1 font-medium transition-colors',
                    active ? 'border-ink bg-ink text-surface'
                      : target ? 'border-line bg-surface text-ink-2 hover:bg-hover hover:text-ink'
                        : 'border-dashed border-line text-ink-3 opacity-50',
                  )}
                >
                  <span className="mr-1 font-mono opacity-70">{vi + 1}</span>{v}
                </button>
              );
            })}
          </div>
        )}

        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[#fafafa] p-3 dark:bg-[#0f0f0f]">
          {url ? (
            <img
              src={url}
              alt={title}
              className="max-h-full max-w-full rounded object-contain"
            />
          ) : (
            <span className="text-copy-13 text-ink-3">正在加载高清原图…</span>
          )}
        </div>

        {(current.meta?.prompt || current.meta?.badges?.length) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface px-4 py-2.5 text-copy-13">
            {current.meta?.prompt && (
              <p className="min-w-0 flex-1 text-ink">{current.meta.prompt}</p>
            )}
            {!!current.meta?.badges?.length && (
              <div className="flex flex-wrap gap-1.5">
                {current.meta.badges.map(b => (
                  <span key={b} className="rounded bg-inset px-2 py-0.5 text-xs text-ink-2">{formatBadgeZh(b)}</span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function OtherFileRow({
  client,
  mission,
  taskId,
  file,
}: {
  client: AutonomyClient;
  mission: string;
  taskId: string;
  file: LiveRunFile;
}) {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState<string | null>();
  const readable = (file.kind === 'text' || file.kind === 'json') && file.size <= 1024 ** 2;

  useEffect(() => {
    if (!open || !readable) return;
    const controller = new AbortController();
    client.runFileBlob(mission, taskId, file.path, controller.signal)
      .then(blob => blob.text())
      .then(text => { if (!controller.signal.aborted) setContent(text); })
      .catch(() => { if (!controller.signal.aborted) setContent(null); });
    return () => controller.abort();
  }, [open, readable, client, mission, taskId, file.path, file.mtime]);

  return (
    <li>
      <button
        type="button"
        disabled={!readable}
        aria-expanded={readable ? open : undefined}
        onClick={() => setOpen(v => !v)}
        className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-copy-13 hover:bg-inset"
      >
        <FileIcon size={14} className="shrink-0 text-ink-3" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-ink">{file.name}</span>
          {file.relpath !== file.name && (
            <span className="block truncate font-mono text-xs text-ink-3">{file.relpath}</span>
          )}
        </span>
        <span className="shrink-0 font-mono text-xs tabular-nums text-ink-2">{formatSize(file.size)}</span>
        {readable && <ChevronRight size={13} className={cn('shrink-0 text-ink-3 transition-transform', open && 'rotate-90')} />}
      </button>
      {open && readable && (
        <pre className="mx-3 mb-2.5 max-h-64 overflow-auto rounded-md border border-line bg-inset p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-ink-2">
          {content === null ? '无法预览' : content ?? '读取中…'}
        </pre>
      )}
    </li>
  );
}

export function LiveRunBoard({
  task,
  client,
  compact = false,
  onOpenRun,
  showFilesTab = true,
}: {
  task: TaskRow;
  client: AutonomyClient;
  compact?: boolean;
  onOpenRun?: (id: string) => void;
  showFilesTab?: boolean;
}) {
  const { data, error, progress, curves, imageMeta } = useLiveRunData(task, client);
  const files = data?.files ?? [];
  const allImages = useMemo(() => files.filter(f => f.kind === 'image'), [files]);
  const otherFiles = useMemo(() => files.filter(f => f.kind !== 'image'), [files]);

  const initialFolders = useMemo(() => groupRunImages(files, imageMeta, '*').folders, [files, imageMeta]);
  const [folder, setFolder] = useState<string>('*');
  const [viewMode, setViewMode] = useState<'auto' | 'matrix' | 'gallery' | 'files'>('auto');
  const [query, setQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(compact ? 4 : 12);
  const [lightboxPath, setLightboxPath] = useState<string | null>(null);

  // When folders arrive, prefer a folder with matrix comparisons if there are multiple folders and user hasn't picked
  const effectiveFolder = folder !== '*' && initialFolders.some(f => f.key === folder)
    ? folder
    : initialFolders.length > 1 && initialFolders[0].key === 'renders'
      ? (folder === '*' ? 'renders' : folder)
      : folder;

  const grouped = useMemo(
    () => groupRunImages(files, imageMeta, effectiveFolder),
    [files, imageMeta, effectiveFolder],
  );

  const needle = query.trim().toLowerCase();
  const filteredRows = useMemo(() => {
    if (!needle) return grouped.rows;
    return grouped.rows.filter(row => {
      const hay = [
        row.caseId,
        row.family,
        row.split,
        row.prompt,
        ...Object.keys(row.variants),
        ...Object.values(row.variants).flatMap(v => [v.file.name, ...(v.meta?.badges ?? [])]),
      ].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(needle);
    });
  }, [grouped.rows, needle]);

  const filteredItems = useMemo(() => {
    if (!needle) return grouped.items;
    return grouped.items.filter(item => {
      const hay = [
        item.file.name,
        item.file.relpath,
        item.caseId,
        item.variant,
        item.meta?.family,
        item.meta?.split,
        item.meta?.prompt,
        ...(item.meta?.badges ?? []),
      ].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(needle);
    });
  }, [grouped.items, needle]);

  const filteredOthers = useMemo(() => {
    if (!needle) return otherFiles;
    return otherFiles.filter(f => `${f.name} ${f.relpath}`.toLowerCase().includes(needle));
  }, [otherFiles, needle]);

  const activeMode = viewMode === 'auto'
    ? (grouped.mode === 'matrix' ? 'matrix' : allImages.length ? 'gallery' : 'files')
    : viewMode;

  const lightboxItems = useMemo(() => {
    if (activeMode === 'matrix') {
      const ordered: RunImageItem[] = [];
      for (const row of filteredRows) {
        for (const v of grouped.variants) {
          if (row.variants[v]) ordered.push(row.variants[v]);
        }
      }
      return ordered.length ? ordered : filteredItems;
    }
    return filteredItems;
  }, [activeMode, filteredRows, grouped.variants, filteredItems]);

  const lightboxIndex = lightboxPath ? lightboxItems.findIndex(i => i.file.path === lightboxPath) : -1;
  const lightboxRow = lightboxIndex >= 0 && lightboxItems[lightboxIndex].caseId
    ? filteredRows.find(r => r.caseId === lightboxItems[lightboxIndex].caseId)
    : undefined;

  const totalImageCount = data?.image_count ?? allImages.length;

  if (!data && !error) {
    return (
      <div className="rounded-lg border border-line bg-surface p-4 text-copy-13 text-ink-3">
        正在读取实验进度与可视化产物…
      </div>
    );
  }

  if (error && !data) {
    return null;
  }

  const hasVisuals = !!progress || curves.length > 0 || allImages.length > 0 || (showFilesTab && otherFiles.length > 0);
  if (!hasVisuals) return null;

  return (
    <div className="space-y-4">
      {progress && <ProgressStrip progress={progress} />}

      {curves.length > 0 && <CurvesGrid curves={curves} />}

      {(allImages.length > 0 || (showFilesTab && otherFiles.length > 0)) && (
        <div className="space-y-3 rounded-lg border border-line bg-surface p-3.5 sm:p-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 text-sm font-medium text-ink">
              <ImageIcon size={15} className="text-ink-2" />
              <span>可视化产物</span>
              <span className="rounded-md bg-inset px-1.5 py-0.5 text-xs font-normal tabular-nums text-ink-2">
                {totalImageCount} 张图{otherFiles.length > 0 ? ` · ${otherFiles.length} 个文件` : ''}
              </span>
            </div>

            <div className="ml-auto flex flex-wrap items-center gap-2">
              {allImages.length > 0 && (
                <div className="inline-flex rounded-md border border-line bg-inset p-0.5 text-xs">
                  {grouped.mode === 'matrix' && (
                    <button
                      type="button"
                      onClick={() => setViewMode('matrix')}
                      className={cn(
                        'inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors',
                        activeMode === 'matrix' ? 'bg-surface text-ink shadow-btn' : 'text-ink-2 hover:text-ink',
                      )}
                    >
                      <Columns2 size={13} />按题对照
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setViewMode('gallery')}
                    className={cn(
                      'inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors',
                      activeMode === 'gallery' ? 'bg-surface text-ink shadow-btn' : 'text-ink-2 hover:text-ink',
                    )}
                  >
                    <LayoutGrid size={13} />大图网格
                  </button>
                  {showFilesTab && otherFiles.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setViewMode('files')}
                      className={cn(
                        'inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors',
                        activeMode === 'files' ? 'bg-surface text-ink shadow-btn' : 'text-ink-2 hover:text-ink',
                      )}
                    >
                      <List size={13} />数据文件
                    </button>
                  )}
                </div>
              )}

              {compact && onOpenRun && (
                <Button size="sm" variant="outline" onClick={() => onOpenRun(task.id)}>
                  查看完整运行
                </Button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeMode !== 'files' && initialFolders.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {initialFolders.map(f => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => { setFolder(f.key); setVisibleCount(compact ? 4 : 12); }}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                      effectiveFolder === f.key
                        ? 'border-ink bg-ink text-surface'
                        : 'border-line bg-inset text-ink-2 hover:bg-hover hover:text-ink',
                    )}
                  >
                    <FolderOpen size={12} />
                    <span>{f.label}</span>
                    <span className="opacity-75 tabular-nums">{f.count}</span>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => { setFolder('*'); setVisibleCount(compact ? 4 : 12); }}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                    effectiveFolder === '*'
                      ? 'border-ink bg-ink text-surface'
                      : 'border-line bg-inset text-ink-2 hover:bg-hover hover:text-ink',
                  )}
                >
                  全部 ({allImages.length})
                </button>
              </div>
            )}

            <label className="relative ml-auto flex min-w-44 flex-1 items-center sm:max-w-64">
              <Search size={13} className="pointer-events-none absolute left-2.5 text-ink-3" />
              <input
                type="search"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="筛选题号、品类、版本或文件名…"
                className="h-8 w-full rounded-md border border-line bg-inset pl-8 pr-2.5 text-xs text-ink outline-none focus:border-ink-3"
              />
            </label>
          </div>

          {activeMode === 'matrix' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-2">
                <span>同题横向对比版本 ({grouped.variants.length}):</span>
                {grouped.variants.map(v => (
                  <span key={v} className="rounded border border-line bg-inset px-2 py-0.5 font-mono font-medium text-ink">
                    {v}
                  </span>
                ))}
                <span className="ml-auto tabular-nums text-ink-3">共 {filteredRows.length} 组</span>
              </div>

              {filteredRows.length === 0 ? (
                <p className="py-8 text-center text-copy-13 text-ink-3">没有匹配的对比组</p>
              ) : (
                <div className="space-y-3">
                  {filteredRows.slice(0, visibleCount).map((row, rowIdx) => (
                    <article key={row.caseId} className="overflow-hidden rounded-lg border border-line bg-page">
                      <header className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-line bg-surface px-3.5 py-2.5">
                        <span className="rounded bg-ink px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-surface">
                          #{String(rowIdx + 1).padStart(2, '0')}
                        </span>
                        <span className="font-mono text-sm font-semibold text-ink">{row.caseId}</span>
                        {row.family && (
                          <span className="rounded bg-inset px-2 py-0.5 text-xs font-medium text-ink-2">
                            {row.family}
                          </span>
                        )}
                        {row.split && (
                          <span className={cn(
                            'rounded px-2 py-0.5 text-xs font-medium',
                            row.split === 'unseen' ? 'bg-orange-tint text-orange' : 'bg-inset text-ink-2',
                          )}>
                            {formatSplitZh(row.split)}
                          </span>
                        )}
                        {row.prompt && (
                          <p className="basis-full text-copy-13 leading-5 text-ink-2">
                            <span className="mr-1.5 text-xs font-medium text-ink-3">题面</span>
                            {row.prompt}
                          </p>
                        )}
                      </header>

                      <div className={cn(
                        'grid gap-2.5 p-2.5',
                        grouped.variants.length === 2 ? 'grid-cols-1 sm:grid-cols-2'
                          : grouped.variants.length === 3 ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
                            : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4',
                      )}>
                        {grouped.variants.map(variant => {
                          const item = row.variants[variant];
                          if (!item) {
                            return (
                              <div key={variant} className="flex flex-col overflow-hidden rounded-md border border-dashed border-line bg-surface/60">
                                <div className="border-b border-line-soft px-2.5 py-1.5 font-mono text-xs font-medium text-ink-3">
                                  {variant}
                                </div>
                                <div className="grid min-h-44 flex-1 place-items-center text-xs text-ink-3">
                                  待生成 / 暂无此版本
                                </div>
                              </div>
                            );
                          }
                          return (
                            <button
                              key={variant}
                              type="button"
                              onClick={() => setLightboxPath(item.file.path)}
                              className="group flex flex-col overflow-hidden rounded-md border border-line bg-surface text-left transition-colors hover:border-ink-3 cursor-zoom-in"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-1 border-b border-line-soft bg-inset/70 px-2.5 py-1.5">
                                <span className="font-mono text-xs font-semibold text-ink">{variant}</span>
                                <span className="text-[11px] tabular-nums text-ink-3">{formatSize(item.file.size)}</span>
                              </div>
                              <div className="aspect-[4/3] w-full overflow-hidden bg-[#fafafa] p-1 dark:bg-[#111]">
                                <RunBlobImage
                                  client={client}
                                  mission={task.mission}
                                  taskId={task.id}
                                  file={item.file}
                                  alt={`${row.caseId} · ${variant}`}
                                  className="size-full transition-transform duration-200 group-hover:scale-[1.02]"
                                />
                              </div>
                              {!!item.meta?.badges?.length && (
                                <div className="flex flex-wrap gap-1 border-t border-line-soft px-2.5 py-1.5">
                                  {item.meta.badges.slice(0, 3).map(b => (
                                    <span key={b} className="rounded bg-inset px-1.5 py-0.5 text-[11px] text-ink-2">
                                      {formatBadgeZh(b)}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </article>
                  ))}
                </div>
              )}

              {filteredRows.length > visibleCount && (
                <div className="flex items-center justify-center pt-1">
                  <Button variant="outline" size="sm" onClick={() => setVisibleCount(v => v + 12)}>
                    展开更多对比组 (已显示 {Math.min(visibleCount, filteredRows.length)} / {filteredRows.length})
                  </Button>
                </div>
              )}
            </div>
          )}

          {activeMode === 'gallery' && (
            <div className="space-y-3">
              {filteredItems.length === 0 ? (
                <p className="py-8 text-center text-copy-13 text-ink-3">没有匹配的图片</p>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {filteredItems.slice(0, visibleCount * 2).map((item, idx) => (
                    <button
                      key={item.file.path}
                      type="button"
                      onClick={() => setLightboxPath(item.file.path)}
                      className="group flex flex-col overflow-hidden rounded-lg border border-line bg-page text-left transition-colors hover:border-ink-3 cursor-zoom-in"
                    >
                      <div className="aspect-[4/3] w-full overflow-hidden bg-[#fafafa] p-1.5 dark:bg-[#111]">
                        <RunBlobImage
                          client={client}
                          mission={task.mission}
                          taskId={task.id}
                          file={item.file}
                          alt={item.file.name}
                          className="size-full transition-transform duration-200 group-hover:scale-[1.02]"
                        />
                      </div>
                      <div className="space-y-1 border-t border-line bg-surface p-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-inset px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-ink-2">
                            #{String(idx + 1).padStart(2, '0')}
                          </span>
                          <span className="break-all text-xs font-semibold text-ink">
                            {item.caseId && item.variant ? `${item.caseId} · ${item.variant}` : readableLabel(item.stem)}
                          </span>
                          {item.meta?.family && (
                            <span className="rounded bg-inset px-1.5 py-0.5 text-[11px] text-ink-2">{item.meta.family}</span>
                          )}
                          {item.meta?.split && (
                            <span className={cn(
                              'rounded px-1.5 py-0.5 text-[11px]',
                              item.meta.split === 'unseen' ? 'bg-orange-tint text-orange' : 'bg-inset text-ink-2',
                            )}>
                              {formatSplitZh(item.meta.split)}
                            </span>
                          )}
                        </div>
                        {item.meta?.prompt && (
                          <p className="line-clamp-2 text-xs text-ink-2">{item.meta.prompt}</p>
                        )}
                        <div className="flex items-center justify-between gap-2 text-[11px] text-ink-3">
                          <span className="truncate font-mono" title={item.file.relpath}>{item.file.relpath}</span>
                          <span className="shrink-0 tabular-nums">{formatSize(item.file.size)}</span>
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {filteredItems.length > visibleCount * 2 && (
                <div className="flex items-center justify-center pt-1">
                  <Button variant="outline" size="sm" onClick={() => setVisibleCount(v => v + 12)}>
                    加载更多图片 (已显示 {Math.min(visibleCount * 2, filteredItems.length)} / {filteredItems.length})
                  </Button>
                </div>
              )}
            </div>
          )}

          {activeMode === 'files' && (
            <ul className="max-h-96 divide-y divide-line overflow-y-auto rounded-md border border-line">
              {filteredOthers.length === 0 ? (
                <li className="py-6 text-center text-copy-13 text-ink-3">没有匹配的数据文件</li>
              ) : filteredOthers.map(file => (
                <OtherFileRow key={file.path} client={client} mission={task.mission} taskId={task.id} file={file} />
              ))}
            </ul>
          )}
        </div>
      )}

      {lightboxIndex >= 0 && (
        <ImageLightbox
          client={client}
          mission={task.mission}
          taskId={task.id}
          items={lightboxItems}
          index={lightboxIndex}
          matrixRow={lightboxRow}
          variants={grouped.variants}
          onSelectIndex={idx => setLightboxPath(lightboxItems[idx]?.file.path ?? null)}
          onSelectFile={path => setLightboxPath(path)}
          onClose={() => setLightboxPath(null)}
        />
      )}
    </div>
  );
}
