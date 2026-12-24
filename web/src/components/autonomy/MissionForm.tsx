import type { AutonomyClient } from '../../autonomy/client';
import { useEffect, useState, type FormEvent } from 'react';
import { Harness, ModelControls } from './ModelControls';
import type { Subagent, Effort, AutonomyCommand, AutonomyIndexResponse, Budget, BudgetPreviewResponse, ExplorationScope, MissionSnapshot, MissionMode, Provider, StartMissionPayload } from '../../autonomy/types';
import { formatDuration, formatUnixTime } from '../../autonomy/lineage';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { ActionForm, Disclosure, Field, control, providerName } from './ActionForm';

interface MissionFormProps {
  client: AutonomyClient | null;
  availableProviders: Provider[];
  isDemo: boolean;
  scope?: ExplorationScope | null;
  index?: AutonomyIndexResponse;
  ideas?: MissionSnapshot['ideas'];
  onPreviewBudget: (text: string, mid?: string | null) => Promise<BudgetPreviewResponse | null>;
  mission?: MissionSnapshot['mission'];
  onCreate: (payload: StartMissionPayload, background: boolean, discussion: boolean) => Promise<void>;
  onUpdate: (command: AutonomyCommand) => Promise<unknown>;
  onClose: () => void;
  onNew: () => void;
}

const modes = {
  manual: ['手动记录', '只记录想法与实验。'],
  assisted: ['辅助探索', '由你决定何时派发任务。'],
  autonomous: ['自主探索', 'Lead 在授权和预算内持续分派任务。'],
} as const;

const fields: { key: keyof Budget; label: string; min: number; step?: number }[] = [
  { key: 'seconds', label: '总时长（秒）', min: 1 },
  { key: 'task_seconds', label: '单次时长（秒）', min: 1 },
  { key: 'parallel', label: '并发任务', min: 1 },
  { key: 'turns', label: '模型调用', min: 0 },
  { key: 'runs', label: '实验次数', min: 0 },
  { key: 'gpus', label: 'GPU 数量', min: 0 },
  { key: 'gpu_hours', label: 'GPU 小时', min: 0.01, step: 0.01 },
  { key: 'cost_usd', label: '费用（美元）', min: 0, step: 0.01 },
];

const defaults: Budget = { seconds: 3600, parallel: 2, runs: 20, turns: 30, task_seconds: 900, gpus: 0, gpu_hours: null, cost_usd: null };

