import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Inbox, MessageSquare, Search } from 'lucide-react';
import type { AutonomyClient } from '../../autonomy/client';
import { alignSamples, loadSamples, samplePrompt, searchSamples, type Sample, type SampleRow } from '../../autonomy/samples';
import { sampleObservation, type Reference, type SampleSource } from '../../autonomy/resultObservations';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { EmptyState, SectionTabs, SelectField } from '../ui/controls';
import { StatusPill } from '../ui/primitives';

interface Props {
  left: SampleSource;
  right?: SampleSource;
  client: AutonomyClient | null;
  onReference: Reference;
}

export function SampleComparison({ left, right, client, onReference }: Props) {
  const [rows, setRows] = useState<SampleRow[] | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  // Journal refreshes replace objects even when the immutable artifact IDs stay the same.
  useEffect(() => {
    let cancelled = false;
    setRows(null);
    setError('');
    async function read(source: SampleSource, side: string) {
      try {
        return await loadSamples(source.artifact, client);
      } catch (err) {
        throw new Error(`${side} · ${source.label} — ${err instanceof Error ? err.message : '读取样本失败'}`);
      }
    }

    Promise.all([read(left, 'A'), right && read(right, 'B')])
      .then(([a, b]) => { if (!cancelled) setRows(alignSamples(a, b)); })
      .catch(err => { if (!cancelled) setError(err.message); });
    return () => { cancelled = true; };
  }, [left.artifact.id, right?.artifact.id, client, retry]);

  if (error) return <div role="alert" className="mx-auto grid justify-items-center gap-3 p-6 text-copy-13">
    <p className="text-red [overflow-wrap:anywhere]">{error}</p>
    <Button variant="outline" onClick={() => setRetry(retry + 1)}>重新读取</Button>
  </div>;
  if (!rows) return <p role="status" className="mx-auto p-6 text-copy-13 text-ink-2">正在读取样本…</p>;
  if (!rows.length) return <EmptyState icon={<Inbox size={18}/>}>文件中没有样本。</EmptyState>;

  return <SampleList rows={rows} left={left} right={right} onReference={onReference}/>;
}

const pageSize = 50;
const pairGroups = ['全部', '仅 A 正确', '仅 B 正确', '都错误', '都正确', '未对齐'];
const singleGroups = ['全部', '错误', '正确'];

