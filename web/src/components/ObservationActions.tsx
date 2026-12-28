import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Quote } from 'lucide-react';
import { observationText, type Observation } from '../lib/observation';
import { Button } from './ui/button';

export type ObservationSelection = (item?: Observation) => void;

// Polls and parent renders can recreate identical observations with a new timestamp.
export function useObservationSelection(item?: Observation, onSelection?: ObservationSelection) {
  const callback = useRef(onSelection);
  const previous = useRef<string>();
  useEffect(() => {
    callback.current = onSelection;
    const key = item && onSelection ? JSON.stringify({ ...item, observedAt: undefined }) : undefined;
    if (key === previous.current) return;
    previous.current = key;
    onSelection?.(item);
  }, [item, onSelection]);
  useEffect(() => () => {
    if (previous.current) callback.current?.();
    previous.current = undefined;
  }, []);
}

export function ObservationActions({ item, onReference }: {
  item: Observation;
  onReference?: (item: Observation) => void;
}) {
  const [copied, setCopied] = useState<'ok' | 'error'>();
  const size = JSON.stringify(item).length;
  const tooLarge = size > 32000 || item.facts.length > 128 || (item.refs?.length ?? 0) > 64 || (item.series?.length ?? 0) > 128;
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
    {onReference && (tooLarge || size > 12000) && <span role="status" className="text-xs text-orange">
      {tooLarge ? '超出引用上限，请缩小选择或复制。' : '内容较长，建议缩小引用范围。'}
    </span>}
    {copied === 'error' && <span role="alert" className="text-xs text-red">请允许访问剪贴板</span>}
    <Button type="button" variant="outline" size="sm" onClick={copy} aria-label="复制给 Agent">
      {copied === 'ok' ? <Check size={14}/> : <Copy size={14}/>}
      <span className="max-sm:sr-only" aria-live="polite">{copied === 'ok' ? '已复制' : '复制'}</span>
    </Button>
    {onReference && <Button type="button" size="sm" disabled={tooLarge} onClick={() => onReference(item)}>
      <Quote size={14}/>引用到对话
    </Button>}
  </div>;
}
