import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-[4px] border px-1.5 py-0.5 text-[12px] font-medium leading-none whitespace-nowrap',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-[#171717] text-white',
        secondary: 'border-line bg-[#f2f2f2] text-ink-2',
        outline: 'border-line bg-surface text-ink-2',
        bet: 'border-green/25 bg-green-tint text-green',
        kept: 'border-accent/25 bg-accent-tint text-accent-ink',
        dead: 'border-line bg-[#f2f2f2] text-ink-2',
        warn: 'border-orange/25 bg-orange-tint text-orange',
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
