import { SelectField } from '../ui/controls';
import { useRef, useState, type FormEvent } from 'react';
import { createIdempotencyKey } from '../../autonomy/client';
import type { AutonomyCommand, AutonomyNode, IdeaBody, JournalEvent, TaskRow } from '../../autonomy/types';
import { Button } from '../ui/button';
import { Disclosure, Field, control } from './ActionForm';

export interface VersionSource {
  parent?: string;
  idea?: JournalEvent<IdeaBody>;
}

export type CreateVersion = (cmd: Extract<AutonomyCommand,{op:'fork'}>, key?:string) => Promise<{id: string}>;

interface Props {
  tasks?:TaskRow[];
  goal?: string;
  nodes: AutonomyNode[];
  source?: VersionSource;
  onExecute: CreateVersion;
  onClose: () => void;
  onCreated: (id: string) => void;
}

export function VersionForm({ goal, nodes, tasks=[], source, onExecute, onClose, onCreated }: Props) {
  const [title, setTitle] = useState(source?.idea?.body.text.slice(0, 28) ?? '');
  const [id, setId] = useState(() => 'node-' + createIdempotencyKey().slice(-8));
  const [parent, setParent] = useState(source?.parent ?? '');
  const [other, setOther] = useState('');
  const [note, setNote] = useState('');
  const [merge,setMerge]=useState<string[]>([]);
  const latest=(id:string)=>tasks.filter(t=>id&&t.node===id&&t.request.edit&&t.state==='done'&&t.final_revision&&!t.final_revision.startsWith('files-'))
    .sort((a,b)=>(b.ended??0)-(a.ended??0))[0];
  const left=latest(parent),right=latest(other);
  const outdated=merge.length>0&&(merge[0]!==left?.id||merge[1]!==right?.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const receipt = useRef('');
  const validId = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(id.trim());
  const duplicate = nodes.some(n=>n.id===id.trim());
  const valid = !outdated && validId && !duplicate && title.trim() && (!other || note.trim());

  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!valid || busy) return;
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      receipt.current ||= createIdempotencyKey('fork');
      await onExecute({
        op:'fork', node:id.trim(), title:title.trim(), parent:parent || null,
        idea:source?.idea?.id ?? null, bet:String(form.get('bet') || '').trim(),
        contributions:other ? {[other]:note.trim()} : {},
        ...(merge.length?{combine:merge}:{}),
      }, receipt.current);
      onCreated(id.trim());
    } catch (err) {
      const message = err instanceof Error ? err.message : '新建版本失败';
      setError(/(?:Fork|Node) ID already exists/.test(message) ? '标识已被项目中的方案占用，请更换标识。' : message);
    } finally { setBusy(false); }
  }

  function name(node: AutonomyNode) {
    return nodes.some(other=>other.id!==node.id && other.title===node.title)
      ? node.title+' · '+node.id : node.title;
  }

  return <form onSubmit={submit} aria-label="新建版本" onChange={()=>{receipt.current='';setError('')}}
    className="rounded-lg border border-line-strong bg-surface p-4 text-copy-13 shadow-btn">
    <fieldset disabled={busy} className="grid min-w-0 gap-4">
      <div className="flex min-w-0 items-center gap-3">
        <h2 className="shrink-0 text-heading-14">新建版本</h2>
        <span className="truncate text-ink-2" title={goal}>{goal?'关联目标 · '+goal:'保存到项目，稍后可关联目标'}</span>
      </div>
      <div className={nodes.length ? 'grid min-w-0 gap-3 sm:grid-cols-2' : 'min-w-0'}>
        <Field label="版本名称">
          <input autoFocus className={control} value={title} onChange={e=>setTitle(e.target.value)}
            maxLength={32000} required placeholder="例如，调整判定阈值"/>
        </Field>
        {!!nodes.length && <div className="grid min-w-0 gap-1.5">
          <span className="text-label-13">基于版本</span>
          <SelectField variant="field" label="基于版本" value={parent} onChange={value=>{
            setParent(value);setMerge([]);
            if(other===value){setOther('');setNote('')}
          }} options={[{value:'',label:'从零开始'},...nodes.map(n=>({value:n.id,label:name(n)}))]}/>
        </div>}
      </div>
      <Disclosure label="更多选项">
        <Field label="要验证的想法">
          <textarea className={control} name="bet" rows={2} defaultValue={source?.idea?.body.prediction ?? ''}/>
        </Field>
        {goal && nodes.some(n=>n.id!==parent) && <Field label="同时参考">
          <SelectField variant="field" label="同时参考" value={other} onChange={value=>{setOther(value);setNote('');setMerge([])}}
            options={[{value:'',label:'无'},...nodes.filter(n=>n.id!==parent).map(n=>({value:n.id,label:name(n)}))]}/>
        </Field>}
        {other&&<Field label="借鉴的部分">
          <input className={control} value={note} onChange={e=>setNote(e.target.value)} placeholder="只记录来源，不自动合并代码"/>
        </Field>}
        {left&&right&&<label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1 accent-ink" checked={!!merge.length} onChange={e=>setMerge(e.target.checked?[left.id,right.id]:[])}/>
          <span>合并两份代码到独立快照
            <span className="block text-xs text-ink-2">保留原工作区 · {left.final_revision?.slice(0,8)} + {right.final_revision?.slice(0,8)}</span>
          </span>
        </label>}
        {outdated&&<button type="button" className="text-left text-orange" onClick={()=>setMerge([])}>来源已变化，点击重选快照</button>}
        <Field label="版本 ID">
          <input className={control} value={id} onChange={e=>setId(e.target.value)} autoCapitalize="off" spellCheck={false}/>
        </Field>
      </Disclosure>
      {(!validId||duplicate||error)&&<p role="alert" className="break-words text-red">
        {error || (duplicate?'版本 ID 已存在。':'版本 ID 以字母或数字开头，可含点、横线和下划线，最长 96 位。')}
      </p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto text-ink-3">创建后不会自动运行</span>
        <Button type="button" size="sm" variant="outline" onClick={onClose}>取消</Button>
        <Button type="submit" size="sm" disabled={!valid}>{busy?'创建中…':'创建版本'}</Button>
      </div>
    </fieldset>
  </form>;
}
