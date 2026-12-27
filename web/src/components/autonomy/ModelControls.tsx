import { SelectField } from '../ui/controls';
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
    <SelectField<Effort> key={levels.join()} name="effort" label={role + ' Effort'} variant="field"
      value={effort} onChange={onEffort} disabled={disabled} options={[
        {value:'',label:'默认'},
        ...(effort && !levels.includes(effort) ? [{value:effort,label:effort+'（请核对）'}] : []),
        ...levels.map(value=>({value,label:value})),
      ]}/>
  </>;
}

export function Harness({ role, options, value, placeholder, onChange }: {
  role: string; options: Provider[]; value?: Provider | null; placeholder: string;
  onChange: (provider?: Provider) => void;
}) {
  return <SelectField<Provider|''> variant="field" label={role+' 工具'} value={value||''} onChange={v=>onChange(v||undefined)}
    options={[{value:'',label:placeholder},...options.map(p=>({value:p,label:providerName[p]}))]}/>;
}
