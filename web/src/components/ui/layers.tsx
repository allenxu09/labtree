import type { ReactElement, ReactNode, RefObject } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Menu } from '@base-ui/react/menu';
import { Tooltip } from '@base-ui/react/tooltip';
import { Toast } from '@base-ui/react/toast';
import { CheckCircle2, CircleAlert, Ellipsis, X } from 'lucide-react';
import { Button } from './button';
import { cn } from '../../lib/utils';

export function Hint({ text, children }: { text: string; children: ReactElement }) {
  return <Tooltip.Root>
    <Tooltip.Trigger render={children}/>
    <Tooltip.Portal><Tooltip.Positioner sideOffset={6} className="z-[90]">
      <Tooltip.Popup className="lt-hint">{text}</Tooltip.Popup>
    </Tooltip.Positioner></Tooltip.Portal>
  </Tooltip.Root>;
}

export function ActionMenu({ label, items }: {
  label: string; items: { label: string; icon: ReactNode; onClick: () => void }[];
}) {
  return <Menu.Root>
    <Menu.Trigger render={<Button size="icon" variant="ghost" aria-label={label}/>}>
      <Ellipsis size={16}/>
    </Menu.Trigger>
    <Menu.Portal><Menu.Positioner align="end" sideOffset={4} className="z-[80]">
      <Menu.Popup className="lt-popup w-44">
        {items.map(item=><Menu.Item key={item.label} className="lt-option" onClick={item.onClick}>
          {item.icon}{item.label}
        </Menu.Item>)}
      </Menu.Popup>
    </Menu.Positioner></Menu.Portal>
  </Menu.Root>;
}

export function Surface({ title, open, onClose, children, actions, initialFocus, sheet = false, wide = false, full = false }: {
  initialFocus?: RefObject<HTMLElement>;
  title: ReactNode; open: boolean; onClose: () => void; children: ReactNode; actions?: ReactNode; sheet?: boolean; wide?: boolean; full?: boolean;
}) {
  return <Dialog.Root open={open} onOpenChange={value=>{ if (!value) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Backdrop className="lt-backdrop"/>
      <Dialog.Popup initialFocus={initialFocus} className={cn('lt-layer', sheet ? (wide ? 'lt-sheet lt-sheet-wide' : 'lt-sheet') : 'lt-modal', full && 'lt-full')}>
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-2.5">
          <Dialog.Title className="mr-auto truncate text-sm font-medium">{title}</Dialog.Title>
          {actions}
          <Dialog.Close render={<Button variant="ghost" size="icon" aria-label="关闭"/>}><X size={16}/></Dialog.Close>
        </div>
        {children}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}

export const useNotifications = Toast.useToastManager;

function Notifications() {
  const { toasts } = useNotifications();
  return <Toast.Portal><Toast.Viewport className="lt-notices">
    {toasts.map(toast=><Toast.Root key={toast.id} toast={toast} className="lt-notice">
      {toast.type==='error'?<CircleAlert size={16} className="text-red"/>:<CheckCircle2 size={16} className="text-green"/>}
      <Toast.Content className="min-w-0 flex-1"><Toast.Title className="text-copy-13 font-medium"/>
        <Toast.Description className="text-copy-13 text-ink-2"/></Toast.Content>
      <Toast.Close render={<Button variant="ghost" size="icon" aria-label="关闭提示"/>}><X size={15}/></Toast.Close>
    </Toast.Root>)}
  </Toast.Viewport></Toast.Portal>;
}

export function Layers({ children }: { children: ReactNode }) {
  return <Tooltip.Provider delay={350}><Toast.Provider limit={3} timeout={3400}>
    {children}<Notifications/>
  </Toast.Provider></Tooltip.Provider>;
}
