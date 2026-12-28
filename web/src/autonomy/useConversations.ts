import { useEffect, useRef, useState } from 'react';
import { createIdempotencyKey } from './client';
import type { AutonomyCommand, Conversation, ConversationChange, MissionSnapshot, Provider, WorkerRules } from './types';
import type { useAutonomy } from './useAutonomy';
import { parseLocation } from '../lib/router';

export function useConversations(a:ReturnType<typeof useAutonomy>, key:string) {
  const {index,client}=a;
  const enabled=!!client&&!client.preview&&!!index.conversations;
  const threads=index.conversations ?? [];
  const storageKey='labtree:chat:'+key;
  const [choice,setChoice]=useState<{key:string;id:string}>();
  const preferred=useRef(parseLocation());
  const [data,setData]=useState<MissionSnapshot|null>(null);
  const [error,setError]=useState('');
  const [revision,reload]=useState(0);
  const [mode,show]=useState<'list'|'new'|'edit'|'switch'|'work'|'rules'|null>(null);
  const [displayTask,inspect]=useState<string|null>(null);
  const projectId=index.project_chat?.id;
  const source=preferred.current;
  const requested=source.threadId || (source.tab==='goal'?source.goalId:null);
  const active=threads.filter(t=>!t.archived);
  let saved='';
  if(choice?.key!==key)try{saved=sessionStorage.getItem(storageKey)||localStorage.getItem(storageKey)||''}catch{}
  const selected=choice?.key===key?choice.id:requested||saved;
  const selectedThread=active.find(t=>t.id===selected);
  const missing=!!selected&&!selectedThread&&!!(requested||choice?.key===key);
  const current=missing?undefined:selectedThread??active.find(t=>!t.empty)??active.find(t=>t.id===projectId);
  const channel=current?.channel;
  const scope=useRef(key);
  scope.current=key;
  const select=(id:string)=>{
    setChoice({key,id});
    setError('');
    show(null);
    inspect(null);
  };
  useEffect(()=>{
    if(!enabled||!current||!key)return;
    preferred.current={...preferred.current,threadId:null,goalId:null};
    if(choice?.key!==key||choice.id!==current.id)setChoice({key,id:current.id});
    try{sessionStorage.setItem(storageKey,current.id);localStorage.setItem(storageKey,current.id)}catch{}
  },[key,current?.id,enabled]);
  useEffect(()=>{
    if(!enabled||!client||!current){setData(null);return}
    let valid=true;
    client.conversation(current.id).then(snapshot=>{
      if(valid){setData(snapshot);setError('')}
    },reason=>{if(valid)setError(reason.message)});
    return ()=>{valid=false};
  },[client,enabled,key,channel,current?.changed,index,revision]);
  useEffect(()=>{show(null);inspect(null);setError('')},[key]);
  const snapshot=enabled?(data?.mission.id===channel&&data?.thread?.id===current?.id?data:null):a.snapshot;

  async function change(input:ConversationChange, item?:Conversation) {
    if(!client||!enabled)throw new Error('请先连接本机工作台。');
    const target=['new','promote'].includes(input.action)?undefined:item??current;
    const updated=await client.changeConversation(target?.id,{...input,channel:target?.channel});
    if(key!==scope.current)return;
    await a.refreshLive();
    if(key!==scope.current)return;
    if(input.archived){
      if(updated.id===current?.id)select(active.find(c=>c.id!==updated.id)?.id??'');
    }else if(input.pinned===undefined&&(!target||target.id===current?.id||input.action==='fork'||input.archived===false))select(updated.id);
    reload(n=>n+1);
  }

  async function send(command:AutonomyCommand) {
    if(!enabled)return a.executeAction(command);
    if(!client || !current || !snapshot)throw new Error('对话已切换，请重新选择。');
    const result=await client.postAction(current.channel,command.op==='lead'?{...command,thread:current.id}:command,createIdempotencyKey(command.op));
    await a.refreshLive();
    reload(n=>n+1);
    return result;
  }

  const receiver=a.activeMissionId&&current?.goals.includes(a.activeMissionId)?current:undefined;
  async function dispatch(command:AutonomyCommand){
    if(!enabled||!receiver||!client||!a.activeMissionId||!['sample','dispatch'].includes(command.op))return a.executeAction(command);
    const result=await client.postAction(a.activeMissionId,command,createIdempotencyKey(command.op),receiver);
    await a.refreshLive();
    return result;
  }

  async function control(goal:string,command:AutonomyCommand){
    if(!client || !enabled)throw new Error('请连接工作台。');
    await client.postAction(goal,command,createIdempotencyKey(command.op));
    await a.refreshLive();
    reload(n=>n+1);
  }

  async function setRules(rules:WorkerRules){
    if(!client || !enabled)throw new Error('请连接工作台。');
    await client.setRules(rules);
    await a.refreshLive();
    show(null);
  }

  async function link(provider:Provider, enabledLink:boolean, launch=true,native=false,observation?:string){
    if(!enabled)return a.configureChat(provider,enabledLink,launch,native);
    if(!client||!channel)throw new Error('先选择对话。');
    const state=await client.configureChat(channel,provider,enabledLink,launch,native,observation);
    reload(n=>n+1);
    return state;
  }

  return {enabled,threads:threads.filter(t=>!t.empty || t.id===current?.id),current,snapshot,error:missing?'对话已归档或不可用，请重新选择。':error,select,change,send,link,mode,show,displayTask,inspect,client,index,control,setRules,dispatch,receiver};
}

export type Conversations=ReturnType<typeof useConversations>;
