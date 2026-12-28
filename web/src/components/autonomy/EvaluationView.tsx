import { useMemo, useState } from 'react';
import { ArrowUpRight, Boxes, ChevronRight, Database, FlaskConical } from 'lucide-react';
import type { Reference } from '../../autonomy/resultObservations';
import { groupCells } from '../../autonomy/runs';
import { catalog, describeParams, type GroupEvent } from '../../autonomy/evaluation';
import { formatUnixTime, TASK_STATE_META } from '../../autonomy/lineage';
import type { AutonomyClient } from '../../autonomy/client';
import type { AutonomyIndexResponse, AutonomyNode, MissionSnapshot } from '../../autonomy/types';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { EmptyState, SectionTabs, SelectField } from '../ui/controls';
import { Surface } from '../ui/layers';
import { StatusPill } from '../ui/primitives';
import { metricName } from '../../autonomy/activity';
import { ResultMatrix } from './ResultMatrix';
import './evaluation.css';

interface Props {
  snapshot: MissionSnapshot;
  nodes: AutonomyNode[];
  index: AutonomyIndexResponse;
  client: AutonomyClient|null;
  isDemo: boolean;
  onRun: (id:string)=>void;
  metric:string;
  setMetric:(key:string)=>void;
  onNode: (id:string)=>void;
  onReference: Reference;
}

const sections = [
  {value:'matrix',label:'评测矩阵'}, {value:'groups',label:'实验组'},
  {value:'inputs',label:'评测输入'}, {value:'protocols',label:'基准'},
];

export function EvaluationView({ snapshot,index,nodes,client,isDemo,onRun,onNode,onReference,metric,setMetric }:Props) {
  const data=useMemo(()=>catalog(snapshot),[snapshot]);
  const [page,setPage]=useState('matrix');
  const [details,setDetails]=useState<GroupEvent|null>(null);
  const nodeLabels=new Map(nodes.map(n=>[n.id,n.title]));
  const groups=data.groups.filter(g=>g.body.protocols?.length);
  const frozen = index.preview_plan?.mission===snapshot.mission.id ? index.preview_plan.cells : null;
  const [groupId,setGroupId]=useState(frozen?'current':'scores');
  const group=groups.find(g=>g.id===groupId);
  const historical=useMemo(()=>group?groupCells(snapshot,group):null,[snapshot,group]);
  function inspectGroup(g:GroupEvent){
    setGroupId(g.id);setPage('matrix');setDetails(null);
  }
  const sourceOptions=[
    ...(frozen?[{value:'current',label:'当前基准'}]:[]),
    ...groups.map(g=>({value:g.id,label:g.body.name+' · '+formatUnixTime(g.created)})),
    {value:'scores',label:'逐次评分'},
  ];
  const superseded=new Set(data.protocols.map(p=>p.body.supersedes));
  const isMatrix=page==='matrix';
  const jobs=new Map(snapshot.tasks.map(t=>[t.id,t]));
  const controls=<>
    {sourceOptions.length>1?<SelectField options={sourceOptions} label="矩阵范围" className="min-w-0 max-w-full sm:max-w-60"
      value={groupId} onChange={setGroupId}/>:<span className="text-ink-2">逐次评分</span>}
  </>;
  return <section className="mx-auto grid max-w-[1500px] grid-cols-1 gap-4 p-4 md:p-6" aria-label="评测工作台">
    <div className="flex min-w-0 flex-wrap items-center gap-3">
      <h1 className="mr-auto text-heading-18">评测</h1>
      {isDemo&&<Badge>示例数据</Badge>}
    </div>
    <SectionTabs label="评测视图" value={page} options={sections} onChange={setPage}/>
    {isMatrix&&<>
      <ResultMatrix key={groupId} selectedMetric={metric} setMetric={setMetric} snapshot={snapshot} data={data} nodes={nodes} client={client}
        readOnly={isDemo || !!client?.preview} controls={controls} cells={groupId==='current'?frozen:historical} onRun={onRun} onReference={onReference}/>
      {group&&<p className="text-copy-12 text-ink-3">历史记录仅包含该组实际派发的运行及续跑。</p>}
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
      {!data.inputs.length&&<EmptyState icon={<Database size={19}/>}>还没有评测输入。</EmptyState>}
      {data.inputs.map(({id,body})=><div key={id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-copy-13">
        <Database size={16}/><div className="grid min-w-0 flex-1 gap-1">
          <strong className="truncate font-medium">{body.name} · {body.version}</strong>
          <span className="truncate text-ink-2">{body.artifact?'绑定成果':'固定配置'}　{describeParams(body.params??{})}</span>
        </div>
        <button className="inline-flex max-w-56 items-center gap-1 hover:underline" onClick={()=>onNode(body.node)}>
          <span className="truncate">{nodeLabels.get(body.node)??body.node}</span><ArrowUpRight size={13}/>
        </button>
      </div>)}
    </div>}
    {page==='protocols'&&<div className="min-w-0 divide-y divide-line rounded-lg border border-line bg-surface">
      {!data.protocols.length&&<EmptyState icon={<FlaskConical size={18}/>}>暂无基准</EmptyState>}
      {[...data.protocols].reverse().map(p=><div key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-copy-13">
        <FlaskConical size={15}/><div className="grid min-w-0 flex-1 gap-1">
          <div className="flex items-center gap-2"><strong className="truncate font-medium">{p.body.name}</strong>
            <Badge>{p.body.derived_from?'样本复评':superseded.has(p.id)?'历史版本':p.body.command?'可执行':'仅记录'}</Badge></div>
          <span className="break-words text-ink-2">{[p.body.dataset,p.body.dataset_version,p.body.split,
            Object.keys(p.body.directions).map(metricName).join(' / '),p.body.conditions].filter(Boolean).join(' · ')}</span>
          {p.body.positive_label&&<span className="text-ink-3">正类 · {p.body.positive_label}</span>}
        </div>
      </div>)}
    </div>}
    <Surface sheet title={details?.body.name??'实验组'} open={!!details} onClose={()=>setDetails(null)}>
      {details&&<div className="grid content-start gap-4 overflow-auto p-4 text-copy-13">
        <div className="flex flex-wrap gap-2">
          {!!details.body.protocols?.length&&<Button onClick={()=>inspectGroup(details)}>查看矩阵</Button>}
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
  </section>;
}
