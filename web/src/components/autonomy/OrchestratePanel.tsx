import { SelectField } from '../ui/controls';
import { taskInstruction } from '../../autonomy/activity';
import type { AutonomyClient } from '../../autonomy/client';
import { useState, type FormEvent } from 'react';
import type {
  AutonomyCommand, AutonomyIndexResponse, ContextMode, MissionSnapshot, Provider, Effort,
} from '../../autonomy/types';
import { ModelControls } from './ModelControls';
import { Button } from '../ui/button';
import { ActionForm, Disclosure, Field, Providers, columns, control, providerName } from './ActionForm';
import { canHandoff } from './ExecutionBar';

const modes = {
  sample: '批量采样',
  agent: '派发 Agent',
  run: '运行实验',
  handoff: '交接任务',
};
type Mode = keyof typeof modes;
export type OrchestratePreset = { evidence?:string; role?:'rebut'; kind?: Mode; node?: string; idea?: string; task?: string };

interface OrchestratePanelProps {
  receiver?:string;
  client: AutonomyClient | null;
  snapshot: MissionSnapshot;
  index: AutonomyIndexResponse;
  isDemo: boolean;
  preset?: OrchestratePreset | null;
  onClose: () => void;
  onSettings: (tab: 'mission' | 'evaluations') => void;
  onExecuteAction: (cmd: AutonomyCommand) => Promise<{ id: string }>;
}

const contexts: Record<ContextMode, string> = {
  fresh: '独立思考', informed: '参考项目历史', focused: '聚焦当前路线', review: '只读评审',
};

