import { SelectField } from '../ui/controls';
import { useRef, useState, type FormEvent } from 'react';
import { artifactIndex } from '../../autonomy/artifacts';
import { createIdempotencyKey } from '../../autonomy/client';
import { parameters } from '../../autonomy/planForm';
import type {
  AutonomyCommand, AutonomyNode, MissionSnapshot,
} from '../../autonomy/types';
import { Button } from '../ui/button';
import { Surface } from '../ui/layers';
import { control, Field } from './ActionForm';

interface CheckpointFormProps {
  snapshot: MissionSnapshot;
  nodes: AutonomyNode[];
  onExecute: (cmd: AutonomyCommand, idempotencyKey?: string) => Promise<{ id: string }>;
  onClose: () => void;
  onCreated: (id: string) => void;
}

const validKey = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
const reserved = new Set(['seed', 'input_version', 'input_file', 'benchmark', 'dataset', 'dataset_version', 'split']);

function readCommand(form: FormData): AutonomyCommand {
  const field = (key: string) => String(form.get(key) ?? '').trim();
  const name = field('name');
  if (!name) throw new Error('请填写名称。');
  const params = parameters(field('params'), '固定参数');
  for (const key of Object.keys(params)) {
    if (!validKey.test(key)) throw new Error('参数名须以英文字母或数字开头，可含点号、下划线和短横线，最多 96 个字符。');
    if (reserved.has(key)) throw new Error('「' + key + '」由实验计划填写，请从固定参数中移除。');
  }
  const node = field('node');
  const version = field('version');
  if (!node || !version) throw new Error('请选择方案并填写版本标识。');
  return { op: 'checkpoint', node, name, version, artifact: field('artifact') || null, params };
}

export function CheckpointForm({ snapshot, nodes, onExecute, onClose, onCreated }: CheckpointFormProps) {
  const nameInput = useRef<HTMLInputElement>(null);
  const receipt = useRef<{ payload: string; key: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [node, setNode] = useState(nodes.length === 1 ? nodes[0].id : '');
  const files = node ? [...artifactIndex(snapshot).revisions.values()]
    .filter(item => !item.node || item.node === node) : [];

  const blocked = snapshot.mission.state === 'draft' ? '请先启动当前目标。'
    : !nodes.length ? '请先为当前目标创建或关联一个方案。' : '';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blocked) return;
    setError('');
    try {
      const cmd = readCommand(new FormData(event.currentTarget));
      const payload = JSON.stringify(cmd);
      if (receipt.current?.payload !== payload) receipt.current = { payload, key: createIdempotencyKey('checkpoint') };
      setBusy(true);
      const result = await onExecute(cmd, receipt.current.key);
      onCreated(result.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登记失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return <Surface sheet open title="登记输入版本" initialFocus={blocked ? undefined : nameInput} onClose={() => { if (!busy) onClose(); }}>
    {blocked ? <p role="status" className="p-4 text-copy-13 text-ink-2">{blocked}</p> :
      <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit} onInput={() => setError('')}>
        <fieldset disabled={busy} className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain">
          <div className="grid min-w-0 gap-4 p-4">
            <Field label="输入名称">
              <input ref={nameInput} className={control} name="name" maxLength={32000} placeholder="例如，提示词基线" required/>
            </Field>
            <Field label="所属方案">
              <SelectField variant="field" label="所属方案" name="node" value={node} onChange={setNode} required
                options={[{value:'',label:'选择当前目标中的方案',disabled:true},
                  ...nodes.map(n=>({value:n.id,label:n.title+' · '+n.id}))]}/>
            </Field>
            <Field label="版本标识">
              <input className={control} name="version" placeholder="例如，v2 或 step-500" maxLength={32000} required/>
            </Field>
            <Field label="关联成果版本（可选）">
              <SelectField variant="field" label="关联成果版本（可选）" key={node} name="artifact"
                disabled={!files.length} defaultValue="" options={[
                  {value:'',label:!node?'先选择方案':files.length?'不关联文件':'暂无可关联的文件'},
                  ...files.map(({event,revision})=>({value:event.id,
                    label:(event.body.reference?'仅引用 · ':'')+(event.body.label||event.body.name)+' · 第 '+revision+' 版 · '+event.body.sha256.slice(0,8)
                  })),
                ]}/>
            </Field>
            <Field label="固定参数（可选，JSON 对象）">
              <textarea className={control + ' font-mono'} name="params" rows={2} spellCheck={false}
                placeholder='{"temperature": 0.2}'/>
            </Field>
          </div>
        </fieldset>
        <div className="flex flex-wrap justify-end gap-2 border-t border-line p-4">
          {error && <p role="alert" className="w-full break-words text-copy-13 text-red">{error}</p>}
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
          <Button disabled={busy} type="submit">{busy ? '保存中…' : '登记输入版本'}</Button>
        </div>
      </form>}
  </Surface>;
}
