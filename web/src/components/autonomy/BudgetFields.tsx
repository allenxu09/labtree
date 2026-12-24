import { useEffect, useState } from 'react';
import type { AutonomyClient } from '../../autonomy/client';
import type { Budget, BudgetPreviewResponse } from '../../autonomy/types';
import { formatDuration, formatUnixTime } from '../../autonomy/lineage';
import { control, Field } from './ActionForm';

const fields = [
  ['seconds', '本轮时长（分钟）', '从启动本轮开始计时'],
  ['parallel', '最大并行任务', 'Agent 和实验共用，最多 64 个'],
  ['turns', 'Agent 任务上限', 'Lead 和子 Agent 每次派发算 1 个任务'],
  ['runs', '实验运行上限', '每次执行实验命令算 1 次'],
] as const;

export function useBudget(initial: Budget, client: AutonomyClient | null, mission?: string) {
  const [limits, setLimits] = useState(initial);
  const [text, setText] = useState('');
  const [minutesText, setMinutesText] = useState<string | null>(null);
  const instruction = text.trim();
  const [preview, setPreview] = useState<BudgetPreviewResponse | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!instruction || !client) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      try {
        const next = await client.previewBudget(instruction, mission);
        if (current) setPreview(next);
      } catch (err) {
        if (current) setError(err instanceof Error ? err.message : '无法读取预算');
      }
    }, 300);
    return () => { current = false; window.clearTimeout(timer); };
  }, [instruction, mission, client]);

  function describe(value: string) {
    setText(value);
    if (value.trim() === instruction) return;
    setPreview(null);
    setError('');
  }
  const effective = { ...limits, ...preview?.changes };
  const invalid = !!instruction && (!preview || !!error || preview.warnings.length > 0 || preview.unparsed.length > 0);
  return { client, limits, setLimits, minutesText, setMinutesText, effective, invalid, text, describe, instruction, preview, error };
}

export function BudgetFields({ budget, ideasOnly, requireLead }: {
  budget: ReturnType<typeof useBudget>;
  ideasOnly?: boolean;
  requireLead?: boolean;
}) {
  const { client, limits, setLimits, effective, text, describe, instruction, preview, error } = budget;
  return <div className="grid gap-3">
    {client && <Field label="本轮预算">
      <input className={control} value={text} onChange={e => describe(e.target.value)}
        placeholder="可直接写，例如 30 分钟，并行 3 个任务，12 个 Agent 任务，实验不限" />
    </Field>}
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {fields.map(([key, label, hint]) => {
        if (ideasOnly && key === 'runs') return null;
        const value = effective[key];
        const minutes = key === 'seconds';
        const locked = !!preview && key in preview.changes;
        return <Field key={key} label={label}>
          <input className={control} aria-label={label} type="number" placeholder="不限" disabled={locked}
            min={minutes ? 1 / 60 : key === 'parallel' || (requireLead && key === 'turns') ? 1 : 0}
            max={key === 'parallel' ? 64 : undefined} step={minutes ? 'any' : 1}
            value={minutes && !locked && budget.minutesText !== null ? budget.minutesText :
              value == null ? '' : minutes ? Number((value / 60).toFixed(4)) : value}
            onChange={e => {
              if (minutes) budget.setMinutesText(e.target.value);
              const n = e.target.valueAsNumber;
              setLimits({ ...limits, [key]: Number.isNaN(n) ? null : minutes ? Math.round(n * 60) : n });
            }} />
          <span className="text-copy-13 text-ink-2">{hint}</span>
        </Field>;
      })}
    </div>
    <div aria-live="polite" className="space-y-1 text-copy-13 text-ink-2">
      {!instruction && <p>留空表示不限。一个 Agent 任务可以调用模型多次。</p>}
      {instruction && !preview && !error && <p>正在核对预算…</p>}
      {error && <p role="alert" className="text-red">{error}</p>}
      {preview && <>
        <p>已识别的字段随描述更新，清空描述可恢复手动设置。</p>
        {preview.deadline != null && 'seconds' in preview.changes && <p>预计截止 {formatUnixTime(preview.deadline)}</p>}
        {'task_seconds' in preview.changes && <p>单次任务上限 {formatDuration(effective.task_seconds)}</p>}
        {'gpus' in preview.changes && <p>GPU 数量 {effective.gpus}</p>}
        {'gpu_hours' in preview.changes && <p>GPU 小时 {effective.gpu_hours}</p>}
        {'cost_usd' in preview.changes && <p>费用上限 {effective.cost_usd} 美元</p>}
        {preview.unparsed.length > 0 && <p className="text-red">请改写未识别的内容　{preview.unparsed.join('、')}</p>}
        {preview.warnings.map((msg, i) => <p className="text-red" key={i}>{msg}</p>)}
      </>}
      {requireLead && effective.turns === 0 && <p role="alert" className="text-red">启动 Lead 至少需要 1 个 Agent 任务。</p>}
    </div>
  </div>;
}
