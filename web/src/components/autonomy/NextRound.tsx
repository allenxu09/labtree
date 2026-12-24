import { useState, type FormEvent } from 'react';
import type { AutonomyCommand, MissionSnapshot } from '../../autonomy/types';
import { Button } from '../ui/button';
import { control, Field } from './ActionForm';
import type { AutonomyClient } from '../../autonomy/client';
import { BudgetFields, useBudget } from './BudgetFields';

export function NextRound({ snapshot, client, submit, cancel }: {
  client: AutonomyClient | null;
  snapshot: MissionSnapshot;
  submit: (cmd: AutonomyCommand) => Promise<unknown>;
  cancel: () => void;
}) {
  const { spec, round } = snapshot.mission;
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const budget = useBudget(spec.limits, client);
  const limits = budget.effective;
  const needsLead = spec.providers.length > 0;
  const resourceChange = limits.gpus > spec.limits.gpus || limits.gpu_hours !== spec.limits.gpu_hours || limits.cost_usd !== spec.limits.cost_usd;
  const disabled = busy || budget.invalid || resourceChange || (needsLead && limits.turns === 0);
  async function start(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (disabled) return;
    const form = new FormData(e.currentTarget);
    const instruction = String(form.get('instruction')).trim();
    if (!instruction) return setError('请填写本轮要求。');
    setBusy(true);
    try {
      await submit({op:'next_round',instruction,limits});
      cancel();
    } catch (err) {
      setError(err instanceof Error ? err.message : '启动失败');
      setBusy(false);
    }
  }
  return <form onSubmit={start} className="rounded-lg border border-line bg-surface p-4 text-sm">
    <fieldset className="grid gap-4" disabled={busy}>
      <Field label={'第 ' + ((round ?? 1) + 1) + ' 轮要求'}>
        <textarea name="instruction" className={control} rows={2} required placeholder="希望 Lead 接下来验证什么？"/>
      </Field>
      <BudgetFields budget={budget} ideasOnly={spec.ideas_only} requireLead={needsLead} />
      {resourceChange && <p role="alert" className="text-copy-13 text-red">本轮沿用现有 GPU 和费用授权，请移除超出授权的要求。</p>}
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-copy-13 text-ink-2">
          {spec.mode==='autonomous'?'自主探索':'辅助探索'} · {spec.providers[0] || '手动派发'} · 沿用当前目标和评测协议
          {limits.gpus > 0 && ' · ' + limits.gpus + ' GPU'}
          {spec.limits.gpu_hours != null && ' · ' + spec.limits.gpu_hours + ' GPU 小时'}
        </span>
        <Button variant="outline" type="button" size="sm" onClick={cancel}>取消</Button>
        <Button type="submit" size="sm" disabled={disabled}>{busy?'正在启动…':'确认并启动本轮'}</Button>
      </div>
      {error && <p role="alert" className="text-red">{error}</p>}
    </fieldset>
  </form>;
}