function SampleList({ rows, left, right, onReference }: Omit<Props, 'client'> & { rows: SampleRow[] }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('全部');
  const [page, setPage] = useState(0);
  const [opened, setOpened] = useState<string | null>();
  const [selected, setSelected] = useState<string[]>([]);

  const matches = useMemo(() => searchSamples(rows, query), [rows, query]);
  const filtered = useMemo(() => filter === '全部' ? matches : matches.filter(row => row.group === filter), [matches, filter]);
  const groups = right ? pairGroups : singleGroups;
  const options = useMemo(() => {
    const counts = new Map(groups.map(value => [value, 0]));
    for (const { group } of matches) counts.set(group, (counts.get(group) ?? 0) + 1);
    counts.set('全部', matches.length);
    return groups.map(value => ({ value, label: `${value} ${counts.get(value)}` }));
  }, [matches, groups]);
  const visible = filtered.slice(page * pageSize, (page + 1) * pageSize);
  const openId = opened === undefined ? visible[0]?.id : opened;
  const [includeData,setIncludeData]=useState(false);
  const prompt = useMemo(()=>samplePrompt(selected, !!right, includeData ? rows : undefined), [selected, right, includeData, rows]);
  const tooLong = prompt.length > 32000;

  function showPage(index: number) {
    setPage(index);
    setOpened(undefined);
  }

  function changeGroup(value: string) {
    setFilter(value);
    showPage(0);
  }

  return <section className="mx-auto flex min-h-0 w-full flex-1 flex-col px-4 text-copy-13 tabular-nums sm:px-6">
    <div className="grid gap-1.5 pt-4 text-ink-2 [overflow-wrap:anywhere] sm:grid-cols-2">
      <p><b className="mr-2 font-medium text-ink">A</b>{left.label}</p>
      {right && <p><b className="mr-2 font-medium text-ink">B</b>{right.label}</p>}
    </div>
    <div className="flex flex-wrap items-center gap-2 pt-3">
      <label className="mr-auto flex min-w-0 flex-[1_1_12rem] items-center gap-2 rounded-control border border-line-strong px-2.5 text-ink-2 focus-within:ring-2 focus-within:ring-accent sm:max-w-72">
        <Search size={15}/>
        <input type="search" value={query} aria-label="搜索样本" placeholder="搜索 ID、输入、输出或参考答案"
          className="h-9 min-w-0 flex-1 text-ink outline-none sm:h-[30px]"
          onChange={e => { setQuery(e.target.value); showPage(0); }}/>
      </label>
      {!!selected.length && <Button variant="ghost" size="sm" onClick={() => {setSelected([]);setIncludeData(false)}}>清空选择</Button>}
      <Button disabled={!selected.length || tooLong}
        onClick={() => onReference(right ? [left.artifact.id, right.artifact.id] : [left.artifact.id], prompt,
          sampleObservation(left, right, selected, includeData ? rows : undefined))}>
        <MessageSquare size={14}/>引用到 Lead{selected.length > 0 && ` · ${selected.length}`}
      </Button>
    </div>
    {!!selected.length && <label className="flex items-center gap-2 pt-2 text-copy-12 text-ink-2">
      <input type="checkbox" className="size-4 accent-ink" checked={includeData} onChange={e=>setIncludeData(e.target.checked)}/>
      草稿附带所选输入、参考答案、输出和判定（默认仅引用 ID）
    </label>}
    {tooLong && <p role="alert" className="mt-2 text-orange">超出单条消息上限，请减少选择或仅引用 ID。</p>}
    <SectionTabs className="hidden shrink-0 sm:block" label="评判结果" value={filter} options={options} onChange={changeGroup}/>
    <div className="py-2 sm:hidden">
      <SelectField className="w-full" label="评判结果" value={filter} options={options} onChange={changeGroup}/>
    </div>
    <div key={`${filter}-${query}-${page}`} className="min-h-32 flex-1 divide-y divide-line overflow-y-auto">
      {!visible.length && <EmptyState icon={<Inbox size={18}/>} action={
        <Button variant="outline" size="sm" onClick={() => { setQuery(''); setFilter('全部'); showPage(0); }}>清除筛选</Button>
      }>没有符合条件的样本</EmptyState>}
      {visible.map(row => {
        const checked = selected.includes(row.id);
        const expanded = openId === row.id;
        return <div key={row.id}>
          <div className={cn('flex items-center gap-1 pr-1', checked ? 'bg-accent-tint' : 'hover:bg-hover')}>
            <label className="grid size-9 shrink-0 cursor-pointer place-items-center">
              <input type="checkbox" checked={checked} aria-label={`选择样本 ${row.id}`} className="size-4 accent-ink"
                onChange={() => setSelected(checked ? selected.filter(id => id !== row.id) : [...selected, row.id])}/>
            </label>
            <button type="button" aria-expanded={expanded} onClick={() => setOpened(expanded ? null : row.id)}
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left outline-offset-[-2px] sm:min-h-10">
              <span className="min-w-0 flex-1 truncate font-mono sm:max-w-36">{row.id}</span>
              <span className="hidden flex-1 truncate text-ink-2 sm:block">{(row.left ?? row.right)?.input.slice(0, 180)}</span>
              {row.reason ? <StatusPill tone="orange">{row.reason}</StatusPill> : <>
                <Verdict sample={row.left} prefix={right ? 'A ' : ''}/>
                {right && <Verdict sample={row.right} prefix="B "/>}
              </>}
              <ChevronDown size={15} className={cn('text-ink-3', expanded && 'rotate-180')}/>
            </button>
          </div>
          {expanded && <SampleDetails row={row} compare={!!right}/>}
        </div>;
      })}
    </div>
    {filtered.length > pageSize && <div className="flex items-center justify-end gap-2 border-t border-line py-2 text-ink-2">
      <span className="mr-auto">共 {filtered.length} 条</span>
      <Button variant="ghost" size="icon" aria-label="上一页" disabled={!page} onClick={() => showPage(page - 1)}><ChevronLeft size={16}/></Button>
      {page + 1} / {Math.ceil(filtered.length / pageSize)}
      <Button variant="ghost" size="icon" aria-label="下一页" disabled={(page + 1) * pageSize >= filtered.length} onClick={() => showPage(page + 1)}><ChevronRight size={16}/></Button>
    </div>}
  </section>;
}

