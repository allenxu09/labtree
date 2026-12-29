import { useMemo, useRef, useState } from 'react';
import {
  AtSign, ChevronRight, Columns2, File, FileSpreadsheet, FileText, GitBranch,
  Image, Inbox, Maximize2, Minimize2, Search, X,
} from 'lucide-react';
import { metricName, metricValue } from '../../autonomy/activity';
import { artifactIndex, matchingArtifacts, type ArtifactRevision } from '../../autonomy/artifacts';
import type { AutonomyClient } from '../../autonomy/client';
import { formatUnixTime } from '../../autonomy/lineage';
import type { AutonomyNode, MissionSnapshot } from '../../autonomy/types';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { EmptyState, Input, SelectField } from '../ui/controls';
import { Surface } from '../ui/layers';
import { ArtifactViewer } from './ArtifactViewer';
import { LiveRunBoard } from './LiveRunBoard';
import { pickDistinctOutputRuns, runOutputLabel } from '../../autonomy/liveArtifacts';

interface ArtifactsViewProps {
  snapshot: MissionSnapshot;
  nodes: AutonomyNode[];
  client: AutonomyClient | null;
  isDemo: boolean;
  initialRun: string | null;
  onSelectRun: (run: string | null) => void;
  onTask: (id: string) => void;
  onRun: (id: string) => void;
  onNode: (id: string) => void;
  onCompare: (left: string, right: string) => void;
  onReference: (id: string) => void;
}

const columns = 'grid grid-cols-[minmax(0,1fr)_auto_16px] @xl:grid-cols-[minmax(0,1fr)_24%_80px_16px] @3xl:grid-cols-[minmax(0,1fr)_24%_80px_112px_16px] items-center gap-3 px-3';
const link = 'text-left text-accent-ink hover:underline underline-offset-2';
const nameOf = ({ event: { body } }: ArtifactRevision) => body.label || body.name;

function fileIcon(name: string) {
  if (/\.(png|jpe?g|webp|svg|gif|bmp)$/i.test(name)) return Image;
  if (/\.(csv|tsv|xlsx?|jsonl|ndjson)$/i.test(name)) return FileSpreadsheet;
  if (/\.(md|txt|pdf|log)$/i.test(name)) return FileText;
  return File;
}

