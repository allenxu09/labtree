import { SelectField } from '../ui/controls';
import { motion } from 'motion/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Activity, Archive, Cpu, Table2, BookOpen, Bot, Box, ChartNoAxesCombined, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronsUpDown,
  Columns2, Ellipsis, Folder, FolderOpen, GitBranch, Layers3, List, Menu, MessageSquare, MessagesSquare,
  PanelLeftClose, PanelLeftOpen, Plus, RefreshCw, Search, Settings, SlidersHorizontal,
  SquareChartGantt, Terminal, Unplug, X,
} from 'lucide-react';
import type { ProjectEntry } from '../../types';
import type { NavView } from '../Sidebar';
import { cn } from '../../lib/utils';
import { LabTreeLogo } from '../LabTreeLogo';
import type { useAutonomy } from '../../autonomy/useAutonomy';
import { LIVE_TASK_STATES } from '../../autonomy/lineage';

export const pages = {
  settings: ['设置', Settings], 'new-mission': ['新建目标', Plus], dispatch: ['手动编排', SlidersHorizontal],
  pulse: ['简报', SquareChartGantt], explore: ['演化树', GitBranch], compare: ['对照', Columns2],
  tasks: ['任务', Box], conversation: ['会话', MessageSquare], logs: ['日志', List], overview: ['实验', Activity],
  runs: ['实验', Activity], evaluations: ['评测', Table2], compute: ['算力', Cpu], artifacts: ['成果', Archive],
  charts: ['曲线', ChartNoAxesCombined], storyline: ['论文', BookOpen], notes: ['协作', MessagesSquare],
} as const;
export const primaryPages: NavView[] = ['pulse','explore','compare','tasks','conversation','logs'];
export const goalPages: NavView[] = ['runs','evaluations','compute','artifacts'];
export const snapshotPages: NavView[] = ['overview','charts','notes'];
export const researchPages: NavView[] = ['overview','charts','storyline','notes'];

type Popover = 'pages' | 'actions' | 'projects' | 'create' | 'engine' | 'mobile';
interface Props {
  current:string; path?:string; projects:ProjectEntry[]; view:NavView; welcome:boolean;
  autonomy:ReturnType<typeof useAutonomy>; onNew:()=>void; onOpen:()=>void; onConnect:()=>void;
  onGoal:(id:string)=>void; onProject:(path:string)=>Promise<void>; onTab:(tab:NavView)=>void;
  onSearch:()=>void; onSettings:()=>void; onHome:()=>void;
  onExplore:()=>void; onOrchestrate:()=>void; onLead?:()=>void; onAttach?:()=>void; leadOpen:boolean;
  researchPanel?:ReactNode; version?:ReactNode; nodeActions?:ReactNode;
  filterRef:(el:HTMLDivElement|null)=>void; onBack:()=>void;
  readOnly:boolean; hasResearch:boolean; tools?:ReactNode; compact:boolean; onCollapse:()=>void;
}