function Verdict({ sample, prefix }: { sample?: Sample; prefix: string }) {
  return <StatusPill tone={!sample ? 'orange' : sample.correct ? 'green' : 'red'}>
    {prefix}{!sample ? '缺失' : sample.correct ? '正确' : '错误'}
  </StatusPill>;
}

function SampleField({ label, value }: { label: string; value?: string }) {
  return <div>
    <dt className="text-xs text-ink-2">{label}</dt>
    <dd className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap font-mono [overflow-wrap:anywhere]">
      {value === undefined ? '未提供' : value === '' ? '（空）' : value.slice(0, 16000)}
      {value && value.length > 16000 && <span className="text-orange">…（仅显示前 16000 个字符）</span>}
    </dd>
  </div>;
}

function characterCount(text: string) {
  let length = 0;
  for (const _ of text) length++;
  return length;
}

function signed(value: number) {
  return (value > 0 ? '+' : '') + Number(value.toPrecision(6));
}

function SampleDetails({ row: { id, left, right, reason }, compare }: { row: SampleRow; compare: boolean }) {
  const a = left ? characterCount(left.output) : 0;
  const b = right ? characterCount(right.output) : 0;
  const shared = left && right && left.input === right.input && left.expected === right.expected;
  return <div className="grid gap-3 bg-inset p-3 sm:px-4">
    <code className="text-xs whitespace-pre-wrap text-ink-2 [overflow-wrap:anywhere]">ID · {id}</code>
    {shared && <dl className="grid gap-2">
      <SampleField label="输入" value={left.input}/>
      <SampleField label="参考答案" value={left.expected}/>
    </dl>}
    <div className={cn('grid gap-4', compare && 'sm:grid-cols-2')}>
      {(compare ? [left, right] : [left]).map((sample, i) => (
        <div className="grid min-w-0 content-start gap-2" key={i}>
          <Verdict prefix={i ? 'B ' : 'A '} sample={sample}/>
          {sample && <>
            <dl className="grid gap-2">
              {!shared && <>
                <SampleField label="输入" value={sample.input}/>
                <SampleField label="参考答案" value={sample.expected}/>
              </>}
              <SampleField label="输出" value={sample.output}/>
            </dl>
            <div className="flex flex-wrap gap-x-3 text-xs text-ink-2">
              {sample.positive_score!=null&&<span>排序分数{sample.positive_label?'（'+sample.positive_label+'）':''} {Number(sample.positive_score.toPrecision(6))}</span>}
              {sample.score!=null&&<span>得分 {sample.score}</span>}
              <span>耗时 {sample.elapsed_ms === undefined ? '—' : `${sample.elapsed_ms} ms`}</span>
              <span>输出 {i ? b : a} 字符</span>
            </div>
          </>}
        </div>
      ))}
    </div>
    {left && right && !reason && <div className="flex flex-wrap gap-x-4 border-t border-line pt-2 text-xs text-ink-2">
      <span>B − A</span>
      <span>耗时差 {left.elapsed_ms === undefined || right.elapsed_ms === undefined ? '—' : `${signed(right.elapsed_ms - left.elapsed_ms)} ms`}</span>
      <span>长度差 {signed(b - a)} 字符</span>
    </div>}
  </div>;
}
