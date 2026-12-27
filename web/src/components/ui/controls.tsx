import { useRef, type ComponentProps, type ReactNode } from 'react';
import { Checkbox as Box } from '@base-ui/react/checkbox';
import { Select } from '@base-ui/react/select';
import { Tabs } from '@base-ui/react/tabs';
import { Check, ChevronDown, type LucideIcon } from 'lucide-react';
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

type Choice<T extends string> = {
  value: T; label: string; icon?: LucideIcon; count?: number; disabled?: boolean;
};
type Choices<T extends string> = {
  label: string; options: readonly Choice<T>[]; value: T; onChange: (value: T) => void; className?: string;
};

type SelectProps<T extends string> = Omit<Choices<T>, 'value' | 'onChange'> & {
  value?: T; defaultValue?: T; onChange?: (value: T) => void; name?: string;
  disabled?: boolean; required?: boolean; variant?: 'default' | 'field' | 'inline';
};

export function SelectField<T extends string>({
  label, options, value, defaultValue, onChange, className, name, disabled, required, variant,
}: SelectProps<T>) {
  // A body-level portal would sit behind the browser's modal top layer.
  const dialog = useRef<HTMLDialogElement|null>(null);
  const emptyLabel = options.find(item => item.value === '')?.label;
  const current = options.find(item => item.value === value);
  return <Select.Root<T> name={name} disabled={disabled || !options.length} required={required} items={options} value={value}
    defaultValue={value === undefined ? defaultValue ?? options.find(o=>!o.disabled)?.value : undefined}
    onValueChange={v => { if (v !== null) onChange?.(v); }}>
    <Select.Trigger ref={element => { dialog.current = element?.closest('dialog') ?? null; }}
      aria-label={label} className={cn('lt-select min-w-0',variant==='field'&&'lt-field-select w-full',
        variant==='inline'&&'lt-inline-select',className)}>
      <Select.Value placeholder={emptyLabel ?? (options.length ? '请选择' : '暂无选项')}
        className="min-w-0 truncate text-start"/>
      {current?.count != null && <span className="lt-select-count">{current.count}</span>}
      <Select.Icon className="lt-select-arrow"><ChevronDown size={14} strokeWidth={1.75}/></Select.Icon>
    </Select.Trigger>
    <Select.Portal container={dialog}>
      <Select.Positioner className="z-[80]" align="start" alignItemWithTrigger={false}
        positionMethod="fixed" sideOffset={5} collisionPadding={8}>
        <Select.Popup className="lt-popup lt-select-popup">
          <Select.List className="lt-select-list">
            {options.map(({ value, label, icon: Icon, count, disabled }) =>
              <Select.Item key={value} value={value} disabled={disabled} className="lt-option">
                {Icon && <Icon aria-hidden size={15} strokeWidth={1.65} className="shrink-0 text-ink-2"/>}
                <Select.ItemText className="min-w-0 [overflow-wrap:anywhere]">{label}</Select.ItemText>
                {count != null && <span className="lt-select-count">{count}</span>}
                <span className="ms-auto w-3.5 shrink-0">
                  <Select.ItemIndicator><Check aria-hidden size={14} strokeWidth={2}/></Select.ItemIndicator>
                </span>
              </Select.Item>
            )}
          </Select.List>
        </Select.Popup>
      </Select.Positioner>
    </Select.Portal>
  </Select.Root>;
}

export function SectionTabs<T extends string>({ label, options, value, onChange, className, panel }: Choices<T> & { panel?: string }) {
  return <Tabs.Root value={value} onValueChange={v=>onChange(v as T)} className={cn('min-w-0',className)}>
    <Tabs.List aria-label={label} className="lt-tabs">
      {options.map(item=><Tabs.Tab key={item.value} value={item.value} id={panel && panel + '-' + item.value} aria-controls={panel}>{item.label}{item.count != null && ' · '+item.count}</Tabs.Tab>)}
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
