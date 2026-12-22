import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[12px] font-medium transition-colors whitespace-nowrap',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-zinc-900 text-zinc-50',
        secondary: 'border-zinc-200 bg-zinc-100 text-zinc-700',
        outline: 'border-zinc-200 bg-white text-zinc-700',
        bet: 'border-emerald-200 bg-emerald-50 text-emerald-700',
        kept: 'border-blue-200 bg-blue-50 text-blue-700',
        dead: 'border-zinc-200 bg-zinc-100 text-zinc-500',
        warn: 'border-amber-200 bg-amber-50 text-amber-800',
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
