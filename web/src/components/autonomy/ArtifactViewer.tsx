import { jsonLinesTable } from '../../autonomy/artifacts';
import { MarkdownView } from './MarkdownView';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
  Paperclip,
  ShieldAlert,
} from 'lucide-react';
import type { AutonomyClient } from '../../autonomy/client';
import type { AnnotationLocation, ArtifactBody, JournalEvent } from '../../autonomy/types';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';

export interface ArtifactAnnotationOverlay {
  id: string;
  label?: string;
  text: string;
  location: AnnotationLocation;
}

interface ArtifactViewerProps {
  artifact: JournalEvent<ArtifactBody>;
  previewArtifact?: JournalEvent<ArtifactBody> | null;
  client: AutonomyClient | null;
  isDemo: boolean;
  blind?: boolean;
  annotations?: ArtifactAnnotationOverlay[];
  enableRectSelect?: boolean;
  onSelectLocation?: (loc: AnnotationLocation) => void;
  compact?: boolean;
  frameless?: boolean;
  comparison?: boolean;
}

type ViewerKind =
  | 'image'
  | 'markdown'
  | 'diff'
  | 'csv'
  | 'text'
  | 'audio'
  | 'video'
  | 'pdf'
  | '3d'
  | 'html_blocked'
  | 'unknown';

function classifyArtifact(name: string, mime?: string): ViewerKind {
  const lower = (name || '').toLowerCase();
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : '';
  if (ext === 'html' || ext === 'htm' || ext === 'xhtml' || ext === 'js' || ext === 'mjs') {
    return 'html_blocked';
  }
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp'].includes(ext) || mime?.startsWith('image/')) {
    return 'image';
  }
  if (ext === 'md' || ext === 'markdown' || mime === 'text/markdown') return 'markdown';
  if (ext === 'diff' || ext === 'patch') return 'diff';
  if (ext === 'csv' || ext === 'tsv' || ext === 'jsonl' || ext === 'ndjson' || mime === 'text/csv') return 'csv';
  if (['txt', 'json', 'yaml', 'yml', 'toml', 'log', 'py', 'ts', 'tsx', 'rs', 'sh'].includes(ext) || mime?.startsWith('text/')) {
    return 'text';
  }
  if (['mp3', 'wav', 'ogg', 'm4a', 'flac'].includes(ext) || mime?.startsWith('audio/')) return 'audio';
  if (['mp4', 'webm', 'mov'].includes(ext) || mime?.startsWith('video/')) return 'video';
  if (ext === 'pdf' || mime === 'application/pdf') return 'pdf';
  if (['glb', 'gltf', 'obj', 'stl', 'ply', 'ldr', 'mpd'].includes(ext)) return '3d';
  return 'unknown';
}

function inferSafeMime(name: string, fallback: string): string {
  const ext = (name || '').toLowerCase().split('.').pop() || '';
  const map: Record<string, string> = {
    svg: 'image/svg+xml',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    bmp: 'image/bmp',
    pdf: 'application/pdf',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    m4a: 'audio/mp4',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
  };
  return map[ext] || fallback || 'application/octet-stream';
}

function parseCsvRows(raw: string): string[][] {
  return raw
    .trim()
    .split(/\r?\n/)
    .slice(0, 120)
    .map((line) => line.split(',').map((c) => c.trim()));
}

