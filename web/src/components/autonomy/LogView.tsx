import { logObservation } from '../../autonomy/logObservation';
import type { Reference } from '../../autonomy/resultObservations';
import { ObservationActions } from '../ObservationActions';
import { SelectField } from '../ui/controls';
import { changedChatLogin, metricName, metricValue, rejectionReason, taskActivity, taskInstruction, taskResult } from '../../autonomy/activity';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, ArrowUpRight, Check, ChevronDown, Clock, Copy, Download, Filter, Pause, Play, Search, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import type { DisplayTimezone } from '../../lib/prefs';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import type { JournalEvent, MissionSnapshot, TaskRow } from '../../autonomy/types';
import { MISSION_STATE_META, TASK_STATE_META } from '../../autonomy/lineage';

interface LogViewProps {
  onReference?: Reference;
  snapshot: MissionSnapshot | null;
  filterHost: HTMLDivElement | null;
  timezone?: DisplayTimezone;
  isDemo: boolean;
  connected: boolean;
  onJumpToNode: (id: string) => void;
  onBack: () => void;
}

type Level = 'info' | 'warning' | 'error';
interface LogRow {
  id: string;
  time: number;
  source: string;
  level: Level;
  message: string;
  node?: string | null;
  task?: string;
  kind: string;
  detail: Record<string, unknown>;
}

const origins: Record<string, string> = { system: '系统', human: '用户', scheduler: '调度器', local:'本地复评', codex:'Codex', claude:'Claude Code', agy:'Antigravity' };
const retries: Record<string, string> = { recovery: '从断点续跑', handoff: '交接任务' };
const taskTypes = { lead: 'Lead', agent: 'Agent', run: '实验' };
const eventStates: Record<string,string> = {
  queued: 'queued', started: 'running', lost: 'unknown', claimed: 'starting', reconciled: 'interrupted', cancelled: 'cancelled',
};
const stateNames: Record<string, string> = Object.fromEntries(Object.entries(TASK_STATE_META).map(([key, meta]) => [key, meta.label]));
const names: Record<string, string> = {
  discussion: '创建目标', round: '启动新一轮', draft: '保存草稿', start: '启动探索', change: '调整探索设置', idea: '提出想法', protocol: '登记评测条件', evaluation: '复评', evaluation_update:'自动复评',
  decision: '请求决策', memory: '记录经验', feedback: '收到反馈', message: '留言', reply: '回应',
  checkpoint: '登记评测输入', batch: '派发实验组', lead: '发给 Lead', lead_reply: 'Lead 回复', cancelled: '任务取消', cancel_request: '请求终止',
  lost: '执行状态待核查', reconnected: '重新连接', rejected: '操作被拒绝', reconciled: '已核实任务状态',
  control: '控制请求', verdict: '实验结论', provider_blocked: '模型暂不可用',
};

function statusMessage(state: string, summary: unknown) {
  const label = stateNames[state] ?? state;
  const text = String(summary ?? '').trim();
  return text.startsWith(label) ? text : [label, text].filter(Boolean).join(' · ');
}

