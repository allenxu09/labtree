import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Boxes, ChevronRight, Database, FlaskConical, History, Play, Plus, RefreshCw } from 'lucide-react';
import { groupCells } from '../../autonomy/runs';
import { catalog, describeParams, recipe, type Benchmark, type GroupEvent } from '../../autonomy/evaluation';
import { formatUnixTime, TASK_STATE_META } from '../../autonomy/lineage';
import type { AutonomyClient } from '../../autonomy/client';
import type { AutonomyCommand, AutonomyIndexResponse, AutonomyNode, BatchCommand, BatchPlan, MissionSnapshot } from '../../autonomy/types';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { EmptyState, SectionTabs, SelectField, Skeleton } from '../ui/controls';
import { Surface } from '../ui/layers';
import { StatusPill } from '../ui/primitives';
import { BatchPlanner } from './BatchPlanner';
import { RegistryForm } from './RegistryForm';
import { ResultMatrix } from './ResultMatrix';
import './evaluation.css';

interface Props {
  snapshot: MissionSnapshot;
  nodes: AutonomyNode[];
  index: AutonomyIndexResponse;
  client: AutonomyClient|null;
  isDemo: boolean;
  onExecute: (cmd:AutonomyCommand,key?:string)=>Promise<{id:string}>;
  onRun: (id:string)=>void;
  onNode: (id:string)=>void;
  onReference: (ids:string[],prompt:string)=>void;
  onStart: ()=>Promise<unknown>;
}

const sections = [
  {value:'matrix',label:'评测矩阵'}, {value:'groups',label:'实验组'},
  {value:'inputs',label:'输入版本'}, {value:'protocols',label:'基准'},
];

function usePlan(client: AutonomyClient|null, snapshot: MissionSnapshot, command: BatchCommand|null) {
  const [update,setUpdate]=useState(0);
  const [result,setResult]=useState<{key:string;plan?:BatchPlan;error?:string}>();
  const key=JSON.stringify(command);
  const mid=snapshot.mission.id;
  const seq=snapshot.events.at(-1)?.seq;
  useEffect(()=>{
    if(!client || !command)return;
    const request=new AbortController();
    const id=window.setTimeout(()=>{
      client.previewBatch(mid,command,request.signal)
        .then(plan=>{if(!request.signal.aborted)setResult({key,plan})})
        .catch(err=>{if(!request.signal.aborted)setResult({key,error:String(err.message||err)})});
    },100);
    return ()=>{window.clearTimeout(id);request.abort()};
  },[client, mid, key, seq, update]);
  return {plan:result?.key===key ? result.plan : null, error:result?.key===key?result.error:null, refresh:()=>setUpdate(v=>v+1)};
}

