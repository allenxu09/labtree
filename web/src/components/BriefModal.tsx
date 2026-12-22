import { Check, Copy, X } from 'lucide-react';
import { Button } from './ui/button';
import type { BriefResponse } from '../types';

interface BriefModalProps {
  brief: BriefResponse;
  onSwitchAudience: (aud: 'agy' | 'codex' | 'paper') => Promise<void>;
  onCopy: () => void;
  copied: boolean;
  onClose: () => void;
}

export function BriefModal({
  brief,
  onSwitchAudience,
  onCopy,
  copied,
  onClose,
}: BriefModalProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/35 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[84vh] w-full max-w-2xl flex-col rounded-lg border border-zinc-200 bg-white shadow-xl">
        <div className="flex items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="text-[14px] font-semibold text-zinc-950">Context Capsule</span>
            <span className="text-[12.5px] text-zinc-400 tabular-nums">~{brief.est_tokens} tokens</span>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-md border border-zinc-200 bg-zinc-50 p-0.5">
              {(['agy', 'codex', 'paper'] as const).map((aud) => (
                <button
                  key={aud}
                  type="button"
                  onClick={() => onSwitchAudience(aud)}
                  className={`rounded px-2.5 py-1 text-[12.5px] font-medium cursor-pointer ${
                    brief.audience === aud ? 'bg-white text-zinc-950 shadow-xs' : 'text-zinc-500'
                  }`}
                >
                  {aud === 'agy' ? 'Antigravity' : aud === 'codex' ? 'Codex' : 'Paper'}
                </button>
              ))}
            </div>
            <Button size="sm" onClick={onCopy}>
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <pre className="flex-1 overflow-y-auto whitespace-pre-wrap bg-zinc-50/70 p-4 font-mono text-[12.5px] leading-relaxed text-zinc-800">
          {brief.markdown}
        </pre>
      </div>
    </div>
  );
}
