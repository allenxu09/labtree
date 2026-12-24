import { useEffect, useId, useState } from 'react';
import type { AutonomyClient } from '../../autonomy/client';
import type { Effort, Provider } from '../../autonomy/types';
import { control, providerName } from './ActionForm';

const efforts: Record<Provider, Effort[]> = {
  codex: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  agy: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
};

export function ModelControls({ client, role, provider, model, effort, onModel, onEffort, disabled, placeholder }: {
  client: AutonomyClient | null;
  role: string;
  provider?: Provider;
  model?: string;
  effort?: Effort;
  onModel?: (value: string) => void;
  onEffort?: (value: Effort) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const list = useId();
  const [catalog, setCatalog] = useState<Record<string, string[]>>({});
  const [typed, setTyped] = useState('');
  useEffect(() => {
    if (!client || !provider || disabled) return;
    let current = true;
    client.modelOptions(provider).then(options => { if (current) setCatalog(options); });
    return () => { current = false; };
  }, [client, provider, disabled]);
  const supported = catalog[model ?? typed];
  const levels = (provider ? efforts[provider] : []).filter(level => !supported?.length || supported.includes(level));
  return <>
    <datalist id={list}>{Object.keys(catalog).map(id => <option key={id} value={id}/>)}</datalist>
    <input name="model" list={list} aria-label={role + ' 模型'} className={control} placeholder={placeholder || '工具默认'}
      value={model} onChange={e => {
        const next = e.target.value;
        setTyped(next);
        onModel?.(next);
        if (effort && catalog[next]?.length && !catalog[next].includes(effort)) onEffort?.('');
      }} disabled={disabled} autoComplete="off" />
    <select key={levels.join()} name="effort" aria-label={role + ' Effort'} className={control}
      value={effort} onChange={e => onEffort?.(e.target.value as Effort)} disabled={disabled}>
      <option value="">默认</option>
      {effort && !levels.includes(effort) && <option value={effort}>{effort}（请核对）</option>}
      {levels.map(level => <option key={level} value={level}>{level}</option>)}
    </select>
  </>;
}

export function Harness({ role, options, value, placeholder, onChange }: {
  role: string; options: Provider[]; value?: Provider | null; placeholder: string;
  onChange: (provider?: Provider) => void;
}) {
  return <select className={control} aria-label={role + ' 工具'} value={value || ''}
    onChange={e => onChange(e.target.value as Provider || undefined)}>
    <option value="">{placeholder}</option>
    {options.map(p => <option key={p} value={p}>{providerName[p]}</option>)}
  </select>;
}
