import { type FormEvent, type ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { Provider } from '../../autonomy/types';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';

export const control = 'block min-h-11 sm:min-h-9 w-full min-w-0 rounded-md border border-line-strong bg-surface px-3 py-1.5 text-base sm:text-sm text-ink placeholder:text-ink-3 disabled:bg-inset disabled:text-ink-3';
export const columns = 'grid min-w-0 gap-4 sm:grid-cols-2';
export const providerName: Record<Provider, string> = { codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity' };

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="flex min-w-0 flex-col gap-1.5 text-ink"><span className="text-label-13">{label}</span>{children}</label>;
}

export function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="group/detail border-t border-line">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-label-13 text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
        <span className="truncate">{label}</span>
        <ChevronDown className="size-4 group-open/detail:rotate-180" aria-hidden />
      </summary>
      <div className="grid gap-4 pb-2 pt-1">{children}</div>
    </details>
  );
}

export function Providers({
  options, selected, onChange, ordered = false,
}: {
  options: Provider[];
  selected: Provider[];
  onChange: (value: Provider[]) => void;
  ordered?: boolean;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-label-13">模型工具</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((provider) => {
          const position = selected.indexOf(provider);
          return (
            <button
              type="button"
              key={provider}
              aria-pressed={position >= 0}
              onClick={() => onChange(position < 0 ? [...selected, provider] : selected.filter((p) => p !== provider))}
              className={cn(
                'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-label-13 hover:bg-hover sm:min-h-9',
                position >= 0 ? 'border-ink bg-inset text-ink' : 'border-line-strong text-ink-2',
              )}
            >
              {position >= 0 && (ordered && selected.length > 1 ? (
                <span className="tabular-nums text-ink-2">{position + 1}</span>
              ) : <Check className="size-3.5" aria-hidden />)}
              {providerName[provider]}
            </button>
          );
        })}
        {options.length === 0 && <p className="text-copy-13 text-ink-2">本项目尚未在本机授权模型工具。</p>}
      </div>
    </fieldset>
  );
}

interface ActionFormProps {
  demo: boolean;
  busy: boolean;
  error: string | null;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  children: ReactNode;
  actions: ReactNode;
}

export function ActionForm({ demo, busy, error, onSubmit, children, actions }: ActionFormProps) {
  return (
    <form onSubmit={onSubmit} className="min-w-0 rounded-lg border border-line bg-surface text-sm text-ink shadow-btn"
      onKeyDown={event => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
          event.preventDefault();
          if (!busy) event.currentTarget.querySelector<HTMLButtonElement>('button[data-submit]')?.click();
        }
      }}>
      <fieldset className="grid min-w-0 gap-5 p-4 sm:p-5" disabled={busy}>
        {children}
      </fieldset>
      <div className="flex flex-wrap items-center justify-end gap-2 rounded-b-lg border-t border-line bg-inset px-4 py-3 sm:px-5">
        {error && <p role="alert" className="w-full break-words text-copy-13 text-red">{error}</p>}
        {demo && <span className="mr-auto text-copy-13 text-ink-2">示例仅记录，不执行</span>}
        {actions}
      </div>
    </form>
  );
}
