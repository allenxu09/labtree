import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { FileText, Image as ImageIcon, X } from 'lucide-react';
import Markdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { AutonomyClient } from '../../autonomy/client';

export const WorkspaceClientContext = createContext<AutonomyClient | null>(null);

const IMAGE_RE = /\.(png|jpe?g|webp|gif)(?:[?#].*)?$/i;

function allowWorkspaceUrl(url: string): string {
  if (/^file:\/\//i.test(url)) return url;
  return defaultUrlTransform(url);
}

function isWorkspaceHref(href?: string): href is string {
  if (!href) return false;
  if (/^(https?:|mailto:|tel:|#|javascript:|data:)/i.test(href)) return false;
  return href.startsWith('file://') || href.startsWith('/') || /^[^:\s]+\//.test(href) || IMAGE_RE.test(href);
}

function fileTitle(href: string) {
  const clean = href.split('#')[0].split('?')[0];
  try {
    return decodeURIComponent(clean.split('/').pop() || clean);
  } catch {
    return clean.split('/').pop() || clean;
  }
}

function WorkspacePreviewModal({
  client,
  target,
  onClose,
}: {
  client: AutonomyClient;
  target: { href: string; label: string; image: boolean };
  onClose: () => void;
}) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    const controller = new AbortController();
    let url: string | null = null;
    setImageUrl(null);
    setText(null);
    setError(null);
    client.workspaceFileBlob(target.href, controller.signal).then(async (blob) => {
      if (controller.signal.aborted) return;
      if (target.image || blob.type.startsWith('image/')) {
        url = URL.createObjectURL(blob);
        setImageUrl(url);
      } else {
        const raw = await blob.slice(0, 128 * 1024).text();
        if (!controller.signal.aborted) {
          setText(blob.size > 128 * 1024 ? raw + '\n\n…（文件过大，仅显示前 128 KB）' : raw);
        }
      }
    }).catch((err) => {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : '无法加载文件');
      }
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [client, target.href, target.image]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={target.label}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90dvh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-overlay"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5 text-copy-13">
          <span className="min-w-0 truncate font-medium text-ink" title={target.href}>{target.label}</span>
          <button
            type="button"
            aria-label="关闭预览"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-ink-2 hover:bg-hover hover:text-ink"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-inset p-4">
          {error && <p className="text-copy-13 text-red">{error}</p>}
          {!error && !imageUrl && text === null && <p className="text-copy-13 text-ink-2">正在加载…</p>}
          {imageUrl && (
            <img
              src={imageUrl}
              alt={target.label}
              className="mx-auto max-h-[78dvh] max-w-full rounded-md bg-surface object-contain"
            />
          )}
          {text !== null && (
            <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5 text-ink">{text}</pre>
          )}
        </div>
      </div>
    </div>
  );
}

function InlineWorkspaceImage({
  client,
  src,
  alt,
  onOpen,
}: {
  client: AutonomyClient;
  src: string;
  alt: string;
  onOpen: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setFailed(false);
    client.workspaceFileBlob(src, controller.signal).then((blob) => {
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
  }, [client, src]);

  if (failed) {
    return (
      <button
        type="button"
        onClick={onOpen}
        className="inline-flex items-center gap-1 text-accent-ink underline underline-offset-2"
      >
        <ImageIcon size={13} />
        <span>{alt || fileTitle(src)}</span>
      </button>
    );
  }
  if (!url) return <span className="text-xs text-ink-3">加载图片 {alt || fileTitle(src)}…</span>;
  return (
    <button
      type="button"
      onClick={onOpen}
      title="点击放大查看"
      className="my-2 block max-w-full overflow-hidden rounded-lg border border-line bg-surface p-1 text-left transition-colors hover:border-ink-3"
    >
      <img src={url} alt={alt || fileTitle(src)} className="max-h-80 max-w-full rounded object-contain" />
      {alt && <span className="mt-1 block truncate px-1 text-xs text-ink-2">{alt}</span>}
    </button>
  );
}

export function MarkdownView({
  text,
  className = '',
  client: explicitClient,
}: {
  text: string;
  className?: string;
  client?: AutonomyClient | null;
}) {
  const contextClient = useContext(WorkspaceClientContext);
  const client = explicitClient !== undefined ? explicitClient : contextClient;
  const [preview, setPreview] = useState<{ href: string; label: string; image: boolean } | null>(null);

  function renderWorkspaceLink(href: string, children: ReactNode) {
    const image = IMAGE_RE.test(href);
    const label = typeof children === 'string' && children.trim() ? children : fileTitle(href);
    return (
      <button
        type="button"
        onClick={() => setPreview({ href, label, image })}
        className="inline-flex max-w-full items-center gap-1 align-baseline text-left text-accent-ink underline decoration-accent-ink/40 underline-offset-2 hover:decoration-accent-ink"
      >
        {image ? <ImageIcon size={13} className="shrink-0" /> : <FileText size={13} className="shrink-0" />}
        <span className="truncate">{children}</span>
      </button>
    );
  }

  return (
    <>
      <div className={`lt-markdown ${className}`}>
        <Markdown
          remarkPlugins={[remarkGfm]}
          skipHtml
          urlTransform={allowWorkspaceUrl}
          components={{
            a: ({ href, children }) => {
              if (href?.match(/^https?:\/\//i)) {
                return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
              }
              if (client && isWorkspaceHref(href)) {
                return renderWorkspaceLink(href, children);
              }
              return <span>{children}</span>;
            },
            img: ({ src, alt }) => {
              if (client && isWorkspaceHref(src) && IMAGE_RE.test(src)) {
                const label = alt || fileTitle(src);
                return (
                  <InlineWorkspaceImage
                    client={client}
                    src={src}
                    alt={alt || ''}
                    onOpen={() => setPreview({ href: src, label, image: true })}
                  />
                );
              }
              return <span>{alt}</span>;
            },
            table: ({ children }) => <div className="overflow-x-auto"><table>{children}</table></div>,
          }}
        >
          {text}
        </Markdown>
      </div>
      {client && preview && (
        <WorkspacePreviewModal client={client} target={preview} onClose={() => setPreview(null)} />
      )}
    </>
  );
}
