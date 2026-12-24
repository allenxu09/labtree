import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button } from '../ui/button';

export function Overlay({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} className="lt-dialog" onCancel={onClose}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="p-5">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2>{title}</h2>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={onClose}><X size={17}/></Button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
