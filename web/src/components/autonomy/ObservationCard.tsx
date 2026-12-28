import { useState } from 'react';
import { ArrowUpRight, Check, ChevronRight, Copy, Pin, Quote, Sparkles, X } from 'lucide-react';
import { observationText, type Observation } from '../../lib/observation';
import { Button } from '../ui/button';

interface Props {
  item: Observation;
  automatic?: boolean;
  onRestore?: () => void;
  onUse?: (item: Observation) => void;
  onExplore?: () => void;
  onRemove?: () => void;
}

export function ObservationCard({item,automatic,onRestore,onUse,onExplore,onRemove}:Props) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(observationText(item));
      setCopied(true);
      setError('');
      window.setTimeout(()=>setCopied(false),1600);
    } catch { setError('请选中上方文字手动复制。'); }
  }
  return <div className="w-full min-w-0 rounded-lg bg-hover text-copy-13">
    <div className="flex items-center gap-1 px-1">
      <button type="button" className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 px-1 text-left"
        aria-expanded={open} onClick={()=>setOpen(v=>!v)} title={item.summary}>
        <ChevronRight size={14} className={'shrink-0 text-ink-2 '+(open?'rotate-90':'')}/>
        <span className="shrink-0 text-ink-2">{automatic?'当前画面':onRemove?'已固定':'引用'}</span>
        <span className="truncate font-medium">{item.title}</span>
      </button>
      {automatic&&onUse&&<Button type="button" variant="ghost" size="icon" aria-label="固定这份观察" title="固定这份观察"
        onClick={()=>onUse(item)}><Pin size={14}/></Button>}
      {onRemove&&<Button type="button" variant="ghost" size="icon" aria-label="移除观察" title="移除观察" onClick={onRemove}><X size={14}/></Button>}
    </div>
    {open&&<div className="min-w-0 px-3 pb-2">
      <div className="max-h-[min(28dvh,240px)] select-text overflow-y-auto overscroll-contain whitespace-pre-wrap break-words leading-5 [overflow-wrap:anywhere]">{observationText(item)}</div>
      <div className="mt-2 flex flex-wrap gap-1">
        {onRestore&&<Button type="button" size="sm" variant="outline" onClick={onRestore}>
          查看当前曲线<ArrowUpRight size={13}/></Button>}
        {!onRemove&&onUse&&<Button type="button" size="sm" variant="outline" onClick={()=>onUse(item)}><Quote size={13}/>再次引用</Button>}
        <Button type="button" size="sm" variant="outline" onClick={copy}>
          {copied?<Check size={13}/>:<Copy size={13}/>}{copied?'已复制':'复制给 Agent'}</Button>
        {onExplore&&<Button type="button" size="sm" variant="outline" onClick={onExplore}><Sparkles size={13}/>探索假设</Button>}
      </div>
      {error&&<div role="alert" className="text-red">{error}</div>}
    </div>}
  </div>;
}
