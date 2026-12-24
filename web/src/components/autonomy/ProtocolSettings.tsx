import { useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import type { AutonomyCommand, AutonomyIndexResponse, MissionSnapshot, ProtocolBody } from '../../autonomy/types';
import { Button } from '../ui/button';
import { ActionForm, Disclosure, Field, columns, control } from './ActionForm';

function Metrics() {
  const [metrics, setMetrics] = useState([0]);
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-label-13">指标与门槛</legend>
      {metrics.map((key) => (
        <div key={key} className="flex min-w-0 items-center gap-2">
          <input className={control} name="key" aria-label="指标名称" placeholder="指标名" />
          <select className={control + ' max-w-24'} name="direction" aria-label="指标方向">
            <option value="max">越大越好</option>
            <option value="min">越小越好</option>
          </select>
          <input className={control + ' max-w-28'} name="threshold" type="number" step="any" placeholder="可选门槛" aria-label="门槛" />
          {metrics.length > 1 && <Button type="button" variant="ghost" size="icon" aria-label="移除指标" className="shrink-0 max-sm:size-11"
            onClick={() => setMetrics(metrics.filter((id) => key !== id))}><X className="size-4" /></Button>}
        </div>
      ))}
      <Button type="button" variant="ghost" size="sm" onClick={() => setMetrics([...metrics, Math.max(...metrics) + 1])}>
        <Plus className="size-4" />添加指标
      </Button>
    </fieldset>
  );
}

function protocol(form: FormData): AutonomyCommand {
  const names = form.getAll('key');
  const goals = form.getAll('direction');
  const values = form.getAll('threshold');
  const directions: Record<string, 'min' | 'max'> = {};
  const thresholds: Record<string, number> = {};
  names.forEach((value, i) => {
    const name = String(value).trim();
    if (!name && !values[i] && names.length === 1) return;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(name)) throw new Error('指标名请用字母或数字开头，可包含点、下划线和短横线。');
    if (Object.hasOwn(directions, name)) throw new Error('指标名重复，请换一个。');
    directions[name] = goals[i] === 'min' ? 'min' : 'max';
    if (values[i] !== '') thresholds[name] = Number(values[i]);
  });
  if (form.get('evaluator') && !Object.keys(directions).length) throw new Error('自动评测需要填写指标名称。');
  return {
    op: 'protocol', name: String(form.get('name')).trim(), directions, thresholds,
    dataset: String(form.get('dataset')), split: String(form.get('split')),
    conditions: String(form.get('conditions')), evaluator: String(form.get('evaluator')) || null,
    supersedes: String(form.get('supersedes')) || null,
  };
}

export function ProtocolSettings({ snapshot, index, isDemo, onExecuteAction, onBack }: {
  snapshot: MissionSnapshot;
  index: AutonomyIndexResponse;
  isDemo: boolean;
  onExecuteAction: (cmd: AutonomyCommand) => Promise<unknown>;
  onBack: () => void;
}) {
  const protocols = snapshot.events.filter(e => e.kind === 'protocol')
    .map(e => ({ id: e.id, body: e.body as ProtocolBody }));
  const evaluators = [...new Set(Object.values(index.targets ?? {}).flatMap(t => t.evaluators))];
  const [creating, setCreating] = useState(!protocols.length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const writable = ['discussion', 'active', 'paused', 'waiting'].includes(snapshot.mission.state);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !writable) return;
    setBusy(true);
    setError(null);
    try {
      await onExecuteAction(protocol(new FormData(event.currentTarget)));
      setCreating(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-4">
      <div className="flex min-w-0 items-center gap-2">
        <h1 className="min-w-0 flex-1 truncate text-sm font-medium" title={snapshot.mission.spec.goal}>{snapshot.mission.spec.goal}</h1>
        {writable && !creating && <Button size="sm" onClick={() => {setCreating(true); setError(null)}}><Plus size={15}/>新建评测协议</Button>}
      </div>
      {protocols.length > 0 && <div className="divide-y divide-line rounded-lg border border-line bg-surface">
        {[...protocols].reverse().map(({id, body}) => (
          <div key={id} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-5 py-3 text-copy-13 text-ink-2">
            <span className="min-w-0 flex-1 break-words text-sm font-medium text-ink">{body.name}</span>
            <span>{Object.entries(body.directions).map(([k,v]) => k + (v === 'max' ? ' ↑' : ' ↓')).join(' · ')}</span>
            <span>{body.evaluator ? '自动评测 · ' + body.evaluator : '人工评价'}</span>
            {protocols.some(p => p.body.supersedes === id) && <span>历史协议</span>}
          </div>
        ))}
      </div>}
      {!writable && !protocols.length && <p className="text-sm text-ink-2">{snapshot.mission.state === 'draft' ? '启动探索后可登记评测协议。' : '本次探索没有评测协议。'}</p>}
      {writable && creating && <ActionForm demo={isDemo} busy={busy} error={error} onSubmit={submit}
        actions={<>
          <Button type="button" variant="outline" disabled={busy} onClick={() => protocols.length ? setCreating(false) : onBack()}>取消</Button>
          <Button type="submit" data-submit disabled={busy}>{busy ? '保存中…' : '新建评测协议'}</Button>
        </>}>
        <Field label="协议名称"><input name="name" className={control} placeholder="例如，分组验证 v2" required /></Field>
        <Metrics />
        <div className={columns}>
          <Field label="评测器">
            <select name="evaluator" className={control}>
              <option value="">人工评价</option>
              {evaluators.map((key) => <option key={key}>{key}</option>)}
            </select>
          </Field>
          <Field label="替代旧协议">
            <select name="supersedes" className={control}>
              <option value="">不替代</option>
              {protocols.map(({ id, body }) => <option key={id} value={id}>{String(body.name)}</option>)}
            </select>
          </Field>
        </div>
        <Disclosure label="数据与评测条件">
          <div className={columns}>
            <Field label="数据集"><input className={control} name="dataset" /></Field>
            <Field label="切分"><input className={control} name="split" /></Field>
          </div>
          <Field label="其他条件"><input className={control} name="conditions" placeholder="种子、环境、对照条件…" /></Field>
        </Disclosure>
      </ActionForm>}
    </div>
  );
}
