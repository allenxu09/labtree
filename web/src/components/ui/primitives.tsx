import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';
import type { PillTone } from '../../lib/status';

const PILL_STYLES: Record<PillTone, string> = {
  green: 'bg-green-tint text-green',
  orange: 'bg-orange-tint text-orange',
  red: 'bg-red-tint text-red',
  accent: 'bg-accent-tint text-accent-ink',
  neutral: 'bg-inset text-ink-2',
};

const DOT_STYLES: Record<PillTone, string> = {
  green: 'bg-green',
  orange: 'bg-orange',
  red: 'bg-red',
  accent: 'bg-accent',
  neutral: 'bg-ink-3',
};

/** Clean semantic StatusPill inspired by beautiful-ui. */
export function StatusPill({
  tone = 'neutral',
  dot = true,
  pulse = false,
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
        'inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-medium leading-none whitespace-nowrap',
        PILL_STYLES[tone],
        className,
      )}
    >
      {dot && (
        <span
          className={cn(
            'size-1.5 rounded-full shrink-0',
            DOT_STYLES[tone],
            pulse && 'animate-pulse',
          )}
        />
      )}
      {children}
    </span>
  );
}

/** Sliding-thumb SegmentedControl adapted from beautiful-ui. */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  className = '',
  size = 'md',
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  className?: string;
  size?: 'sm' | 'md';
}) {
  const index = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  return (
    <div
      className={cn(
        'relative inline-grid select-none rounded-full bg-line/70 p-0.5',
        size === 'sm' ? 'h-7' : 'h-8',
        className,
      )}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      role="tablist"
    >
      <span
        aria-hidden
        className="absolute inset-y-0.5 rounded-full bg-surface shadow-hairline transition-transform duration-200"
        style={{
          width: `calc((100% - 4px) / ${options.length})`,
          left: 2,
          transform: `translateX(${index * 100}%)`,
          transitionTimingFunction: 'cubic-bezier(0.23, 1, 0.32, 1)',
        }}
      />
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="tab"
          aria-selected={opt.value === value}
          onClick={() => onChange(opt.value)}
          className={cn(
            'relative z-10 rounded-full px-3 font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap',
            size === 'sm' ? 'text-[12px]' : 'text-[12.5px]',
            opt.value === value ? 'text-ink' : 'text-ink-2 hover:text-ink',
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/** Smooth spring-eased Switch adapted from beautiful-ui. */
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
        'relative h-6 w-10 shrink-0 rounded-full transition-colors duration-200 cursor-pointer',
        checked ? 'bg-accent' : 'bg-line-strong',
      )}
    >
      <span
        className="absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.2)] transition-transform duration-200"
        style={{
          transform: checked ? 'translateX(16px)' : 'translateX(0)',
          transitionTimingFunction: 'cubic-bezier(0.23, 1, 0.32, 1)',
        }}
      />
    </button>
  );
}