function describe(event: JournalEvent, task?: TaskRow, role?: string) {
  const b = event.body;
  const job = task ? [role, taskInstruction(task)].filter(Boolean).join(' · ') : b.task || '';
  switch (event.kind) {
    case 'tool': return '调用项目命令 · '+b.name;
    case 'lead_reply': return task ? 'Lead 已回复 · '+taskInstruction(task) : 'Lead 已回复';
    case 'chat_native': return (b.active?'进入':'退出')+(b.provider==='claude'?' Claude Code':' Antigravity')+' 原生界面';
    case 'chat_link': return (b.enabled?'已连接':'已暂停')+(b.provider==='claude'?' Claude Code':' Antigravity')+' 终端同步';
    case 'codex_link': return b.enabled?'已连接目标的 Codex 对话':'已暂停 Codex 同步';
    case 'codex_waiting': return '等待桌面端 Codex 接收或回复';
    case 'codex_sync': return b.error||'Codex 同步已恢复';
    case 'start': return (b.mode==='manual'?'创建记录目标':'启动探索')+' · '+b.goal;
    case 'state': return '探索' + (MISSION_STATE_META[b.state]?.label ?? b.state) + (b.reason ? ' · ' + b.reason : '');
    case 'rejected': return ['操作被拒绝', role, rejectionReason(b)].filter(Boolean).join(' · ');
    case 'score': return ['评测', ...Object.entries(b.values ?? {}).map(([key, v]) => metricName(key) + ' ' + (typeof v==='number'?metricValue(key,v):v)), b.text].filter(Boolean).join(' · ');
    case 'artifact': return '保存产物 · ' + (b.label || b.name || b.path);
    case 'fork': return (Object.keys(b.contributions ?? {}).length ? '组合版本' : '新建版本') + ' · ' + (b.title || b.node);
    case 'evaluation': case 'evaluation_update': return b.summary;
    case 'batch': return [b.name, (b.members?.length??0)+' 次运行', b.target].join(' · ');
    case 'checkpoint': return [b.name, b.version, b.node].filter(Boolean).join(' · ');
    case 'sample': return '独立采样 · ' + (b.members?.length ?? b.count) + ' 个任务 · ' + b.instruction;
    case 'handoff': case 'recovery': return retries[event.kind] + ' · ' + b.previous + ' → ' + b.task;
    case 'provider': return ['调用模型', b.provider, b.model, b.effort, b.transport, b.continued_from ? '续接会话' : b.reset ? '重建会话' : ''].filter(Boolean).join(' · ');
    case 'fallback': return '切换模型 · ' + b.from + ' → ' + b.to;
    case 'claimed': return '领取任务 · ' + job;
    case 'queued': return '加入队列 · ' + job;
    case 'started': return '开始执行 · ' + job;
    case 'result': return statusMessage(b.state, (task?taskResult(task,b.summary):b.summary) || job);
    default: return [names[event.kind] ?? event.kind, b.goal || b.text || b.instruction || b.reason || b.name || b.note || b.winner || b.action || job].filter(Boolean).join(' · ');
  }
}

export function logRows(snapshot: MissionSnapshot): LogRow[] {
  const activity = taskActivity(snapshot);
  const jobs = new Map(snapshot.tasks.map((task) => [task.id, task]));
  const covered = new Set<string>();
  const rows = new Map<string, LogRow>();
  const answers = new Map(snapshot.events.filter((ev) => ev.kind === 'lead_reply')
    .map((ev) => [ev.body.task, ev.body.text]));
  for (const event of snapshot.events) {
    const { id, created, kind, source, body } = event;
    const job = jobs.get(body.task ?? body.run ?? source);
    const transition = kind === 'result' ? body.state : eventStates[kind];
    if (body.task && transition) covered.add(body.task + ':' + transition);
    if (kind === 'result' && body.state === 'done' && body.summary && answers.get(body.task)?.startsWith(body.summary)) continue;
    const level = body.state === 'failed' || kind === 'rejected' ? 'error'
      : ['cancel_request', 'cancelled', 'lost', 'provider_blocked', 'fallback', 'recovery'].includes(kind)
        || ['interrupted', 'unknown', 'cancelled'].includes(body.state) || body.passes === false || body.blocking ? 'warning' : 'info';
    const { demo_content: _, ...detail } = body;
    const node = body.node ?? job?.node;
    const category = jobs.get(source);
    const author = category ? category.provider || category.request.command || taskTypes[category.kind] : origins[source] || source;
    const message = kind==='result' && job && changedChatLogin(snapshot,job)
      ? '当时未通过身份验证 · 该次讨论未完成'
      : describe(event, job, job && activity.get(job.id)?.role);
    rows.set(id, {
      id, time: created, kind, source: String(author), level, node, task: job?.id, detail,
      message: node && kind !== 'fork' ? node + ' · ' + message : message,
    });
  }
  // Historical imports and the example have task states without a matching journal entry.
  for (const job of snapshot.tasks) {
    if (covered.has(job.id + ':' + job.state)) continue;
    const level = job.state === 'failed' ? 'error' : ['unknown','interrupted','cancelled'].includes(job.state) ? 'warning' : 'info';
    rows.set(job.id, {
      id: job.id, time: job.ended ?? job.started ?? job.created, kind: job.kind, level,
      source: String(job.provider || job.request.command || taskTypes[job.kind]), node: job.node, task: job.id,
      message: [job.node, statusMessage(job.state, taskResult(job) || taskInstruction(job))].filter(Boolean).join(' · '),
      detail: { state: job.state, revision: job.final_revision || job.revision, exit_code: job.exit_code, devices: job.devices, request: job.request },
    });
  }
  return Array.from(rows.values()).reverse().sort((a,b) => b.time - a.time);
}

