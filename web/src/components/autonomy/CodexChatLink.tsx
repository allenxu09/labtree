import { useState } from 'react';
import { ArrowUpRight, Loader2 } from 'lucide-react';
import type { CodexChat } from '../../autonomy/types';
import { Button } from '../ui/button';

export type ChatSettings = (enabled:boolean)=>Promise<CodexChat>;

export function CodexChatLink({ chat, onChange, manage = false }: {
  chat: CodexChat;
  onChange: ChatSettings;
  manage?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function change(open:boolean) {
    setBusy(true);
    setError('');
    try {
      const link = await onChange(open);
      if (open && !link.opened) {
        if (!link.id) throw new Error('没有找到目标对话。');
        window.location.assign('codex://threads/'+encodeURIComponent(link.id));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法打开 Codex。');
    } finally {
      setBusy(false);
    }
  }
  const note = error || chat.error;
  return <div className="flex min-w-0 flex-wrap items-center gap-2">
    <Button type="button" size="sm" variant={manage?'default':'outline'} disabled={busy}
      aria-label="在 Codex 打开" title="打开本目标的专属对话并同步消息，子任务保持独立" onClick={()=>change(true)}>
      {busy?<Loader2 size={13} className="animate-spin"/>:chat.enabled&&
        <span className={'size-1.5 rounded-full '+(chat.error?'bg-orange':'bg-green')} aria-label={chat.error?'正在重连':'正在同步'}/>}
      {busy?'连接中…':'在 Codex 打开'}<ArrowUpRight size={13}/>
    </Button>
    {manage && chat.enabled && <Button size="sm" variant="ghost" disabled={busy} onClick={()=>change(false)}>暂停同步</Button>}
    {note&&<div role="alert" className="basis-full break-words text-copy-12 text-red">{note}</div>}
  </div>;
}
