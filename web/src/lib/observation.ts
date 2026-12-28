// Snapshot the view the user referred to; later polls must not change its meaning.
export interface Observation {
  kind: 'chart' | 'experiment' | 'comparison' | 'sample' | 'log' | 'version';
  node: string;
  title: string;
  summary: string;
  facts: string[];
  refs?: string[];
  metric?: string;
  series?: string[];
  mode?: 'grouped' | 'seeds';
  steps?: number[];
  smoothing?: number;
  observedAt: string;
}

export function observationText(o: Observation) {
  return [
    o.title, [o.node, o.metric, o.mode === 'seeds' ? '单 Seed' : o.mode === 'grouped' ? '均值' : '',
      o.smoothing != null ? '平滑 ' + o.smoothing : '', o.observedAt].filter(Boolean).join(' · '),
    o.summary, ...o.facts,
    o.series?.length && '曲线 ID  ' + o.series.join('、'),
    o.refs?.length && '引用  ' + o.refs.join('、'),
  ].filter(Boolean).join('\n');
}