const levelText = { info: '信息', warning: '警告', error: '错误' };
const levelStyle = { info: 'text-ink-3', warning: 'text-orange', error: 'text-red' };
const marker = { info: 'bg-ink-3', warning: 'bg-orange', error: 'bg-red' };
const periods = [['0', '全部时间'], ['900', '近 15 分钟'], ['3600', '近 1 小时'], ['21600', '近 6 小时'], ['86400', '近 24 小时'], ['604800', '近 7 天']];
function timeFormat(timezone: DisplayTimezone) {
  const timeZone = timezone === 'local' ? undefined : timezone;
  const date = new Intl.DateTimeFormat('zh-CN', { timeZone, year:'numeric', month:'2-digit', day:'2-digit' });
  const time = new Intl.DateTimeFormat('zh-CN', { timeZone, hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false });
  const clock = (t: number) => time.format(t * 1000);
  const stamp = (t: number) => date.format(t * 1000) + ' ' + clock(t) + '.' + String(Math.floor(t * 1000) % 1000).padStart(3,'0');
  const line = (row: LogRow) => [stamp(row.time), row.level, row.source, row.message].join('\t');
  return { clock, stamp, line, zone: time.resolvedOptions().timeZone };
}
type TimeFormat = ReturnType<typeof timeFormat>;

function Timeline({ rows, from, to, choose, format: {clock, stamp} }: {
  rows: LogRow[]; from: number; to: number; choose: (from: number, to: number) => void; format: TimeFormat;
}) {
  const bars = Array.from({length:80}, () => ({ info: 0, warning: 0, error: 0 }));
  const step = (to - from) / bars.length;
  for (const row of rows) {
    const pos = Math.min(bars.length - 1, Math.max(0, Math.floor((row.time - from) / step)));
    bars[pos][row.level]++;
  }
  const height = Math.max(1, ...bars.map((bar) => bar.info + bar.warning + bar.error));
  const labels = Array.from({length:5}, (_, i) => {
    const time = from + (to - from) * i / 4;
    return to - from >= 86400 ? stamp(time).slice(5, 16) : clock(time).slice(0, to - from > 600 ? 5 : 8);
  });
  return (
    <div className="shrink-0 px-4 pb-2 pt-1 text-copy-12 text-ink-3">
      <div className="relative mb-1 flex h-12 gap-px sm:h-16 sm:gap-1" role="group" aria-label="各时段日志条数">
        <div className="pointer-events-none absolute inset-x-0 inset-y-1/4 border-y border-dashed border-line" />
        {bars.map((bar,i) => {
          const total = bar.info + bar.warning + bar.error;
          const start = from + i * step;
          const end = from + (i + 1) * step;
          const title = clock(start) + ' – ' + clock(end) + ' · ' + total + ' 条，' + bar.warning + ' 条警告，' + bar.error + ' 条错误';
          return (
            <button key={i} disabled={!total} type="button" title={title} aria-label={title}
              className="relative flex min-w-0 flex-1 flex-col justify-end overflow-hidden enabled:hover:bg-hover"
              onClick={() => choose(start, i === bars.length - 1 ? to + 0.001 : end)}>
              {(['error','warning','info'] as Level[]).map((level) => bar[level] > 0 && (
                <span key={level} className={cn('block min-h-px w-full first:rounded-t-[2px]', marker[level])} style={{height: (bar[level] / height * 100) + '%'}} />
              ))}
            </button>
          );
        })}
      </div>
      <div className="flex justify-between border-t border-line pt-1 font-mono">
        {labels.map((label, i) => <span key={i} className={i % 2 ? 'hidden sm:inline' : ''}>{label}</span>)}
      </div>
    </div>
  );
}