export function EvaluationView({ snapshot,index,nodes,client,isDemo,onExecute,onRun,onNode,onReference,onStart }:Props) {
  const data=useMemo(()=>catalog(snapshot),[snapshot]);
  const [page,setPage]=useState('matrix');
  const [groupId,setGroupId]=useState('current');
  const [create,setCreate]=useState<{kind:'checkpoint'|'protocol';source?:Benchmark}|null>(null);
  const [initial,setInitial]=useState<BatchCommand|null>(null);
  const [details,setDetails]=useState<GroupEvent|null>(null);
  const [notice,setNotice]=useState('');
  const [starting,setStarting]=useState(false);
  const nodeLabels=new Map(nodes.map(n=>[n.id,n.title]));
  const groups=data.groups.filter(g=>g.body.protocols?.length);
  const last=groups[0]?.body;
  const frozen = index.preview_plan?.mission===snapshot.mission.id ? index.preview_plan.cells : null;
  const canPlan=!!client&&!client.preview&&!isDemo;
  const defaults:BatchCommand={
    op:'batch',name:'批量评测',target:last?.target??Object.keys(index.targets??{})[0]??'local',
    ...(data.inputs.length?{checkpoints:data.inputs.map(e=>e.id)}:{nodes:nodes.map(n=>n.id)}),
    protocols:data.current.map(e=>e.id), seeds:last?.seeds??[42], gpus:last?.gpus??0,
  };
  const group=groups.find(g=>g.id===groupId);
  const auto=(canPlan||!!frozen) && !!data.current.length && (data.inputs.length || nodes.length);
  const command=auto && groupId==='current'?defaults:null;
  const historical=useMemo(()=>group?groupCells(snapshot,group):null,[snapshot,group]);
  const {plan,error,refresh}=usePlan(client,snapshot,page==='matrix'&&!frozen?command:null);
  const preselected=plan?.cells.filter(c=>c.eligible).map(c=>c.key)??[];
  const offline=canPlan&&!index.worker?.running&&snapshot.mission.state==='active'&&snapshot.tasks.some(t=>t.state==='queued');
  const labels={checkpoint:'输入版本',protocol:'基准'};
  function fill(keys:string[]) {
    if(command)setInitial({...command,name:'补跑 · '+command.name.replace(/^补跑 · /,''),only:keys});
  }
  function inspectGroup(g:GroupEvent){
    setGroupId(g.id);setPage('matrix');setDetails(null);
  }
  function openRegistry(kind:'checkpoint'|'protocol',source?:Benchmark){
    setNotice('');setCreate({kind,source});
  }
  const sourceOptions=[
    ...(auto?[{value:'current',label:'当前基准'}]:[]),
    ...groups.map(g=>({value:g.id,label:g.body.name+' · '+formatUnixTime(g.created)})),
    {value:'scores',label:'逐次评分'},
  ];
  const loading=!!command && !plan && !error && !frozen;
  const superseded=new Set(data.protocols.map(p=>p.body.supersedes));
  const isMatrix=page==='matrix';
  const canEdit=canPlan && snapshot.mission.state!=='draft';
  const jobs=new Map(snapshot.tasks.map(t=>[t.id,t]));
  const controls=<>
    {sourceOptions.length>1?<SelectField options={sourceOptions} label="矩阵范围" className="min-w-0 max-w-full sm:max-w-60"
      value={command||group?groupId:'scores'} onChange={setGroupId}/>:<span className="text-ink-2">逐次评分</span>}
    {command&&<span className="max-w-44 truncate text-ink-2" title={command.seeds.join(', ')}>
      {command.target} · {command.seeds.length} 个种子</span>}
    {!frozen&&command&&<Button size="icon" variant="ghost" onClick={refresh} aria-label="刷新计划"><RefreshCw size={14}/></Button>}
    {command&&!!preselected.length&&<Button variant="outline" onClick={()=>fill(preselected)}><Play size={13}/>补齐 {preselected.length} 项</Button>}
    {group&&canEdit&&<Button size="sm" variant="outline" onClick={()=>setInitial(recipe(group))}><History size={14}/>复用计划</Button>}
  </>;
  return <section className="mx-auto grid max-w-[1500px] grid-cols-1 gap-4 p-4 md:p-6" aria-label="评测工作台">
    <div className="flex min-w-0 flex-wrap items-center gap-3">
      <h1 className="text-heading-18">评测</h1>
      <span title={snapshot.mission.spec.goal} className="min-w-0 flex-1 truncate text-copy-13 text-ink-2">{snapshot.mission.spec.goal}</span>
      {isDemo?<Badge>示例数据</Badge>:client?.preview?null:page==='inputs'||page==='protocols'?
        <Button disabled={!canEdit} onClick={()=>openRegistry(page==='inputs'?'checkpoint':'protocol')}><Plus size={14}/>登记{page==='inputs'?'输入版本':'基准'}</Button>
        :<Button disabled={!canEdit} onClick={()=>setInitial(defaults)}><Plus size={14}/>新建实验组</Button>}
    </div>
    <SectionTabs label="评测视图" value={page} options={sections} onChange={p=>{setPage(p);setNotice('')}}/>
    {notice&&<p className="text-copy-13 text-ink-2" role="status">{notice}</p>}
    {offline&&<div className="flex flex-wrap items-center gap-3 text-copy-13">
      <span className="text-orange">调度器未启动，任务已排队。启动将处理该项目中所有活跃目标的队列。</span>
      <Button size="sm" variant="outline" disabled={starting} onClick={async()=>{
        setStarting(true);try{await onStart()}catch(e){setNotice(String(e))}finally{setStarting(false)}
      }}><Play size={13}/>启动项目队列</Button>
    </div>}
    {isMatrix&&<>
      {(loading||error||(!command&&!group&&!data.scores.size))&&<div className="flex flex-wrap items-center gap-2 text-copy-13">{controls}</div>}
      {loading?<div className="grid gap-3 rounded-lg border border-line bg-surface p-5" aria-label="读取评测"><Skeleton/><Skeleton/><Skeleton/></div>:
      error?<p className="break-words text-copy-13 text-red" role="alert">{error}</p>:
      !command&&!group&&!data.scores.size?<EmptyState icon={<FlaskConical size={19}/>} action={canEdit&&
        <Button variant="outline" onClick={()=>data.current.length?setInitial(defaults):openRegistry('protocol')}>{data.current.length?'配置实验组':'登记第一个基准'}</Button>}>
        {isDemo?'该目标还没有评分。':data.current.length?'选择方案和随机种子，预览首批任务。':'先登记可执行的评测基准，或导入已有评分。'}
      </EmptyState>:
      <ResultMatrix key={groupId} snapshot={snapshot} data={data} nodes={nodes} client={client}
        controls={controls} cells={historical??(command?frozen??plan?.cells??null:null)} onRun={onRun} onPlan={canPlan&&command?fill:undefined} onReference={onReference}/>}
      {group&&<p className="text-copy-12 text-ink-3">历史记录仅包含该组实际派发的运行及续跑。当前基准会重新检查版本和文件。</p>}
      {!!plan?.blocked&&<p className="text-copy-13 text-orange">{plan.blocked}</p>}
    </>}
    {page==='groups'&&<div className="min-w-0 divide-y divide-line rounded-lg border border-line bg-surface">
      {!data.groups.length&&<EmptyState icon={<Boxes size={18}/>}>还没有批量派发记录</EmptyState>}
      {data.groups.map(g=>{
        const members=g.body.members.map(m=>jobs.get(m.task));
        const n=members.filter(j=>j?.state==='done').length;
        return <button key={g.id} className="flex w-full items-center gap-3 px-4 py-3 text-left text-copy-13 hover:bg-hover" onClick={()=>setDetails(g)}>
          <Boxes size={16}/><span className="flex min-w-0 flex-1 flex-col gap-1"><span className="truncate font-medium">{g.body.name}</span>
          <span className="truncate text-ink-3">{g.body.target} · {g.body.seeds.length} 个种子 · {formatUnixTime(g.created)}</span></span>
          <span className="tabular-nums">{n} / {members.length} 已完成</span><ChevronRight size={14}/>
        </button>
      })}
    </div>}
    {page==='inputs'&&<div className="min-w-0 divide-y divide-line rounded-lg border border-line bg-surface">
      {!data.inputs.length&&<EmptyState icon={<Database size={19}/>}>还没有输入版本。可以登记已有模型、算法或参数配置。</EmptyState>}
      {data.inputs.map(({id,body})=><div key={id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-copy-13">
        <Database size={16}/><div className="grid min-w-0 flex-1 gap-1">
          <strong className="truncate font-medium">{body.name} · {body.version}</strong>
          <span className="truncate text-ink-2">{body.artifact?'绑定成果':'固定配置'}　{describeParams(body.params??{})}</span>
        </div>
        <button className="inline-flex max-w-56 items-center gap-1 hover:underline" onClick={()=>onNode(body.node)}>
          <span className="truncate">{nodeLabels.get(body.node)??body.node}</span><ArrowUpRight size={13}/>
        </button>
        {canEdit&&<Button variant="outline" size="sm" onClick={()=>setInitial({...defaults,checkpoints:[id]})}>追加评测</Button>}
      </div>)}
    </div>}
    {page==='protocols'&&<div className="min-w-0 divide-y divide-line rounded-lg border border-line bg-surface">
      {!data.protocols.length&&<EmptyState icon={<FlaskConical size={18}/>}>暂无基准</EmptyState>}
      {[...data.protocols].reverse().map(p=><div key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-copy-13">
        <FlaskConical size={15}/><div className="grid min-w-0 flex-1 gap-1">
          <div className="flex items-center gap-2"><strong className="truncate font-medium">{p.body.name}</strong>
            <Badge>{superseded.has(p.id)?'历史版本':p.body.command?'可执行':'仅记录'}</Badge></div>
          <span className="break-words text-ink-2">{[p.body.dataset,p.body.dataset_version,p.body.split,
            Object.keys(p.body.directions).join(' / '),p.body.conditions].filter(Boolean).join(' · ')}</span>
          {p.body.command&&<code className="truncate text-copy-12 text-ink-3">{p.body.command} → {p.body.evaluator}</code>}
        </div>
        {canEdit&&!superseded.has(p.id)&&<Button size="sm" variant="outline" onClick={()=>openRegistry('protocol',p)}>新版本</Button>}
      </div>)}
    </div>}
    <Surface sheet title={details?.body.name??'实验组'} open={!!details} onClose={()=>setDetails(null)}>
      {details&&<div className="grid content-start gap-4 overflow-auto p-4 text-copy-13">
        <div className="flex flex-wrap gap-2">
          {!!details.body.protocols?.length&&<Button onClick={()=>inspectGroup(details)}>查看矩阵</Button>}
          {canEdit&&<Button variant="outline" onClick={()=>{setInitial(recipe(details));setDetails(null)}}><History size={14}/>复用计划</Button>}
        </div>
        {details.body.members.map(m=>{
          const job=jobs.get(m.task);
          return job&&<button key={m.task} className="flex min-w-0 items-center gap-2 border-t border-line pt-3 text-left" onClick={()=>onRun(m.task)}>
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate">{nodeLabels.get(m.node)??m.node} · Seed {m.seed}</span>
              <span className="truncate text-ink-3">{data.protocols.find(p=>p.id===m.protocol)?.body.name??String(job.request.command)} {describeParams(m.variant)}</span>
            </span>
            <StatusPill tone={TASK_STATE_META[job.state].tone}>{TASK_STATE_META[job.state].label}</StatusPill><ChevronRight size={15}/>
          </button>;
        })}
      </div>}
    </Surface>
    {client&&initial&&<BatchPlanner client={client} index={index} nodes={nodes} snapshot={snapshot}
      initial={initial} onClose={()=>setInitial(null)} onExecute={onExecute}
      onCreated={(cmd,id)=>{
        setInitial(null);setNotice('已派发 '+(cmd.only?.length??'')+' 项运行');
        if(cmd.protocols?.length){ setGroupId(initial.only && groupId==='current'?'current':id);setPage('matrix') } else setPage('groups');
      }}/>}
    {create&&<RegistryForm {...create} snapshot={snapshot} nodes={nodes} index={index}
      onClose={()=>setCreate(null)} onExecute={onExecute} onCreated={()=>{
        setNotice(labels[create.kind]+'已登记');setCreate(null);setGroupId('current');
        setPage(create.kind==='protocol'?'protocols':'inputs');
      }}/>}
  </section>;
}
