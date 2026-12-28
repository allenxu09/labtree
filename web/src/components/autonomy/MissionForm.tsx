import type { AutonomyClient } from '../../autonomy/client';
import { useState, type FormEvent } from 'react';
import { autonomyCli } from './ConnectionBar';
import type { ProjectsResponse } from '../../types';
import { Harness, ModelControls } from './ModelControls';
import type { Subagent, Effort, AutonomyCommand, AutonomyIndexResponse, Budget, ExplorationScope, MissionSnapshot, MissionMode, Provider, StartMissionPayload } from '../../autonomy/types';
import { BudgetFields, useBudget } from './BudgetFields';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { ActionForm, Disclosure, Field, control, providerName } from './ActionForm';

interface MissionFormProps {
  client: AutonomyClient | null;
  availableProviders: Provider[];
  isDemo: boolean;
  scope?: ExplorationScope | null;
  index?: AutonomyIndexResponse;
  onboarding?: ProjectsResponse['onboarding'];
  ideas?: MissionSnapshot['ideas'];
  mission?: MissionSnapshot['mission'];
  onCreate: (payload: StartMissionPayload, background: boolean, discussion: boolean) => Promise<void>;
  onUpdate: (command: AutonomyCommand) => Promise<unknown>;
  onClose: (created?:boolean) => void;
  onNew: () => void;
}

const modes = {
  manual: ['手动记录', '只记录想法与实验。'],
  assisted: ['辅助探索', '由你决定何时派发任务。'],
  autonomous: ['自主探索', 'Lead 在授权和预算内持续分派任务。'],
} as const;

const fields: { key: keyof Budget; label: string; min: number; step?: number }[] = [
  { key: 'task_seconds', label: '单次时长（秒）', min: 1 },
  { key: 'gpus', label: 'GPU 数量', min: 0 },
  { key: 'gpu_hours', label: 'GPU 小时', min: 0.01, step: 0.01 },
  { key: 'cost_usd', label: '费用（美元）', min: 0, step: 0.01 },
];

const defaults: Budget = { seconds: 3600, parallel: 2, runs: 20, turns: 30, task_seconds: 900, gpus: 0, gpu_hours: null, cost_usd: null };

