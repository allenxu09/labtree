import { useState } from 'react';
import { AlertTriangle, CheckCircle2, OctagonAlert, PauseCircle, ShieldAlert, X } from 'lucide-react';
import { TASK_STATE_META, type ControlBlastRadius } from '../../autonomy/lineage';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';

interface ControlConfirmModalProps {
  preview: ControlBlastRadius;
  busy: boolean;
  error: string | null;
  confirmedReceipt: { id: string; summary: string } | null;
  onConfirm: (note: string) => Promise<void>;
  onClose: () => void;
}

export function ControlConfirmModal({
  preview,
  busy,
  error,
  confirmedReceipt,
  onConfirm,
  onClose,
}: ControlConfirmModalProps) {
  const [note, setNote] = useState('');

  const canSubmit = !busy && (!preview.requiresNote || note.trim().length > 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="control-modal-title"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-xl border border-line bg-surface shadow-overlay">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="flex items-start gap-2.5">
            {preview.severity === 'danger' ? (
              <OctagonAlert className="mt-0.5 size-5 shrink-0 text-red" />
            ) : preview.severity === 'warn' ? (
              <AlertTriangle className="mt-0.5 size-5 shrink-0 text-orange" />
            ) : (
              <PauseCircle className="mt-0.5 size-5 shrink-0 text-ink-2" />
            )}
            <div>
              <h2 id="control-modal-title" className="text-[15px] font-semibold text-ink">
                {preview.title}
              </h2>
              <p className="mt-0.5 text-[12.5px] text-ink-2">{preview.description}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-md p-1 text-ink-3 hover:bg-hover hover:text-ink cursor-pointer"
            aria-label="关闭"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4 text-[13px]">
          {/* Scope & target */}
          <div className="rounded-lg border border-line bg-inset/60 p-3">
            <div className="text-[11px] font-medium uppercase tracking-wide text-ink-3">作用对象与范围</div>
            <div className="mt-1 font-mono text-[13px] font-medium text-ink">{preview.scopeLabel}</div>
          </div>

          {/* Affected tasks */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[12px] font-medium text-ink-2">
              <span>将受影响的任务</span>
              <span className="font-mono tabular-nums">{preview.affectedTasks.length} 项</span>
            </div>
            {preview.affectedTasks.length === 0 ? (
              <div className="rounded-lg border border-line-soft bg-inset/40 px-3 py-2 text-[12px] text-ink-3">
                当前范围内没有处于受影响状态的任务，但探索状态仍会按指令更新。
              </div>
            ) : (
              <ul className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-line bg-surface p-2">
                {preview.affectedTasks.map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-2 px-1.5 py-1 text-[12px]">
                    <div className="min-w-0 truncate">
                      <span className="font-mono text-ink">{t.id}</span>
                      {t.node && <span className="ml-1.5 text-ink-3">· {t.node}</span>}
                    </div>
                    <span className="shrink-0 rounded bg-inset px-1.5 py-0.5 text-[11px] text-ink-2">
                      {TASK_STATE_META[t.state]?.label || t.state}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Still consuming resources / unaffected work */}
          {preview.willContinueConsuming.length > 0 && (
            <div className="rounded-lg border border-orange/30 bg-orange-tint/60 p-3 text-[12.5px]">
              <div className="flex items-center gap-1.5 font-medium text-orange">
                <ShieldAlert className="size-4 shrink-0" />
                仍会消耗资源或未被覆盖的范围
              </div>
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-ink">
                {preview.willContinueConsuming.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Note input */}
          <div>
            <label htmlFor="control-note" className="block text-[12px] font-medium text-ink-2">
              {preview.requiresNote ? '核查依据（必填，用于对账记录）' : '备注原因（可选）'}
            </label>
            <input
              id="control-note"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={
                preview.requiresNote
                  ? '例如：已在远端主机确认 PID 退出且 GPU 释放'
                  : '记录此次操作的原因，便于离开后追溯'
              }
              className="mt-1.5 h-9 w-full rounded-md border border-line bg-surface px-3 text-[13px] text-ink placeholder:text-ink-3 focus:border-zinc-900 focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-red/30 bg-red-tint px-3 py-2 text-[12.5px] text-red">
              {error}
            </div>
          )}

          {confirmedReceipt && (
            <div className="rounded-lg border border-green/30 bg-green-tint px-3 py-2.5 text-[12.5px] text-green">
              <div className="flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="size-4 shrink-0" />
                已确认执行（回执 ID：<span className="font-mono">{confirmedReceipt.id}</span>）
              </div>
              <p className="mt-1 text-ink-2">{confirmedReceipt.summary}</p>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line bg-inset/40 px-5 py-3">
          {confirmedReceipt ? (
            <Button onClick={onClose}>完成</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose} disabled={busy}>
                取消
              </Button>
              <Button
                disabled={!canSubmit}
                onClick={() => onConfirm(note.trim())}
                className={cn(
                  preview.severity === 'danger' && 'bg-red text-white hover:bg-red/90',
                )}
              >
                {busy ? '正在向后端确认…' : `确认执行 ${preview.action}`}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
