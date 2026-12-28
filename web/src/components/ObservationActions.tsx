import { useState } from 'react';
import { Check, Copy, Quote } from 'lucide-react';
import { observationText, type Observation } from '../lib/observation';
import { Button } from './ui/button';

export function ObservationActions({ item, onReference }: {
  item: Observation;
  onReference?: (item: Observation) => void;
}) {
  const [copied, setCopied] = useState<'ok' | 'error'>();
  async function copy() {
    try {
      await navigator.clipboard.writeText(observationText(item));
      setCopied('ok');
      window.setTimeout(() => setCopied(undefined), 1600);
    } catch {
      setCopied('error');
    }
  }
  return <div className="flex flex-wrap items-center gap-1.5">
    {copied === 'error' && <span role="alert" className="text-xs text-red">请允许访问剪贴板</span>}
    <Button type="button" variant="outline" size="sm" onClick={copy} aria-label="复制给 Agent">
      {copied === 'ok' ? <Check size={14}/> : <Copy size={14}/>}
      <span className="max-sm:sr-only" aria-live="polite">{copied === 'ok' ? '已复制' : '复制'}</span>
    </Button>
    {onReference && <Button type="button" size="sm" onClick={() => onReference(item)}>
      <Quote size={14}/>引用到对话
    </Button>}
  </div>;
}
