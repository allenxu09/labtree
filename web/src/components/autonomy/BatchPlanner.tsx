import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronDown, Plus, RefreshCw, X } from 'lucide-react';
import { createIdempotencyKey, type AutonomyClient } from '../../autonomy/client';
import { formatDuration, TASK_STATE_META } from '../../autonomy/lineage';
import { planForm, previewCommand, reviewSelection, type PlanForm } from '../../autonomy/planForm';
import type {
  AutonomyCommand, AutonomyIndexResponse, AutonomyNode, BatchCell, BatchCommand, BatchPlan,
  CheckpointBody, JournalEvent, MissionSnapshot, ProtocolBody,
} from '../../autonomy/types';
import { Button } from '../ui/button';
import { Checkbox, Input, SelectField } from '../ui/controls';
import { Surface } from '../ui/layers';
import { SegmentedControl, StatusPill } from '../ui/primitives';
import { Field, control } from './ActionForm';

interface BatchPlannerProps {
  snapshot: MissionSnapshot;
  index: AutonomyIndexResponse;
  nodes: AutonomyNode[];
  client: AutonomyClient;
  initial: BatchCommand;
  onExecute: (cmd: AutonomyCommand, idempotencyKey?: string) => Promise<{ id: string }>;
  onClose: () => void;
  onCreated: (cmd: BatchCommand, id: string) => void;
}

type Choice = { value: string; label: string };

function Choices({ label, options, selected, onChange, empty }: {
  label: string; options: Choice[]; selected: string[]; onChange: (ids: string[]) => void; empty: string;
}) {
  return <fieldset className="min-w-0 space-y-2">
    <legend className="mb-1 text-label-13">{label} · 已选 {selected.length} 项</legend>
    <div className="grid max-h-48 gap-2.5 overflow-auto overscroll-contain rounded-control border border-line p-3 [overflow-wrap:anywhere]">
      {options.map(({ value, label }) => <Checkbox key={value} label={label} checked={selected.includes(value)}
        onChange={checked => onChange(checked ? [...selected, value] : selected.filter(v => v !== value))}/>)}
      {!options.length && <p className="text-copy-13 text-ink-2">{empty}</p>}
      {selected.filter(id => !options.some(o => o.value === id)).map(id =>
        <Checkbox key={id} label={id + ' 已不可用，请取消选择'} checked onChange={() => onChange(selected.filter(v => v !== id))}/>)}
    </div>
  </fieldset>;
}

function Variants({ form, update }: { form: PlanForm; update: (patch: Partial<PlanForm>) => void }) {
  const grid = form.mode === 'axes';
  const rows = grid ? form.axes : form.cases;
  return <section className="space-y-3 border-t border-line pt-4">
    <SegmentedControl label="参数组合方式" value={form.mode} onChange={mode => update({ mode })}
      options={[{ value: 'fixed', label: '固定参数' }, { value: 'axes', label: '参数网格' }, { value: 'cases', label: '指定组合' }]}/>
    {form.mode !== 'fixed' && <>
      <p className="text-copy-13 text-ink-2">{grid
        ? '每行填写一个参数和取值数组。不同参数的取值会交叉组合。'
        : '每行填写一组完整的 JSON 参数。各行独立运行。'}</p>
      {rows.map((_, i) => <div key={i} className="flex min-w-0 items-center gap-2">
        {grid ? <>
          <Input aria-label={'参数名 ' + (i + 1)} placeholder="scale" value={form.axes[i].name} className="max-w-[30%] font-mono"
            onChange={e => update({ axes: form.axes.map((a, j) => j === i ? { ...a, name: e.target.value } : a) })}/>
          <Input aria-label={'取值数组 ' + (i + 1)} placeholder='[1, 2, 4]' value={form.axes[i].values} className="flex-1 font-mono"
            onChange={e => update({ axes: form.axes.map((a, j) => j === i ? { ...a, values: e.target.value } : a) })}/>
        </> : <Input aria-label={'指定组合 ' + (i + 1)} placeholder='{"method":"A","scale":1}' value={form.cases[i]} className="flex-1 font-mono"
          onChange={e => update({ cases: form.cases.map((row, j) => j === i ? e.target.value : row) })}/>}
        {rows.length > 1 && <Button size="icon" variant="ghost" aria-label={'删除第 ' + (i + 1) + ' 行'}
          onClick={() => update(grid ? { axes: form.axes.filter((_, j) => i !== j) } : { cases: form.cases.filter((_, j) => i !== j) })}>
          <X size={14}/>
        </Button>}
      </div>)}
      <Button variant="outline" size="sm" onClick={() => update(grid
        ? { axes: [...form.axes, { name: '', values: '' }] } : { cases: [...form.cases, ''] })}>
        <Plus size={14}/>{grid ? '添加参数' : '添加组合'}
      </Button>
    </>}
    <Field label="所有运行共用的参数（可选）">
      <textarea className={control + ' font-mono'} rows={2} placeholder='{"lr":0.001,"augment":true}' value={form.params}
        onChange={e => update({ params: e.target.value })}/>
    </Field>
  </section>;
}

