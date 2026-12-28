import { useEffect, useRef } from 'react';
import type { Observation } from '../lib/observation';
import type { Conversations } from './useConversations';
import { createIdempotencyKey } from './client';

// A native session can outlive the browser sheet. Share only public measurements after
// the user linked that specific session. Looking at a chart never creates a task.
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
    if(!enabled||!client||!thread?.id||!channel||!link?.id||!item)return;
    if(!['chart','comparison','experiment','version'].includes(item.kind))return;
    if(!tab.current)tab.current=createIdempotencyKey('view');
    const target={tab:tab.current,thread:thread.id,link:link.id};
    const publish=(view:Observation|null)=>{
      pending.current=pending.current.then(()=>client.showView(channel,target,view)).catch(()=>{});
    };
    const show=()=>{ if(!document.hidden)publish(item) };
    show();
    document.addEventListener('visibilitychange',show);
    return ()=>{
      document.removeEventListener('visibilitychange',show);
      publish(null);
    };
  },[enabled,client,thread?.id,channel,link?.id,key]);
}
