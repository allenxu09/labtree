import { birdProject } from '../../autonomy/demoData';
import { useState } from 'react';
import { ArrowUpRight, ArrowRight, FolderOpen, Folder, Plus, GitBranch, LayoutGrid, List, Search } from 'lucide-react';
import { Button } from '../ui/button';
import type { LegacySnapshot, ProjectEntry } from '../../types';
import { makeBirdSvg } from '../../autonomy/brickBird';
import { Overlay } from './Overlay';

const bird = 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(makeBirdSvg('A'));
function ExperimentFigure(){
  return <svg viewBox="0 0 360 180" className="h-full w-full" aria-hidden="true">
    <defs>
      <linearGradient id="loss" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#0070f3" stopOpacity=".16"/>
        <stop offset="100%" stopColor="#0070f3" stopOpacity="0"/>
      </linearGradient>
    </defs>
    {[38,74,110,146].map(y=><path key={y} d={`M 48 ${y} H 312`} stroke="#dedede" strokeDasharray="3 4"/>)}
    <path d="M48 47L59 51 70 89 82 64 98 95 108 96 119 118 133 108 143 125 157 108 168 127 176 113 189 132 199 122 217 133 227 127 244 134 251 130 259 134 275 128 284 134 298 131 311 133L311 149H48Z" fill="url(#loss)"/>
    <path d="M48 47L59 51 70 89 82 64 98 95 108 96 119 118 133 108 143 125 157 108 168 127 176 113 189 132 199 122 217 133 227 127 244 134 251 130 259 134 275 128 284 134 298 131 311 133" fill="none" stroke="#0070f3" strokeWidth="2" strokeLinejoin="round"/>
    <path d="M48 51L57 79 65 57 73 72 95 55 105 88 124 56 134 79 151 84 162 59 175 87 188 47 202 66 217 43 235 63 248 48 259 77 275 61 288 66 303 32 311 43" fill="none" stroke="#aaaaaa" strokeWidth="1.5" strokeDasharray="4 3"/>
    <circle cx="311" cy="133" r="4" fill="#0070f3" stroke="white" strokeWidth="1.5"/>
  </svg>
}

function SnapshotLabel({project}: {project: ProjectEntry}) {
  if (!project.legacy) return null;
  return <span className="shrink-0 rounded bg-inset px-1.5 py-0.5 text-[12px] text-ink-2">
    {project.legacy.mode === 'readonly' ? '只读快照' : '独立副本'}
  </span>;
}

export function Welcome({onNew,onOpen,onExample,project,canManage,onConnect,onResearch,projects,onSelect}: {
  projects:ProjectEntry[];onSelect:(path:string)=>Promise<void>;onNew:()=>void;onOpen:()=>void;onExample:(id:string)=>void;project?:string;canManage:boolean;onConnect:()=>void;onResearch?:()=>void;
}){
  const [query,setQuery]=useState('');
  const [list,setList]=useState(false);
  const [error,setError]=useState('');
  const results=projects.filter(p=>(p.name+' '+p.subtitle+' '+p.path).toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="mx-auto w-full max-w-[1300px] px-4 py-5 sm:p-6">
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-base font-medium tracking-tight">{project||'全部项目'}</h1>
        <div className="flex flex-wrap items-center gap-2">
          {project||!canManage ? <>
            {onResearch&&<Button variant="outline" onClick={onResearch}>查看实验</Button>}
            <Button onClick={onConnect}>连接自主引擎<ArrowRight size={16}/></Button>
          </>:<>
            <Button variant="outline" onClick={onOpen}><FolderOpen size={16}/>打开项目</Button>
            <Button onClick={onNew}><Plus size={16}/>新建项目</Button>
          </>}
        </div>
      </div>
      {!project&&canManage&&projects.length>0&&<section>
        <div className="mb-4 flex items-center gap-2">
          <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md border border-line bg-surface px-3 focus-within:border-ink-3">
            <Search size={16} className="text-ink-3"/>
            <input type="search" value={query} onChange={e=>setQuery(e.target.value)} className="min-w-0 flex-1 outline-none" placeholder="搜索项目…" aria-label="搜索项目"/>
          </label>
          <div className="flex gap-1 rounded-md border border-line bg-surface p-0.5">
            <button aria-label="网格" aria-pressed={!list} className="grid h-7 w-8 place-items-center rounded aria-pressed:bg-hover-2" onClick={()=>setList(false)}><LayoutGrid size={16}/></button>
            <button aria-label="列表" aria-pressed={list} className="grid h-7 w-8 place-items-center rounded aria-pressed:bg-hover-2" onClick={()=>setList(true)}><List size={16}/></button>
          </div>
        </div>
        {error&&<p role="alert" className="mb-3 text-red">{error}</p>}
        {!results.length&&<p className="py-6 text-center text-ink-2">没有匹配的项目</p>}
        <div className={list?'divide-y divide-line overflow-hidden rounded-md border border-line bg-surface':'grid gap-4 sm:grid-cols-2 lg:grid-cols-3'}>
          {results.map(item=><button key={item.path} title={item.path}
            onClick={()=>void onSelect(item.path).catch(e=>setError(e.message))}
            className={list?'flex min-w-0 items-center gap-3 p-3 text-left hover:bg-hover':'grid min-w-0 gap-4 rounded-md border border-line bg-surface p-4 text-left shadow-btn hover:border-line-strong'}>
            <span className="flex min-w-0 flex-1 items-center gap-2.5">
              <Folder size={18}/><span className="min-w-0 flex-1 truncate font-medium">{item.name}</span>
              <SnapshotLabel project={item}/>
              {!list&&<ArrowUpRight size={14} className="text-ink-3"/>}
            </span>
            <span className="flex items-center gap-2 text-[13px] text-ink-2">
              <GitBranch size={14}/>{item.node_count} 个节点
              {item.active_node&&<span className="max-w-32 truncate font-mono">{item.active_node}</span>}
            </span>
            <span className="truncate text-[13px] text-ink-3 max-sm:hidden">{item.subtitle||item.path.split('/').slice(-2).join('/')}</span>
          </button>)}
        </div>
      </section>}
      <div className="border-t border-line pt-5">
        <h2 className="mb-3 text-sm font-medium">示例项目</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[birdProject,'小样本训练'].map((label,i)=><button key={label}
            className="group flex items-center gap-4 rounded-md border border-line bg-surface p-3 text-left shadow-btn hover:border-line-strong"
            onClick={()=>onExample(i?'mission-demo-sci':'mission-demo-bird')}>
            <div className="flex h-[80px] w-28 items-center justify-center rounded bg-inset">
              {i?<ExperimentFigure/>:<img className="h-full object-contain" src={bird} alt=""/>}
            </div>
            <div className="flex min-w-0 flex-1 items-center justify-between font-medium">
              {label}<ArrowUpRight size={16} className="text-ink-3 group-hover:text-ink"/>
            </div>
          </button>)}
        </div>
      </div>
    </div>
  </div>
}