function RunRow({ cell, source, operation, selected, onChange, locked }: {
  cell: BatchCell; source: string; operation: string; selected: boolean; onChange: () => void; locked: boolean;
}) {
  const state = cell.state === 'missing' ? { label: '缺项', tone: 'neutral' as const }
    : cell.state === 'invalid' ? { label: '证据无效', tone: 'orange' as const }
    : cell.state === 'done' ? { label: cell.eligible ? '可重跑' : '可复用', tone: 'green' as const }
    : TASK_STATE_META[cell.state];
  const variant = Object.entries(cell.variant).map(([key, value]) => key + '=' + JSON.stringify(value)).join(' · ');
  const title = [source, operation, variant].filter(Boolean).join(' · ');
  return <li className="flex items-start gap-1 px-2 text-copy-13">
    <label className="grid min-h-12 w-8 shrink-0 place-items-center">
      <input type="checkbox" checked={selected} disabled={!cell.eligible || locked} aria-label={'选择 ' + title + ' · seed ' + cell.seed}
        onChange={onChange} className="size-4 accent-ink"/>
    </label>
    <details className="group min-w-0 flex-1">
      <summary className="flex min-h-12 list-none items-center gap-2 rounded-control py-2 pr-1 hover:bg-inset [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium" title={title}>{source}</span>
          <span className="block truncate text-xs text-ink-2">{operation}{variant && ' · ' + variant}</span>
        </span>
        <span className="text-right text-xs tabular-nums text-ink-2">seed {cell.seed}</span>
        <StatusPill className="w-20 justify-end" tone={state.tone}>{state.label}</StatusPill>
        <ChevronDown size={14} aria-hidden className="transition-transform duration-(--motion-base) group-open:rotate-180"/>
      </summary>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 border-t border-line-soft py-3 pr-2 [overflow-wrap:anywhere] [&>dt]:text-ink-3">
        <dt>输入</dt><dd>{source}</dd>
        <dt>命令</dt><dd className="font-mono">{cell.command}</dd>
        {cell.protocol && <><dt>评测协议</dt><dd>{operation} · {cell.protocol}</dd></>}
        <dt>运行参数</dt><dd className="font-mono text-xs">{JSON.stringify(cell.params)}</dd>
        <dt>代码版本</dt><dd className="font-mono text-xs">{cell.code}</dd>
        {cell.task && <><dt>关联运行</dt><dd className="font-mono text-xs">{cell.task}</dd></>}
        {cell.attempts.length > 1 && <><dt>历次尝试</dt><dd className="font-mono text-xs">{cell.attempts.join(' · ')}</dd></>}
        {cell.state === 'unknown' && <dd className="col-span-2 text-orange">远端状态未知，请先在任务页核实。</dd>}
      </dl>
    </details>
  </li>;
}

