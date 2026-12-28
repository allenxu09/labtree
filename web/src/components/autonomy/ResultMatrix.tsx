import { useMemo, useState, type ReactNode } from 'react';
import { flexRender, getCoreRowModel, getSortedRowModel, useReactTable, type ColumnDef, type SortingState } from '@tanstack/react-table';
import { ArrowDown, ArrowRight, ArrowUp, ArrowUpDown, ChevronRight, Download, FileSpreadsheet, FileText, GitCompare, Table2 } from 'lucide-react';
import { type Catalog, type Entry, type MatrixColumn, type MatrixRow, type Measurement,
  buildMatrix, matrixMetrics, comparable, delta, exportMatrix, formatDelta, formatEstimate, measureText } from '../../autonomy/evaluation';
import { metricName } from '../../autonomy/activity';
import { TASK_STATE_META } from '../../autonomy/lineage';
import type { AutonomyClient } from '../../autonomy/client';
import type { AutonomyNode, BatchCell, MissionSnapshot } from '../../autonomy/types';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { EmptyState, SelectField } from '../ui/controls';
import { ActionMenu, Surface } from '../ui/layers';
import { StatusPill } from '../ui/primitives';
import { matrixObservation, type Reference, type SampleSource } from '../../autonomy/resultObservations';
import { ObservationActions } from '../ObservationActions';
import { SampleComparison } from './SampleComparison';

type Props = {
  snapshot: MissionSnapshot; client: AutonomyClient|null; nodes: AutonomyNode[]; data: Catalog;
  selectedMetric:string; setMetric:(key:string)=>void;
  controls: ReactNode; cells: BatchCell[]|null; onRun:(id:string)=>void; onPlan?:(keys:string[])=>void;
  onReference: Reference; readOnly: boolean;
};
const sourceNames: Record<string,string>={human:'人工',agent:'Agent',evaluator:'评测器',program:'自动'};

function stateOf(entry: Entry) {
  if (entry.state==='missing') return {label:'待评测',tone:'neutral' as const};
  if (entry.state==='invalid') return {label:'证据失效',tone:'orange' as const};
  return TASK_STATE_META[entry.state];
}

function measurementStatus(cell:Measurement) {
  const failed = cell.entries.find(e=>e.state==='failed'||e.state==='invalid'||e.state==='unknown');
  if (failed) return stateOf(failed);
  const pending=cell.entries.find(e=>e.state!=='done');
  return pending ? stateOf(pending) : {label:'未上报',tone:'neutral' as const};
}

function MeasurementCell({cell,col,metric,base,open}:{
  cell?:Measurement; col:MatrixColumn; metric:string; base?:Measurement; open:()=>void;
}) {
  if(!cell)return <span className="text-ink-3">—</span>;
  const change=delta(cell,base);
  const rank=cell.mean!==null && comparable(cell) ? col.ranks.indexOf(cell.mean):-1;
  const state=measurementStatus(cell);
  const partial=cell.count>0 && cell.count<cell.expected;
  const missed=cell.entries.some(e=>e.score?.body.passes===false);
  return <button onClick={open} className="flex min-h-12 w-full flex-col items-end justify-center gap-0.5 rounded-md px-2 py-1.5 hover:bg-hover">
    {cell.mean===null ? <StatusPill tone={state.tone} dot={state.tone!=='neutral'}>{state.label}</StatusPill> :
      <span className="whitespace-nowrap">
        <span className={cn(rank===0 && 'font-semibold text-green',rank===1 && 'underline underline-offset-4 decoration-line-strong')}>
          {formatEstimate(metric,cell.mean)}
        </span>
        {cell.deviation!==null && <span className="text-copy-12 text-ink-3"> ± {formatEstimate(metric,cell.deviation)}</span>}
      </span>}
    {partial||missed ? <span className="text-copy-12 text-orange">{partial?cell.count+'/'+cell.expected+' 已测':'未过门槛'}</span>
    : change!=null && <span className={cn('text-copy-12',change===0?'text-ink-3':(col.protocol.body.directions[metric]==='min'?change<0:change>0)?'text-green':'text-orange')}>
      {formatDelta(metric,change)}
    </span>}
  </button>;
}