function CopyLog({ value }: { value: string }) {
  const [status, setStatus] = useState<'idle'|'ok'|'error'>('idle');
  useEffect(() => {
    if (status === 'idle') return;
    const timer = window.setTimeout(() => setStatus('idle'), 1800);
    return () => window.clearTimeout(timer);
  }, [status]);
  return (
    <Button variant="outline" aria-label="复制日志" title="复制日志" className="size-9 shrink-0 px-0 max-sm:size-11" disabled={!value}
      onClick={async () => {
        try { await navigator.clipboard.writeText(value); setStatus('ok'); }
        catch { setStatus('error'); }
      }}>
      {status === 'ok' ? <Check className="size-4 text-green" /> : status === 'error' ? <X className="size-4 text-red" /> : <Copy className="size-4" />}
      <span className="sr-only" role="status">{status === 'ok' ? '已复制' : status === 'error' ? '复制失败' : ''}</span>
    </Button>
  );
}

function Detail({ row, close, jump, wide, format, onReference }: {
  onReference?: Reference;
  row: LogRow; close: () => void; jump: (id: string) => void; wide: boolean; format: TimeFormat;
}) {
  const pane = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (wide) {
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]')) close();
      };
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    }
    const dialog = pane.current!;
    dialog.showModal();
    return () => dialog.close();
  }, [wide, close]);
  const payload = JSON.stringify(row.detail, null, 2);
  const item = useMemo(() => onReference && logObservation(row), [row, onReference]);
  const content = (
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-3">
          <h2 className="mr-auto text-heading-16">日志详情</h2>
          <CopyLog value={format.line(row) + '\n' + payload} />
          <Button variant="ghost" size="icon" aria-label="关闭详情" onClick={close} className="max-sm:size-11"><X className="size-4" /></Button>
        </div>
        <div className="min-h-0 space-y-5 overflow-auto overscroll-contain p-5 [overflow-wrap:anywhere]">
          <p className="text-copy-14">{row.message}</p>
          {item && onReference && <details className="text-copy-13">
            <summary className="cursor-pointer font-medium text-accent-ink">引用日志片段</summary>
            <p className="mt-2 text-xs text-ink-2">请核对下方片段，原始记录不随引用发送。</p>
            <pre className="my-2 max-h-36 overflow-auto whitespace-pre-wrap rounded-md bg-inset p-2 font-mono">{item.facts[0]}</pre>
            <ObservationActions item={item} onReference={selected => { close(); onReference([], '', selected); }}/>
          </details>}
          <dl className="grid grid-cols-[4rem_minmax(0,1fr)] gap-y-2 text-copy-13">
            <dt className="text-ink-2">时间</dt><dd className="font-mono">{format.stamp(row.time)} · {format.zone}</dd>
            <dt className="text-ink-2">级别</dt><dd className={levelStyle[row.level]}>{levelText[row.level]}</dd>
            <dt className="text-ink-2">来源</dt><dd className="font-mono">{row.source}</dd>
            <dt className="text-ink-2">类型</dt><dd className="font-mono">{row.kind}</dd>
            <dt className="text-ink-2">标识</dt><dd className="font-mono">{row.id}</dd>
            {row.task && row.task !== row.id && <><dt className="text-ink-2">任务</dt><dd className="font-mono">{row.task}</dd></>}
            {row.node && <><dt className="text-ink-2">版本</dt><dd><button className="inline-flex items-center gap-1 font-mono text-accent-ink hover:underline" onClick={() => { close(); jump(row.node!); }}>{row.node}<ArrowUpRight className="size-3.5" /></button></dd></>}
          </dl>
          <div><h3 className="mb-2 text-label-13">记录内容</h3>
            <pre className="whitespace-pre-wrap break-words rounded-md border border-line bg-inset p-3 font-mono text-copy-13">{payload}</pre>
          </div>
        </div>
      </div>
  );
  if (wide) {
    return <aside aria-label="日志详情" className="h-full w-[400px] shrink-0 border-l border-line bg-surface">{content}</aside>;
  }
  return (
    <dialog ref={pane} aria-label="日志详情" style={{ margin: '0 0 0 auto' }}
      className="h-dvh max-h-dvh w-full max-w-[400px] border-l border-line bg-surface text-ink shadow-overlay"
      onCancel={(e) => {e.preventDefault();close();}} onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      {content}
    </dialog>
  );
}

