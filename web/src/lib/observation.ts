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

// A comparison should use only the last intentionally viewed item in the same conversation.
// Keep its identity and measurements separate from the current series.
export function compareWithPrevious(question:string, current?:Observation, previous?:Observation) {
  if (!previous || !/(刚才|刚刚|之前那|上一个|上一[张条组次]|前一个|previous|last one)/i.test(question)) return current;
  if (!current || !/(对比|比较|相比|跟|和|区别|差|比|compare|versus|vs\b|difference)/i.test(question)) return previous;
  if (previous.observedAt === current.observedAt || current.node !== previous.node) return current;
  const label = [previous.title, previous.metric, previous.observedAt].filter(Boolean).join(' · ');
  const prior = previous.facts.filter(f=>/选中|原始|实测|Seed|Step/i.test(f)).slice(0,3);
  const result = {...current,facts:[...current.facts,'此前查看（单独对照，先核对条件） '+label,
    previous.summary,...prior]};
  return result.facts.length<=128 && JSON.stringify(result).length<10000 ? result : current;
}
