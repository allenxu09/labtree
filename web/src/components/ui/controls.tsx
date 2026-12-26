import type { ComponentProps, ReactNode } from 'react';
import { Checkbox as Box } from '@base-ui/react/checkbox';
import { Select } from '@base-ui/react/select';
import { Tabs } from '@base-ui/react/tabs';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '../../lib/utils';

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input className={cn('lt-input disabled:opacity-50', className)} {...props}/>;
}

export function Checkbox({ label, checked, onChange }: {
  label: string; checked: boolean; onChange: (value: boolean) => void;
}) {
  return <label className="flex items-center gap-2 text-copy-13">
    <Box.Root checked={checked} onCheckedChange={onChange}
      className="grid size-4 cursor-pointer place-items-center rounded-[4px] border border-line-strong bg-surface data-checked:border-ink data-checked:bg-ink data-checked:text-surface">
      <Box.Indicator><Check size={13} strokeWidth={2.5}/></Box.Indicator>
    </Box.Root>{label}
  </label>;
}

type Choice<T extends string> = { value: T; label: string };
type Choices<T extends string> = {
  label: string; options: Choice<T>[]; value: T; onChange: (value: T) => void; className?: string;
};

export function SelectField<T extends string>({ label, options, value, onChange, className }: Choices<T>) {
  return <Select.Root items={options} value={value} onValueChange={v => { if (v !== null) onChange(v); }}>
    <Select.Trigger aria-label={label} className={cn('lt-select', className)}>
      <Select.Value className="truncate"/><Select.Icon><ChevronDown size={14}/></Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Positioner className="z-[80]" alignItemWithTrigger={false} sideOffset={5}>
        <Select.Popup className="lt-popup min-w-[var(--anchor-width)]">
          <Select.List>
            {options.map(item => <Select.Item key={item.value} value={item.value} className="lt-option">
              <Select.ItemText>{item.label}</Select.ItemText>
              <Select.ItemIndicator className="ml-auto"><Check size={14}/></Select.ItemIndicator>
            </Select.Item>)}
          </Select.List>
        </Select.Popup>
      </Select.Positioner>
    </Select.Portal>
  </Select.Root>;
}

export function SectionTabs<T extends string>({ label, options, value, onChange, className, panel }: Choices<T> & { panel?: string }) {
  return <Tabs.Root value={value} onValueChange={v=>onChange(v as T)} className={cn('min-w-0',className)}>
    <Tabs.List aria-label={label} className="lt-tabs">
      {options.map(item=><Tabs.Tab key={item.value} value={item.value} id={panel && panel + '-' + item.value} aria-controls={panel}>{item.label}</Tabs.Tab>)}
      <Tabs.Indicator className="lt-tab-line"/>
    </Tabs.List>
  </Tabs.Root>;
}

export function EmptyState({ icon, children, action }: { icon: ReactNode; children: ReactNode; action?: ReactNode }) {
  return <div className="flex flex-col items-center gap-3 px-4 py-9 text-center text-copy-13 text-ink-2">
    <div className="rounded-lg border border-line p-2 text-ink">{icon}</div>
    {children}{action}
  </div>;
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('lt-skeleton h-3 rounded bg-hover',className)}/>;
}
