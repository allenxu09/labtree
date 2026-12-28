import { useEffect, useState } from 'react';
import { ChevronRight, Quote } from 'lucide-react';
import type { AliasGlossary, CurveResponse, GpuProbeResponse, ResearchNode } from '../types';
import { experimentChanges, runHistory, type RunHistory } from '../lib/experimentChanges';
import type { Observation } from '../lib/observation';
import { attachHypotheses, experimentHypotheses, type HypothesisSources } from '../lib/experimentHypotheses';
import { ExperimentHypotheses, useCompletedRuns } from './ExperimentHypotheses';
import { Button } from './ui/button';
import { ObservationActions } from './ObservationActions';

interface Props extends HypothesisSources {
  node: ResearchNode;
  curves: CurveResponse | null;
  gpu: GpuProbeResponse | null;
  aliases?: AliasGlossary;
  onReference?: (observation: Observation) => void;
}

export function ExperimentChanges(props: Props) {
  const { node, curves } = props;
  if (!curves?.source) return null;
  const scope = JSON.stringify([node.id, node.created_at, curves.source]);
  return <Changes key={scope} {...props} curves={curves} storageKey={'labtree.changes.' + scope}/>;
}

function Changes({ node, curves, gpu, aliases, onReference, storageKey, ...sources }: Props & {
  curves: CurveResponse; storageKey: string;
}) {
  const [previous, markRead] = useState<RunHistory>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) return saved;
    } catch { /* Private windows can disable storage. */ }
    return runHistory(curves.runs);
  });
  useEffect(() => {
    try { sessionStorage.setItem(storageKey, JSON.stringify(previous)); } catch { /* Keep this view in memory. */ }
  }, [storageKey, previous]);
  const { recent, markCompleted } = useCompletedRuns(node, curves.runs.filter(r => r.completed).map(r => r.id));
  const { notices, headline, current, unread } = experimentChanges(node, curves, gpu, previous, aliases, recent);
  const links = experimentHypotheses(node, sources);
  if (!notices.length) return null;

  return <details className="group bg-page px-4 pt-1.5 sm:px-6 text-[13px] text-ink tabular-nums">
    <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-control focus-visible:outline-2 focus-visible:outline-accent">
      <ChevronRight className="size-3.5 shrink-0 text-ink-3 group-open:rotate-90" aria-hidden/>
      <span className="shrink-0 font-medium">实验动态</span>
      <span className="truncate text-ink-2" aria-live="polite" title={headline}>{headline}</span>
    </summary>
    <div className="mt-1 max-h-80 overflow-y-auto rounded-card border border-line bg-surface px-3">
      <ExperimentHypotheses links={links}/>
      {unread > 0 && <div className="flex items-center justify-between gap-2 py-1 text-xs text-ink-3">
        本标签页中有 {unread} 项新变化
        <Button size="sm" variant="ghost" onClick={() => {markRead(current); markCompleted();}}>标记已读</Button>
      </div>}
      <ul className="divide-y divide-line-soft">
        {notices.map(row => attachHypotheses(row, links)).map(item => <li key={JSON.stringify([item.title, item.refs])}
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5">
          <div className="min-w-0 flex-1 basis-64 [overflow-wrap:anywhere]">
            <div className="font-medium">{item.title}</div>
            <div className="mt-0.5 text-xs leading-5 text-ink-2">{item.summary}</div>
          </div>
          {onReference ? <Button type="button" size="sm" variant="ghost" aria-label={`引用到对话 · ${item.title}`}
            onClick={() => onReference({ ...item, node: node.id, observedAt: new Date().toISOString() })}>
            <Quote size={14} aria-hidden/>引用到对话
          </Button> : <ObservationActions item={{ ...item, node: node.id, observedAt: new Date().toISOString() }}/> }
        </li>)}
      </ul>
    </div>
  </details>;
}