export function MissionForm({
  client, availableProviders, isDemo, scope, index, ideas, mission, onCreate, onUpdate, onPreviewBudget, onClose, onNew,
}: MissionFormProps) {
  const spec = mission?.spec;
  const [goal, setGoal] = useState(spec?.goal ?? '');
  const [reason, setReason] = useState('');
  const [selected, setSelected] = useState<ExplorationScope>(scope ?? { nodes: [], ideas: [] });
  const [query, setQuery] = useState('');
  const options = [
    ...(index?.nodes ?? []).map((entry) => ({ id: entry.id, title: entry.title, kind: 'nodes' as const })),
    ...(index?.project?.ideas ?? ideas ?? []).map((entry) => ({
      id: entry.id, title: String(entry.body.text || entry.id), kind: 'ideas' as const,
    })),
  ];
  const matches = options.filter((entry) => (entry.id + entry.title).toLowerCase().includes(query.toLowerCase()));
  const selectedIds = [...selected.nodes, ...selected.ideas];
  const firstTitle = options.find((entry) => entry.id === selectedIds[0])?.title;
  const scopeLabel = !selectedIds.length ? '整个项目' :
    selectedIds.length === 1 && firstTitle ? firstTitle : '已选择 ' + selectedIds.length + ' 项';
  const [mode, setMode] = useState<MissionMode>(spec?.mode ?? 'assisted');
  const [providers, setProviders] = useState(spec?.providers ?? availableProviders.slice(0, 1));
  const [models, setModels] = useState<Partial<Record<Provider, string>>>(spec?.models ?? {});
  const [efforts, setEfforts] = useState<Partial<Record<Provider, Effort>>>(spec?.efforts ?? {});
  const [subagent, setSubagent] = useState<Subagent>(spec?.subagent ?? {});
  const lead = providers[0];
  const child = subagent.provider || lead;
  const extra = availableProviders.filter(p => p !== lead && p !== subagent.provider);
  const chooseLead = (p?: Provider) => {
    setProviders(p ? [p, ...providers.filter(v => v !== p && (v !== lead || v === subagent.provider))] : []);
    if (!p || !subagent.provider) setSubagent({ instructions: subagent.instructions });
  };
  const chooseChild = (p?: Provider) => {
    setProviders([...new Set([...providers.filter(v => v !== subagent.provider || v === lead), ...(p ? [p] : [])])]);
    setSubagent({ instructions: subagent.instructions, provider: p ?? null });
  };
  const [strategy, setStrategy] = useState(spec?.strategy === 'auto' ? '' : spec?.strategy ?? '');
  const [ideasOnly, setIdeasOnly] = useState(spec?.ideas_only ?? false);
  const [limits, setLimits] = useState<Budget>(spec?.limits ?? defaults);
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<BudgetPreviewResponse | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [submitting, setSubmitting] = useState<'draft' | 'start' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = submitting !== null;
  const manual = mode === 'manual';
  const instruction = manual ? '' : text.trim();

  useEffect(() => {
    if (!instruction) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      try {
        const next = await onPreviewBudget(instruction, mission?.id);
        if (!current) return;
        if (!next) setPreviewError('无法预览预算，请改用详细设置。');
        else setPreview(next);
      } catch (err) {
        if (current) setPreviewError(err instanceof Error ? err.message : '无法读取预算');
      }
    }, 300);
    return () => { current = false; window.clearTimeout(timer); };
  }, [instruction, mission?.id, onPreviewBudget]);

  const effective = instruction && preview ? { ...limits, ...preview.changes } : limits;
  const conflict = !manual && effective.cost_usd != null && providers.length > 0;
  const previewing = !!instruction && !preview && !previewError;
  const invalid = !!instruction && (!!previewError || !preview || preview.warnings.length > 0);
  const missing = mode === 'autonomous' && !providers.length;
  const changedLimits = Object.fromEntries(fields
    .filter(({ key }) => effective[key] !== spec?.limits[key])
    .map(({ key }) => [key, effective[key]]));
  const changes = {
    ...(goal.trim() !== spec?.goal && { goal: goal.trim() }),
    ...(mode !== spec?.mode && { mode }),
    ...(!manual && JSON.stringify(models) !== JSON.stringify(spec?.models ?? {}) && { models }),
    ...(!manual && JSON.stringify(efforts) !== JSON.stringify(spec?.efforts ?? {}) && { efforts }),
    ...(!manual && JSON.stringify(subagent) !== JSON.stringify(spec?.subagent ?? {}) && { subagent }),
    ...(!manual && providers.join() !== spec?.providers.join() && { providers }),
    ...(!manual && (strategy.trim() || 'auto') !== spec?.strategy && { strategy: strategy.trim() || 'auto' }),
    ...(!manual && Object.keys(changedLimits).length > 0 && { limits: changedLimits }),
  };
  const closed = mission && ['stopped', 'completed', 'stopping', 'finishing'].includes(mission.state);
  const disabled = busy || !goal.trim() || invalid || conflict ||
    (!!spec && (!Object.keys(changes).length || !reason.trim() || !!closed));

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
    const draft = action === 'draft';
    const discussion = action === 'discussion';
    if (disabled || (!draft && missing)) return;
    setSubmitting(draft ? 'draft' : 'start');
    setError(null);
    try {
      if (spec) {
        await onUpdate({ op: 'change', reason: reason.trim(), ...changes });
      } else {
        await onCreate({
          goal: goal.trim(), mode, providers: manual ? [] : providers, limits: manual ? defaults : effective,
          ...(instruction && { budget_text: instruction }),
          ...(!manual && { models, efforts, subagent, strategy: strategy.trim() || 'auto', ideas_only: ideasOnly }),
          scope: selected, draft,
        }, !draft && !discussion && !isDemo && !manual, discussion);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请重试。');
      setSubmitting(null);
    }
  };

  return (
    <ActionForm
      demo={isDemo} busy={busy} error={error} onSubmit={handleSubmit}
      actions={<>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>{spec ? '返回简报' : '取消'}</Button>
        {!spec && <Button type="submit" variant="outline" value="draft" disabled={disabled} className="max-sm:h-11">
          {submitting === 'draft' ? '保存中…' : '保存草稿'}
        </Button>}
        {!spec && !isDemo && !manual && !!lead && <Button type="submit" variant="outline" value="discussion" disabled={disabled}>创建并讨论</Button>}
        {!closed && <Button type="submit" data-submit value="start" disabled={disabled || missing} className="max-sm:h-11">
          {spec ? busy ? '保存中…' : '保存更改' : submitting === 'start' ? '创建中…' : manual ? '创建记录' : isDemo ? '创建演示探索' : '创建并启动'}
        </Button>}
      </>}
    >
      {closed && <div className="flex items-center justify-between gap-3 text-copy-13 text-ink-2">
        本轮已结束，回到简报可继续同一目标。
        <Button type="button" size="sm" onClick={onNew}>新建目标</Button>
      </div>}
      <fieldset className="grid min-w-0 gap-4" disabled={!!closed}>
        <Field label="目标">
          <textarea rows={2} className={control} value={goal} onChange={(e) => setGoal(e.target.value)}
            placeholder="这一次，你想解决什么问题？" maxLength={32000} required />
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-label-13">探索模式</legend>
          <div className="grid grid-cols-3 rounded-md border border-line-strong p-0.5">
            {(Object.keys(modes) as MissionMode[]).map((key) => (
              <label key={key} className={cn('flex min-h-11 cursor-pointer items-center justify-center rounded text-label-13 has-[:focus-visible]:ring-2 sm:min-h-8',
                key === mode ? 'bg-hover text-ink' : 'text-ink-2 hover:text-ink')}>
                <input type="radio" name="mode" value={key} checked={mode === key} onChange={() => setMode(key)} className="sr-only" />
                {modes[key][0]}
              </label>
            ))}
          </div>
          <p className="mt-2 text-copy-13 text-ink-2">{modes[mode][1]}</p>
        </fieldset>

        {!spec && !!options.length && (
          <Disclosure label={'探索起点　' + scopeLabel}>
            {options.length > 8 && <input className={control} value={query} aria-label="筛选节点或想法" placeholder="筛选节点或想法…"
              onChange={(e) => setQuery(e.target.value)} />}
            <div className="max-h-48 overflow-y-auto overscroll-contain">
              {matches.length === 0 && <p className="py-2 text-copy-13 text-ink-2">没有匹配的节点或想法。</p>}
              {matches.map(({ id, title, kind }) => (
                <label key={kind + id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 text-sm hover:bg-hover sm:min-h-9">
                  <input type="checkbox" className="size-4 shrink-0 accent-ink" checked={selected[kind].includes(id)}
                    onChange={(e) => setSelected({ ...selected, [kind]: e.target.checked
                      ? [...selected[kind], id] : selected[kind].filter((item) => item !== id) })} />
                  <span className="shrink-0 text-copy-13 text-ink-2">{kind === 'nodes' ? '节点' : '想法'}</span>
                  <span className="line-clamp-2 min-w-0 break-words" title={title}>{title}</span>
                </label>
              ))}
            </div>
            {!!selectedIds.length && <button type="button" className="min-h-8 justify-self-start text-copy-13 text-ink-2 hover:underline" onClick={() => setSelected({ nodes: [], ideas: [] })}>清空选择</button>}
          </Disclosure>
        )}
        {!manual && <>
          <div className="grid gap-2">
            <div className="grid grid-cols-[4.5rem_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,0.8fr)] items-center gap-2 max-sm:grid-cols-2">
              <span className="max-sm:hidden" />
              <span className="text-label-13 max-sm:hidden">工具</span>
              <span className="text-label-13 max-sm:hidden">模型</span>
              <span className="text-label-13 max-sm:hidden">Effort</span>
              <span className="text-label-13">Lead</span>
              <Harness role="Lead" options={availableProviders} value={lead} placeholder="未选择" onChange={chooseLead}/>
              <ModelControls client={closed ? null : client} key={'lead-' + lead} role="Lead" provider={lead} disabled={!lead}
                model={models[lead] || ''} effort={efforts[lead] || ''}
                onModel={v => setModels({ ...models, [lead]: v })} onEffort={v => setEfforts({ ...efforts, [lead]: v })}/>
              <span className="text-label-13">子 Agent</span>
              <Harness role="子 Agent" options={availableProviders} value={subagent.provider} placeholder="自动" onChange={chooseChild}/>
              <ModelControls client={closed ? null : client} key={'child-' + child} role="子 Agent" provider={child} disabled={!child}
                model={subagent.model || ''} effort={subagent.effort || ''} placeholder={models[child] || '工具默认'}
                onModel={v => setSubagent(prev => ({ ...prev, model: v }))} onEffort={v => setSubagent(prev => ({ ...prev, effort: v }))}/>
            </div>
            {!availableProviders.length && <p className="text-copy-13 text-ink-2">本项目尚未在本机授权模型工具。</p>}
            {lead && !!extra.length && <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-copy-13 text-ink-2">
              额外允许
              {extra.map(p => <label key={p} className="flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" className="accent-ink" checked={providers.includes(p)}
                  onChange={e => setProviders(e.target.checked ? [...providers, p] : providers.filter(v => v !== p))} />
                {providerName[p]}
              </label>)}
            </div>}
            {missing && <p role="alert" className="text-copy-13 text-red">自主探索需要选择 Lead 工具。</p>}
          </div>
          {lead && <Field label="子 Agent 分工">
            <textarea className={control} rows={2} maxLength={4000} value={subagent.instructions || ''}
              onChange={e => setSubagent({ ...subagent, instructions: e.target.value })}
              placeholder="例如，探索用 Codex，代码评审用 Claude Code 的 sonnet，effort 设为 high。"/>
          </Field>}
          <div>
            {isDemo ? <span className="text-label-13">演示预算</span> : <Field label="预算">
              <input className={control} value={text} placeholder="例如 4 小时，并发 3 个 Agent，最多 12 次实验"
                onChange={(e) => { setText(e.target.value); setPreview(null); setPreviewError(''); }} />
            </Field>}
            <div className="mt-1.5 space-y-1 text-copy-13 text-ink-2 tabular-nums" aria-live="polite">
              {previewing ? '正在核对预算…' : (
                <p>{formatDuration(effective.seconds)} · {effective.parallel ?? '—'} 并发 · {effective.turns ?? '—'} 次调用
                  {!ideasOnly && <> · {effective.runs ?? '—'} 次实验{effective.gpus > 0 && ' · ' + effective.gpus + ' GPU'}</>}
                  {instruction && preview && 'task_seconds' in preview.changes && <> · 单次 {formatDuration(effective.task_seconds)}</>}
                  {effective.gpu_hours != null && <> · {effective.gpu_hours} GPU 小时</>}
                  {effective.cost_usd != null && <> · {effective.cost_usd} 美元</>}
                </p>
              )}
              {instruction && previewError && <p className="text-red">{previewError}</p>}
              {instruction && preview && <>
                {preview.deadline != null && 'seconds' in preview.changes && <p>预计截止 {formatUnixTime(preview.deadline)}</p>}
                {preview.unparsed.length > 0 && <p>未识别的内容　{preview.unparsed.join('、')}</p>}
                {preview.warnings.map((msg, i) => <p className="text-red" key={i}>{msg}</p>)}
              </>}
              {conflict && <p className="text-red">模型工具无法保证费用上限，请取消费用限制或取消选择模型。</p>}
            </div>
          </div>
          {(!spec || ideasOnly) && <label className="flex min-h-6 cursor-pointer items-center gap-2 text-sm max-sm:min-h-11">
            <input type="checkbox" className="size-4 accent-ink" disabled={!!spec} checked={ideasOnly} onChange={(e) => setIdeasOnly(e.target.checked)} />
            仅收集想法，不改代码或运行实验
          </label>}
          <Disclosure label="详细预算与策略">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {fields.map(({ key, label, min, step }) => (
                <Field label={label} key={key}>
                  <input className={cn(control, 'tabular-nums')} type="number" min={min} max={key === 'parallel' ? 64 : undefined}
                    required={defaults[key] != null} step={step ?? 1} value={effective[key] ?? ''} placeholder="未设置" disabled={!!instruction && !!preview && key in preview.changes}
                    onChange={(e) => setLimits({ ...limits, [key]: e.target.value === '' ? null : Number(e.target.value) })} />
                </Field>
              ))}
            </div>
            {instruction && <p className="text-copy-13 text-ink-2">已从预算描述中识别的字段，请在上方修改。</p>}
            <Field label="探索策略">
              <textarea rows={3} className={control} value={strategy} onChange={(e) => setStrategy(e.target.value)} placeholder="自动，或指定探索倾向" />
            </Field>
          </Disclosure>
        </>}
        {spec && !closed && <Field label="调整原因">
          <input className={control} value={reason} onChange={e=>setReason(e.target.value)} required placeholder="记录这次修改的原因" />
        </Field>}
      </fieldset>
    </ActionForm>
  );
}