function exportFile(rows:MatrixRow[],columns:MatrixColumn[],metric:string,format:'csv'|'md'|'tex'){
  const url=URL.createObjectURL(new Blob([exportMatrix(rows, columns, metric, format)],{type:'text/plain;charset=utf-8'}));
  const a=document.createElement('a');
  a.href=url; a.download='labtree-'+metric+'.'+format; a.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export function ResultMatrix({snapshot,nodes,client,data,cells,controls,onRun,onPlan,onReference,readOnly,selectedMetric,setMetric}:Props){
  const [baseId,setBaseId]=useState('');
  const [selection,setSelection]=useState<{row:string;column:string}|null>(null);
  const [pair,setPair]=useState<{left:SampleSource;right?:SampleSource}|null>(null);
  const [sorting,setSorting]=useState<SortingState>([]);
  const metrics=useMemo(()=>matrixMetrics(data,cells),[data,cells]);
  const metric=metrics.includes(selectedMetric)?selectedMetric:metrics[0]??'';
  const {rows,columns}=useMemo(()=>buildMatrix(data,nodes,metric,cells),[data,nodes,metric,cells]);
  const baseline=rows.find(r=>r.id===baseId);
  const row=rows.find(r=>r.id===selection?.row);
  const col=columns.find(c=>c.id===selection?.column);
  const current=row && col && row.cells.get(col.id);
  const item = row && col && matrixObservation(row,col,metric,baseline);
  const available=current?.entries.filter(e=>e.eligible).map(e=>e.key)??[];
  const tableColumns=useMemo<ColumnDef<MatrixRow>[]>(()=>[
    {id:'version',header:'方案版本',accessorFn:r=>r.title,
      cell:({row:{original:r}})=><div className="grid gap-0.5 text-left">
        <span className="truncate font-medium" title={r.title}>{r.title}</span>
        {r.detail&&<span className="truncate text-copy-12 text-ink-3" title={r.detail}>{r.detail}</span>}
      </div>},
    ...columns.map((c):ColumnDef<MatrixRow>=>({
      id:c.id,sortUndefined:'last',sortDescFirst:c.protocol.body.directions[metric]==='max',
      accessorFn:r=>r.cells.get(c.id)?.mean??undefined,
      header:()=> <div className="min-w-0 text-right">
        <div className="truncate" title={c.label}>{c.label} {c.protocol.body.directions[metric]==='min'?'↓':'↑'}</div>
        <div className="truncate text-copy-12 font-normal text-ink-3" title={c.protocol.id}>
          {[c.protocol.body.dataset_version,c.protocol.body.split,sourceNames[c.origin]||c.origin].filter(Boolean).join(' · ')}
        </div>
      </div>,
      cell:({row:{original:r}})=><MeasurementCell cell={r.cells.get(c.id)} col={c} metric={metric} base={baseline?.cells.get(c.id)}
        open={()=>setSelection({row:r.id,column:c.id})}/>,
    })),
  ],[columns,baseline,metric]);
  const table=useReactTable({data:rows,columns:tableColumns,state:{sorting},onSortingChange:setSorting,
    getCoreRowModel:getCoreRowModel(),getSortedRowModel:getSortedRowModel(),getRowId:r=>r.id});
  if(!columns.length)return <><div className="flex flex-wrap items-center gap-2">{controls}</div><EmptyState icon={<Table2 size={20}/>}>暂无可比较的评分</EmptyState></>;
  const done=rows.reduce((n,r)=>n+[...r.cells.values()].reduce((s,c)=>s+c.count,0),0);
  const total=rows.reduce((n,r)=>n+[...r.cells.values()].reduce((s,c)=>s+c.entries.length,0),0);
  const download=(format:'md'|'csv'|'tex')=>exportFile(table.getRowModel().rows.map(r=>r.original),columns,metric,format);
  return <>
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-copy-13">
      {controls}
      <SelectField label="评测指标" value={metric} options={metrics.map(m=>({value:m,label:metricName(m)}))} onChange={m=>{setMetric(m);setSorting([])}}/>
      {cells&&<SelectField label="对照基线" className="max-w-60" value={baseline?.id??''}
        options={[{value:'',label:'选择基线'},...rows.map(r=>({value:r.id,label:r.title+' '+r.detail}))]} onChange={setBaseId}/>}
      <span className="ml-auto text-copy-13 text-ink-2 tabular-nums" role="status">
        {cells ? done+' / '+total+' 已评测' : rows.length+' 次运行'}
      </span>
      <ActionMenu label="导出评测矩阵" items={[
        {label:'导出 CSV',icon:<FileSpreadsheet size={15}/>,onClick:()=>download('csv')},
        {label:'导出 Markdown',icon:<FileText size={15}/>,onClick:()=>download('md')},
        {label:'导出 LaTeX',icon:<Download size={15}/>,onClick:()=>download('tex')},
      ]}/>
    </div>
    <div className="min-w-0 overflow-x-auto rounded-lg border border-line bg-surface">
      <table aria-label="评测结果" className="lt-evaluation w-full text-copy-13 tabular-nums">
        <thead>{table.getHeaderGroups().map(group=><tr key={group.id}>
          {group.headers.map(h=><th key={h.id} scope="col" aria-sort={h.column.getIsSorted()==='asc'?'ascending':h.column.getIsSorted()==='desc'?'descending':'none'}>
            <button className="flex w-full items-center gap-1 py-2.5 font-medium text-ink-2 hover:text-ink"
              onClick={h.column.getToggleSortingHandler()}>
              {flexRender(h.column.columnDef.header,h.getContext())}
              {h.column.getIsSorted()==='asc'?<ArrowUp size={12}/>:h.column.getIsSorted()==='desc'?<ArrowDown size={12}/>:<ArrowUpDown className="text-ink-3" size={12}/>}
            </button>
          </th>)}
        </tr>)}</thead>
        <tbody>{table.getRowModel().rows.map(r=><tr key={r.id}>
          {r.getVisibleCells().map(c=><td key={c.id}>{flexRender(c.column.columnDef.cell,c.getContext())}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
    {cells && <p className="flex flex-wrap gap-x-4 gap-y-1 text-copy-12 text-ink-3">
      <span>均值 ± 样本标准差</span>
      <span><strong className="font-semibold text-green">最佳</strong>　<span className="underline underline-offset-4">次佳</span>　仅比较种子齐全、通过门槛的结果</span>
      {baseline && <span>变化量相对 {baseline.title}</span>}
    </p>}
    <Surface title={col?.label??'评测详情'} sheet open={!!current&&!pair} onClose={()=>setSelection(null)}>
      {current&&row&&col&&<div className="grid content-start gap-4 overflow-auto p-4 text-copy-13">
        <h2 className="text-base font-medium">{row.title} <span className="text-copy-13 text-ink-3">{row.detail}</span></h2>
        <p className="break-words text-ink-2">{[col.protocol.body.dataset,col.protocol.body.dataset_version,col.protocol.body.split,col.protocol.body.conditions].filter(Boolean).join(' · ')}</p>
        <div className="flex justify-between gap-2"><span>{metricName(metric)}</span><strong>{measureText(metric,current)}</strong></div>
        {item && <ObservationActions item={item} onReference={readOnly ? undefined : observation => {
          setSelection(null);
          onReference([], '', observation);
        }}/>}
        {col.protocol.body.metrics?.[metric]&&<p className="break-words text-copy-12 text-ink-2">
          基于已保存样本复评{col.protocol.body.positive_label&&' · 正类 '+col.protocol.body.positive_label}
          {' · '}{metric==='roc_auc'?'按连续预测分数排序，并列计半分':metric==='recall'?'实际为正的样本中，正确找出的比例':col.protocol.body.metrics[metric].expression}
        </p>}
        {current.entries.map(entry=>{
          const status=stateOf(entry);
          const file=entry.task && data.samples.get(entry.task);
          const source=baseline && baseline.id!==row.id ? baseline : rows.find(r=>r.id!==row.id && r.cells.get(col.id)?.entries.some(e=>e.seed===entry.seed && e.task && data.samples.has(e.task)));
          const other=entry.seed==null?undefined:source?.cells.get(col.id)?.entries.find(e=>e.seed===entry.seed && e.state==='done');
          const right=other?.task && data.samples.get(other.task);
          return <section key={entry.key} className="grid gap-2.5 border-t border-line pt-3">
            <div className="flex items-center justify-between gap-2">
              <span>{entry.seed==null?'结果':'Seed '+entry.seed}</span>
              <StatusPill tone={status.tone}>{status.label}</StatusPill>
            </div>
            {entry.score && <div className="flex flex-wrap gap-3">{Object.entries(entry.score.body.values).map(([name,v])=>
              <span key={name}>{metricName(name)} <strong>{formatEstimate(name,v)}</strong></span>)}</div>}
            {file && <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={()=>setPair({left:{label:row.title,node:row.node,artifact:file}})}>查看样本</Button>
              {right&&source&&<Button className="max-w-full" size="sm" variant="outline" onClick={()=>setPair({left:{label:row.title,node:row.node,artifact:file},right:{label:source.title,node:source.node,artifact:right}})}>
                <GitCompare size={14}/><span className="truncate">与 {source.title} 逐样本对照</span></Button>}
            </div>}
            {[...entry.attempts].reverse().map(id=>{
              const job=snapshot.tasks.find(t=>t.id===id);
              return job ? <button key={id} className="flex min-h-8 items-center gap-2 rounded-md bg-inset px-2 text-left hover:bg-hover" onClick={()=>onRun(id)}>
                <span className="min-w-0 flex-1 truncate" title={id}>查看运行 · {id.slice(-8)}</span>{TASK_STATE_META[job.state].label}
                {entry.task===id&&entry.score&&<span className="text-green">已采用</span>}<ChevronRight size={14}/>
              </button>:null;
            })}
          </section>;
        })}
        {!!available.length && onPlan&&<Button onClick={()=>{setSelection(null);onPlan(available)}}>补跑此项 <ArrowRight size={15}/></Button>}
      </div>}
    </Surface>
    <Surface title={pair?.right?'逐样本对照':'样本详情'} open={!!pair} sheet full onClose={()=>setPair(null)}>
      {pair&&<SampleComparison {...pair} client={client} onReference={(ids,text,item)=>{setPair(null);setSelection(null);onReference(ids,text,item)}}/>}
    </Surface>
  </>;
}