export function MissionForm({
  client, availableProviders, isDemo, scope, index, onboarding, ideas, mission, onCreate, onUpdate, onClose, onNew,
}: MissionFormProps) {
  const spec = mission?.spec;
  const project = !!mission && mission.id===index?.project_chat?.id;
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
  const scopeLabel = !selectedIds.length ? '不指定版本' :
    selectedIds.length === 1 && firstTitle ? firstTitle : '已选择 ' + selectedIds.length + ' 项';
  const [mode, setMode] = useState<MissionMode>(spec?.mode ?? 'assisted');
  const [providers, setProviders] = useState(spec?.providers ?? availableProviders.slice(0, 1));
  const [models, setModels] = useState<Partial<Record<Provider, string>>>(spec?.models ?? {});
  const [efforts, setEfforts] = useState<Partial<Record<Provider, Effort>>>(spec?.efforts ?? {});
  const [subagent, setSubagent] = useState<Subagent>(spec?.subagent ?? {});
  const lead = providers[0];
  const child = subagent.provider || undefined;
  const extra = availableProviders.filter(p => p !== lead && p !== subagent.provider);
  const chooseLead = (p?: Provider) => {
    setProviders(p ? [p, ...providers.filter(v => v !== p && (v !== lead || v === subagent.provider))] : []);
    if (!p || !subagent.provider) setSubagent({ rules:subagent.rules, explore_pool:subagent.explore_pool, instructions: subagent.instructions });
  };
  const chooseChild = (p?: Provider) => {
    setProviders([...new Set([...providers.filter(v => v !== subagent.provider || v === lead), ...(p ? [p] : [])])]);
    setSubagent({ rules:subagent.rules, explore_pool:subagent.explore_pool, instructions: subagent.instructions, provider: p ?? null });
  };
  const [strategy, setStrategy] = useState(spec?.strategy === 'auto' ? '' : spec?.strategy ?? '');
  const [ideasOnly, setIdeasOnly] = useState(spec?.ideas_only ?? false);
  const budget = useBudget(spec?.limits ?? defaults, isDemo ? null : client, mission?.id);
  const { limits, setLimits, effective, preview } = budget;
  const [submitting, setSubmitting] = useState<'draft' | 'discussion' | 'start' | null>(null);
  const [copyStatus, setCopyStatus] = useState('');
  const login = !isDemo && !index?.agy_local && onboarding && index?.project?.path && providers.includes('agy')
    ? autonomyCli(index.project.path, onboarding) + 'login agy' : '';
  const budgetLabel = ['本轮预算', effective.seconds == null ? '不限时' : +(effective.seconds / 60).toFixed(2)+' 分钟',
    '并行 '+effective.parallel+' 项', effective.gpus ? effective.gpus+' GPU' : ''].filter(Boolean).join(' · ');
  const [error, setError] = useState<string | null>(null);
  const busy = submitting !== null;
  const manual = mode === 'manual';
  const instruction = manual ? '' : budget.instruction;
  const conflict = !manual && effective.cost_usd != null && providers.length > 0;
  const invalid = !manual && budget.invalid;
  const canDiscuss = !spec && !isDemo && !manual && !!lead;
  const missing = (project || mode === 'autonomous') && !providers.length;
  const changedLimits = Object.fromEntries((Object.keys(effective) as (keyof Budget)[])
    .filter(key => effective[key] !== spec?.limits[key])
    .map(key => [key, effective[key]]));
  const changes = {
    ...(goal.trim() !== spec?.goal && { goal: goal.trim() }),
    ...(mode !== spec?.mode && { mode }),
    ...(!manual && JSON.stringify(models) !== JSON.stringify(spec?.models ?? {}) && { models }),
    ...(!manual && JSON.stringify(efforts) !== JSON.stringify(spec?.efforts ?? {}) && { efforts }),
    ...(!project && !manual && JSON.stringify(subagent) !== JSON.stringify(spec?.subagent ?? {}) && { subagent }),
    ...(!manual && providers.join() !== spec?.providers.join() && { providers }),
    ...(!manual && (strategy.trim() || 'auto') !== spec?.strategy && { strategy: strategy.trim() || 'auto' }),
    ...(!manual && Object.keys(changedLimits).length > 0 && { limits: changedLimits }),
  };
  const closed = mission && ['stopped', 'completed', 'stopping', 'finishing'].includes(mission.state);
  const fieldsChanged = Object.keys(changes);
  const disabled = busy || !goal.trim() || invalid || conflict || !!closed || (!!spec && !fieldsChanged.length);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
    const draft = action === 'draft';
    const discussion = action === 'discussion' || (!action && canDiscuss);
    if (disabled || (!draft && missing)) return;
    setSubmitting(draft ? 'draft' : discussion ? 'discussion' : 'start');
    setError(null);
    try {
      if (spec) {
        const labels: Record<string,string> = {
          goal:'目标描述',mode:'探索模式',models:'模型',efforts:'推理强度',subagent:'子 Agent 分工',
          providers:'模型工具',strategy:'探索策略',limits:'预算',
        };
        const summary = '修改' + fieldsChanged.map(key=>labels[key]).join('、');
        await onUpdate({ op: 'change', reason: reason.trim() || summary, ...changes });
      } else {
        await onCreate({
          goal: goal.trim(), mode, providers: manual ? [] : providers, limits: manual ? defaults : effective,
          ...(instruction && { budget_text: instruction }),
          ...(!manual && { models, efforts, subagent, strategy: strategy.trim() || 'auto', ideas_only: ideasOnly }),
          scope: selected, draft,
        }, !draft && !discussion && !isDemo && !manual, discussion);
      }
      onClose(!spec);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请重试。');
      setSubmitting(null);
    }
  };

  return (
    <ActionForm
      demo={isDemo} busy={busy} error={error} onSubmit={handleSubmit}
      actions={<>
        {spec && !busy && !closed && !error && !invalid && !conflict && !missing && (!goal.trim() || !fieldsChanged.length) &&
          <span role="status" className="mr-auto text-copy-13 text-ink-2">{goal.trim()?'暂无更改':'请填写目标描述'}</span>}
        <Button type="button" variant="outline" onClick={()=>onClose()} disabled={busy}>{project ? '返回对话' : spec ? '返回目标' : '取消'}</Button>
        {!spec && <Button type="submit" variant="outline" value="draft" disabled={disabled} className="max-sm:h-11">
          {submitting === 'draft' ? '保存中…' : '保存草稿'}
        </Button>}
        {!closed && <Button type="submit" data-submit={canDiscuss?undefined:true} variant={canDiscuss?'outline':'default'}
          value="start" disabled={disabled || missing} className="max-sm:h-11">
          {spec ? busy ? '保存中…' : '保存更改' : submitting === 'start' ? '创建中…' : manual ? '创建记录' : isDemo ? '创建示例目标' : '创建并启动'}
        </Button>}
        {canDiscuss && <Button type="submit" data-submit value="discussion" disabled={disabled}>
          {submitting==='discussion'?'创建中…':'创建并讨论'}
        </Button>}
      </>}
    >
      {closed && <div className="flex items-center justify-between gap-3 text-copy-13 text-ink-2">
        本轮已结束，仍可在对话中继续提问。
        <Button type="button" size="sm" onClick={onNew}>新建目标</Button>
      </div>}
      <fieldset className="grid min-w-0 gap-4" disabled={!!closed}>
        {project ? <h2 className="text-heading-14">默认负责人</h2> : <>
        <Field label="目标描述">
          <textarea rows={2} className={control} value={goal} onChange={(e) => setGoal(e.target.value)}
            placeholder="你想解决什么问题？" maxLength={32000} required />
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
        </>}

        {!spec && !!options.length && (
          <Disclosure label={'关联版本与想法　' + scopeLabel}>
            {options.length > 8 && <input className={control} value={query} aria-label="筛选版本或想法" placeholder="筛选版本或想法…"
              onChange={(e) => setQuery(e.target.value)} />}
            <div className="max-h-48 overflow-y-auto overscroll-contain">
              {matches.length === 0 && <p className="py-2 text-copy-13 text-ink-2">没有匹配的版本或想法。</p>}
              {matches.map(({ id, title, kind }) => (
                <label key={kind + id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 text-sm hover:bg-hover sm:min-h-9">
                  <input type="checkbox" className="size-4 shrink-0 accent-ink" checked={selected[kind].includes(id)}
                    onChange={(e) => setSelected({ ...selected, [kind]: e.target.checked
                      ? [...selected[kind], id] : selected[kind].filter((item) => item !== id) })} />
                  <span className="shrink-0 text-copy-13 text-ink-2">{kind === 'nodes' ? '版本' : '想法'}</span>
                  <span className="line-clamp-2 min-w-0 break-words" title={title}>{title}</span>
                </label>
              ))}
            </div>
            {!!selectedIds.length && <button type="button" className="min-h-8 justify-self-start text-copy-13 text-ink-2 hover:underline" onClick={() => setSelected({ nodes: [], ideas: [] })}>清空选择</button>}
          </Disclosure>
        )}
        {!manual && <>
          <div className="grid gap-2">
            <div className="grid grid-cols-[4.5rem_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,0.8fr)] items-center gap-2 max-sm:grid-cols-[minmax(0,1fr)_max(108px,40%)]">
              <span className="max-sm:hidden" />
              <span className="text-label-13 max-sm:hidden">工具</span>
              <span className="text-label-13 max-sm:hidden">模型</span>
              <span className="text-label-13 max-sm:hidden">Effort</span>
              <span className="text-label-13">Lead</span>
              <Harness role="Lead" options={availableProviders} value={lead} placeholder="未选择" onChange={chooseLead}/>
              <ModelControls client={closed ? null : client} key={'lead-' + lead} role="Lead" provider={lead} disabled={!lead}
                model={models[lead] || ''} effort={efforts[lead] || ''}
                onModel={v => setModels({ ...models, [lead]: v })} onEffort={v => setEfforts({ ...efforts, [lead]: v })}/>
              {!project && <>
              <span className="text-label-13">子 Agent</span>
              <Harness role="子 Agent" options={availableProviders} value={subagent.provider} placeholder="按分工，未指定时询问" onChange={chooseChild}/>
              <ModelControls client={closed ? null : client} key={'child-' + child} role="子 Agent" provider={child} disabled={!child}
                model={subagent.model || ''} effort={subagent.effort || ''} placeholder={child?models[child]||'工具默认':'先选工具'}
                onModel={v => setSubagent(prev => ({ ...prev, model: v }))} onEffort={v => setSubagent(prev => ({ ...prev, effort: v }))}/>
              </>}
            </div>
            {!availableProviders.length && <p className="text-copy-13 text-ink-2">本项目尚未在本机授权模型工具。</p>}
            {!project && lead && !!extra.length && <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-copy-13 text-ink-2">
              额外允许
              {extra.map(p => <label key={p} className="flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" className="accent-ink" checked={providers.includes(p)}
                  onChange={e => setProviders(e.target.checked ? [...providers, p] : providers.filter(v => v !== p))} />
                {providerName[p]}
              </label>)}
            </div>}
            {missing && <p role="alert" className="text-copy-13 text-red">请选择 Lead 工具。</p>}
          </div>
          {project && <span className="text-copy-13 text-ink-2">目标的执行工具和预算单独设置。</span>}
          {!project && index?.agy_local && providers.includes('agy') && <span className="text-copy-13 text-ink-2">agy 沿用本机登录，目标和子任务各自保留会话。</span>}
          {login && <Disclosure label="后台使用 agy">
            <p className="text-copy-13 text-ink-2">模型列表可从本机读取。后台任务使用独立的 agy 环境，首次执行前需在终端登录一次。</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 basis-72 break-all rounded bg-inset p-2 text-xs">{login}</code>
              <Button type="button" size="sm" variant="outline" onClick={async()=>{
                try { await navigator.clipboard.writeText(login);setCopyStatus('已复制'); }
                catch { setCopyStatus('请选中左侧命令复制'); }
              }}>{copyStatus || '复制登录命令'}</Button>
            </div>
          </Disclosure>}
          {!project && <>
          {lead && <Field label="子 Agent 分工">
            <textarea className={control} rows={2} maxLength={4000} value={subagent.instructions || ''}
              onChange={e => setSubagent({ ...subagent, instructions: e.target.value })}
              placeholder="例如，探索用 Codex，代码评审用 Claude Code 的 sonnet，effort 设为 high。"/>
          </Field>}
          <Disclosure label={budgetLabel}>
            <BudgetFields budget={budget} ideasOnly={ideasOnly} />
          </Disclosure>
          {invalid && <p role="alert" className="text-copy-13 text-orange">请展开本轮预算，检查预算要求。</p>}
          {conflict && <p role="alert" className="text-copy-13 text-red">模型工具无法保证费用上限，请取消费用限制或取消选择模型。</p>}
          {(!spec || ideasOnly) && <label className="flex min-h-6 cursor-pointer items-center gap-2 text-sm max-sm:min-h-11">
            <input type="checkbox" className="size-4 accent-ink" disabled={!!spec} checked={ideasOnly} onChange={(e) => setIdeasOnly(e.target.checked)} />
            仅收集想法，不改代码或运行实验
          </label>}
          <Disclosure label="GPU、费用与探索策略">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {fields.map(({ key, label, min, step }) => (
                <Field label={label} key={key}>
                  <input className={cn(control, 'tabular-nums')} type="number" min={min}
                    required={defaults[key] != null} step={step ?? 1} value={effective[key] ?? ''} placeholder="未设置" disabled={!!instruction && !!preview && key in preview.changes}
                    onChange={(e) => setLimits({ ...limits, [key]: e.target.value === '' ? null : Number(e.target.value) })} />
                </Field>
              ))}
            </div>
            <Field label="探索策略">
              <textarea rows={3} className={control} value={strategy} onChange={(e) => setStrategy(e.target.value)} placeholder="自动，或指定探索倾向" />
            </Field>
          </Disclosure>
          </>}
        </>}
        {!project && spec && !closed && <Field label="调整原因（可选）">
          <input className={control} value={reason} onChange={e=>setReason(e.target.value)} placeholder="留空会自动记录修改项" />
        </Field>}
      </fieldset>
    </ActionForm>
  );
}