function CheckList({ name, items }: { name: string; items: { id: string; title: string }[] }) {
  return (
    <div className="max-h-44 overflow-auto overscroll-contain">
      {items.map((item) => (
        <label key={item.id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-1 text-copy-13 hover:bg-hover sm:min-h-9">
          <input type="checkbox" className="size-4 shrink-0 accent-ink" name={name} value={item.id} />
          <span className="line-clamp-2 break-all" title={item.id}>{item.title}</span>
        </label>
      ))}
    </div>
  );
}

function params(raw: string): Record<string, string | number | boolean> {
  let result;
  try { result = JSON.parse(raw || '{}'); }
  catch { throw new Error('实验参数需要有效的 JSON。'); }
  if (!result || Array.isArray(result) || typeof result !== 'object' ||
      Object.values(result).some((v) => !['string', 'number', 'boolean'].includes(typeof v))) {
    throw new Error('参数请用键值对象，值可以是文字、数字或布尔值。');
  }
  return result;
}

export function OrchestratePanel({ client, receiver, snapshot, index, isDemo, preset, onClose, onSettings, onExecuteAction }: OrchestratePanelProps) {
  const { spec, state } = snapshot.mission;
  const providers = spec.providers.filter((name) => index.providers.includes(name));
  const [kind, setKind] = useState<Mode>(preset?.kind ?? (providers.length ? 'sample' : 'run'));
  const [context, setContext] = useState<ContextMode>(kind === 'sample' ? 'fresh' : preset?.role==='rebut'?'review':'informed');
  const [preview,setPreview]=useState<{provider:Provider;perspective:string;prompt:string}[]>([]);
  const [reading,loadPreview]=useState(false);
  const preferred = spec.subagent?.rules?.[preset?.role||'explore']?.provider||spec.subagent?.provider||index.routing?.[preset?.role||'explore']?.provider||index.routing?.any?.provider;
  const [selected, setSelected] = useState<Provider[]>(preferred ? [preferred] : []);
  const providerOptions = providers.map(p=>({value:p,label:providerName[p]}));
  const [tool, setTool] = useState<Provider|undefined>(preferred||undefined);
  const [node, setNode] = useState(preset?.node ?? '');
  const [idea, setIdea] = useState(preset?.idea ?? '');
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const targets = Object.entries(index.targets ?? {}).filter(([, entry]) => entry.commands.length);
  const [target, setTarget] = useState(targets[0]?.[0] ?? '');
  const machine = index.targets?.[target];
  const available = snapshot.events.filter((e) => e.kind === 'protocol' && !e.body.derived_from);
  const protocols = kind !== 'run' ? available : available.filter((e) =>
    !e.body.evaluator || machine?.evaluators.includes(String(e.body.evaluator)));
  const handoffs = snapshot.tasks.filter(canHandoff);
  const destination = providers.find(p => p !== handoffs.find(t => t.id === preset?.task)?.provider) || providers[0];
  const [handoffTool, setHandoffTool] = useState(destination);
  const modelTool = kind === 'handoff' ? handoffTool : kind === 'sample' ? selected[0] : tool;
  const maxGPU = Math.min(spec.limits.gpus, machine?.devices.filter(id=>!machine.reserved?.includes(id)).length ?? 0);
  const dispatch = kind === 'sample' || kind === 'agent' || kind === 'run';
  const agent = kind === 'sample' || kind === 'agent';
  const inherited = agent && context !== 'fresh';
  const ideas = index.project?.ideas ?? snapshot.ideas;
  const dependencies = snapshot.tasks
    .filter((task) => !['failed', 'cancelled'].includes(task.state))
    .map((task) => ({ id: task.id, title: task.id + ' · ' + (task.summary || taskInstruction(task) || task.kind) }));
  const evidence = snapshot.events.filter((e) => ['argument','verification','artifact', 'score', 'memory', 'idea', 'verdict', 'message', 'feedback'].includes(e.kind))
    .map((e) => ({ id: e.id, title: String(e.body.text || e.body.reason || e.body.label || e.body.name || JSON.stringify(e.body.values) || e.id) }));
  const issue =
    dispatch && state !== 'active' && !(state==='discussion'&&agent&&!edit) ? '当前探索无法派发，请先启动或恢复。' :
    dispatch && spec.mode === 'manual' ? '手动记录模式不能派发任务。' :
    kind === 'handoff' && !['active','paused'].includes(state) ? '请在探索活动中或已暂停时交接。' :
    kind === 'handoff' && !handoffs.length ? '当前没有已退出且可交接的任务。' :
    (agent || kind === 'handoff') && !providers.length ? '请在探索设置中选择模型工具。' :
    kind === 'run' && spec.ideas_only ? '当前探索仅收集想法。' :
    kind === 'run' && !machine ? '请先在本地登记实验命令。' : '';
  const disabled = !!issue || busy ||
    (kind === 'sample' && !selected.length) || (kind==='agent'&&!tool) ||
    ((kind === 'run' || (kind === 'agent' && edit)) && !node && !idea);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (disabled) return;
    setError(null);
    const form = new FormData(e.currentTarget);
    const value = (name: string) => String(form.get(name) ?? '').trim();
    const all = (name: string) => form.getAll(name).map(String);
    const instruction = value('instruction');
    const provider = value('provider') as Provider;
    const model = value('model');
    const effort = value('effort') as Effort;
    let cmd: AutonomyCommand;
    try {
      if (!instruction) throw new Error('请填写任务。');
      if (kind === 'sample') {
        const perspectives = value('perspectives').split('\n').map((line) => line.trim()).filter(Boolean);
        const count = Number(value('count'));
        if (perspectives.length > count) throw new Error('采样数量不能少于探索视角的数量。');
        cmd = { op: 'sample', instruction, count, providers: selected, model, effort, perspectives,context,
          constraints:value('constraints').split('\n').map(x=>x.trim()).filter(Boolean),method:value('method'),
          node: node || null, inputs: all('inputs') };
      } else if (kind === 'agent') {
        cmd = { op: 'dispatch', kind, instruction, node: node || null, context, edit,role:inherited?preset?.role:undefined,
          idea: inherited ? idea || null : null, inputs: inherited&&preset?.evidence?[...new Set([preset.evidence,...all('inputs')])]:all('inputs'), provider, model, effort, after: all('after') };
      } else if (kind === 'run') {
        cmd = { op: 'dispatch', kind, instruction, node: node || null, idea: idea || null, target,
          command: value('command'), protocol: value('protocol') || null, params: params(value('params')),
          gpus: Number(value('gpus')), after: all('after') };
      } else {
        cmd = { op: 'handoff', instruction, task: value('task'), provider, model, effort };
      }
      setBusy(true);
      await onExecuteAction(cmd);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交失败，请重试。');
      setBusy(false);
    }
  };

  async function readPreview(form:HTMLFormElement){
    if(!client)return;
    setError(null);loadPreview(true);setPreview([]);
    const data=new FormData(form);
    const lines=(name:string)=>String(data.get(name)||'').split('\n').map(x=>x.trim()).filter(Boolean);
    try{
      const instruction=String(data.get('instruction')||'').trim();
      if(!instruction)throw new Error('先填写独立采样要解决的问题。');
      setPreview(await client.previewDraw({op:'sample',instruction,count:Number(data.get('count')),
        providers:selected,context:'fresh',perspectives:lines('perspectives'),constraints:lines('constraints')}));
    }catch(e){setError((e as Error).message)}finally{loadPreview(false)}
  }

  const changeKind = (next: Mode) => {
    setPreview([]);
    setKind(next);
    setContext(next === 'sample' ? 'fresh' : 'informed');
    setSelected(preferred ? [preferred] : []);
    setEdit(false);
    setError(null);
  };

  return (
    <ActionForm
      demo={isDemo} busy={busy} error={error} onSubmit={handleSubmit}
      actions={<>
        {dispatch&&!isDemo&&<span className="me-auto min-w-0 max-w-full truncate text-copy-13 text-ink-2">{receiver?'回执 · '+receiver:'回执保存在任务页'}</span>}
        <Button type="button" variant="outline" onClick={onClose} disabled={busy} className="max-sm:h-11">取消</Button>
        <Button type="submit" data-submit disabled={disabled} className="max-sm:h-11">
          {busy ? '提交中…' : modes[kind]}
        </Button>
      </>}
    >
      <div className="grid gap-2">
        <div className="flex flex-wrap gap-x-5 border-b border-line" aria-label="编排操作">
          {(Object.keys(modes) as Mode[]).map(key => (
            <button type="button" key={key} aria-pressed={key === kind} className="lt-section-tab" onClick={() => changeKind(key)}>
              {modes[key]}
            </button>
          ))}
        </div>
      </div>
      {issue ? <div role="status" className="flex flex-wrap items-center gap-3 text-sm text-ink-2">
        {issue}
        <Button type="button" size="sm" variant="outline" onClick={() => onSettings('mission')}>探索设置</Button>
      </div> :
        <div className="grid min-w-0 gap-5" key={kind} onInput={()=>setPreview([])}>
            {kind === 'handoff' && <Field label="交接来源">
              <SelectField variant="field" label="交接来源" name="task" defaultValue={preset?.task} required
                options={handoffs.map(t=>({value:t.id,label:t.id+' · '+(t.summary||taskInstruction(t))}))}/>
            </Field>}
            <Field label={kind === 'sample' ? '探索问题' : kind === 'handoff' ? '交接要求' : '任务'}>
              <textarea className={control} name="instruction" rows={2} required
                defaultValue={preset?.role==='rebut'?'独立检查引用的论点。指出最有力的反例、可区分的预测和成本最低的验证方式。用 argument 记录质疑并引用 '+preset.evidence+'。':preset?.idea ? String(ideas.find((i) => i.id === preset.idea)?.body.text || '') : ''}
                placeholder={kind === 'sample' ? '希望分别探索哪些可能性？' : '描述目标和必要的条件…'} />
            </Field>
            {agent && <div className="grid grid-cols-2 gap-4">
              {kind === 'sample' ? <Field label="采样数量">
                <input className={control} type="number" name="count" defaultValue={3} min={1} max={64} required />
              </Field> : <Field label="模型工具">
                <SelectField<Provider|''> variant="field" label="模型工具" name="provider" value={tool||''} onChange={p=>setTool(p||undefined)} required
                  options={[{value:'',label:'选择工具'},...providerOptions]}/>
              </Field>}
              <Field label="上下文">
                <SelectField variant="field" label="上下文" value={context} onChange={v=>{setContext(v);setEdit(false);setPreview([])}}
                  options={(Object.keys(contexts) as ContextMode[]).map(value=>({value,label:contexts[value]}))}/>
              </Field>
            </div>}
            {kind === 'sample' && <>
              <Providers options={providers} selected={selected} onChange={v=>{setSelected(v);setPreview([])}} ordered />
              <Field label="必要约束（可选）">
                <textarea className={control} name="constraints" rows={2} placeholder="只写每个参与者都需要知道的条件，每行一条"/>
              </Field>
              <Field label="探索视角（可选）">
                <textarea className={control} name="perspectives" rows={2} placeholder="每行一种视角，例如只用 CPU" />
              </Field>
              <Field label="采样方法（可选）">
                <input className={control} name="method" maxLength={120} placeholder="例如，补充反例或寻找不同的受力结构"/>
              </Field>
              {context==='fresh'&&client&&!isDemo&&<div className="grid min-w-0 gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-copy-13 text-ink-2">独立采样只发送问题、约束和分配的视角。</span>
                  <Button type="button" variant="outline" size="sm" disabled={reading||!selected.length}
                    onClick={e=>e.currentTarget.form&&readPreview(e.currentTarget.form)}>预览每份提示词</Button>
                </div>
                {preview.map((job,i)=><details key={i} className="min-w-0 text-copy-13">
                  <summary className="cursor-pointer truncate">{i+1} · {providerName[job.provider]} {job.perspective&&' · '+job.perspective}</summary>
                  <pre className="mt-2 max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-inset p-2 text-xs">{job.prompt}</pre>
                </details>)}
              </div>}
            </>}
            {kind==='agent'&&inherited&&preset?.evidence&&<p className="text-copy-13 text-ink-2">引用的论点 · {snapshot.events.find(e=>e.id===preset.evidence)?.body.text}</p>}
            {kind === 'handoff' && <Field label="交给">
              <SelectField variant="field" label="交给" name="provider" value={handoffTool} onChange={setHandoffTool}
                required options={providerOptions}/>
            </Field>}
            {kind === 'run' && <>
              <div className={columns}>
                <Field label="执行环境">
                  <SelectField variant="field" label="执行环境" value={target} onChange={setTarget}
                    options={targets.map(([value,item])=>({value,label:value+(item.remote?' · 远程':'')}))}/>
                </Field>
                <Field label="实验命令">
                  <SelectField variant="field" label="实验命令" name="command" key={target} required
                    options={machine!.commands.map(value=>({value,label:value}))}/>
                </Field>
              </div>
              <div className={columns}>
                <Field label="现有基准">
                  <SelectField variant="field" label="现有基准" name="protocol" key={target} defaultValue=""
                    options={[{value:'',label:'暂不评测'},...protocols.map(({id,body})=>({value:id,label:String(body.name)}))]}/>
                </Field>
                <Field label="GPU 数量"><input type="number" className={control} name="gpus" key={target} min={0} max={maxGPU} defaultValue={0} required /></Field>
              </div>
            </>}
            {dispatch && <div className={columns}>
              <Field label="版本">
                <SelectField variant="field" label="版本" value={node} onChange={setNode}
                  options={[{value:'',label:'不指定版本'},...index.nodes.map(n=>({value:n.id,label:n.title}))]}/>
              </Field>
              {kind !== 'sample' && (kind === 'run' || inherited) && <Field label="想法">
                <SelectField variant="field" label="想法" value={idea} onChange={setIdea}
                  options={[{value:'',label:'不引用'},...ideas.map(({id,body})=>({value:id,label:String(body.text)}))]}/>
              </Field>}
            </div>}
            {kind === 'agent' && inherited && context !== 'review' && !spec.ideas_only && (
              <label className="flex min-h-6 cursor-pointer items-center gap-2 text-sm max-sm:min-h-11">
                <input type="checkbox" className="size-4 accent-ink" checked={edit} onChange={(e) => setEdit(e.target.checked)} />
                允许修改实验副本
              </label>
            )}
            {(kind === 'run' || edit) && !node && !idea && <p role="status" className="text-copy-13 text-ink-2">请指定版本或想法。</p>}
            {kind !== 'run' && (kind !== 'sample' || selected.length === 1) && <div className="grid grid-cols-2 gap-x-3 gap-y-1.5" key={modelTool}>
              <span className="text-label-13">模型</span><span className="text-label-13">Effort</span>
              <ModelControls client={client} role="本次任务" provider={modelTool} placeholder="使用探索默认值"/>
            </div>}
            {(kind === 'run' || (kind === 'agent' && dependencies.length > 0)) && <Disclosure label={kind === 'run' ? '参数与前置依赖' : '前置依赖'}>
              {kind === 'run' && <Field label="实验参数（JSON）"><textarea name="params" className={control} rows={2} placeholder={'{"seed": 42}'} /></Field>}
              {dependencies.length > 0 && <div>
                <p className="mb-1.5 text-label-13">等待这些任务成功后再运行</p>
                <CheckList name="after" items={dependencies} />
              </div>}
            </Disclosure>}
            {inherited && evidence.length > 0 && <Disclosure label="引用证据"><CheckList name="inputs" items={evidence} /></Disclosure>}
          {kind === 'run' && !protocols.length && (
            <button type="button" className="justify-self-start text-copy-13 hover:underline" onClick={() => onSettings('evaluations')}>描述评测需求 ↗</button>
          )}
        </div>
      }
    </ActionForm>
  );
}
