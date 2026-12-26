import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';
import type { PillTone } from '../../lib/status';

const TEXT_STYLES: Record<PillTone, string> = {
  green: 'text-green',
  orange: 'text-orange',
  red: 'text-red',
  accent: 'text-accent-ink',
  neutral: 'text-ink-2',
};

const DOT_STYLES: Record<PillTone, string> = {
  green: 'bg-green',
  orange: 'bg-orange',
  red: 'bg-red',
  accent: 'bg-accent',
  neutral: 'bg-ink-3',
};

/**
 * Quiet Linear/Vercel-inspired inline status indicator (no puffy pill bloat, no decorative pulsing dot).
 */
export function StatusPill({
  tone = 'neutral',
  dot = true,
  className,
  children,
}: {
  tone?: PillTone;
  dot?: boolean;
  pulse?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-[13px] font-medium leading-none whitespace-nowrap',
        TEXT_STYLES[tone],
        className,
      )}
    >
      {dot && <span aria-hidden className={cn('size-[6px] rounded-full shrink-0', DOT_STYLES[tone])} />}
      {children}
    </span>
  );
}

/** Crisp sliding-thumb SegmentedControl (beautiful-ui concentric radius, flat hairline). */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  className = '',
  size = 'md',
  label,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  className?: string;
  size?: 'sm' | 'md';
  label?: string;
}) {
  const index = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  return (
    <div
      className={cn(
        'relative inline-grid select-none rounded-control bg-hover p-[3px]',
        size === 'sm' ? 'h-8' : 'h-9',
        className,
      )}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      role="radiogroup"
      aria-label={label ?? options.map(opt => opt.label).join(' / ')}
      onKeyDown={(event) => {
        let next = index;
        switch (event.key) {
          case 'ArrowRight':
          case 'ArrowDown': next = (index + 1) % options.length; break;
          case 'ArrowLeft':
          case 'ArrowUp': next = (index + options.length - 1) % options.length; break;
          case 'Home': next = 0; break;
          case 'End': next = options.length - 1; break;
          default: return;
        }
        event.preventDefault();
        event.currentTarget.querySelectorAll('button')[next]?.focus();
        onChange(options[next].value);
      }}
    >
      <span
        aria-hidden
        className="absolute inset-y-[3px] rounded-[4px] bg-surface shadow-btn transition-transform duration-(--motion-base) ease-(--ease-out-strong)"
        style={{
          width: `calc((100% - 6px) / ${options.length})`,
          left: 3,
          transform: `translateX(${index * 100}%)`,
        }}
      />
      {options.map((opt, i) => (
        <button
          key={opt.value}
          type="button"
          role="radio"
          tabIndex={i === index ? 0 : -1}
          aria-checked={opt.value === value}
          onClick={() => onChange(opt.value)}
          className={cn(
            'relative z-10 rounded-[4px] px-2.5 max-sm:px-1 text-[13px] font-medium transition-colors duration-(--motion-fast) cursor-pointer whitespace-nowrap',
            opt.value === value ? 'text-ink' : 'text-ink-2 hover:text-ink',
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/** Tactile Switch adapted from beautiful-ui. */
export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-[18px] w-[32px] shrink-0 rounded-full transition-colors duration-(--motion-fast) before:absolute before:-inset-1 before:rounded-full cursor-pointer',
        checked ? 'bg-ink' : 'bg-ink-3',
      )}
    >
      <span
        className="absolute top-[2px] left-[2px] size-[14px] rounded-full bg-surface shadow-btn transition-transform duration-(--motion-base) ease-(--ease-out-strong)"
        style={{
          transform: checked ? 'translateX(14px)' : 'translateX(0)',
        }}
      />
    </button>
  );
}
