import { changedChatLogin, readable, taskResult } from '../../autonomy/activity';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  FileText,
  GitMerge,
  Lightbulb,
  MessageSquare,
  TriangleAlert,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { DecisionBody, JournalEvent, MissionSnapshot } from '../../autonomy/types';
import { recordTime, runProgress, versionCaption, type NodeSummary } from '../../autonomy/lineage';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { MarkdownView } from './MarkdownView';

export function BriefDialog({
  title,
  children,
  close,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  wide?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      className={cn(
        'm-auto max-h-[85dvh] w-[calc(100%-2rem)] rounded-window border border-line bg-surface text-ink shadow-overlay backdrop:bg-black/30 overflow-hidden',
        wide ? 'max-w-3xl' : 'max-w-lg',
      )}
    >
      <div className="flex max-h-[85dvh] flex-col">
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-line py-3 pl-5 pr-3">
          <h2 className="text-heading-16">{title}</h2>
          <Button variant="ghost" size="icon" onClick={close} aria-label="关闭">
            <X className="size-4" />
          </Button>
        </div>
        <div className="min-h-0 overflow-auto overscroll-contain p-5 text-copy-14 [overflow-wrap:anywhere]">
          {children}
        </div>
      </div>
    </dialog>
  );
}

function shortTitle(summary: NodeSummary) {
  return summary.node.title.split(/\s+·\s+/)[0];
}

