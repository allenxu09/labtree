import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full border px-2 py-[3px] text-[12px] font-medium leading-none whitespace-nowrap',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-ink text-surface',
        secondary: 'border-transparent bg-hover text-ink-2',
        outline: 'border-line bg-surface text-ink-2',
        bet: 'border-transparent bg-green-tint text-green',
        kept: 'border-transparent bg-accent-tint text-accent-ink',
        dead: 'border-transparent bg-hover text-ink-2',
        warn: 'border-transparent bg-orange-tint text-orange',
      },
    },
    defaultVariants: {
      variant: 'secondary',
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant, className }))} {...props} />;
}
