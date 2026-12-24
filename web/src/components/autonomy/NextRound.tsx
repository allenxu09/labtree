import { useState, type FormEvent } from 'react';
import type { AutonomyCommand, MissionSnapshot } from '../../autonomy/types';
import { Button } from '../ui/button';
import { control, Field } from './ActionForm';

export function NextRound({ snapshot, submit, cancel }: {
  snapshot: MissionSnapshot;
  submit: (cmd: AutonomyCommand) => Promise<unknown>;
  cancel: () => void;
}) {
  const { spec, round } = snapshot.mission;
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const fields = [
    ['seconds','总时长（秒）',1], ['parallel','并发',1], ['turns','模型调用',spec.providers.length ? 1 : 0], ['runs','实验次数',0],
  ] as const;
  async function start(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    const instruction = String(form.get('instruction')).trim();
    if (!instruction) return setError('请填写本轮要求。');
    const limits = {...spec.limits};
    for (const [key] of fields) limits[key] = Number(form.get(key));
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
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {fields.map(([key,label,min])=><Field label={label} key={key}>
          <input className={control} name={key} type="number" required defaultValue={spec.limits[key]}
            min={min} max={key==='parallel'?64:undefined}/>
        </Field>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-copy-13 text-ink-2">
          {spec.mode==='autonomous'?'自主探索':'辅助探索'} · {spec.providers[0] || '手动派发'} · 沿用当前目标和评测协议
          {spec.limits.gpus > 0 && ' · ' + spec.limits.gpus + ' GPU'}
          {spec.limits.gpu_hours != null && ' · ' + spec.limits.gpu_hours + ' GPU 小时'}
        </span>
        <Button variant="outline" type="button" size="sm" onClick={cancel}>取消</Button>
        <Button type="submit" size="sm">{busy?'正在启动…':'确认并启动本轮'}</Button>
      </div>
      {error && <p role="alert" className="text-red">{error}</p>}
    </fieldset>
  </form>;
}