export function OpenProject({projects,onClose,onOpen}:{
  projects:ProjectEntry[];onClose:()=>void; onOpen:(path:string,mode?:LegacySnapshot['mode'])=>Promise<void>;
}){
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [mode,setMode]=useState<LegacySnapshot['mode']>();
  const open=async (path:string, access?:LegacySnapshot['mode'])=>{
    if(!path.trim()) return setError('请填写已有项目目录');
    setError('');
    setBusy(true);
    try {await onOpen(path.trim(),access); onClose()} catch(err){setError((err as Error).message)} finally{setBusy(false)}
  };
  return <Overlay title="打开项目" onClose={onClose}>
    <form onSubmit={e=>{e.preventDefault();void open(String(new FormData(e.currentTarget).get('path')||''),mode)}}>
      <label>已有 LabTree 项目目录<input autoFocus className="lt-input mt-2 font-mono" name="path" placeholder="~/Projects/my-project" required/></label>
      <fieldset className="mt-4" disabled={busy}>
        <legend className="mb-2">打开方式</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2 text-[13px]">
          {([undefined,'readonly','import'] as const).map(option=>
            <label key={option||'auto'} className="flex items-center gap-1.5">
              <input type="radio" name="mode" className="accent-ink" checked={mode===option} onChange={()=>setMode(option)}/>
              {option==='import'?'独立导入':option==='readonly'?'只读快照':'自动'}
            </label>)}
        </div>
        <p className="mt-2 text-[13px] text-ink-2" aria-live="polite">
          {mode==='import'?'在本机创建可编辑的实验树副本。原目录保持不变，执行权限需另行开启。':
            mode==='readonly'?'只查看实验树快照。不会同步文件、启动任务或修改原目录。':
            '直接打开本机已管理的项目。首次接入的旧项目默认创建只读快照。'}
        </p>
      </fieldset>
      {error&&<p role="alert" className="mt-3 text-red">{error}</p>}
      <div className="mt-4 flex justify-end"><Button disabled={busy}>{busy?'处理中…':mode==='import'?'独立导入':mode==='readonly'?'创建只读快照':'打开项目'}</Button></div>
    </form>
    {projects.length>0&&<div className="mt-5 border-t border-line pt-4">
      <p className="mb-2 text-[13px] text-ink-3">最近项目</p>
      {projects.map(p=><button key={p.path} className="lt-menu-item" disabled={busy} onClick={()=>void open(p.path,mode)}>
        <Folder size={16}/><span className="min-w-0 flex-1 truncate">{p.name}<br/><span className="text-[13px] text-ink-3">{p.path}</span></span>
        <SnapshotLabel project={p}/>
      </button>)}
    </div>}
  </Overlay>
}