export function ArtifactsView({ snapshot, nodes, client, isDemo, initialRun: run, onSelectRun: setRun, onTask, onRun, onNode, onCompare, onReference }: ArtifactsViewProps) {
  const { revisions, series, protocols } = useMemo(() => artifactIndex(snapshot), [snapshot]);
  const [query, setQuery] = useState('');
  const [node, setNode] = useState('*');
  const [selected, setSelected] = useState('');
  const [other, setOther] = useState('');
  const [full, setFull] = useState(false);
  const [liveRunId, setLiveRunId] = useState(run ?? '');
  const panel = useRef<HTMLDivElement>(null);
  const visualRuns = useMemo(() => pickDistinctOutputRuns(snapshot.tasks), [snapshot.tasks]);
  const activeVisualRun = (run ? snapshot.tasks.find(t => t.kind === 'run' && t.id === run) : undefined)
    ?? visualRuns.find(r => r.id === liveRunId)
    ?? visualRuns[0]
    ?? null;
  const active = revisions.get(selected);
  const versions = active ? series.get(active.series)! : [];
  const canView = isDemo ? active?.event.body.demo_content != null : !!client;
  const preview = isDemo && !active?.preview?.body.demo_content ? undefined : active?.preview;
  const nodesById = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes]);
  const currentNode = active?.node ? nodesById.get(active.node) : undefined;
  const parents = nodes.filter(n => n.id === currentNode?.parent || Object.hasOwn(currentNode?.contributions ?? {}, n.id));
  const nodeName = (id: string | null) => id ? nodesById.get(id)?.title || id : '未关联方案';
  const sources = [...new Set([...series.values()].map(([latest]) => latest.node))];
  const matches = matchingArtifacts(series, query, node, run);
  const runTask = run ? snapshot.tasks.find(t => t.mission === snapshot.mission.id && t.id === run) : null;
  const describe = (v: ArtifactRevision) => [nameOf(v), v.context, '第 ' + v.revision + ' 版', nodeName(v.node)].filter(Boolean).join(' · ');

  function openVersion(id: string) {
    setSelected(id);
    setOther('');
    if (panel.current) panel.current.scrollTop = 0;
  }
  function related(ids: string[]) {
    return ids.map(id => {
      const item = revisions.get(id)!;
      return <button key={id} className={cn(link, 'block')} onClick={() => openVersion(id)}>
        {describe(item)}
      </button>;
    });
  }

  return <section aria-label="成果" className="@container mx-auto max-w-[1440px] min-w-0 space-y-6 px-4 pt-5 pb-8 sm:px-6">
    <div>
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <h1 className="text-heading-18">成果</h1>
      <span role="status" className="mr-auto text-copy-13 tabular-nums text-ink-2">
        {run || query.trim() || node !== '*'
          ? '匹配 ' + matches.length + ' 项'
          : series.size > 0
            ? series.size + ' 项 · ' + revisions.size + ' 个文件版本'
            : activeVisualRun
              ? visualRuns.length + ' 个运行产物目录'
              : '0 项 · 0 个文件版本'}
      </span>
      {run && <Button variant="secondary" size="sm" onClick={() => setRun(null)} aria-label="清除来源运行筛选">
        仅看此次运行{runTask && ' · ' + formatUnixTime(runTask.started ?? runTask.created)}<X size={13}/>
      </Button>}
      {!!series.size && <>
        <div className="relative w-full @xl:w-64">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3"/>
          <Input aria-label="搜索成果" type="search" placeholder="搜索文件、评测、seed 或摘要…" value={query}
            className="pl-9! sm:h-8!" onChange={e => setQuery(e.target.value)}/>
        </div>
        <SelectField label="来源方案" className="max-w-full @xl:max-w-48" value={node} onChange={setNode}
          options={[{ value: '*', label: '全部方案' }, ...sources.map(id => ({ value: id ?? '', label: nodeName(id) }))]}/>
      </>}
    </div>
    {(matches.length > 0 || series.size > 0 || !activeVisualRun) && <div className="overflow-hidden rounded-control border border-line bg-surface">
      {matches.length ? <>
        <div aria-hidden className={cn(columns, 'min-h-9 border-b border-line bg-inset text-copy-13 text-ink-2')}>
          <span>文件</span><span className="hidden @xl:block">来源方案</span>
          <span className="text-right">文件修订</span><span className="hidden text-right @3xl:block">登记时间</span>
        </div>
        <ul className="divide-y divide-line">
          {matches.map(item => {
            const { event, path, revision } = item;
            const Icon = fileIcon(event.body.name);
            const count = series.get(item.series)!.length;
            const subtitle = [item.context, event.body.reference && '仅引用', path !== nameOf(item) && path].filter(Boolean).join(' · ');
            return <li key={item.series}>
              <button className={cn(columns, 'w-full py-2.5 text-left text-copy-13 transition-colors duration-(--motion-fast) hover:bg-inset focus-visible:-outline-offset-2')}
                aria-haspopup="dialog" onClick={() => openVersion(event.id)}>
                <span className="flex min-w-0 items-center gap-2.5">
                  <Icon aria-hidden size={17} className="text-ink-2"/>
                  <span className="min-w-0">
                    <span className="block truncate font-medium" title={nameOf(item)}>{nameOf(item)}</span>
                    <span className="block truncate text-xs text-ink-3" title={subtitle}>
                      {subtitle}<span className="@xl:hidden">{subtitle && ' · '}{nodeName(item.node)}</span>
                    </span>
                  </span>
                </span>
                <span className="hidden truncate text-ink-2 @xl:block" title={nodeName(item.node)}>{nodeName(item.node)}</span>
                <span className="text-right tabular-nums">{revision === count ? count + ' 版' : '第 ' + revision + ' / ' + count + ' 版'}</span>
                <time className="hidden text-right tabular-nums text-ink-2 @3xl:block">{formatUnixTime(event.created)}</time>
                <ChevronRight aria-hidden size={15} className="text-ink-3"/>
              </button>
            </li>;
          })}
        </ul>
      </> : series.size ? <EmptyState icon={<Search size={18}/>} action={
        <Button variant="outline" size="sm" onClick={() => { setQuery(''); setNode('*'); setRun(null); }}>清除筛选</Button>
      }>没有符合条件的成果</EmptyState> : <EmptyState icon={<Inbox size={20}/>}>
        当前目标暂无成果。任务完成后，登记的文件会显示在这里。
      </EmptyState>}
    </div>}
    </div>

    {activeVisualRun && client && !isDemo && !client.preview && (
      <section aria-label="实验运行产物" className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-heading-16">实验运行产出画廊</h2>
          {visualRuns.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {visualRuns.slice(0, 8).map(r => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setLiveRunId(r.id)}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                    activeVisualRun.id === r.id
                      ? 'border-ink bg-ink text-surface'
                      : 'border-line bg-surface text-ink-2 hover:bg-hover hover:text-ink',
                  )}
                >
                  {runOutputLabel(r)}
                </button>
              ))}
            </div>
          )}
        </div>
        <LiveRunBoard key={activeVisualRun.id} task={activeVisualRun} client={client} onOpenRun={onRun} />
      </section>
    )}

    <Surface sheet wide full={full} title={active ? nameOf(active) : '成果详情'} open={!!active} onClose={() => openVersion('')}
      actions={<Button aria-label={full ? '退出全屏' : '全屏预览'} size="icon" variant="ghost" onClick={() => setFull(v => !v)}>
        {full ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}
      </Button>}>
      {active && <div ref={panel} className="mx-auto min-h-0 w-full space-y-4 overflow-auto overscroll-contain p-4 text-copy-13 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {versions.length > 1 ? <SelectField label="文件修订" value={selected} onChange={openVersion} className="max-w-full"
            options={versions.map(v => ({ value: v.event.id, label: '第 ' + v.revision + ' 版 · ' + formatUnixTime(v.event.created) }))}/>
            : <span className="text-ink-2">第 1 版 · {formatUnixTime(active.event.created)}</span>}
          <Button onClick={() => { openVersion(''); onReference(selected); }}><AtSign size={14}/>引用到 Lead</Button>
        </div>
        {canView
          ? <ArtifactViewer key={selected} artifact={active.event} previewArtifact={preview} client={isDemo ? null : client} isDemo={isDemo}/>
          : <p className="rounded-control bg-inset p-3 text-ink-2">{isDemo ? '此示例仅含文件记录。' : '连接项目后可预览和下载文件。'}</p>}
        {canView && preview && <p className="text-xs text-ink-2">预览使用 {preview.body.name}，下载时保留原文件。</p>}
        {revisions.size > 1 && <div className="flex gap-2">
          <SelectField label="选择对照文件" className="min-w-0 flex-1" value={other} onChange={setOther}
            options={[{ value: '', label: '选择要对照的文件版本' }, ...[...revisions.values()].filter(v => v !== active).map(v => ({
              value: v.event.id, label: describe(v),
            }))]}/>
          <Button variant="outline" disabled={!revisions.has(other)} onClick={() => onCompare(selected, other)}>
            <Columns2 size={15}/>对照
          </Button>
        </div>}
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 border-t border-line pt-4 [&>dt]:text-ink-3">
          <dt>来源方案</dt><dd>{currentNode
            ? <button className={cn(link, 'inline-flex items-center gap-1')} onClick={() => onNode(currentNode.id)}>
              <GitBranch aria-hidden size={14}/>{currentNode.title}
            </button> : nodeName(active.node)}</dd>
          {!!parents.length && <><dt>上游方案</dt><dd>{parents.map(p =>
            <button className={cn(link, 'block')} key={p.id} onClick={() => onNode(p.id)}>{p.title}</button>)}</dd></>}
          {active.context && <><dt>运行条件</dt><dd>{active.context}</dd></>}
          <dt>{active.task?.kind==='run'?'来源运行':'来源任务'}</dt><dd>{active.task
            ? <div className="flex flex-wrap gap-x-3 gap-y-1">
              <button className={link} title={active.task.id} onClick={() => (active.task?.kind==='run'?onRun:onTask)(active.event.body.run)}>
                {active.task.kind==='run'?'查看运行':'查看任务'} · {formatUnixTime(active.task.started ?? active.task.created)}
              </button>
              {run !== active.task.id && <button className={link} onClick={() => {
                setRun(active.event.body.run); setQuery(''); setNode('*'); openVersion('');
              }}>仅看此次运行</button>}
            </div> : '未记录'}</dd>
          {!!active.inputs.length && <><dt>输入文件</dt><dd>{related(active.inputs)}</dd></>}
          {!!active.outputs.length && <><dt>下游文件</dt><dd>{related(active.outputs)}</dd></>}
          {!!active.inputCheckpoints.length && <><dt>评测输入</dt><dd>{active.inputCheckpoints.map(c =>
            <div key={c.id}>{c.body.name} · {c.body.version}</div>)}</dd></>}
          {!!active.checkpoints.length && <><dt>检查点</dt><dd>{active.checkpoints.map(c =>
            <div key={c.id}>{c.body.name} · {c.body.version}</div>)}</dd></>}
          {!!active.scores.length && <><dt>运行评测</dt><dd className="space-y-2 tabular-nums">{active.scores.map(({ id, body }) =>
            <div key={id}><span className="block text-xs text-ink-3" title={body.protocol}>{protocols.get(body.protocol) || '未命名协议'}</span>
              {Object.entries(body.values ?? {}).map(([key, value]) => metricName(key) + ' ' + metricValue(key, value)).join(' · ') || body.text}
            </div>)}</dd></>}
          <dt>登记来源</dt><dd>{active.event.source === active.event.body.run ? '运行自动登记' : active.event.source === 'human' ? '手动登记' : active.event.source}</dd>
          <dt>保存方式</dt><dd>{active.event.body.reference ? '仅引用原文件，未备份' : isDemo ? '示例文件' : '文件快照'}</dd>
          <dt>文件路径</dt><dd className="font-mono text-xs">{active.path}</dd>
          <dt>版本 ID</dt><dd className="font-mono text-xs">{selected}</dd>
          <dt>SHA-256</dt><dd className="select-all font-mono text-xs">{active.event.body.sha256 || '未记录'}</dd>
        </dl>
      </div>}
    </Surface>
  </section>;
}