export function ArtifactViewer({
  artifact,
  previewArtifact,
  client,
  isDemo,
  blind = false,
  annotations = [],
  enableRectSelect = false,
  onSelectLocation,
  compact = false,
  frameless = false,
  comparison = false,
}: ArtifactViewerProps) {
  const effective = previewArtifact || artifact;
  const kind = useMemo(
    () => classifyArtifact(effective.body.name, effective.body.demo_mime),
    [effective.body.name, effective.body.demo_mime],
  );

  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pdfPage, setPdfPage] = useState<number>(1);
  const [selectedQuote, setSelectedQuote] = useState<string>('');
  const [csvExpanded, setCsvExpanded] = useState(false);

  const imgContainerRef = useRef<HTMLDivElement | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragRect, setDragRect] = useState<{ x: number; y: number; width: number; height: number } | null>(null);

  useEffect(() => {
    setCsvExpanded(false);
    setDragRect(null);
  }, [effective.id]);

  useEffect(() => {
    let cancelled = false;
    let createdUrl: string | null = null;
    setLoadError(null);
    setBlobUrl(null);
    setTextContent(null);

    if (kind === 'html_blocked') return;

    const load = async () => {
      if (isDemo && typeof effective.body.demo_content === 'string') {
        if (kind === 'image') {
          const blob = new Blob([effective.body.demo_content], {
            type: effective.body.demo_mime || 'image/svg+xml',
          });
          createdUrl = URL.createObjectURL(blob);
          if (!cancelled) setBlobUrl(createdUrl);
        } else if (!cancelled) {
          setTextContent(effective.body.demo_content);
        }
        return;
      }

      if (!client) {
        setLoadError('未连接后端令牌，无法拉取受保护产物');
        return;
      }
      if (kind === 'unknown' || kind === '3d') return;

      setLoading(true);
      try {
        const { blob } = await client.fetchArtifactBlob(effective.id);
        if (cancelled) return;
        if (kind === 'markdown' || kind === 'text' || kind === 'diff' || kind === 'csv') {
          const txt = await (/\.(jsonl|ndjson)$/i.test(effective.body.name) ? blob.slice(0,1024*1024) : blob).text();
          if (!cancelled) setTextContent(txt);
        } else {
          const typedBlob = blob.slice(0, blob.size, inferSafeMime(effective.body.name, blob.type));
          createdUrl = URL.createObjectURL(typedBlob);
          if (!cancelled) setBlobUrl(createdUrl);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : '加载产物失败（可能版本已变更或文件缺失）');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [effective.id, effective.body.demo_content, effective.body.demo_mime, effective.body.name, client, isDemo, kind]);

  const handleDownload = async () => {
    if (isDemo && typeof artifact.body.demo_content === 'string') {
      const blob = new Blob([artifact.body.demo_content], {
        type: artifact.body.demo_mime || 'application/octet-stream',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = artifact.body.name || 'artifact';
      a.click();
      URL.revokeObjectURL(url);
      return;
    }
    if (!client) return;
    try {
      const { blob } = await client.fetchArtifactBlob(artifact.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = artifact.body.name || artifact.id;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '下载失败');
    }
  };

  const getRelPoint = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = imgContainerRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!enableRectSelect) return;
    const pt = getRelPoint(e);
    setDragStart(pt);
    setDragRect({ x: pt.x, y: pt.y, width: 0, height: 0 });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!enableRectSelect || !dragStart) return;
    const pt = getRelPoint(e);
    setDragRect({
      x: Math.min(dragStart.x, pt.x),
      y: Math.min(dragStart.y, pt.y),
      width: Math.abs(pt.x - dragStart.x),
      height: Math.abs(pt.y - dragStart.y),
    });
  };

  const handlePointerUp = () => {
    if (!enableRectSelect || !dragStart || !dragRect) {
      setDragStart(null);
      return;
    }
    setDragStart(null);
    if (dragRect.width >= 0.02 && dragRect.height >= 0.02) {
      onSelectLocation?.({
        type: 'rect',
        x: Number(dragRect.x.toFixed(3)),
        y: Number(dragRect.y.toFixed(3)),
        width: Number(dragRect.width.toFixed(3)),
        height: Number(dragRect.height.toFixed(3)),
      });
    } else {
      setDragRect(null);
    }
  };

  const handleTextMouseUp = () => {
    if (!onSelectLocation) return;
    const sel = window.getSelection()?.toString().trim() || '';
    if (sel.length >= 2) setSelectedQuote(sel.slice(0, 160));
  };

  const jsonLines = /\.(jsonl|ndjson)$/i.test(effective.body.name);
  const csvRows = useMemo(() => (kind === 'csv' && textContent
    ? jsonLines ? jsonLinesTable(textContent) : parseCsvRows(textContent) : []), [kind, textContent, jsonLines]);
  const visibleCsvRows = csvExpanded ? csvRows : csvRows.slice(0, 9);

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden bg-surface',
        !frameless && 'rounded-[6px] border border-line',
      )}
    >
      {!blind && !frameless && (
        <div
          className={cn(
            'flex items-center justify-between gap-2 text-[12px]',
            frameless ? 'pb-2' : 'border-b border-line bg-inset px-3 py-2',
          )}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {kind === 'image' && <ImageIcon className="size-3.5 shrink-0 text-ink-3" />}
            {kind === 'csv' && <FileSpreadsheet className="size-3.5 shrink-0 text-ink-3" />}
            {(kind === 'markdown' || kind === 'text' || kind === 'pdf') && (
              <FileText className="size-3.5 shrink-0 text-ink-3" />
            )}
            {kind === 'diff' && <FileCode2 className="size-3.5 shrink-0 text-ink-3" />}
            {kind === 'audio' && <Music className="size-3.5 shrink-0 text-ink-3" />}
            {kind === 'video' && <Film className="size-3.5 shrink-0 text-ink-3" />}
            {kind === '3d' && <Box className="size-3.5 shrink-0 text-ink-3" />}
            {(kind === 'unknown' || kind === 'html_blocked') && (
              <Paperclip className="size-3.5 shrink-0 text-ink-3" />
            )}
            <span className="truncate font-medium text-ink">
              {artifact.body.label || artifact.body.name}
            </span>
            <span className="hidden truncate font-mono text-[12px] text-ink-3 sm:inline">
              {artifact.body.name}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2.5">
            <span className="font-mono text-[12px] text-ink-3 tabular-nums">
              {artifact.body.size >= 1024
                ? `${(artifact.body.size / 1024).toFixed(1)} KB`
                : `${artifact.body.size} B`}
            </span>
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1 text-[12px] text-ink-2 hover:text-ink cursor-pointer"
              title="下载原文件"
            >
              <Download className="size-3.5" />
              <span>下载</span>
            </button>
          </div>
        </div>
      )}

      <div className={cn('relative group/preview', compact ? 'max-h-56 overflow-auto' : 'min-h-[120px]')}>
        {frameless && !blind && !compact && <button type="button" aria-label="下载原文件" title="下载原文件" onClick={handleDownload}
          className="absolute right-3 top-3 z-10 grid size-8 place-items-center rounded-md border border-line bg-surface text-ink-2 hover:text-ink focus:opacity-100 sm:opacity-0 sm:group-hover/preview:opacity-100">
          <Download size={15}/>
        </button>}
        {loading && (
          <div className="flex h-36 items-center justify-center text-[13px] text-ink-3">
            正在加载产物…
          </div>
        )}

        {!loading && loadError && (
          <div className="flex flex-col items-start gap-1.5 p-4 text-[13px] text-red">
            <div className="flex items-center gap-1.5 font-medium">
              <AlertTriangle className="size-4 shrink-0" />
              无法预览该产物
            </div>
            <p className="text-ink-2">{loadError}</p>
          </div>
        )}

        {!loading && !loadError && kind === 'html_blocked' && (
          <div className="flex flex-col items-start gap-2 p-4 text-[13px]">
            <div className="flex items-center gap-1.5 font-medium text-orange">
              <ShieldAlert className="size-4 shrink-0" />
              安全隔离策略：禁止在主页面执行产物 HTML / 脚本
            </div>
            <Button size="sm" variant="outline" onClick={handleDownload}>
              <Download className="size-3.5" />
              下载原始附件
            </Button>
          </div>
        )}

        {!loading && !loadError && kind === 'image' && blobUrl && (
          <div
            ref={imgContainerRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            title={enableRectSelect?'拖动框选，添加到反馈':undefined}
            onPointerUp={handlePointerUp}
            className={cn(
              'relative select-none bg-[#fafafa]',
              frameless && 'border-y border-line overflow-hidden',
              enableRectSelect && 'cursor-crosshair',
            )}
          >
            <img
              src={blobUrl}
              alt={blind ? '盲评候选渲染图' : artifact.body.label || artifact.body.name}
              draggable={false}
              className={cn("block w-full object-contain", comparison && "h-[clamp(170px,33dvh,320px)] max-md:h-[20dvh]")}
              style={{ maxHeight: compact ? 220 : '72dvh' }}
            />
            {annotations
              .filter((a) => a.location.type === 'rect' && a.location.width && a.location.height)
              .map((a, idx) => (
                <div
                  key={a.id}
                  className="pointer-events-none absolute rounded-[3px] border-[1.5px] border-accent bg-accent/10"
                  style={{
                    left: `${(a.location.x ?? 0) * 100}%`,
                    top: `${(a.location.y ?? 0) * 100}%`,
                    width: `${(a.location.width ?? 0) * 100}%`,
                    height: `${(a.location.height ?? 0) * 100}%`,
                  }}
                >
                  <span className="absolute -top-5 left-0 whitespace-nowrap rounded-[3px] bg-[#171717] px-1.5 py-0.5 text-xs font-medium text-white">
                    #{idx + 1} {a.location.label || a.text.slice(0, 14)}
                  </span>
                </div>
              ))}
            {dragRect && dragRect.width > 0.01 && dragRect.height > 0.01 && (
              <div
                className="pointer-events-none absolute rounded-[3px] border-[1.5px] border-dashed border-[#171717] bg-[#171717]/10"
                style={{
                  left: `${dragRect.x * 100}%`,
                  top: `${dragRect.y * 100}%`,
                  width: `${dragRect.width * 100}%`,
                  height: `${dragRect.height * 100}%`,
                }}
              />
            )}
          </div>
        )}

        {!loading && !loadError && kind === 'csv' && jsonLines && !csvRows.length && (
          <p className="p-4 text-copy-13 text-ink-2">没有可预览的 JSON 对象行，请下载原文件查看。</p>
        )}
        {!loading && !loadError && kind === 'csv' && csvRows.length > 0 && (
          <div className="flex flex-col">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12.5px] tabular-nums">
                <tbody>
                  {visibleCsvRows.map((row, ri) => (
                    <tr
                      key={ri}
                      className={cn(
                        'border-b border-line-soft last:border-b-0',
                        ri === 0 ? 'bg-inset font-medium text-ink' : 'text-ink-2',
                      )}
                    >
                      {row.map((cell, ci) => (
                        <td key={ci} className="px-3 py-1.5 whitespace-nowrap">
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {csvRows.length > 9 && (
              <div className="flex items-center justify-between border-t border-line bg-inset/60 px-3 py-1.5 text-[12px] text-ink-2">
                <span>
                  {jsonLines?'预览前 '+(visibleCsvRows.length-1)+' 行 · 最多 100 行、12 列':'显示 '+(visibleCsvRows.length-1)+' / '+(csvRows.length-1)+' 行'}
                </span>
                <button
                  type="button"
                  onClick={() => setCsvExpanded((v) => !v)}
                  className="font-medium text-accent-ink hover:underline cursor-pointer"
                >
                  {csvExpanded ? '收起' : '展开更多行'}
                </button>
              </div>
            )}
          </div>
        )}

        {!loading && !loadError && kind === 'markdown' && textContent != null && (
          <div className={cn(frameless ? 'py-1' : 'p-4')} onMouseUp={handleTextMouseUp}>
            <MarkdownView text={textContent} />
            {selectedQuote && onSelectLocation && (
              <div className="mt-3 flex items-center justify-between gap-2 border-t border-line pt-2 text-[12px]">
                <span className="truncate text-ink-2">已划选：“{selectedQuote}”</span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    onSelectLocation({ type: 'text', quote: selectedQuote });
                    setSelectedQuote('');
                  }}
                >
                  引用此段
                </Button>
              </div>
            )}
          </div>
        )}

        {!loading && !loadError && (kind === 'text' || kind === 'diff') && textContent != null && (
          <div className={cn(frameless ? 'py-1' : 'p-3.5')} onMouseUp={handleTextMouseUp}>
            {kind === 'diff' ? (
              <pre className="overflow-x-auto font-mono text-[12.5px] leading-relaxed">
                {textContent.split('\n').map((line, i) => (
                  <div
                    key={i}
                    className={cn(
                      'px-1.5',
                      line.startsWith('+') && !line.startsWith('+++') && 'bg-green-tint text-green',
                      line.startsWith('-') && !line.startsWith('---') && 'bg-red-tint text-red',
                      line.startsWith('@@') && 'bg-accent-tint text-accent-ink',
                    )}
                  >
                    {line || ' '}
                  </div>
                ))}
              </pre>
            ) : (
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-ink-2">
                {textContent}
              </pre>
            )}
          </div>
        )}

        {!loading && !loadError && kind === 'audio' && blobUrl && (
          <div className="p-4">
            <audio controls src={blobUrl} className="w-full" />
          </div>
        )}

        {!loading && !loadError && kind === 'video' && blobUrl && (
          <div className="bg-black">
            <video controls src={blobUrl} className="mx-auto max-h-80 w-full" />
          </div>
        )}

        {!loading && !loadError && kind === 'pdf' && blobUrl && (
          <div className="flex flex-col">
            <div className="flex items-center justify-between border-b border-line bg-inset px-3 py-1.5 text-[12px]">
              <span className="text-ink-2">PDF 预览（页码从 1 开始）</span>
              <div className="flex items-center gap-1.5">
                <label className="text-ink-2" htmlFor={`pdf-page-${artifact.id}`}>
                  页码
                </label>
                <input
                  id={`pdf-page-${artifact.id}`}
                  type="number"
                  min={1}
                  value={pdfPage}
                  onChange={(e) => setPdfPage(Math.max(1, Number(e.target.value) || 1))}
                  className="h-6 w-14 rounded-[4px] border border-line bg-surface px-1.5 font-mono text-[12px] tabular-nums"
                />
                {onSelectLocation && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onSelectLocation({ type: 'pdf', page: pdfPage })}
                  >
                    引用第 {pdfPage} 页
                  </Button>
                )}
              </div>
            </div>
            <iframe
              title={blind ? 'PDF 预览' : artifact.body.name}
              src={`${blobUrl}#page=${pdfPage}`}
              className="h-72 w-full border-0"
            />
          </div>
        )}

        {!loading && !loadError && (kind === '3d' || kind === 'unknown') && (
          <div className="flex flex-col items-start gap-2 p-4 text-[13px]">
            <div className="font-medium text-ink">
              {kind === '3d' ? '3D 模型文件（待挂载预览图或下载查看）' : '未识别格式 · 安全附件'}
            </div>
            <Button size="sm" variant="outline" onClick={handleDownload}>
              <Download className="size-3.5" />
              下载原文件
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
