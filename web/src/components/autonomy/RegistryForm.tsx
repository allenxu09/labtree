import { useRef, useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { artifactIndex } from '../../autonomy/artifacts';
import { createIdempotencyKey } from '../../autonomy/client';
import { parameters } from '../../autonomy/planForm';
import type {
  AutonomyCommand, AutonomyIndexResponse, AutonomyNode, JournalEvent, MissionSnapshot, ProtocolBody,
} from '../../autonomy/types';
import { Button } from '../ui/button';
import { Surface } from '../ui/layers';
import { columns, control, Field } from './ActionForm';

interface RegistryFormProps {
  kind: 'checkpoint' | 'protocol';
  snapshot: MissionSnapshot;
  index: AutonomyIndexResponse;
  nodes: AutonomyNode[];
  source?: JournalEvent<ProtocolBody>;
  onExecute: (cmd: AutonomyCommand, idempotencyKey?: string) => Promise<{ id: string }>;
  onClose: () => void;
  onCreated: (id: string) => void;
}

const validKey = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
const reserved = new Set(['seed', 'input_version', 'input_file', 'benchmark', 'dataset', 'dataset_version', 'split']);

function readCommand(form: FormData, kind: RegistryFormProps['kind'], supersedes?: string): AutonomyCommand {
  const field = (key: string) => String(form.get(key) ?? '').trim();
  const name = field('name');
  if (!name) throw new Error('请填写名称。');
  const params = parameters(field('params'), '固定参数');
  for (const key of Object.keys(params)) {
    if (!validKey.test(key)) throw new Error('参数名须以英文字母或数字开头，可含点号、下划线和短横线，最多 96 个字符。');
    if (reserved.has(key)) throw new Error('「' + key + '」由实验计划填写，请从固定参数中移除。');
  }
  if (kind === 'checkpoint') {
    const node = field('node');
    const version = field('version');
    if (!node || !version) throw new Error('请选择方案并填写版本标识。');
    return { op: kind, node, name, version, artifact: field('artifact') || null, params };
  }

  const directions: ProtocolBody['directions'] = {};
  const thresholds: ProtocolBody['thresholds'] = {};
  const goals = form.getAll('direction');
  const gates = form.getAll('threshold');
  form.getAll('metric').forEach((value, i) => {
    const key = String(value).trim();
    if (!validKey.test(key)) throw new Error('指标名须以英文字母或数字开头，可含点号、下划线和短横线，最多 96 个字符。');
    if (Object.hasOwn(directions, key)) throw new Error('指标「' + key + '」重复，请保留一项。');
    directions[key] = goals[i] === 'min' ? 'min' : 'max';
    if (gates[i] !== '') {
      const gate = Number(gates[i]);
      if (!Number.isFinite(gate)) throw new Error('请为「' + key + '」填写有效的数字门槛。');
      thresholds[key] = gate;
    }
  });
  if (!field('dataset_version')) throw new Error('请填写数据版本。');
  return {
    op: kind, name, params, directions, thresholds, supersedes: supersedes ?? null,
    command: field('command'), evaluator: field('evaluator'), dataset_version: field('dataset_version'),
    dataset: field('dataset'), split: field('split'), conditions: field('conditions'),
  };
}

function Metrics({ base }: { base?: ProtocolBody }) {
  const names = Object.keys(base?.directions ?? {});
  const [rows, setRows] = useState(() => names.length ? names.map((_, i) => i) : [0]);
  const nextId = useRef(rows.length);
  return <fieldset className="min-w-0 space-y-2">
    <legend className="text-label-13">评测指标</legend>
    {rows.map((id, i) => {
      const name = names[id] ?? '';
      return <div key={id} className="grid min-w-0 grid-cols-[1fr_1fr_auto] items-center gap-1.5 sm:grid-cols-[1fr_7rem_6rem_auto]">
        <input className={control + ' max-sm:col-span-2'} name="metric" aria-label={'指标名 ' + (i + 1)}
          required maxLength={96} defaultValue={name} placeholder="指标名"/>
        <select className={control + ' max-sm:col-start-1'} name="direction" aria-label={'指标方向 ' + (i + 1)} defaultValue={base?.directions[name] ?? 'max'}>
          <option value="max">越大越好</option><option value="min">越小越好</option>
        </select>
        <input className={control} name="threshold" aria-label={'门槛 ' + (i + 1)} type="number" step="any"
          defaultValue={base?.thresholds[name] ?? ''} placeholder="可选门槛"/>
        {rows.length > 1 && <Button type="button" variant="ghost" size="icon" aria-label={'移除指标 ' + (i + 1)}
          className="max-sm:col-start-3 max-sm:row-start-1 max-sm:size-11" onClick={() => setRows(rows.filter(key => key !== id))}>
          <X size={15}/>
        </Button>}
      </div>;
    })}
    <Button type="button" variant="ghost" size="sm" onClick={() => setRows([...rows, nextId.current++])}>
      <Plus size={15}/>添加指标
    </Button>
  </fieldset>;
}

export function RegistryForm({ kind, snapshot, index, nodes, source, onExecute, onClose, onCreated }: RegistryFormProps) {
  const checkpoint = kind === 'checkpoint';
  const base = checkpoint ? undefined : source?.body;
  const nameInput = useRef<HTMLInputElement>(null);
  const receipt = useRef<{ payload: string; key: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [node, setNode] = useState(nodes.length === 1 ? nodes[0].id : '');
  const files = checkpoint && node ? [...artifactIndex(snapshot).revisions.values()]
    .filter(item => !item.node || item.node === node) : [];

  const targets = Object.entries(index.targets ?? {}).filter(([, t]) => t.commands.length && t.evaluators.length);
  const commands = [...new Set(targets.flatMap(([, t]) => t.commands))];
  const [command, setCommand] = useState(base?.command ?? (commands.length === 1 ? commands[0] : ''));
  const compatible = targets.filter(([, t]) => t.commands.includes(command));
  const evaluators = [...new Set(compatible.flatMap(([, t]) => t.evaluators))];
  const [preferred, setPreferred] = useState(base?.evaluator ?? '');
  const evaluator = preferred || (evaluators.length === 1 ? evaluators[0] : '');
  const machines = compatible.filter(([, t]) => t.evaluators.includes(evaluator)).map(([id]) => id);
  const blocked = snapshot.mission.state === 'draft' ? '请先启动当前目标。'
    : checkpoint && snapshot.mission.state === 'discussion' ? '请先启动一轮探索，再登记输入版本。'
    : checkpoint && !nodes.length ? '请先为当前目标创建或关联一个方案。'
    : !checkpoint && source && source.mission !== snapshot.mission.id ? '请选择当前目标的评测协议。'
    : !checkpoint && !commands.length ? '请先在同一台机器上授权运行命令和评测器，再登记可执行协议。' : '';
  const title = checkpoint ? '登记输入版本' : base ? '创建协议新版本' : '登记评测协议';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blocked) return;
    setError('');
    try {
      const cmd = readCommand(new FormData(event.currentTarget), kind, source?.id);
      if (!checkpoint && !machines.length) throw new Error('请选择同一台机器已授权的运行命令和评测器。');
      const payload = JSON.stringify(cmd);
      if (receipt.current?.payload !== payload) receipt.current = { payload, key: createIdempotencyKey(kind) };
      setBusy(true);
      const result = await onExecute(cmd, receipt.current.key);
      onCreated(result.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登记失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return <Surface sheet open title={title} initialFocus={blocked ? undefined : nameInput} onClose={() => { if (!busy) onClose(); }}>
    {blocked ? <p role="status" className="p-4 text-copy-13 text-ink-2">{blocked}</p> :
      <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit} onInput={() => setError('')}>
        <fieldset disabled={busy} className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain">
          <div className="grid min-w-0 gap-4 p-4">
            <p className="break-words text-copy-13 text-ink-2">
              {checkpoint ? '模型、算法或配置都可登记，无需训练任务或权重文件。'
                : base ? '沿用「' + base.name + '」的设置。保存后生成新版本，历史结果仍关联原协议。'
                : '登记后可在实验计划中选用，保存时不会启动任务。'}
            </p>
            <Field label={checkpoint ? '输入名称' : '协议名称'}>
              <input ref={nameInput} className={control} name="name" defaultValue={base?.name} maxLength={32000}
                placeholder={checkpoint ? '例如，提示词基线' : '例如，短文本分类'} required/>
            </Field>
            {checkpoint ? <>
              <Field label="所属方案">
                <select className={control} name="node" value={node} onChange={e => setNode(e.target.value)} required>
                  <option value="" disabled>选择当前目标中的方案</option>
                  {nodes.map(n => <option key={n.id} value={n.id}>{n.title} · {n.id}</option>)}
                </select>
              </Field>
              <Field label="版本标识">
                <input className={control} name="version" placeholder="例如，v2 或 step-500" maxLength={32000} required/>
              </Field>
              <Field label="关联成果版本（可选）">
                <select key={node} name="artifact" className={control} disabled={!files.length} defaultValue="">
                  <option value="">{!node ? '先选择方案' : files.length ? '不关联文件' : '暂无可关联的文件'}</option>
                  {files.map(({ event, revision }) => <option key={event.id} value={event.id}>
                    {event.body.reference && '仅引用 · '}{event.body.label || event.body.name} · 第 {revision} 版 · {event.body.sha256.slice(0, 8)}
                  </option>)}
                </select>
              </Field>
            </> : <>
              <div className={columns}>
                <Field label="运行命令">
                  <select className={control} name="command" required value={command}
                    onChange={e => {
                      const next = e.target.value;
                      setCommand(next);
                      setPreferred(targets.some(([, t]) => t.commands.includes(next) && t.evaluators.includes(evaluator)) ? evaluator : '');
                    }}>
                    <option disabled value="">选择命令</option>
                    {command && !commands.includes(command) && <option value={command} disabled>{command}（未授权）</option>}
                    {commands.map(key => <option key={key}>{key}</option>)}
                  </select>
                </Field>
                <Field label="评测器">
                  <select className={control} name="evaluator" required disabled={!compatible.length}
                    value={evaluator} onChange={e => setPreferred(e.target.value)}>
                    <option disabled value="">选择评测器</option>
                    {preferred && !evaluators.includes(preferred) && <option value={preferred} disabled>{preferred}（不可用）</option>}
                    {evaluators.map(key => <option key={key}>{key}</option>)}
                  </select>
                </Field>
              </div>
              {command && evaluator && !machines.length && <p role="alert" className="-mt-2 text-copy-13 text-red">原组合不可用，请重新选择命令和评测器。</p>}
              {machines.length > 0 && <p className="-mt-2 break-words text-copy-13 text-ink-2">可用机器 · {machines.join('、')}</p>}
              <Field label="数据版本">
                <input className={control} name="dataset_version" defaultValue={base?.dataset_version} placeholder="版本号或快照标识" required/>
              </Field>
              <div className={columns}>
                <Field label="数据集（可选）"><input className={control} name="dataset" defaultValue={base?.dataset}/></Field>
                <Field label="切分（可选）"><input className={control} name="split" defaultValue={base?.split} placeholder="例如，test"/></Field>
              </div>
              <Metrics base={base}/>
              <Field label="评测条件（可选）">
                <textarea className={control} rows={2} name="conditions" defaultValue={base?.conditions} placeholder="运行环境、预处理方式等"/>
              </Field>
            </>}
            <Field label="固定参数（可选，JSON 对象）">
              <textarea className={control + ' font-mono'} name="params" rows={2} spellCheck={false}
                placeholder='{"temperature": 0.2}' defaultValue={base?.params && Object.keys(base.params).length ? JSON.stringify(base.params) : ''}/>
            </Field>
          </div>
        </fieldset>
        <div className="flex flex-wrap justify-end gap-2 border-t border-line p-4">
          {error && <p role="alert" className="w-full break-words text-copy-13 text-red">{error}</p>}
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
          <Button disabled={busy} type="submit">{busy ? '保存中…' : title}</Button>
        </div>
      </form>}
  </Surface>;
}
