import { useState } from 'react';
import { ArrowUpRight, Loader2, Terminal } from 'lucide-react';
import type { AgentChat, Provider } from '../../autonomy/types';
import { observationText, type Observation } from '../../lib/observation';
import { Button } from '../ui/button';
import { providerName } from './ActionForm';

export type ChatSettings = (provider:Provider, enabled:boolean, launch?:boolean, native?:boolean, observation?:string)=>Promise<AgentChat>;
export type NativeHandoff = { item:Observation; save:()=>Promise<string> };

export function AgentChatLink({chat, onChange, manage=false, onFallback, handoff, disabled}:{
  chat: AgentChat;
  onChange: ChatSettings;
  manage?: boolean;
  onFallback?: (observation?:string)=>void;
  handoff?: NativeHandoff;
  disabled?: boolean;
}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const desktop=chat.provider==='codex';
  const direct=!desktop&&!manage&&!!chat.ready;
  const copyFirst=chat.provider==='agy'&&!chat.auto_view&&!!handoff;
  const name=chat.provider==='claude'?'Claude Code':'agy';
  const label=desktop?'在 Codex 打开':direct&&copyFirst?'复制并打开 agy':direct?'在 '+name+' 打开':name+' 同步终端';
  const [note,setNote]=useState('');
  async function change(open:boolean,launch=open,native=false) {
    setBusy(true);
    setError('');
    setNote('');
    try {
      if(native&&copyFirst&&handoff){
        try {
          await navigator.clipboard.writeText('LabTree 观察（仅供参考）\n'+observationText(handoff.item));
        } catch {
          setError('剪贴板不可用。请展开观察手动复制，或用同步终端。');
          return;
        }
      }
      const observation=open&&launch&&handoff?await handoff.save():undefined;
      const link=await onChange(chat.provider,open,launch,native,observation);
      if(native&&copyFirst)setNote('已复制观察，在 agy 粘贴后提问。');
      else if(native&&chat.auto_view)setNote('提问时读取当前画面，未自动发送。');
      else if(observation)setNote('已附上观察，尚未发送问题。');
      if (open && launch && !link.opened) {
        if (!link.id) throw new Error('没有找到这条对话。');
        if (desktop) window.location.assign('codex://threads/'+encodeURIComponent(link.id));
        else if (onFallback) onFallback(observation);
        else setError('未能自动唤起终端，请复制下方命令。');
      }
    } catch (err) {
      setError(err instanceof Error?err.message:'无法打开 '+providerName[chat.provider]+'。');
    } finally {
      setBusy(false);
    }
  }
  const problem=error||chat.error;
  if (chat.native) return <span className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap text-copy-13 text-ink-2" role="status">
    <Terminal size={14}/>{chat.provider==='agy'?'agy':'Claude Code'} 原生界面使用中
  </span>;
  return <div className="flex min-w-0 flex-wrap items-center gap-2">
    <Button type="button" size="sm" variant={manage?'default':'outline'} disabled={disabled||busy}
      aria-label={label} title={direct&&copyFirst?'复制本次观察，打开同一会话后手动粘贴。草稿不会发送。':
        direct&&chat.auto_view?'通过临时项目钩子同步当前画面，退出原生会话后清除。不发送草稿。':
        handoff?'带上这份观察，不发送草稿':'打开 '+providerName[chat.provider]+' 并同步这条对话'} onClick={()=>change(true,true,direct)}>
      {busy?<Loader2 size={13} className="animate-spin"/>:chat.enabled?
        <span className={'size-1.5 rounded-full '+(chat.error?'bg-orange':'bg-green')} aria-label={chat.error?'正在重连':'正在同步'}/>:
        !desktop&&<Terminal size={14}/>}
      {busy?'连接中…':label}<ArrowUpRight size={13}/>
    </Button>
    {manage&&!desktop&&chat.ready&&
      <Button size="sm" variant="outline" disabled={busy} onClick={()=>change(true,true,true)}>{copyFirst?'复制并打开 agy':'原生界面'}<ArrowUpRight size={13}/></Button>}
    {manage&&chat.enabled&&<Button size="sm" variant="ghost" disabled={busy} onClick={()=>change(false)}>暂停同步</Button>}
    {manage&&!desktop&&!chat.enabled&&<Button size="sm" variant="ghost" disabled={busy} onClick={()=>change(true,false)}>仅启用同步</Button>}
    {problem?<div role="alert" className="basis-full break-words text-copy-12 text-red">{problem}</div>:
      note&&<div role="status" className="basis-full text-copy-12 text-ink-2">{note}</div>}
  </div>;
}
