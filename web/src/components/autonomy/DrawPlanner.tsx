import { useState, type FormEvent, type ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import { createIdempotencyKey } from '../../autonomy/client';
import { ObservationCard } from './ObservationCard';
import { approaches, contexts, materialLabel, neutralQuestion, perspectiveOptions, sampleCommand, sampleIssue, type Approach } from '../../autonomy/sampling';
import type { ContextMode, DrawPreview, DrawRoute, Provider } from '../../autonomy/types';
import { Button } from '../ui/button';
import { SelectField } from '../ui/controls';
import { ActionForm, Field, columns, control, providerName } from './ActionForm';
import { ModelControls } from './ModelControls';
import type { OrchestratePanelProps } from './OrchestratePanel';

type Route = Omit<DrawRoute, 'provider'> & { provider: Provider | '' };

export function DrawPlanner({client, snapshot, index, isDemo, preset, receiver, onClose, onExecuteAction, tabs}:
  Omit<OrchestratePanelProps, 'onSettings'> & {tabs: ReactNode}) {
  const {spec, id} = snapshot.mission;
  const channel = snapshot.thread && !index.missions.some(goal=>goal.id===id);
  const linked = channel && snapshot.thread?.goals.length===1
    ? index.missions.find(goal=>goal.id===snapshot.thread?.goals[0])?.spec : undefined;
  const providers = channel ? index.providers : spec.providers.filter(p=>index.providers.includes(p));
  const worker = (linked || spec).subagent;
  const initialRefs = [...new Set([...(preset?.inputs || []), ...(preset?.ideas || []),
    ...(preset?.idea ? [preset.idea] : []), ...(preset?.evidence ? [preset.evidence] : [])])];
  const initial = preset?.approach ?? (preset?.role === 'rebut' ? 'challenge' :
    initialRefs.length || (preset?.context && preset.context !== 'fresh') ? 'gap' : 'independent');
  const [approach, choose] = useState<Approach>(initial);
  const [context, setContext] = useState<ContextMode>(preset?.context && preset.context !== 'fresh' ? preset.context : approaches[initial].context);
  const grouping = approach === 'group';
  const material = grouping ? undefined : preset?.material;
  const [stored, setStored] = useState(material?.localId);
  const [include, setInclude] = useState(!!material);
  const [receipt] = useState(()=>material ? createIdempotencyKey('draw-observation') : '');
  const [inputs, setInputs] = useState(initialRefs);
  const [node, setNode] = useState(preset?.node || '');
  const [questions, edit] = useState<Partial<Record<Approach,string>>>({[initial]: preset?.instruction});
  const instruction = questions[approach] ?? approaches[approach].instruction;
  const [subject,setSubject] = useState('');
  const [measure,setMeasure] = useState('');
  const neutral = neutralQuestion(subject,measure);
  const [method, setMethod] = useState(preset?.method ?? '');
  const [constraints, setConstraints] = useState('');
  const [count, setCount] = useState(preset?.count ?? (approach === 'independent' ? 3 : 1));
  const role = grouping ? 'review' : approach === 'challenge' ? 'rebut' : 'explore';
  const rule = snapshot.directions?.[role] || worker?.rules?.[role] || worker?.rules?.any ||
    worker?.provider && worker || index.routing?.[role] || index.routing?.any;
  const [routes, setRoutes] = useState<Route[]>([{
    provider: rule?.provider && providers.includes(rule.provider) ? rule.provider : '',
    model: rule?.model || '', effort: rule?.effort || '',
  }]);
  const [preview, setPreview] = useState<{ key:string; items:DrawPreview[] }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fresh = approach === 'independent';
  const materials = grouping ? snapshot.ideas : snapshot.events.filter(e=>e.id!==stored && materialLabel(e)).reverse();
  const selected = materials.filter(e => inputs.includes(e.id));
  const needsCapture = !fresh && !grouping && include && !stored;
  const available = selected.map(e=>({id:e.id,label:materialLabel(e)}));
  if (include && material && stored) available.push({id:stored,label:'观察 · '+material.item.title});
  const issue = (needsCapture ? '请先保存选中的观察，或取消引用。' : '') ||
    sampleIssue(approach, count, routes.map(r => r.provider), selected) ||
    (!fresh && selected.length !== inputs.length ? '引用材料已变化，请重新选择。' : '');
  const command = sampleCommand(approach, {
    instruction, count, method, constraints, context, node,
    inputs: !grouping && include && stored ? [...new Set([...inputs,stored])] : inputs,
    routes: routes.filter((r): r is DrawRoute => !!r.provider),
  });
  const key = JSON.stringify(command);
  const items = preview?.key === key ? preview.items : null;
  const used = snapshot.usage.round_tasks?.turns;
  const left = spec.limits.turns == null || used == null ? null : Math.max(0, spec.limits.turns - used);
  const over = left !== null && count > left;
  const updateRoute = (i: number, patch: Partial<Route>) => {
    setRoutes(prev => prev.map((r,j) => i === j ? {...r,...patch} : r));
  };

  async function capture() {
    if (!material || !client || client.preview || isDemo || busy || !needsCapture || preset?.mission!==id) return;
    setBusy(true);
    setError(null);
    try {
      const result = await client.capture(id,{goal:id,source:material.source},material.item,receipt);
      setStored(result.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || issue || !instruction.trim() || (items && over)) return;
    setBusy(true);
    setError(null);
    try {
      if (!isDemo && !items) {
        if (!client) throw new Error('请先连接项目。');
        const result = await client.previewDraw(command, id);
        if (result.length !== count || result.some(r=>!r.signature)) throw new Error('题面不完整，请重新预览。');
        setPreview({key,items:result});
        return;
      }
      await onExecuteAction(items ? {...command, confirmations:items.map(p=>p.signature)} : {
        ...command, providers:command.routes?.map(r=>r.provider), perspectives:command.routes?.map(r=>r.perspective || ''),
      });
      onClose();
    } catch (err) {
      setPreview(undefined);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <ActionForm demo={isDemo} busy={busy} error={error} onSubmit={submit} actions={<>
    <span className="me-auto min-w-0 truncate text-copy-13 text-ink-2">{receiver ? '回执 · '+receiver : '回执保存在任务页'}</span>
    <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
    <Button data-submit type="submit" disabled={busy || !!issue || !instruction.trim() || (!!items && over)}>
      {busy ? '处理中…' : isDemo ? '记录示例' : items ? (grouping ? '确认评审 ' : '确认采样 ')+count+' 次' : '预览每份题面'}
    </Button>
  </>}>
    {tabs}
    <div className={columns}>
      <Field label="采样方式">
        <SelectField variant="field" label="采样方式" value={approach}
          options={(Object.keys(approaches) as Approach[]).map(value=>({value,label:approaches[value].name}))}
          onChange={v=>{
            choose(v);setContext(approaches[v].context);setMethod('');setError(null);
            if (v==='group') setInputs(inputs.filter(id=>snapshot.ideas.some(idea=>idea.id===id)));
          }} />
      </Field>
      <Field label="尝试次数">
        <input className={control} type="number" value={count || ''} min={1} max={64} required
          onChange={e=>setCount(Number(e.target.value))}/>
      </Field>
    </div>
    {fresh && <details className="min-w-0 text-copy-13">
      <summary className="cursor-pointer font-medium">本地起草中立题面</summary>
      <p className="my-2 text-ink-2">只用你在这里填写的内容起草，不读取目标、历史或已有判词。也可以直接手写下方的探索问题。</p>
      <div className={columns}>
        <Field label="对象或现象"><input className={control} value={subject}
          onChange={e=>setSubject(e.target.value)} placeholder="例如，积木鸟在斜面上倾倒"/></Field>
        <Field label="观察指标（可选）"><input className={control} value={measure}
          onChange={e=>setMeasure(e.target.value)} placeholder="例如，开始倾倒时的角度"/></Field>
      </div>
      {neutral && <p className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{neutral}</p>}
      <Button type="button" size="sm" variant="outline" className="mt-2" disabled={!neutral}
        onClick={()=>edit({...questions,independent:neutral})}>{instruction ? '用草稿替换下方全文' : '填入探索问题'}</Button>
    </details>}
    <Field label="探索问题">
      <textarea className={control} rows={3} required value={instruction} onChange={e=>edit({...questions,[approach]:e.target.value})}
        placeholder="只写本次要解决的问题。独立抽卡不会自动带入目标或历史。"/>
    </Field>
    {!fresh && <>
      {material && <section className="grid min-w-0 gap-2 text-copy-13 [overflow-wrap:anywhere]" aria-label="观察引用">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium">观察引用</h3>
          <Button variant="ghost" size="sm" type="button" onClick={()=>{
            setInclude(!include);
            if (include && node===material.item.node) setNode('');
            if (!include && !node) setNode(material.item.node);
            setPreview(undefined);
            setError(null);
          }}>{include ? '取消引用' : '重新引用'}</Button>
        </div>
        {include && <>
          <p className="text-ink-2">来源 · {material.sourceName}{material.source && ' · '+material.source}</p>
          <p>接收目标 · {spec.goal} · {id}</p>
          <ObservationCard item={material.item}/>
          {stored ? <p role="status" className="text-ink-2">已引用目标内的观察 · {stored}</p> : <>
            <p className="text-ink-2">只在此目标保存所选观察，保留来源。保存不会发送给模型或启动实验。</p>
            <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={capture}
              disabled={busy || isDemo || !client || client.preview}>保存到此目标并引用</Button>
          </>}
        </>}
      </section>}
      {grouping ? <p className="text-copy-13 text-ink-2">
        只读评审仅比较选中的想法，返回建议和理由。确认归类后才会改变分组。
      </p> : <div className={columns}>
        <Field label="上下文">
          <SelectField variant="field" label="上下文" value={context} onChange={setContext}
            options={[{value:'informed',label:'参考项目历史'},{value:'focused',label:'聚焦所选路线'},{value:'review',label:'只读评审 · 目标、约束与引用'}]}/>
        </Field>
        <Field label="版本">
          <SelectField variant="field" label="版本" value={node} onChange={setNode}
            options={[{value:'',label:'不指定版本'},...index.nodes.map(n=>({value:n.id,label:n.title}))]}/>
        </Field>
      </div>}
      <details className="min-w-0 text-copy-13" open={!!inputs.length || ['challenge','mutate','fuse','group'].includes(approach)}>
        <summary className="cursor-pointer font-medium">{material ? '其他引用材料' : '引用材料'} · 已选 {inputs.length} 项</summary>
        <div className="mt-2 max-h-44 overflow-auto overscroll-contain">
          {!materials.length && <p className="text-ink-2">这个目标下还没有公开材料。</p>}
          {selected.length !== inputs.length && <Button type="button" variant="outline" size="sm"
            onClick={()=>setInputs(selected.map(e=>e.id))}>移除不可用的引用</Button>}
          {materials.map(e=><label key={e.id} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-1 hover:bg-hover">
            <input type="checkbox" className="size-4 shrink-0 accent-ink" checked={inputs.includes(e.id)}
              onChange={event=>setInputs(event.target.checked ? [...inputs,e.id] : inputs.filter(id=>id!==e.id))}/>
            <span className="line-clamp-2 break-words" title={materialLabel(e)}>{materialLabel(e)}</span>
          </label>)}
        </div>
      </details>
    </>}
    <Field label="必要约束（每行一条）">
      <textarea className={control} value={constraints} onChange={e=>setConstraints(e.target.value)} rows={2}
        placeholder="例如，最多使用 20 块积木"/>
    </Field>
    <fieldset className="min-w-0">
      <legend className="text-label-13">模型与视角</legend>
      <p className="mt-1 text-copy-13 text-ink-2">按组依次分配，次数多于组数时从第一组继续。每次只分配一个视角。</p>
      <div className="divide-y divide-line">{routes.map((route,i)=><div key={i} className="grid min-w-0 gap-2 py-3">
        <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-[1fr_1.6fr_1fr]">
          <SelectField<Provider|''> variant="field" label={`第 ${i+1} 组工具`} value={route.provider} className="max-sm:col-span-2"
            onChange={provider=>updateRoute(i,{provider,model:'',effort:''})}
            options={[{value:'',label:'选择模型工具'},...providers.map(value=>({value,label:providerName[value]}))]}/>
          <ModelControls key={route.provider} role={`第 ${i+1} 组`} client={isDemo ? null : client} provider={route.provider || undefined}
            disabled={!route.provider} model={route.model || ''} effort={route.effort || ''}
            placeholder={route.provider && spec.models[route.provider] || '默认模型'}
            onModel={model=>updateRoute(i,{model})} onEffort={effort=>updateRoute(i,{effort})}/>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <input aria-label={`第 ${i+1} 组视角`} className={control} placeholder="自定义视角（可选）"
            title={route.perspective} value={route.perspective || ''} onChange={e=>updateRoute(i,{perspective:e.target.value})}/>
          {!grouping && <SelectField variant="inline" label={`第 ${i+1} 组视角预设`} className="shrink-0" value=""
            options={[{value:'',label:'预设'}, ...perspectiveOptions]}
            onChange={perspective=>{if (perspective) updateRoute(i,{perspective})}}/>}
          {routes.length>1 && <Button type="button" size="icon" variant="ghost" aria-label={`移除第 ${i+1} 组`}
            onClick={()=>setRoutes(routes.filter((_,j)=>j!==i))}><X size={15}/></Button>}
        </div>
        {!fresh && !grouping && (available.length>0 || route.inputs!==undefined) && <details className="min-w-0 text-copy-13">
          <summary className="cursor-pointer text-ink-2">本组引用 · {route.inputs===undefined
            ? `沿用本批 ${available.length} 项` : `只读评审 · ${available.filter(ref=>route.inputs?.includes(ref.id)).length} 项`}</summary>
          <p className="mt-1 text-ink-2">单独选择后，本组只读所选材料。即使不选材料，仍会发送目标、题面、必要约束和本组视角。</p>
          <div className="my-1 max-h-40 overflow-auto overscroll-contain">
            {available.map(ref=><label key={ref.id} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-1 hover:bg-hover">
              <input type="checkbox" className="size-4 shrink-0 accent-ink"
                checked={route.inputs===undefined || route.inputs.includes(ref.id)}
                onChange={event=>{
                  const selected=route.inputs ?? available.map(item=>item.id);
                  updateRoute(i,{inputs:event.target.checked ? [...selected,ref.id] : selected.filter(id=>id!==ref.id)});
                }}/>
              <span className="line-clamp-2 break-words" title={ref.label}>{ref.label}</span>
            </label>)}
          </div>
          <div className="flex gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={()=>updateRoute(i,{inputs:[]})}>本组不引用</Button>
            <Button type="button" size="sm" variant="ghost" disabled={route.inputs===undefined}
              onClick={()=>updateRoute(i,{inputs:undefined})}>恢复本批设置</Button>
          </div>
        </details>}
      </div>)}</div>
      <Button type="button" size="sm" variant="outline" disabled={routes.length>=64}
        onClick={()=>setRoutes([...routes,{...routes[routes.length-1],perspective:'',inputs:undefined}])}><Plus size={14}/>添加模型或视角</Button>
    </fieldset>
    <Field label="方法名称（可选，便于对照历史）">
      <input className={control} maxLength={120} value={method} onChange={e=>setMethod(e.target.value)} placeholder={approaches[approach].name}/>
    </Field>
    <div className="grid min-w-0 gap-2 text-copy-13 text-ink-2">
      <p className={over?'text-orange':''}>本批占用 {count} 个 Agent 回合{left!==null ? `，本轮剩余 ${left} 个` : ''}。不派发实验，不申请 GPU。</p>
      {issue ? <p role="status">{issue}</p> : over && <p role="status">次数超出预算，可以预览，请减少尝试次数后再确认。</p>}
      {items ? <>
        <p role="status" className="font-medium text-ink">已生成 {items.length} 份题面，尚未派发。确认前请核对模型与引用材料。</p>
        {items.map((job,i)=><details key={i} className="min-w-0 border-t border-line pt-2">
          <summary className="cursor-pointer break-words text-ink">{[
            i+1,providerName[job.provider],job.model||'工具默认模型',job.effort,contexts[job.context],
            job.context!=='fresh' && job.inputs && '引用 '+job.inputs.length+' 项',job.perspective,
          ].filter(Boolean).join(' · ')}</summary>
          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-inset p-3 text-xs [overflow-wrap:anywhere]">{job.prompt}</pre>
        </details>)}
      </> : !isDemo && <p>{fresh ? '独立抽卡只发送问题、约束和各自视角。' : ''}预览不调用模型，也不占用回合。</p>}
    </div>
  </ActionForm>;
}
