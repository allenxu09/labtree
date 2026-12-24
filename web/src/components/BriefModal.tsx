import { useEffect, useRef, useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { Button } from './ui/button';
import type { BriefAudience, BriefResponse } from '../types';

interface BriefModalProps {
  brief: BriefResponse;
  onSwitchAudience: (aud: BriefAudience) => Promise<void>;
  onCopy: () => void;
  copied: boolean;
  onClose: () => void;
}

const audiences = [
  ['work', '继续实验'],
  ['review', '独立审查'],
  ['paper', '论文写作'],
] as const;

export function BriefModal({ brief, onSwitchAudience, onCopy, copied, onClose }: BriefModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-label="预览交接"
      onCancel={onClose}
      className="m-auto w-[calc(100%-2rem)] max-w-2xl rounded-lg border border-line bg-surface shadow-xl backdrop:bg-black/35"
    >
      <div className="flex max-h-[84dvh] flex-col">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-3">
          <div className="flex flex-wrap gap-1">
            {audiences.map(([aud, label]) => (
              <Button
                key={aud}
                variant={brief.audience === aud ? 'secondary' : 'ghost'}
                aria-pressed={brief.audience === aud}
                size="sm"
                disabled={loading}
                onClick={async () => {
                  setLoading(true);
                  try { await onSwitchAudience(aud); } finally { setLoading(false); }
                }}
              >
                {label}
              </Button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-ink-2 tabular-nums" role="status">{loading ? '加载中…' : `${brief.chars} 字符`}</span>
            <Button size="sm" disabled={loading} onClick={onCopy}>
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied ? '已复制' : '复制'}
            </Button>
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭预览"><X className="size-4" /></Button>
          </div>
        </div>
        <pre key={brief.audience} tabIndex={0} className="overflow-y-auto whitespace-pre-wrap wrap-anywhere bg-inset p-4 font-mono text-[13px] leading-relaxed text-ink">
          {brief.markdown}
        </pre>
      </div>
    </dialog>
  );
}
