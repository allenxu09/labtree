import { useEffect, useRef } from 'react';
import type { Observation } from '../lib/observation';
import type { Conversations } from './useConversations';
import { createIdempotencyKey } from './client';

// Project views outlive the drawer. Only linked sessions also get a thread-scoped copy.
export function useVisibleObservation(chats:Conversations,item?:Observation) {
  const {snapshot,client}=chats;
  const thread=snapshot?.thread;
  const link=snapshot?.agent_chat;
  const channel=thread?.channel;
  const enabled=chats.index.native_agent&&!snapshot?.mission.spec.ideas_only&&link?.enabled&&
    thread?.mode!=='review'&&thread?.mode!=='fresh';
  const tab=useRef('');
  const pending=useRef(Promise.resolve());
  // Repeated GETs may construct an equivalent view with a new timestamp.
  const key=item&&JSON.stringify({...item,observedAt:undefined});
  useEffect(()=>{
    if(!client||client.preview||!item)return;
    if(!['chart','comparison','experiment','version'].includes(item.kind))return;
    if(!tab.current)tab.current=createIdempotencyKey('view');
    const id=tab.current;
    const target=enabled&&thread?.id&&link?.id?{tab:id,thread:thread.id,link:link.id}:null;
    const publish=(view:Observation|null)=>{
      pending.current=pending.current.then(async ()=>{
        await Promise.allSettled([
          client.showActiveView(id,view),
          target&&channel&&client.showView(channel,target,view),
        ]);
      });
    };
    const show=()=>{ if(!document.hidden)publish(item) };
    const clear=()=>publish(null);
    show();
    const refresh=window.setInterval(show,120_000);
    document.addEventListener('visibilitychange',show);
    window.addEventListener('pagehide',clear);
    return ()=>{
      window.clearInterval(refresh);
      document.removeEventListener('visibilitychange',show);
      window.removeEventListener('pagehide',clear);
      clear();
    };
  },[enabled,client,thread?.id,channel,link?.id,key]);
}
