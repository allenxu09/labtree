import { useRef, useState, type FormEvent } from 'react';
import { createIdempotencyKey } from '../../autonomy/client';
import type { AutonomyCommand, AutonomyNode, IdeaBody, JournalEvent } from '../../autonomy/types';
import { Button } from '../ui/button';
import { Surface } from '../ui/layers';
import { Disclosure, Field, control } from './ActionForm';

export interface VersionSource {
  parent?: string;
  idea?: JournalEvent<IdeaBody>;
}

interface Props {
  goal: string;
  nodes: AutonomyNode[];
  source?: VersionSource;
  onExecute: (cmd: AutonomyCommand, key?: string) => Promise<{id: string}>;
  onClose: () => void;
  onCreated: (id: string) => void;
}

export function VersionForm({ goal, nodes, source, onExecute, onClose, onCreated }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState(source?.idea?.body.text.slice(0, 28) ?? '');
  const [id, setId] = useState(() => 'node-' + createIdempotencyKey().slice(-8));
  const [parent, setParent] = useState(source?.parent ?? '');
  const [other, setOther] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const receipt = useRef('');
  const validId = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(id.trim());
  const duplicate = nodes.some(n=>n.id===id.trim());
  const valid = validId && !duplicate && title.trim() && (!other || note.trim());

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
      }, receipt.current);
      onCreated(id.trim());
    } catch (err) {
      const message = err instanceof Error ? err.message : '新建版本失败';
      setError(message.includes('Fork ID already exists') ? '标识已被项目中的方案占用，请更换标识。' : message);
    } finally { setBusy(false); }
  }

  return <Surface open title="新建方案版本" onClose={()=>{if (!busy) onClose()}} initialFocus={input}>
    <form onSubmit={submit} onChange={()=>{receipt.current='';setError('')}} className="flex min-h-0 flex-col">
      <fieldset disabled={busy} className="grid min-w-0 gap-4 overflow-auto p-4">
        <p className="text-copy-13 text-ink-2 [overflow-wrap:anywhere]">目标 · {goal}</p>
        <Field label="方案名称">
          <input ref={input} className={control} value={title} onChange={e=>setTitle(e.target.value)}
            maxLength={32000} required placeholder="给这个做法起个名字"/>
        </Field>
        {!!nodes.length && <Field label="基于">
          <select className={control} value={parent} onChange={e=>{
            setParent(e.target.value);
            if (other===e.target.value) {setOther('');setNote('')}
          }}>
            <option value="">独立方案</option>
            {nodes.map(n=><option key={n.id} value={n.id}>{n.title} · {n.id}</option>)}
          </select>
        </Field>}
        <Field label="想验证什么（可选）">
          <textarea className={control} name="bet" rows={2} defaultValue={source?.idea?.body.prediction ?? ''}/>
        </Field>
        <Disclosure label={nodes.length?'版本标识与组合来源':'版本标识'}>
          <Field label="版本标识">
            <input className={control} value={id} onChange={e=>setId(e.target.value)} autoCapitalize="off" spellCheck={false}/>
          </Field>
          {nodes.some(n=>n.id!==parent) && <Field label="同时参考（可选）">
            <select className={control} value={other} onChange={e=>{setOther(e.target.value);setNote('')}}>
              <option value="">无</option>
              {nodes.filter(n=>n.id!==parent).map(n=><option key={n.id} value={n.id}>{n.title} · {n.id}</option>)}
            </select>
          </Field>}
          {other&&<Field label="借鉴的部分">
            <input className={control} value={note} onChange={e=>setNote(e.target.value)} placeholder="只记录来源，不自动合并代码"/>
          </Field>}
        </Disclosure>
        {(!validId||duplicate||error)&&<p role="alert" className="break-words text-copy-13 text-red">
          {error || (duplicate?'请更换重复的版本标识。':'版本标识以字母或数字开头，可含点、横线和下划线，最长 96 位。')}
        </p>}
      </fieldset>
      <div className="flex justify-end gap-2 border-t border-line px-4 py-3">
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" disabled={busy||!valid}>{busy?'创建中…':'创建版本'}</Button>
      </div>
    </form>
  </Surface>;
}