function plain(value: string) {
  const cleaned = value
    .replace(/^[#*\s>-]+|[*\x60]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  // Keep highlights to one crisp sentence instead of mid-clause walls of text
  const firstBreak = cleaned.search(/[。；;]\s*/);
  if (firstBreak >= 12 && firstBreak <= 92) {
    return cleaned.slice(0, firstBreak + 1);
  }
  return cleaned.length > 96 ? cleaned.slice(0, 96).trimEnd() + '…' : cleaned;
}

interface Highlight {
  icon: LucideIcon;
  text: string;
  node?: string;
  tone?: string;
  details?: string;
}

// Never rank across protocols or turn a failed process into a research conclusion.
function highlights(snapshot: MissionSnapshot, routes: NodeSummary[], since: number): Highlight[] {
  const rows: Highlight[] = [];
  const fresh = snapshot.events.filter((e) => e.created > since);
  const recentTasks = snapshot.tasks.filter((t) => (t.ended ?? t.started ?? t.created) > since);
  const lead = recentTasks.filter((t) => t.kind === 'lead' && t.state === 'done' && t.summary).at(-1);
  if (lead) rows.push({ icon: MessageSquare, text: plain(readable(lead.summary)), details: lead.summary });

  const scored = routes.flatMap((route) => {
    const event = route.scores.at(-1);
    return event && event.created > since ? [{ route, score: event.body }] : [];
  });
  const confirmed = scored.filter((s) => s.score.passes === true);
  const first = confirmed[0];
  if (first) {
    const second = confirmed.find(
      (s) =>
        s.score.protocol === first.score.protocol && s.score.origin === first.score.origin && s.route !== first.route,
    );
    const a = first.score.values.bricks;
    const b = second?.score.values.bricks;
    if (second && a != null && b != null && a !== b) {
      const [more, less] = a > b ? [first, second] : [second, first];
      const left = shortTitle(more.route);
      const right = shortTitle(less.route);
      rows.push({
        icon: CheckCircle2,
        tone: 'text-green',
        node: less.route.node.id,
        text:
          left +
          '、' +
          right.replace(/^版本 /, '') +
          ' 均通过，' +
          right.replace(/^版本 /, '') +
          ' 少用 ' +
          Math.abs(a - b) +
          ' 块。',
      });
    } else {
      rows.push({
        icon: CheckCircle2,
        tone: 'text-green',
        node: first.route.node.id,
        text: shortTitle(first.route) + ' · ' + plain(first.score.text || first.route.node.verdict || '已通过评测。'),
      });
    }
  }

  const uncertain = recentTasks.find((t) => t.state === 'unknown');
  if (uncertain)
    rows.push({
      icon: AlertCircle,
      tone: 'text-orange',
      node: uncertain.node || undefined,
      text: '有任务失去连接，尚未确认是否停止。',
      details: uncertain.summary,
    });
  const rejected = scored.find((s) => s.score.passes === false);
  if (rejected)
    rows.push({
      icon: TriangleAlert,
      tone: 'text-orange',
      node: rejected.route.node.id,
      text:
        shortTitle(rejected.route) +
        ' · ' +
        plain(rejected.score.text || rejected.route.node.verdict || '未过评测门槛。')
          .replace(/^连接检查未通过：/, '')
          .replace(/，不进入前沿排名$/, ''),
    });
  const failed = [...recentTasks].reverse().find(t=>t.state==='failed' && !changedChatLogin(snapshot,t));
  if (!failed && !lead && recentTasks.some(t=>changedChatLogin(snapshot,t))) {
    rows.push({icon:MessageSquare,text:'已切换到本机对话。上次未完成的消息可在 Lead 中重新编辑。'});
  }
  if (failed)
    rows.push({
      icon: AlertCircle,
      tone: 'text-red',
      node: failed.node || undefined,
      text: '执行失败 · ' + plain(failed.summary || failed.id),
      details: failed.summary,
    });
  const fork = routes.find(
    (r) => r.forkEvent && r.forkEvent.created > since && Object.keys(r.node.contributions || {}).length,
  );
  if (fork) {
    const names = [fork.node.parent, ...Object.keys(fork.node.contributions || {})].flatMap((id) => {
      const parent = routes.find((item) => item.node.id === id);
      return parent ? [shortTitle(parent).replace(/^版本 /, '')] : [];
    });
    rows.push({
      icon: GitMerge,
      node: fork.node.id,
      text:
        shortTitle(fork) +
        ' 结合了' +
        (names.length === 2 ? ' ' + names.join(' 和 ') : '多条路线') +
        (fork.queuedCount ? '，等待验证。' : fork.runningCount ? '，正在验证。' : '。'),
    });
  }

  for (const event of fresh.slice().reverse()) {
    const body = event.body;
    const value =
      event.kind === 'verdict' ? body.reason : ['score', 'memory'].includes(event.kind) ? body.text : null;
    if (!value || typeof value !== 'string') continue;
    const node = typeof body.node === 'string' ? body.node : undefined;
    if (node && rows.some((row) => row.node === node)) continue;
    rows.push({ icon: FileText, text: plain(value), node, details: value });
    if (rows.length >= 3) break;
  }
  const ideas = snapshot.ideas.filter((i) => i.created > since);
  if (ideas.length)
    rows.push({
      icon: Lightbulb,
      text: '新增 ' + ideas.length + ' 个想法，最近提出了“' + plain(ideas.at(-1)!.body.text) + '”。',
      details: ideas.map((i) => '- ' + i.body.text).join('\n'),
    });
  const results=fresh.filter(e=>e.kind==='score'&&e.body.origin==='program');
  if (results.length>1) {
    const versions=new Set(results.map(e=>e.body.node).filter(Boolean)).size;
    const definitions=new Map(snapshot.events.filter(e=>e.kind==='protocol').map(e=>[e.id,e.body.derived_from || e.id]));
    const protocols=new Set(results.map(e=>definitions.get(e.body.protocol)||e.body.protocol)).size;
    rows.push({
      icon:CheckCircle2,
      text:[versions&&versions+' 个方案版本', protocols+' 个基准', '新增 '+results.length+' 条自动评分'].filter(Boolean).join(' · '),
    });
  }
  if (!rows.length) {
    const completed = recentTasks.filter((t) => t.state === 'done' && t.summary).at(-1);
    if (completed)
      rows.push({
        icon: CheckCircle2,
        text: plain(taskResult(completed)),
        node: completed.node || undefined,
        details: completed.summary,
      });
  }
  return rows.slice(0, 3);
}

export function PulseHighlights({
  snapshot,
  routes,
  onRecords,
  since,
  report,
  inspect,
  decisions,
  submit,
  busy,
  error,
  clearError,
}: {
  snapshot: MissionSnapshot;
  routes: NodeSummary[];
  onRecords?: (id:string, tab:'overview'|'charts')=>void;
  since: number;
  report: () => void;
  inspect: (node: string) => void;
  decisions: JournalEvent<DecisionBody>[];
  submit: (id: string, text: string) => Promise<boolean>;
  busy: boolean;
  error: string | null;
  clearError: () => void;
}) {
  const [page, setPage] = useState(0);
  const [replying, setReplying] = useState(false);
  const [response, setResponse] = useState('');
  const responseInput = useRef<HTMLInputElement>(null);
  const [details, setDetails] = useState('');
  const items = highlights(snapshot, routes, since);
  const recorded = onRecords && routes.map(r=>r.node).filter(n=>runProgress(n))
    .sort((a,b)=>(b.updated_at??'').localeCompare(a.updated_at??''))[0];
  const index = Math.min(page, decisions.length - 1);
  const decision = decisions[index];
  const question = decision?.body;
  const evidence = (question?.evidence || []).map((id) => {
    const event = snapshot.events.find((e) => e.id === id);
    const node = typeof event?.body.node === 'string' ? event.body.node : null;
    const label = routes.find((r) => r.node.id === node)?.node.title;
    return { id, node, label: label || id, text: event?.body.text || event?.body.reason || event?.body.label };
  });
  useEffect(() => {
    setReplying(false);
    setResponse('');
  }, [decision?.id]);

  const reply = async (text: string) => {
    if (text.trim() && (await submit(decision.id, text))) {
      setReplying(false);
      setResponse('');
    }
  };
  return (
    <div className={cn('grid gap-3 sm:gap-4', decision && 'lg:grid-cols-[1.25fr_1fr]')}>
      <section className="min-w-0 rounded-md border border-line bg-surface px-4 py-3">
        <header className="mb-1.5 flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium leading-5">最新进展</h2>
          <button
            type="button"
            className="inline-flex cursor-pointer items-center gap-1 text-copy-13 text-ink-3 hover:text-ink"
            onClick={report}
          >
            完整报告 <ArrowUpRight className="size-3.5" />
          </button>
        </header>
        {recorded && <button type="button" onClick={()=>onRecords(recorded.id,'overview')}
          className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-1 text-start text-copy-13 text-ink-2 hover:text-ink">
          <span className="font-medium text-ink">{versionCaption(recorded.title).tag || recorded.title}</span>
          <span>{runProgress(recorded)}</span>
          {recordTime(recorded)&&<span className="text-ink-3">{recordTime(recorded)} 更新</span>}
          <ChevronRight size={14} className="ms-auto shrink-0"/>
          {recorded.verdict && <span className="line-clamp-2 basis-full break-words text-start leading-5">{recorded.verdict}</span>}
        </button>}
        {items.length ? (
          items.map(({ icon: Icon, text, tone, node, details }, i) => (
            <button
              key={i}
              type="button"
              onClick={() => (node ? inspect(node) : details ? setDetails(details) : report())}
              className="group -mx-2 flex w-[calc(100%+1rem)] cursor-pointer items-center gap-2.5 rounded-chip px-2 py-1.5 text-left text-sm font-medium leading-6 transition-colors hover:bg-inset"
            >
              <span className="shrink-0 rounded bg-inset px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-ink-2">
                {String(i + 1).padStart(2, '0')}
              </span>
              <Icon className={cn('size-4 shrink-0', tone || 'text-ink-3')} aria-hidden />
              <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere] md:line-clamp-1" title={text}>
                {text}
              </span>
              <ChevronRight className="size-4 shrink-0 text-ink-3 opacity-60 group-hover:opacity-100" />
            </button>
          ))
        ) : !recorded && (
          <p className="text-copy-14 text-ink-2">
            {snapshot.mission.state === 'draft'
              ? '草稿还未启动。'
              : since > snapshot.mission.created
                ? '上次查看后暂无新结果。'
                : '还没有实验结果。'}
          </p>
        )}
      </section>
      {decision && (
        <section className="flex min-w-0 flex-col items-start gap-2 rounded-md border border-line bg-surface px-4 py-3">
          <header className="flex w-full items-center gap-2">
            <CircleHelp className="size-4 text-orange" />
            <h2 className="text-sm font-medium leading-5">待你决定</h2>
            {decisions.length > 1 && (
              <div className="ml-auto flex items-center gap-1 text-copy-13 tabular-nums text-ink-2">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="上一项决定"
                  disabled={!index}
                  onClick={() => setPage(index - 1)}
                >
                  <ChevronLeft className="size-4" />
                </Button>
                {index + 1} / {decisions.length}
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="下一项决定"
                  disabled={index === decisions.length - 1}
                  onClick={() => setPage(index + 1)}
                >
                  <ChevronRight className="size-4" />
                </Button>
              </div>
            )}
          </header>
          <p className="line-clamp-3 text-sm font-medium leading-5 [overflow-wrap:anywhere]">{question.text}</p>
          <div className="mt-auto flex w-full flex-wrap items-center justify-between gap-2">
            <span className={cn('text-copy-13', question.blocking ? 'text-orange' : 'text-ink-3')}>
              {question.blocking ? (question.node ? '这条分支正在等待' : '整个探索正在等待') : '不影响其他任务'}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                clearError();
                setReplying(true);
              }}
            >
              查看并回复 <ChevronRight className="size-3.5" />
            </Button>
          </div>
        </section>
      )}
      {details && (
        <BriefDialog title="进展详情" close={() => setDetails('')}>
          <MarkdownView text={details} />
        </BriefDialog>
      )}
      {decision && replying && (
        <BriefDialog title="待你决定" close={() => setReplying(false)}>
          <MarkdownView text={question.text} />
          {evidence.length > 0 && (
            <div className="my-4 border-y border-line py-3 text-copy-13">
              {evidence.map((item) => (
                <div key={item.id} className="py-1">
                  <button
                    className="text-ink enabled:cursor-pointer enabled:hover:underline"
                    disabled={!item.node}
                    onClick={() => {
                      setReplying(false);
                      if (item.node) inspect(item.node);
                    }}
                  >
                    {item.label}
                  </button>
                  {typeof item.text === 'string' && <p className="text-ink-2">{item.text}</p>}
                </div>
              ))}
            </div>
          )}
          <div className="mt-4 grid gap-2">
            {(question.choices.length ? question.choices : ['同意', '拒绝']).map(choice => (
              <div key={choice} className="flex min-w-0 items-center gap-2">
                <Button variant="outline" className="h-auto min-h-9 min-w-0 flex-1 whitespace-normal text-left"
                  disabled={busy} onClick={() => void reply(choice)}>
                  {choice}
                </Button>
                <Button variant="ghost" disabled={busy} aria-label={'修改选项 ' + choice} onClick={() => {
                  setResponse(choice);
                  responseInput.current?.focus();
                }}>修改</Button>
              </div>
            ))}
          </div>
          <form
            className="mt-3 flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void reply(response);
            }}
          >
            <input
              ref={responseInput}
              value={response}
              onChange={(event) => setResponse(event.target.value)}
              placeholder="同意、拒绝或填写修改意见…"
              aria-label="其他回复"
              className="min-w-0 flex-1 rounded-chip border border-line-strong px-3"
            />
            <Button disabled={busy || !response.trim()}>回复</Button>
          </form>
          {error && (
            <p className="mt-3 text-red" role="alert">
              {error}
            </p>
          )}
        </BriefDialog>
      )}
    </div>
  );
}
