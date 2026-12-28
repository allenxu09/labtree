import { SelectField } from '../ui/controls';
import { useEffect, useId, useState } from 'react';
import { ChevronDown, RefreshCw } from 'lucide-react';
import type { AutonomyClient, ModelCatalog } from '../../autonomy/client';
import type { Effort, Provider } from '../../autonomy/types';
import { control, providerName } from './ActionForm';

const manualId = 'manual input';
const efforts: Record<Provider, Effort[]> = {
  codex: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  agy: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
};

export function ModelControls({ client, role, provider, model, effort, onModel, onEffort, disabled, placeholder, showEffort = true }: {
  client: AutonomyClient | null;
  role: string;
  provider?: Provider;
  model?: string;
  effort?: Effort;
  onModel?: (value: string) => void;
  onEffort?: (value: Effort) => void;
  disabled?: boolean;
  showEffort?: boolean;
  placeholder?: string;
}) {
  const list = useId();
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [typed, setTyped] = useState('');
  const [taskEffort, setTaskEffort] = useState<Effort>('');
  const [manual, setManual] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!client || !provider || disabled) return;
    let current = true;
    client.modelOptions(provider).then(options => { if (current) setCatalog(options); });
    return () => { current = false; };
  }, [client, provider, disabled, reload]);

  const agy = provider === 'agy';
  const selected = model ?? typed;
  const level = effort ?? taskEffort;
  const names = catalog?.names ?? {};
  const ids = Object.keys(catalog?.levels ?? {});
  const loading = !!(agy && client && !catalog && !disabled);
  const inherited = agy && placeholder && names[placeholder] ? placeholder : '';
  const fallback = loading ? '读取模型…' : inherited ? '默认 · ' + names[inherited] : placeholder || '工具默认';
  const supported = catalog?.levels[selected || inherited];
  const levels = (provider ? efforts[provider] : []).filter(item =>
    !supported || (!agy && !supported.length) || supported.includes(item));
  function chooseLevel(next: Effort) {
    setTaskEffort(next);
    onEffort?.(next);
  }
  function chooseModel(next: string) {
    setTyped(next);
    onModel?.(next);
    const allowed = catalog?.levels[next || inherited];
    if (level && allowed && (agy || allowed.length) && !allowed.includes(level)) chooseLevel('');
  }

  const input = <input name="model" list={agy ? undefined : list} aria-label={role + ' 模型'}
    className={control} placeholder={fallback} value={selected} onChange={e=>chooseModel(e.target.value)}
    disabled={disabled} autoComplete="off" autoFocus={manual}/>;
  return <>
    {agy ? !manual && (loading || ids.length>0) ? (
      <div className="min-w-0" title={catalog?.source==='local' ? '模型列表来自本机 agy' : undefined}>
        <SelectField label={role+' 模型'} variant="field" name="model" value={selected}
          className="[&>span:first-child]:whitespace-normal [&>span:first-child]:break-words"
          disabled={disabled || loading} onChange={id=>id===manualId ? setManual(true) : chooseModel(id)}
          options={[
            {value:'',label:fallback},
            ...(selected && !ids.includes(selected) ? [{value:selected,label:selected}] : []),
            ...ids.map(value=>({value,label:names[value] || value})),
            {value:manualId,label:'手动输入模型 ID'},
          ]}/>
      </div>
    ) : (
      <div className="flex min-w-0 items-center gap-1">
        {input}
        {client && !disabled && <button type="button" className="lt-icon shrink-0"
          aria-label={manual?'返回模型列表':'重新读取模型'} title={manual?'返回模型列表':'重新读取模型'}
          onClick={()=>{
            if (manual) setManual(false);
            else {setCatalog(null);setReload(value=>value+1)}
          }}>
          {manual ? <ChevronDown size={15}/> : <RefreshCw size={15}/>}
        </button>}
      </div>
    ) : <>
      <datalist id={list}>{ids.map(id => <option key={id} value={id}/>)}</datalist>
      {input}
    </>}
    {showEffort && <SelectField<Effort> name="effort" label={role + ' Effort'} variant="field"
      value={level} onChange={chooseLevel} disabled={disabled || loading || (agy && !levels.length && !level)} options={[
        {value:'',label:'默认'},
        ...(level && !levels.includes(level) ? [{value:level,label:level+'（请核对）'}] : []),
        ...levels.map(value=>({value,label:value})),
      ]}/>}
  </>;
}

export function Harness({ role, options, value, placeholder, onChange }: {
  role: string; options: Provider[]; value?: Provider | null; placeholder: string;
  onChange: (provider?: Provider) => void;
}) {
  return <SelectField<Provider|''> variant="field" label={role+' 工具'} value={value||''} onChange={v=>onChange(v||undefined)}
    options={[{value:'',label:placeholder},...options.map(p=>({value:p,label:providerName[p]}))]}/>;
}