export function BatchPlanner({ snapshot, index, nodes, client, initial, onExecute, onClose, onCreated }: BatchPlannerProps) {
  const { mission } = snapshot;
  const { limits } = mission.spec;
  const events = snapshot.events.filter(e => e.mission === mission.id);
  const checkpoints: JournalEvent<CheckpointBody>[] = events.filter(e => e.kind === 'checkpoint');
  const protocols: JournalEvent<ProtocolBody>[] = events.filter(e => e.kind === 'protocol' && e.body.command && e.body.evaluator);
  const targets = Object.entries(index.targets ?? {}).filter(([, t]) => t.commands.length);
  const [form, setForm] = useState(() => {
    const draft = planForm(initial);
    if (!checkpoints.length && !draft.checkpoints.length) draft.source = 'nodes';
    if (!protocols.length && !draft.protocols.length) draft.operation = 'command';
    return draft;
  });
  const [review, setReview] = useState<{ command: BatchCommand; plan: BatchPlan } | null>(null);
  const [requested, setRequested] = useState(initial.only);
  const [start, setStart] = useState(false);
  const [busy, setBusy] = useState<'preview' | 'submit' | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<{ command: BatchCommand; key: string } | null>(null);
  const submitting = useRef(false);
  const pending = useRef<AbortController>();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => { heading.current?.focus(); }, [review]);

  const machine = targets.find(([id]) => id === form.target)?.[1];
  const gpuLimit = Math.min(limits.gpus, new Set(machine?.devices.filter(d=>!machine.reserved?.includes(d))).size);
  const authorized = protocols.filter(({ body }) => machine?.commands.includes(body.command!) && machine.evaluators.includes(body.evaluator!));
  const sourceName = (node: string) => nodes.find(n => n.id === node)?.title || node;
  const versions = checkpoints.map(({ id, body }) => {
    const node = sourceName(body.node);
    return { value: id, label: [body.name, body.version, node !== body.name && node].filter(Boolean).join(' · ') };
  });
  const sources = form.source === 'checkpoints' ? versions : nodes.map(n => ({ value: n.id, label: n.title }));
  const evaluations = authorized.map(({ id, body }) =>
    ({ value: id, label: [body.name, body.dataset_version, body.split, body.command].filter(Boolean).join(' · ') }));
  const selection = review && reviewSelection(review.plan, requested);
  const projectedHours=(review?.plan.gpu_hours_per_run??0)*(selection?.only.length??0);
  const projectedCost=review?.plan.hourly_rate==null?null:projectedHours*review.plan.hourly_rate;
  const running = index.worker?.running;
  const launch = start && !running;
  const locked = !!busy || !!retry;

  function rows(cells: BatchCell[]) {
    if (!selection || !cells.length) return null;
    return <ul className="divide-y divide-line">
      {cells.map(cell => {
        const selected = selection.only.includes(cell.key);
        return <RunRow key={cell.key} cell={cell} locked={locked} selected={selected}
          source={versions.find(v => v.value === cell.checkpoint)?.label || sourceName(cell.node)}
          operation={evaluations.find(e => e.value === cell.protocol)?.label || cell.command}
          onChange={() => setRequested(selected ? selection.only.filter(id => id !== cell.key) : [...selection.only, cell.key])}/>;
      })}
    </ul>;
  }

  function update(patch: Partial<PlanForm>) {
    if (busy) return;
    setForm(current => ({ ...current, ...patch }));
    setError('');
  }

  async function preview() {
    if (busy) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy('preview');
    setError('');
    try {
      const command = previewCommand(form);
      if (!machine || (command.command && !machine.commands.includes(command.command))) throw new Error('请重新选择已授权的机器和命令。');
      if (form[form.source].some(id => !sources.some(s => s.value === id)) ||
          command.protocols?.some(id => !evaluations.some(e => e.value === id))) {
        throw new Error('部分输入或协议在当前环境下不可用，请取消这些选择。');
      }
      const plan = await client.previewBatch(mission.id, command, controller.signal);
      if (controller.signal.aborted) return;
      setRequested(previous => previous ?? reviewSelection(plan).only);
      setReview({ command, plan });
      setRetry(null);
      setStart(false);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (!retry) setReview(null);
      setError(err instanceof Error ? err.message : '预览失败，请重试。');
    } finally {
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  async function submit() {
    if (busy || submitting.current || !review || !selection || selection.blocked) return;
    const request = retry ?? {
      command: { ...review.command, plan_id: review.plan.plan_id, only: selection.only, start: launch },
      key: createIdempotencyKey('batch'),
    };
    submitting.current = true;
    setBusy('submit');
    setError('');
    try {
      const { id } = await onExecute(request.command, request.key);
      onCreated(request.command, id);
    } catch (err) {
      setRetry(request);
      setError(err instanceof Error ? err.message : '未收到提交回执。');
      submitting.current = false;
      setBusy(null);
    }
  }

  return <Surface open sheet full title="批量实验" initialFocus={heading}
    onClose={() => { if (!submitting.current) { pending.current?.abort(); onClose(); } }}>
    <div className="mx-auto flex min-h-0 w-full flex-1 flex-col text-sm">
      <div key={review?.plan.plan_id ?? 'edit'} className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-4 sm:p-6">
        <div className="space-y-1">
          <h2 ref={heading} tabIndex={-1} className="text-heading-18 outline-none">
            {review ? '2 / 2　核对运行' : '1 / 2　配置实验组'}
          </h2>
          <p className="text-copy-13 text-ink-2 [overflow-wrap:anywhere]">{mission.spec.goal}</p>
        </div>
        {!review && <fieldset disabled={!!busy} className="min-w-0 space-y-5">
          <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)]">
            <Field label="实验组名称">
              <Input value={form.name} placeholder="例如 规模与方法对照" onChange={e => update({ name: e.target.value })}/>
            </Field>
            <div className="grid min-w-0 gap-1.5">
              <span className="text-label-13">执行机器</span>
              <SelectField label="执行机器" value={form.target} className="h-9! min-w-0"
                options={[...(!machine ? [{ value: form.target, label: targets.length ? '请选择机器' : '尚未授权运行命令' }] : []),
                  ...targets.map(([id, t]) => ({ value: id, label: id + (t.remote ? ' · 远程' : ' · 本地') }))]}
                onChange={target => update({ target, command: '', protocols: [] })}/>
            </div>
          </div>
          <div className="grid min-w-0 items-start gap-5 sm:grid-cols-2">
            <div className="min-w-0 space-y-3">
              <SegmentedControl label="输入来源" value={form.source} onChange={source => update({ source })}
                options={[{ value: 'checkpoints', label: '输入版本' }, { value: 'nodes', label: '方案' }]}/>
              <Choices label={form.source === 'checkpoints' ? '已登记版本' : '目标下的方案'} options={sources}
                selected={form[form.source]} onChange={ids => update({ [form.source]: ids })}
                empty={form.source === 'checkpoints' ? '尚无输入版本，可改选方案或先登记一个版本。' : '当前目标还没有方案。'}/>
            </div>
            <div className="min-w-0 space-y-3">
              <SegmentedControl label="执行方式" value={form.operation} onChange={operation => update({ operation })}
                options={[{ value: 'protocols', label: '评测协议' }, { value: 'command', label: '独立命令' }]}/>
              {form.operation === 'protocols' ? <Choices label="可执行协议" options={evaluations} selected={form.protocols}
                onChange={ids => update({ protocols: ids })} empty="此机器没有同时获准执行命令和评测器的协议，可改选独立命令。"/>
                : <div className="grid min-w-0 gap-2">
                  <span className="text-label-13">已授权的运行命令</span>
                  <SelectField label="运行命令" value={form.command} className="min-w-0" onChange={command => update({ command })}
                    options={[{ value: '', label: '请选择命令' }, ...(machine?.commands ?? []).map(value => ({ value, label: value }))]}/>
                  <p className="text-copy-13 text-ink-2">独立运行，不接入评测协议。</p>
                </div>}
            </div>
          </div>
          <div className={gpuLimit || Number(form.gpus)>0 ? "grid gap-3 sm:grid-cols-[2fr_1fr_1fr]" : "grid gap-3 sm:grid-cols-[2fr_1fr]"}>
            <Field label="随机种子（逗号分隔）"><Input value={form.seeds} placeholder="0, 1, 2" onChange={e => update({ seeds: e.target.value })}/></Field>
            {(gpuLimit>0||Number(form.gpus)>0)&&<Field label={'每次 GPU 数 · 上限 ' + gpuLimit}>
              <Input type="number" min={0} max={gpuLimit} value={form.gpus} onChange={e => update({ gpus: e.target.value })}/>
            </Field>}
            <Field label="超时秒数（可选）"><Input type="number" min={1} placeholder={String(limits.task_seconds)}
              value={form.timeout} onChange={e => update({ timeout: e.target.value })}/></Field>
          </div>
          <Variants form={form} update={update}/>
          <div className="space-y-2 border-t border-line pt-4">
            <Checkbox label="允许重跑已有有效结果的组合" checked={form.force} onChange={force => update({ force })}/>
            <p className="text-copy-13 text-ink-2">默认复用有效结果。在途和状态未知的运行无法重复派发。每批最多展开 256 项。</p>
          </div>
        </fieldset>}
        {review && selection && <>
          <div className="space-y-2 [overflow-wrap:anywhere]">
            <h3 className="font-medium">{review.command.name}</h3>
            <p className="text-copy-13 text-ink-2 tabular-nums">
              {review.command.target} · {review.command.gpus?'每次 '+review.command.gpus+' 张 GPU':'CPU'} · 单次上限 {formatDuration(Math.min(limits.task_seconds, review.command.timeout ?? limits.task_seconds))}
              {' · '}本轮并行上限 {limits.parallel ?? 64}{limits.gpu_hours != null && ' · 本轮 GPU 小时上限 ' + limits.gpu_hours}
            </p>
            <p className="text-copy-13 text-ink-2 tabular-nums">
              <strong className="font-medium text-ink">本次新增 {selection.only.length} 次运行</strong>
              {' · '}本轮剩余额度 {review.plan.remaining ?? '不限'} · 共 {review.plan.cells.length} 项，可派发 {review.plan.count} 项
            </p>
            {projectedHours>0&&<p className="text-copy-13 text-ink-2">
              按每次用满时限估算 {Number(projectedHours.toFixed(4))} GPU 小时 · {projectedCost==null?'单价未知':'$'+projectedCost.toFixed(2)}
              {limits.cost_usd!=null&&' · 本轮费用上限 $'+limits.cost_usd}
            </p>}
            {!!selection.omitted && <p role="status" className="text-copy-13 text-orange">
              原选的 {selection.omitted} 项已变更或不可派发，已从本次提交中排除。请核对剩余选择。
            </p>}
            {review.command.force && <p className="text-copy-13 text-orange">已允许重跑，勾选已有结果的组合会再次消耗额度。</p>}
          </div>
          <section aria-label="展开的运行" className="rounded-control border border-line bg-surface">
            <div className="flex flex-wrap items-center gap-1 border-b border-line bg-inset px-2 py-1.5">
              <span className="mr-auto pl-2 text-copy-13 text-ink-2">展开每行查看参数和来源</span>
              <Button variant="ghost" size="sm" disabled={locked || !review.plan.count}
                onClick={() => setRequested(reviewSelection(review.plan).only)}>全选可派发项</Button>
              <Button variant="ghost" size="sm" disabled={locked || !selection.only.length} onClick={() => setRequested([])}>清空</Button>
            </div>
            {rows(selection.eligible)}
            {!!selection.skipped.length && <details className="group/skipped border-t border-line">
              <summary className="flex min-h-10 list-none items-center justify-between gap-2 px-4 text-copy-13 text-ink-2 hover:bg-inset [&::-webkit-details-marker]:hidden">
                {selection.eligible.length ? '另有 ' : '共 '}{selection.skipped.length} 项可复用或暂不可派发
                <ChevronDown size={14} aria-hidden className="transition-transform duration-(--motion-base) group-open/skipped:rotate-180"/>
              </summary>
              {rows(selection.skipped)}
            </details>}
          </section>
        </>}
      </div>

      <div className="max-h-[50dvh] shrink-0 space-y-2 overflow-y-auto border-t border-line px-4 py-3 sm:px-6">
        {error && <p role="alert" className="text-copy-13 text-red [overflow-wrap:anywhere]">{error}</p>}
        {retry && <p className="text-copy-13 text-ink-2">
          提交结果尚未确认。重试会沿用原请求和选项。若计划已变更，请刷新预览后核对。
        </p>}
        {review && selection ? <>
          {!retry && (running ? <p className="text-copy-13 text-ink-2">调度器在线，加入队列后将自动执行。</p>
            : <div className="space-y-1">
              <Checkbox label="入队后启动整个项目的调度器" checked={start} onChange={v => { if (!busy) setStart(v); }}/>
              <p className="text-copy-13 text-ink-2">{start ? '项目中其他活跃目标的队列也会开始执行。' : '仅加入队列。调度器上线后会自动执行。'}</p>
            </div>)}
          {selection.blocked && <p role="status" className="text-copy-13 text-orange">{selection.blocked}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="ghost" className="mr-auto" disabled={!!busy} onClick={() => { setReview(null); setRetry(null); setError(''); }}>
              <ArrowLeft size={14}/>返回编辑
            </Button>
            <Button variant="outline" disabled={!!busy} onClick={preview}>
              <RefreshCw size={14}/>{busy === 'preview' ? '核对中…' : '刷新预览'}
            </Button>
            <Button disabled={!!busy || !!selection.blocked} onClick={submit} aria-live="polite">
              {busy === 'submit' ? '提交中…' : retry ? '重试原提交' : (launch ? '入队并启动项目队列' : '加入队列') + ' · ' + selection.only.length + ' 项'}
            </Button>
          </div>
        </> : <div className="flex flex-wrap items-center justify-end gap-3">
          <span className="mr-auto text-copy-13 text-ink-2">预览不会创建任务或启动队列。</span>
          <Button disabled={!!busy || !targets.length} onClick={preview}>
            {busy === 'preview' ? '正在展开…' : '预览运行'}<ArrowRight size={14}/>
          </Button>
        </div>}
      </div>
    </div>
  </Surface>;
}
