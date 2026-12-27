import { useState } from 'react';
import { ArrowUpRight, Loader2, Terminal } from 'lucide-react';
import type { AgentChat, Provider } from '../../autonomy/types';
import { Button } from '../ui/button';
import { providerName } from './ActionForm';

export type ChatSettings = (provider:Provider, enabled:boolean, launch?:boolean, native?:boolean)=>Promise<AgentChat>;

export function AgentChatLink({chat, onChange, manage=false, onFallback}:{
  chat: AgentChat;
  onChange: ChatSettings;
  manage?: boolean;
  onFallback?: ()=>void;
}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const desktop=chat.provider==='codex';
  const label=desktop?'在 Codex 打开':chat.provider==='claude'?'Claude Code 终端':'agy 终端';
  async function change(open:boolean,launch=open,native=false) {
    setBusy(true);
    setError('');
    try {
      const link=await onChange(chat.provider,open,launch,native);
      if (open && launch && !link.opened) {
        if (!link.id) throw new Error('没有找到目标对话。');
        if (desktop) window.location.assign('codex://threads/'+encodeURIComponent(link.id));
        else if (onFallback) onFallback();
        else setError('未能自动唤起终端，请复制下方命令。');
      }
    } catch (err) {
      setError(err instanceof Error?err.message:'无法打开 '+providerName[chat.provider]+'。');
    } finally {
      setBusy(false);
    }
  }
  const note=error||chat.error;
  if (chat.native) return <span className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap text-copy-13 text-ink-2" role="status">
    <Terminal size={14}/>{chat.provider==='agy'?'agy':'Claude Code'} 原生界面使用中
  </span>;
  return <div className="flex min-w-0 flex-wrap items-center gap-2">
    <Button type="button" size="sm" variant={manage?'default':'outline'} disabled={busy}
      aria-label={label} title={'打开 '+providerName[chat.provider]+' 并同步此目标的对话'} onClick={()=>change(true)}>
      {busy?<Loader2 size={13} className="animate-spin"/>:chat.enabled?
        <span className={'size-1.5 rounded-full '+(chat.error?'bg-orange':'bg-green')} aria-label={chat.error?'正在重连':'正在同步'}/>:
        !desktop&&<Terminal size={14}/>}
      {busy?'连接中…':label}<ArrowUpRight size={13}/>
    </Button>
    {manage&&!desktop&&chat.enabled&&chat.ready&&
      <Button size="sm" variant="outline" disabled={busy} onClick={()=>change(true,true,true)}>原生界面<ArrowUpRight size={13}/></Button>}
    {manage&&chat.enabled&&<Button size="sm" variant="ghost" disabled={busy} onClick={()=>change(false)}>暂停同步</Button>}
    {manage&&!desktop&&!chat.enabled&&<Button size="sm" variant="ghost" disabled={busy} onClick={()=>change(true,false)}>仅启用同步</Button>}
    {note&&<div role="alert" className="basis-full break-words text-copy-12 text-red">{note}</div>}
  </div>;
}