export function WorkspaceHeader(p:Props) {
  const a=p.autonomy;
  const [menu,setMenu]=useState<Popover|null>(null);
  const [drawer,setDrawer]=useState(false);
  const [query,setQuery]=useState('');
  const [error,setError]=useState('');
  const trigger=useRef<HTMLButtonElement|null>(null);
  const popup=useRef<HTMLDivElement>(null);
  const open=(key:Popover,el:HTMLButtonElement)=>{
    trigger.current=el;
    setMenu(menu===key?null:key);
    setError('');
    setQuery('');
  };
  const choose=(action:()=>void)=>{setMenu(null);action()};
  useEffect(()=>{
    if(!menu)return;
    const dismiss=(e:PointerEvent)=>{
      if(!popup.current?.contains(e.target as Node)&&!trigger.current?.contains(e.target as Node)) setMenu(null);
    };
    const keydown=(e:KeyboardEvent)=>{
      if((e.metaKey || e.ctrlKey) && e.key.toLowerCase()==='k'){setMenu(null);return}
      if(e.key==='Escape'){setMenu(null);trigger.current?.focus();return}
      if ((e.target as HTMLElement).closest('textarea,[type=range],select')) return;
      if(e.key!=='ArrowUp'&&e.key!=='ArrowDown')return;
      const items=Array.from(popup.current?.querySelectorAll<HTMLElement>('input,button:enabled')||[]);
      if(!items.length)return;
      e.preventDefault();
      const index=items.indexOf(document.activeElement as HTMLElement);
      items[(index+(e.key==='ArrowDown'?1:-1)+items.length)%items.length].focus();
    };
    document.addEventListener('pointerdown',dismiss);
    document.addEventListener('keydown',keydown);
    return ()=>{document.removeEventListener('pointerdown',dismiss);document.removeEventListener('keydown',keydown)};
  },[menu]);
  useEffect(()=>{setDrawer(false);setMenu(null)},[p.view]);
  useEffect(()=>{
    if(!drawer || menu)return;
    const close=(event:KeyboardEvent)=>{if(event.key==='Escape')setDrawer(false)};
    window.addEventListener('keydown',close);
    return ()=>window.removeEventListener('keydown',close);
  },[drawer,menu]);
  const example=a.mode==='demo';
  const research=p.hasResearch&&!example&&!a.preview;
  const badge=a.index.project?.decisions.length??a.snapshot?.events.filter(e=>e.kind==='decision'&&a.snapshot?.pending.includes(e.id)).length??0;
  const live=a.snapshot?.tasks.filter(t=>LIVE_TASK_STATES.has(t.state)).length??0;
  const active=a.sseStatus==='connected'&&!a.connectionError;
  const engine=example?'示例':a.connectionError?'连接异常':a.hasToken?active?'已连接':'同步中':'连接引擎';
  const compact=p.compact&&!p.welcome;
  const filters=p.view==='logs'&&!compact&&!!a.snapshot;
  const projects=p.projects.filter(project=>project.name.toLowerCase().includes(query.trim().toLowerCase()));
  const switchTo=async(path:string)=>{
    try{await p.onProject(path);setMenu(null)}catch(e){setError((e as Error).message)}
  };
  const quickTabs:NavView[]=p.readOnly?snapshotPages:['pulse',a.snapshot?'runs':'overview','charts'];
  const secondary = [...(a.snapshot?goalPages:[]), ...(research?researchPages.slice(a.snapshot?1:0):[])];
  const remaining=[...primaryPages,...secondary].filter(key=>!quickTabs.includes(key));
  const navItems=(items:NavView[],iconsOnly=false)=>items.map(key=>{
    const [label,Icon]=pages[key];
    const count=key==='pulse'?badge:key==='tasks'?live:0;
    return <button key={key} className={cn('lt-nav lt-page-link relative isolate',iconsOnly&&'justify-center')} aria-current={p.view===key?'page':undefined}
      aria-label={label} title={iconsOnly?label:undefined} onClick={()=>choose(()=>p.onTab(key))}>
      {p.view===key&&<motion.span layoutId="current-page" aria-hidden className="absolute inset-0 -z-10 rounded-md bg-hover-2"
        transition={{duration:.18,ease:[.2,0,0,1]}}/>}
      <Icon size={16}/>
      {!iconsOnly&&<><span className="flex-1 text-left">{label}</span>
        {count>0&&<span className="rounded-md border border-black/5 bg-surface px-1.5 text-xs tabular-nums">{count}</span>}
        {key==='logs'&&<ChevronRight size={14}/>}</>}
    </button>
  });
  const search=<button onClick={()=>choose(p.onSearch)} aria-label="搜索" title="搜索" className={cn('flex h-9 w-full items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-ink-3 shadow-btn hover:border-line-strong',compact&&'justify-center px-0')}>
    <Search size={16}/>{!compact&&<><span>搜索</span><kbd className="ml-auto rounded border border-line px-1.5 text-xs">F</kbd></>}
  </button>;
  return <>
    <a href="#workspace" className="sr-only z-50 focus:not-sr-only">跳到内容</a>
    {p.researchPanel?<>

      {drawer&&<button aria-label="关闭筛选栏" className="absolute inset-0 z-40 bg-black/20 md:hidden" onClick={()=>setDrawer(false)}/>}
      <aside className={cn('absolute inset-y-0 left-0 z-40 w-[var(--rail)] flex-col border-r border-line bg-page px-2',
        drawer?'flex':'hidden',compact?'md:hidden':'md:flex')}>
        <div className="flex h-[52px] shrink-0 items-center gap-1">
          <button aria-label="项目首页" className="lt-top-button flex-1" onClick={()=>{setDrawer(false);p.onHome()}}>
            <LabTreeLogo className="size-5"/>LabTree
          </button>
          <button aria-label="搜索" title="搜索 (F)" className="lt-icon" onClick={()=>{setDrawer(false);p.onSearch()}}><Search size={16}/></button>
          <button aria-label="收起侧栏" title="收起侧栏" className="lt-icon max-md:hidden!" onClick={p.onCollapse}><PanelLeftClose size={16}/></button>
          <button aria-label="收起菜单" className="lt-icon md:hidden!" onClick={()=>setDrawer(false)}><X size={16}/></button>
        </div>
        <nav aria-label="工作区" className="relative flex shrink-0 items-center justify-between border-b border-line pb-2">
          {quickTabs.map(key=><button key={key} className="lt-top-button" aria-current={p.view===key?'page':undefined}
            onClick={()=>choose(()=>{setDrawer(false);p.onTab(key)})}>{pages[key][0]}</button>)}
          {!p.readOnly&&<button aria-label="更多页面" aria-expanded={menu==='pages'} aria-current={remaining.includes(p.view)?'page':undefined}
            className="lt-top-button gap-1!" onClick={e=>open('pages',e.currentTarget)}>
            {remaining.includes(p.view)?pages[p.view][0]:'更多'}<ChevronDown size={13}/>
          </button>}
          {menu==='pages'&&<div ref={popup} className="lt-menu right-0 w-52">
            {navItems(remaining)}
            {research&&<button className="lt-menu-item" onClick={()=>choose(p.onSettings)}><Settings size={16}/>设置</button>}
          </div>}
        </nav>
        {p.researchPanel}
      </aside>
    </>:!p.welcome&&<aside className="absolute inset-y-0 left-0 hidden w-[var(--rail)] flex-col border-r border-line bg-page p-2 pt-0 md:flex">
      <div className="flex h-[52px] shrink-0 items-center gap-1">
        <button aria-label="LabTree 项目首页" title="项目与示例" onClick={p.onHome} className={cn('flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 hover:bg-hover',compact&&'justify-center')}>
          <LabTreeLogo className="size-5 shrink-0"/>
          {!compact&&<><span className="font-medium tracking-tight">LabTree</span><span className="rounded-full bg-hover-2 px-2 py-0.5 text-xs">{example?'示例':'本地'}</span></>}
        </button>
        {!compact&&<button onClick={p.onCollapse} className="lt-icon" aria-label="收起导航" title="收起导航"><PanelLeftClose size={16}/></button>}
      </div>
      {search}
      {!compact && !filters && p.view!=='pulse' && a.index.missions.length > 1 && <label className="mt-2 flex h-9 items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-copy-13 text-ink-2">
        目标
        <SelectField label="当前目标" value={a.activeMissionId || ''} className="flex-1" variant="inline"
          onChange={p.onGoal} options={a.index.missions.map(m=>({value:m.id,label:m.spec.goal}))}/>
      </label>}
      {filters?<div className="mt-2 flex min-h-0 flex-1 flex-col">
        <button onClick={p.onBack} className="lt-nav relative justify-center" aria-label="返回工作区"><ChevronLeft className="absolute left-2" size={16}/>日志</button>
        <div ref={p.filterRef} className="min-h-0 flex-1 overflow-y-auto pt-2"/>
      </div>:<nav className="mt-2.5 flex flex-1 flex-col gap-px overflow-y-auto" aria-label="工作区">
        {navItems(primaryPages,compact)}
        {secondary.length>0&&<><div className="mx-2 my-2.5 border-t border-line"/>{navItems(secondary,compact)}</>}
      </nav>}
      {compact&&<button onClick={p.onCollapse} className="lt-nav justify-center" aria-label="展开导航" title="展开导航"><PanelLeftOpen size={16}/></button>}
      {!filters&&<button className={cn('lt-nav',compact&&'justify-center')} onClick={p.onHome} aria-label="项目与示例" title="项目与示例"><Layers3 size={16}/>{!compact&&'项目与示例'}</button>}
      {(research||a.snapshot)&&<button className={cn('lt-nav',compact&&'justify-center')} aria-current={p.view==='settings'?'page':undefined} onClick={p.onSettings} aria-label="设置" title="设置"><Settings size={16}/>{!compact&&'设置'}</button>}
    </aside>}
    <header className="relative z-30 flex h-[52px] shrink-0 items-center gap-2 border-b border-line bg-page px-3 sm:px-5">
      {p.researchPanel&&<button className={cn("lt-icon", !compact&&"md:hidden!")} title="展开侧栏" aria-label="展开侧栏"
        onClick={()=>window.innerWidth<768?setDrawer(true):p.onCollapse()}><PanelLeftOpen size={16}/></button>}
      {p.welcome?<button className="flex items-center gap-2 font-medium" onClick={p.onHome}><LabTreeLogo className="size-5"/>LabTree</button>:
        !p.researchPanel&&<div className="md:hidden">
          <button className="lt-icon" aria-label="工作区菜单" aria-expanded={menu==='mobile'} onClick={e=>open('mobile',e.currentTarget)}><Menu size={18}/></button>
          {menu==='mobile'&&<div ref={popup} className="lt-menu left-2 w-64">
            <button className="lt-menu-item" onClick={()=>choose(p.onSearch)}><Search size={16}/>搜索</button>
            {navItems(primaryPages)}
            {secondary.length>0&&<><div className="my-2 border-t border-line"/>{navItems(secondary)}</>}
            {(research||a.snapshot)&&<button className="lt-menu-item" onClick={()=>choose(p.onSettings)}><Settings size={16}/>设置</button>}
            <button className="lt-menu-item" onClick={()=>choose(p.onHome)}><Layers3 size={16}/>项目与示例</button>
          </div>}
        </div>}
      {!!p.current&&<div className={cn("relative min-w-0",p.researchPanel&&"max-lg:hidden max-w-[14vw]")}>
        <button aria-label={'切换项目，当前 '+p.current} aria-expanded={menu==='projects'} className="lt-top-button max-w-full" onClick={e=>open('projects',e.currentTarget)}>
          <Folder size={15} className="max-sm:hidden"/><span className="max-w-[21vw] truncate">{p.current}</span><ChevronsUpDown size={15}/>
        </button>
        {menu==='projects'&&<div ref={popup} className="lt-menu left-0 w-[384px]">
          <div className="mb-1 flex items-center gap-2 border-b border-line px-2.5 pb-1">
            <Search size={16} className="text-ink-2"/>
            <input autoFocus value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&projects.length===1)void switchTo(projects[0].path)}}
              className="h-9 min-w-0 flex-1 outline-none" placeholder="查找项目…" aria-label="查找项目"/>
            <kbd className="rounded border border-line px-1 text-xs">Esc</kbd>
          </div>
          <div className="max-h-56 overflow-auto">
            {example&&!query&&<button className="lt-menu-item bg-hover" onClick={()=>setMenu(null)}><Box size={15}/>{p.current}<Check size={15} className="ml-auto"/></button>}
            {projects.map(project=><button key={project.path} className="lt-menu-item" onClick={()=>void switchTo(project.path)}>
              <Folder size={15}/><span className="truncate" title={project.path}>{project.name}</span>
              {project.legacy&&<span className="shrink-0 text-xs text-ink-2">{project.legacy.mode==='readonly'?'只读':'副本'} · {project.legacy.revision.slice(0,6)}</span>}
              {!example&&project.path===p.path&&<Check size={15} className="ml-auto"/>}
            </button>)}
            {!projects.length&&query&&<p className="p-3 text-ink-3">没有匹配的项目</p>}
          </div>
          {example&&<button className="lt-menu-item" onClick={()=>choose(p.onHome)}><Layers3 size={16}/>退出示例</button>}
          {p.hasResearch&&<div className="mt-1 border-t border-line pt-1">
            <button className="lt-menu-item" onClick={()=>choose(p.onNew)}><Plus size={16}/>新建项目</button>
            <button className="lt-menu-item" onClick={()=>choose(p.onOpen)}><FolderOpen size={16}/>打开项目</button>
          </div>}
          {error&&<p role="alert" className="p-2 text-red">{error}</p>}
        </div>}
      </div>}
      {p.researchPanel&&<>
        <span className="hidden text-line-strong lg:inline">/</span>
        {p.version}
        {p.nodeActions&&<div className="relative">
          <button aria-label="节点操作" title="节点操作" className="lt-icon" aria-expanded={menu==='actions'} onClick={e=>open('actions',e.currentTarget)}>
            <Ellipsis size={16}/>
          </button>
          {menu==='actions'&&<div ref={popup} className="lt-menu right-0 w-48" onClick={()=>setMenu(null)}>
            {p.nodeActions}
          </div>}
        </div>}
      </>}
      {!p.welcome&&!p.researchPanel&&<span className="pointer-events-none whitespace-nowrap font-medium tracking-tight max-md:text-[13px] md:absolute md:left-1/2 md:-translate-x-1/2">{pages[p.view][0]}</span>}
      <div className="ml-auto flex shrink-0 items-center gap-0.5 sm:gap-1">
        {p.tools}
        {a.preview&&<><span className="shrink-0 text-copy-12 text-ink-2">只读预览</span>
          <button type="button" className="lt-top-button" onClick={p.onConnect}>连接项目</button></>}
        {!a.preview&&!p.readOnly&&<div className={cn("relative",example&&"md:hidden")}>
          <button aria-label="自主引擎" aria-expanded={menu==='engine'} onClick={e=>open('engine',e.currentTarget)}
            className="lt-top-button text-[13px] text-ink-2" title={engine}>
            <span className={cn('size-2 rounded-full',example?'bg-orange':active?'bg-green':a.connectionError?'bg-red':'bg-ink-3')}/>
            <span className={cn(p.researchPanel?'hidden':!p.welcome&&!example&&'max-lg:hidden',example&&!p.welcome&&'md:hidden',!p.welcome&&'max-sm:hidden')}>{engine}</span>
          </button>
          {menu==='engine'&&<div ref={popup} className="lt-menu right-0 w-72">
            <div className="grid gap-1.5 border-b border-line px-3 py-2.5">
              <strong className="font-medium">自主引擎</strong>
              <p className="text-[13px] text-ink-2">{example?'示例数据，不会执行真实任务':a.connectionError||(!a.hasToken?'尚未连接':active?(a.localConnect?'本机自动连接 · 事件同步正常':'事件同步正常'):'正在恢复连接…')}</p>
              {a.hasToken&&<span className="text-[13px] text-ink-2">{a.index.worker?.running?'调度器在线':'调度器离线'} · {a.index.providers.length} 个可用后端</span>}
            </div>
            {a.hasToken&&<button className="lt-menu-item" onClick={()=>choose(a.refreshLive)}><RefreshCw size={15}/>同步</button>}
            {example?<button className="lt-menu-item" onClick={()=>choose(p.onHome)}>退出示例</button>:
              !a.localConnect&&<button className="lt-menu-item" onClick={()=>choose(p.onConnect)}>{a.hasToken?'更换令牌':'连接项目'}</button>}
            {a.hasToken&&!a.localConnect&&<button className="lt-menu-item" onClick={()=>choose(a.resetOnProjectSwitch)}><Unplug size={15}/>断开连接</button>}
          </div>}
        </div>}
        {p.welcome&&!p.readOnly&&research&&<button className="lt-top-button" onClick={p.onSettings} aria-label="设置"><Settings size={16}/>设置</button>}
        {!p.welcome&&!p.readOnly&&!a.preview&&<div className="relative">
          <button className="lt-top-button" aria-expanded={menu==='create'} aria-label="新建" onClick={e=>open('create',e.currentTarget)}><Plus size={17}/><span className="hidden sm:inline">新建</span></button>
          {menu==='create'&&<div ref={popup} className="lt-menu right-0 w-52">
            <button className="lt-menu-item" onClick={()=>choose(p.onExplore)}><GitBranch size={16}/>新建目标</button>
            {a.snapshot&&['active','waiting','paused'].includes(a.snapshot.mission.state)&&<button className="lt-menu-item" onClick={()=>choose(p.onOrchestrate)}><SlidersHorizontal size={16}/>手动编排</button>}
            {p.hasResearch&&<button className="lt-menu-item" onClick={()=>choose(p.onNew)}><FolderOpen size={16}/>新建项目</button>}
          </div>}
        </div>}
        {p.onAttach&&<button className="lt-top-button" title="接入 Coding Agent" aria-label="接入 Coding Agent" onClick={p.onAttach}><Terminal size={16}/><span className="hidden lg:inline">接入</span></button>}
        {p.onLead&&<button className="lt-top-button" aria-label="Lead 对话" title="Lead 对话 (⌘ / Ctrl + J)" aria-keyshortcuts="Meta+J Control+J" aria-expanded={p.leadOpen} onClick={p.onLead}><Bot size={17}/><span className="hidden sm:inline">Lead</span></button>}
      </div>
    </header>
  </>
}
