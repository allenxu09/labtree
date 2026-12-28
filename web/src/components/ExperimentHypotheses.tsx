import { useEffect, useState } from 'react';
import type { AutonomyNode } from '../autonomy/types';
import type { experimentHypotheses } from '../lib/experimentHypotheses';

export function useCompletedRuns(
  node: Pick<AutonomyNode, 'id' | 'created_at' | 'metrics_source'>, completed: string[],
) {
  const key = 'labtree.finished.' + JSON.stringify([node.id, node.created_at, node.metrics_source]);
  const [seen, setSeen] = useState(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (Array.isArray(saved)) return new Set<string>(saved);
    } catch { /* Keep a local baseline when storage is unavailable. */ }
    return new Set(completed);
  });
  useEffect(() => {
    try { sessionStorage.setItem(key, JSON.stringify([...seen])); } catch { /* In-memory only. */ }
  }, [key, seen]);
  return { recent: new Set(completed.filter(id => !seen.has(id))), markCompleted: () => setSeen(new Set(completed)) };
}

export function ExperimentHypotheses({ links }: { links: ReturnType<typeof experimentHypotheses> }) {
  if (!links.length) return <p className="py-1 text-xs text-ink-3">该版本暂无明确关联的假设，暂不能判断实验结果说明了什么。</p>;
  return <details className="py-1.5 text-xs leading-5 text-ink-2">
    <summary className="cursor-pointer rounded-control focus-visible:outline-2 focus-visible:outline-accent">
      <span className="mr-2 font-medium text-ink">{links[0].label}</span>
      <span className="[overflow-wrap:anywhere]">{links[0].text.slice(0, 80)}{links[0].text.length > 80 && '…'}</span>
      <span className="ml-2 text-ink-3">查看关联依据 · {links.length}</span>
    </summary>
    <ul className="mt-1.5 grid gap-1 [overflow-wrap:anywhere]">
      {links.map(link => <li key={JSON.stringify([link.label,link.refs])}>
        <span className="mr-2 font-medium">{link.label}</span>{link.text}
        <div className="font-mono text-ink-3">{link.refs.join(' · ')}</div>
      </li>)}
    </ul>
    <p className="mt-1 text-ink-3">这些记录关联到同一版本。判断实验是否支持假设，还需核对具体条件和证据。</p>
  </details>;
}