function SelectFilter({label, value, options, change, date, full}: {
  label: string; value: string; options: string[][]; change: (value: string) => void; date?: boolean; full?: boolean;
}) {
  return (
    <div className="relative min-w-0 max-sm:flex-1">
      {date && <Clock aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 hidden size-3.5 -translate-y-1/2 sm:block" />}
      <SelectField label={label} value={value} onChange={change} variant="field"
        className={cn(!full && 'max-w-40',date && 'lt-date-select')}
        options={options.map(([value,label])=>({value,label}))}/>
    </div>
  );
}

function FilterRow({ label, count, active, toggle, tone }: {
  label: string; count: number; active: boolean; toggle: () => void; tone?: Level;
}) {
  return (
    <button type="button" className={cn('flex h-8 w-full items-center gap-2 rounded-md px-2 text-copy-13 text-ink-2 hover:bg-hover hover:text-ink',
      active && 'bg-hover font-medium text-ink hover:bg-hover-2')} aria-pressed={active} onClick={toggle}>
      {tone && <span className={cn("size-2 shrink-0 rounded-full",marker[tone])} aria-hidden />}
      <span className="truncate" title={label}>{label}</span>
      {active && <Check className="size-3.5" aria-hidden />}
      <span className="ml-auto font-mono text-copy-12 tabular-nums text-ink-3">{count}</span>
    </button>
  );
}

function useWideDetails() {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width:1280px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(min-width:1280px)');
    const update = () => setWide(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return wide;
}

export function LogView(props: LogViewProps) {
  if (!props.snapshot) return (
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-page px-4 text-sm text-ink-2">
      <p>选择一次探索以查看日志。</p>
      <Button onClick={props.onBack} variant="outline"><ArrowLeft className="size-4" />返回简报</Button>
    </div>
  );
  return <LogTable key={props.snapshot.mission.id} {...props} snapshot={props.snapshot} />;
}

function LogTable({snapshot,isDemo,connected,onJumpToNode,onReference,filterHost,timezone='Asia/Shanghai'}: LogViewProps & {snapshot: MissionSnapshot}) {
  const format = useMemo(() => timeFormat(timezone), [timezone]);
  const { clock, stamp, line } = format;
  const wide = useWideDetails();
  const close = useCallback(() => setActive(null), []);
  const [query,setQuery] = useState('');
  const [level,setLevel] = useState('');
  const [source,setSource] = useState('');
  const [period,setPeriod] = useState('0');
  const [range,setRange] = useState<[number,number] | null>(null);
  const [active,setActive] = useState<LogRow | null>(null);
  const [ascending,setAscending] = useState(false);
  const [count,setCount] = useState(500);
  const [now,setNow] = useState(() => Date.now()/1000);
  const [frozen,setFrozen] = useState<{rows:LogRow[];time:number} | null>(null);
  const current = useMemo(() => logRows(snapshot),[snapshot]);
  const rows = frozen?.rows ?? current;
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (frozen) return;
    const id = window.setInterval(() => setNow(Date.now()/1000), 10000);
    return () => window.clearInterval(id);
  },[frozen]);
  useEffect(() => {
    if (container.current) container.current.scrollTop = 0;
    setCount(500);
  }, [level,source,query,period,range,ascending]);
  const to = Math.max(frozen?.time ?? now, rows[0]?.time ?? 0);
  const from = period === '0' ? Math.min(to - 60, rows[rows.length-1]?.time ?? to - 3600) : to - Number(period);
  const searched = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return rows.filter((r) => r.time >= from &&
      (!q || [r.id,r.message,r.kind==='lead_reply'&&r.detail.text,r.source,r.kind,r.task,levelText[r.level],stamp(r.time)].join(' ').toLocaleLowerCase().includes(q)));
  },[query,rows,from,stamp]);
  const matches = useMemo(() => searched.filter((r) => (!level || r.level===level) && (!source || r.source===source)),
    [searched,level,source]);
  const facets = useMemo(() => {
    const levels = {info:0,warning:0,error:0};
    const sources = new Map<string,number>();
    for (const r of searched) {
      if (range && (r.time < range[0] || r.time >= range[1])) continue;
      if (!source || source === r.source) levels[r.level]++;
      if (!level || level === r.level) sources.set(r.source, (sources.get(r.source) || 0) + 1);
    }
    return { levels, sources };
  }, [searched, range, level, source]);
  const display = useMemo(() => {
    const selection = range ? matches.filter((r) => r.time >= range[0] && r.time < range[1]) : matches;
    return ascending ? [...selection].reverse() : selection;
  },[range, matches, ascending]);
  const sourceOptions = [...new Set(rows.map((r) => r.source))].sort().map((s) => [s,s]);
  const plain = useMemo(() => display.map(line).join('\n'), [display,line]);
  const hasFilters = query || source || level || period !== '0' || range;
  const clear = () => {setQuery('');setSource('');setLevel('');setPeriod('0');setRange(null);};
  const download = () => {
    const href = URL.createObjectURL(new Blob([plain], {type:'text/plain;charset=utf-8'}));
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = snapshot.mission.id + '.log';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  };
  const grid = cn('grid grid-cols-[4.5rem_2.5rem_minmax(0,1fr)] items-center gap-2 px-3 sm:gap-3 sm:px-4',
    active && wide ? 'sm:grid-cols-[9.5rem_3rem_5.5rem_minmax(0,1fr)]' : 'sm:grid-cols-[10rem_4rem_minmax(6rem,10rem)_minmax(0,1fr)]');
  const changePeriod = (next: string) => { setPeriod(next); setRange(null); };
  return (
    <section aria-label="探索日志" className="flex h-full min-h-0 min-w-0 bg-page text-sm text-ink">
      {filterHost && createPortal(
        <div className="hidden min-w-0 space-y-4 px-1 pb-6 pt-3 md:block">
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1">
              <h2 className="text-sm font-medium">时间范围</h2>
              {hasFilters && <button type="button" className="text-copy-13 text-ink-2 hover:text-ink hover:underline" onClick={clear}>重置</button>}
            </div>
            <SelectFilter label="时间范围" date full value={period} options={periods} change={changePeriod} />
          </div>
          <section aria-label="日志级别" className="border-t border-line pt-4">
            <h2 className="mb-2 px-1 text-sm font-medium">级别</h2>
            {(['info', 'warning', 'error'] as Level[]).map((key) =>
              <FilterRow key={key} label={levelText[key]} active={level === key} tone={key}
                count={facets.levels[key]} toggle={() => setLevel(level===key ? '' : key)} />
            )}
          </section>
          <details open className="group/sources border-t border-line pt-3">
            <summary className="mb-1 flex min-h-8 list-none items-center justify-between px-1 text-sm font-medium [&::-webkit-details-marker]:hidden">
              来源 <ChevronDown className="size-4 text-ink-3 group-open/sources:rotate-180" />
            </summary>
            {sourceOptions.length === 0 && <p className="px-2 text-copy-13 text-ink-3">暂无来源</p>}
            {sourceOptions.map(([key]) =>
              <FilterRow key={key} label={key} active={source===key}
                count={facets.sources.get(key) ?? 0} toggle={() => setSource(source===key ? '' : key)} />
            )}
          </details>
        </div>, filterHost)}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 p-3">
        <div className="relative min-w-0 flex-1 max-sm:order-1">
          <Search aria-hidden className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
          <input aria-label="搜索日志" placeholder="搜索日志…" value={query} onChange={(e) => setQuery(e.target.value)}
            className="h-9 w-full rounded-md border border-line-strong bg-surface px-9 text-sm placeholder:text-ink-3 max-sm:h-11" />
          {query && <Button onClick={() => setQuery('')} variant="ghost" size="icon" aria-label="清空搜索" className="absolute right-0.5 top-1/2 -translate-y-1/2"><X className="size-4" /></Button>}
        </div>
        <div className={cn("flex min-w-0 gap-2 max-lg:order-3 max-lg:w-full",filterHost && 'md:hidden')}>
          <SelectFilter label="时间范围" date value={period} options={periods} change={changePeriod} />
          <SelectFilter label="日志级别" value={level} options={[[ '', '全部级别'],['info','信息'],['warning','警告'],['error','错误']]} change={setLevel} />
          <SelectFilter label="日志来源" value={source} options={[[ '', '全部来源'],...sourceOptions]} change={setSource} />
        </div>
        <div className="flex items-center gap-2 max-lg:order-2">
          <Button variant="outline" title={frozen ? '继续显示新日志' : '暂停显示，不暂停任务'}
            aria-label={frozen ? '继续显示新日志' : '暂停显示日志'} aria-pressed={!!frozen} className="max-sm:size-11 max-sm:px-0"
            onClick={() => { setNow(Date.now()/1000); setFrozen(frozen ? null : {rows,time:to}); }}>
            {frozen ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
            <span className="hidden sm:inline">{frozen ? '已暂停' : isDemo ? '演示' : connected ? '实时' : '离线'}</span>
          </Button>
          <CopyLog value={plain} />
          <Button variant="outline" aria-label="导出日志" title="导出日志" onClick={download} disabled={!display.length} className="size-9 shrink-0 px-0 max-sm:size-11"><Download className="size-4" /></Button>
        </div>
      </div>
      <Timeline format={format} rows={matches} from={from} to={to} choose={(a,b) => setRange([a,b])} />
      {range && <div className="px-3 pb-2"><Button variant="outline" size="sm" onClick={() => setRange(null)}>{clock(range[0])} – {clock(range[1])}<X className="size-3.5" /></Button></div>}
      <div ref={container} className="min-h-0 flex-1 overflow-auto overscroll-contain border-t border-line bg-surface">
        <div className={cn(grid,'sticky top-0 z-10 h-[38px] border-b border-line bg-page text-label-13 text-ink-2')}>
          <button className="inline-flex items-center gap-1 hover:text-ink" onClick={() => setAscending(!ascending)}>时间{ascending ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}</button>
          <span>级别</span>
          <span className="hidden sm:block">来源</span>
          <div className="flex items-center justify-between gap-2">
            <span>消息</span>
            <div className="flex items-center gap-2">
              {hasFilters && <button className="text-copy-12 text-ink-2 hover:underline" onClick={clear}>清空筛选</button>}
              <span aria-live="polite" className="font-mono text-copy-12 text-ink-3">{display.length} 条</span>
            </div>
          </div>
        </div>
        {!display.length && <div className="flex min-h-36 flex-col items-center justify-center gap-3 p-4 text-ink-2">
          <Filter className="size-5 text-ink-3" />
          <p>{hasFilters ? '没有匹配的日志' : '还没有日志'}</p>
          {hasFilters && <Button variant="outline" onClick={clear}>清空筛选</Button>}
        </div>}
        {display.slice(0,count).map((row) => (
          <button type="button" key={row.id} onClick={() => setActive(active?.id === row.id ? null : row)} aria-pressed={active?.id === row.id} aria-haspopup={!wide && "dialog"}
            className={cn(grid,'min-h-11 w-full text-left font-mono text-copy-13 even:bg-inset hover:bg-hover-2 focus-visible:outline-offset-[-2px] sm:min-h-[26px]',
              active?.id===row.id && 'bg-hover-2 even:bg-hover-2')}>
            <time className="truncate tabular-nums text-ink-2" title={stamp(row.time)}>
              <span className="hidden sm:inline">{stamp(row.time).slice(5)}</span>
              <span className="sm:hidden">{clock(row.time)}</span>
            </time>
            <span className={cn('inline-flex items-center gap-1.5',levelStyle[row.level])}>
              <i className={cn('size-1.5 shrink-0 rounded-full',marker[row.level])} aria-hidden />
              {levelText[row.level]}
            </span>
            <span className="hidden truncate text-ink-2 sm:block">{row.source}</span>
            <span className="min-w-0 truncate">{row.message}</span>
          </button>
        ))}
        {display.length > count && <div className="flex justify-center py-3"><Button variant="outline" onClick={() => setCount((c) => c+500)}>显示更多</Button></div>}
      </div>
      </div>
      {active && <Detail key={active.id} row={active} close={close} jump={onJumpToNode} onReference={onReference} wide={wide} format={format} />}
    </section>
  );
}
