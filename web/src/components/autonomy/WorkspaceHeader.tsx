import { Menu as ActionMenu } from '@base-ui/react/menu';
import { SelectField } from '../ui/controls';
import { motion } from 'motion/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Activity, Archive, Cpu, Table2, BookOpen, Bot, Box, ChartNoAxesCombined, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronsUpDown,
  Columns2, Ellipsis, Folder, FolderOpen, GitBranch, Layers3, List, Menu, MessageSquare, MessagesSquare,
  PanelLeftClose, PanelLeftOpen, Plus, RefreshCw, Search, Settings, SlidersHorizontal,
  SquareChartGantt, Target, Terminal, Unplug, X,
} from 'lucide-react';
import type { LegacySnapshot, ProjectEntry } from '../../types';
import type { NavView } from '../Sidebar';
import { cn } from '../../lib/utils';
import { LabTreeLogo } from '../LabTreeLogo';
import type { useAutonomy } from '../../autonomy/useAutonomy';
import { LIVE_TASK_STATES } from '../../autonomy/lineage';

export const pages = {
  settings: ['设置', Settings], 'new-mission': ['新建目标', Plus], dispatch: ['手动编排', SlidersHorizontal],
  pulse: ['对话', MessageSquare], goal: ['对话', MessageSquare],
  versions: ['项目总览', SquareChartGantt], briefing: ['目标详情', Target], explore: ['演化树', GitBranch], compare: ['对照', Columns2],
  tasks: ['任务', Box], conversation: ['会话记录', MessagesSquare], logs: ['日志', List], overview: ['实验', Activity],
  runs: ['实验', Activity], evaluations: ['评测', Table2], compute: ['资源', Cpu], artifacts: ['成果', Archive],
  charts: ['曲线', ChartNoAxesCombined], storyline: ['论文', BookOpen], notes: ['协作', MessagesSquare],
} as const;
export const primaryPages: NavView[] = ['pulse','versions','briefing','explore','compare','tasks','conversation','logs'];
export const goalPages: NavView[] = ['runs','evaluations','compute','artifacts'];
export const snapshotPages: NavView[] = ['overview','charts','notes'];
export const researchPages: NavView[] = ['overview','charts','storyline','notes'];

type Popover = 'actions' | 'projects' | 'engine' | 'mobile';
interface Props {
  legacy?:LegacySnapshot|null; current:string; path?:string; projects:ProjectEntry[]; view:NavView; welcome:boolean;
  autonomy:ReturnType<typeof useAutonomy>; onNew:()=>void; onOpen:()=>void; onConnect:()=>void;
  onGoal:(id:string)=>void; onProject:(path:string)=>Promise<void>; onTab:(tab:NavView)=>void;
  onSearch:()=>void; onSettings:()=>void; onHome:()=>void;
  onExplore:()=>void; onLead?:()=>void; onAttach?:()=>void; leadOpen:boolean;
  version?:ReactNode; nodeActions?:ReactNode;
  filterRef:(el:HTMLDivElement|null)=>void; onBack:()=>void;
  readOnly:boolean; hasResearch:boolean; tools?:ReactNode; compact:boolean; narrowRail:boolean; onCollapse:()=>void;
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
  useEffect(()=>{setDrawer(false);setMenu(null)},[p.view,p.narrowRail]);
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
  const overlay=p.narrowRail&&drawer;
  const compact=p.compact&&!p.welcome&&!overlay;
  const toggleNavigation=p.narrowRail?()=>setDrawer(v=>!v):p.onCollapse;
  const snapshotRail=p.readOnly&&!p.welcome;
  const filters=p.view==='logs'&&!compact&&!!a.snapshot;
  const projects=p.projects.filter(project=>project.name.toLowerCase().includes(query.trim().toLowerCase()));
  const switchTo=async(path:string)=>{
    try{await p.onProject(path);setMenu(null)}catch(e){setError((e as Error).message)}
  };
  const secondary = [...(a.snapshot?goalPages:[]), ...(research?researchPages.slice(a.snapshot?1:0):[])];
  const showGoal=!!a.snapshot && !p.version && !p.welcome && p.view!=='new-mission' && p.view!=='pulse' && p.view!=='goal' && p.view!=='versions';
  const goalOptions = [
    ...(a.index.project_chat ? [{value:a.index.project_chat.id,label:'项目总览'}] : []),
    ...a.index.missions.map(m=>({value:m.id,label:m.spec.goal}))
  ];
  const newGoal = 'new-mission';
  const compactActions = showGoal && active && !a.preview;
  const navItems=(items:NavView[],iconsOnly=false)=>items.map(key=>{
    const [label,Icon]=pages[key];
    const current=p.view===key || (key==='pulse' && p.view==='goal') || (key==='runs' && p.view==='overview');
    const count=key==='pulse'?badge:key==='tasks'?live:0;
    return <button key={key} className={cn('lt-nav lt-page-link relative isolate',iconsOnly&&'justify-center')} aria-current={current?'page':undefined}
      aria-label={label} title={iconsOnly?label:undefined}
      onClick={()=>choose(()=>{setDrawer(false);p.onTab(key)})}>
      {current&&<motion.span layoutId="current-page" aria-hidden className="absolute inset-0 -z-10 rounded-md bg-hover-2"
        transition={{duration:.18,ease:[.2,0,0,1]}}/>}
      <Icon size={16}/>
      {!iconsOnly&&<><span className="flex-1 text-left">{label}</span>
        {count>0&&<span className="rounded-md border border-black/5 bg-surface px-1.5 text-xs tabular-nums">{count}</span>}
        {key==='logs'&&<ChevronRight size={14}/>}</>}
    </button>
  });
  const navigation=(iconsOnly=false)=>{
    const available=[...primaryPages,...secondary];
    const sections:NavView[]=[a.snapshot?'runs':'overview','charts','explore','compare','tasks','logs','compute'];
    const extras:NavView[]=['conversation','evaluations','artifacts','storyline','notes'];
    const visible=extras.filter(k=>available.includes(k));
    return <>
      {navItems(['versions','pulse'],iconsOnly)}
      {iconsOnly ? <ActionMenu.Root>
        <ActionMenu.Trigger aria-label="切换目标" title="切换目标" className="lt-nav justify-center"
          aria-current={p.view==='briefing'?'page':undefined}><Target size={16}/></ActionMenu.Trigger>
        <ActionMenu.Portal><ActionMenu.Positioner side="right" sideOffset={8} align="start" className="z-[80]">
          <ActionMenu.Popup className="lt-popup w-[min(320px,80vw)]">
            {a.index.missions.map(m=><ActionMenu.Item key={m.id} onClick={()=>p.onGoal(m.id)} className="lt-option">
              <span className="min-w-0 flex-1 break-words">{m.spec.goal}</span>
              {m.id===a.activeMissionId&&<Check size={15} className="shrink-0"/>}
            </ActionMenu.Item>)}
            {!a.preview&&<ActionMenu.Item onClick={p.onExplore} className="lt-option"><Plus size={15}/>新建目标</ActionMenu.Item>}
          </ActionMenu.Popup>
        </ActionMenu.Positioner></ActionMenu.Portal>
      </ActionMenu.Root> : <>
        <div className="mb-1 mt-3 flex min-h-7 items-center px-2">
          <span className="me-auto ps-1 text-xs font-medium text-ink-3">目标</span>
          {!a.preview && <button aria-label="新建目标" title="新建目标" className="lt-icon" onClick={()=>choose(p.onExplore)}><Plus size={15}/></button>}
        </div>
        {a.index.missions.map(goal=>{
          const current=goal.id===a.activeMissionId&&p.view==='briefing';
          return <button key={goal.id} title={goal.spec.goal} aria-label={goal.spec.goal}
            aria-current={current?'page':undefined} className="lt-nav"
            onClick={()=>choose(()=>{setDrawer(false);p.onGoal(goal.id)})}>
            <Target size={15} className="shrink-0 text-ink-3"/>
            <span className="truncate text-start text-copy-13">{goal.spec.goal}</span>
          </button>
        })}
      </>}
      <div className="mx-2 my-3 border-t border-line"/>
      {!iconsOnly&&<span className="px-3 pb-1 text-xs font-medium text-ink-3">工作区</span>}
      {navItems(sections.filter(k=>available.includes(k)),iconsOnly)}
      {visible.length>0 && <details className="group/utilities" open={visible.includes(p.view)||undefined}>
        <summary aria-label="更多工具" title="更多工具" className={cn('lt-nav cursor-pointer list-none [&::-webkit-details-marker]:hidden',iconsOnly&&'justify-center')}>
          <Ellipsis size={16}/>{!iconsOnly&&<><span className="flex-1">更多</span><ChevronDown size={14} className="group-open/utilities:rotate-180"/></>}
        </summary>
        {navItems(visible,iconsOnly)}
      </details>}
    </>
  };
  const search=<button onClick={()=>choose(p.onSearch)} aria-label="搜索" title="搜索" className={cn('flex h-9 w-full items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-ink-3 shadow-btn hover:border-line-strong',compact&&'justify-center px-0')}>
    <Search size={16}/>{!compact&&<><span>搜索</span><kbd className="ml-auto rounded border border-line px-1.5 text-xs">F</kbd></>}
  </button>;
  return <>
    <a href="#workspace" className="sr-only z-50 focus:not-sr-only">跳到内容</a>
    {overlay&&<button aria-label="关闭导航" className="absolute inset-0 z-40 bg-black/10" onClick={()=>setDrawer(false)}/>}
    {snapshotRail?<>

      {drawer&&<button aria-label="关闭导航" className="absolute inset-0 z-40 bg-black/20 md:hidden" onClick={()=>setDrawer(false)}/>}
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
          {snapshotPages.map(key=><button key={key} className="lt-top-button" aria-current={p.view===key?'page':undefined}
            onClick={()=>choose(()=>{setDrawer(false);p.onTab(key)})}>{pages[key][0]}</button>)}
        </nav>
      </aside>
    </>:!p.welcome&&<aside className={cn('absolute inset-y-0 left-0 flex-col border-r border-line bg-page p-2 pt-0',
      p.narrowRail?'flex':'hidden md:flex',overlay?'z-40 w-60 shadow-lg':'w-[var(--rail)]')}>
      <div className="flex h-[52px] shrink-0 items-center gap-1">
        <button aria-label="LabTree 项目首页" title="项目与示例" onClick={p.onHome} className={cn('flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 hover:bg-hover',compact&&'justify-center')}>
          <LabTreeLogo className="size-5 shrink-0"/>
          {!compact&&<><span className="font-medium tracking-tight">LabTree</span><span className="rounded-full bg-hover-2 px-2 py-0.5 text-xs">{example?'示例':'本地'}</span></>}
        </button>
        {!compact&&<button onClick={toggleNavigation} className="lt-icon" aria-label="收起导航" title="收起导航"><PanelLeftClose size={16}/></button>}
      </div>
      {search}
      {filters?<div className="mt-2 flex min-h-0 flex-1 flex-col">
        <button onClick={p.onBack} className="lt-nav relative justify-center" aria-label="返回工作区"><ChevronLeft className="absolute left-2" size={16}/>日志</button>
        <div ref={p.filterRef} className="min-h-0 flex-1 overflow-y-auto pt-2"/>
      </div>:<nav className="mt-2.5 flex flex-1 flex-col gap-px overflow-y-auto" aria-label="工作区">
        {navigation(compact)}
      </nav>}
      {compact&&<button onClick={toggleNavigation} className="lt-nav justify-center" aria-label="展开导航" title="展开导航"><PanelLeftOpen size={16}/></button>}
      {!filters&&<button className={cn('lt-nav',compact&&'justify-center')} onClick={p.onHome} aria-label="项目与示例" title="项目与示例"><Layers3 size={16}/>{!compact&&'项目与示例'}</button>}
      {(research||a.snapshot)&&<button className={cn('lt-nav',compact&&'justify-center')} aria-current={p.view==='settings'?'page':undefined} onClick={p.onSettings} aria-label="设置" title="设置"><Settings size={16}/>{!compact&&'设置'}</button>}
    </aside>}
    <header className="relative z-30 flex h-[52px] shrink-0 items-center gap-1 border-b border-line bg-page px-2 sm:gap-2 sm:px-4">
      {snapshotRail&&<button className={cn("lt-icon", !compact&&"md:hidden!")} title="展开侧栏" aria-label="展开侧栏"
        onClick={()=>window.innerWidth<768?setDrawer(true):p.onCollapse()}><PanelLeftOpen size={16}/></button>}
      {p.welcome?<button className="flex items-center gap-2 font-medium" onClick={p.onHome}><LabTreeLogo className="size-5"/>LabTree</button>:
        !p.narrowRail&&!snapshotRail&&<div className="md:hidden">
          <button className="lt-icon" aria-label="工作区菜单" aria-expanded={menu==='mobile'} onClick={e=>open('mobile',e.currentTarget)}><Menu size={18}/></button>
          {menu==='mobile'&&<div ref={popup} className="lt-menu left-2 w-64">
            <button className="lt-menu-item" onClick={()=>choose(p.onSearch)}><Search size={16}/>搜索</button>
            {navigation()}
            {p.onAttach && <button className="lt-menu-item sm:hidden!" onClick={()=>choose(p.onAttach!)}><Terminal size={16}/>接入 Coding Agent</button>}
            {compactActions && <button className="lt-menu-item sm:hidden!" onClick={e=>open('engine',e.currentTarget)}><RefreshCw size={16}/>引擎连接</button>}
            {(research||a.snapshot)&&<button className="lt-menu-item" onClick={()=>choose(p.onSettings)}><Settings size={16}/>设置</button>}
            <button className="lt-menu-item" onClick={()=>choose(p.onHome)}><Layers3 size={16}/>项目与示例</button>
          </div>}
        </div>}
      {!!p.current&&<div className={cn("relative min-w-0", p.version && "max-[610px]:hidden md:max-lg:hidden max-w-[16vw]", showGoal && "max-sm:max-w-[24vw] max-sm:shrink-0")}>
        <button aria-label={'切换项目，当前 '+p.current} aria-expanded={menu==='projects'} className="lt-top-button max-w-full" onClick={e=>open('projects',e.currentTarget)}>
          <Folder size={15} className="max-sm:hidden"/><span className="max-w-[21vw] truncate">{p.current}</span>
          {p.legacy?.mode==='import' && <span title={p.legacy.source} className="hidden shrink-0 rounded bg-hover-2 px-1.5 text-xs font-normal leading-5 text-ink-2 lg:block">副本</span>}
          <ChevronsUpDown size={15} className="shrink-0 max-sm:hidden"/>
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
          {p.legacy?.mode==='import'&&!query&&<div className="grid gap-1 px-2.5 py-2 text-copy-13 text-ink-2">
            <span className="flex items-center justify-between">独立副本<code title={p.legacy.revision}>{p.legacy.revision.slice(0,8)}</code></span>
            <span className="break-all">{p.legacy.source}</span>
          </div>}
          {example&&<button className="lt-menu-item" onClick={()=>choose(p.onHome)}><Layers3 size={16}/>退出示例</button>}
          {p.hasResearch&&<div className="mt-1 border-t border-line pt-1">
            <button className="lt-menu-item" onClick={()=>choose(p.onNew)}><Plus size={16}/>新建项目</button>
            <button className="lt-menu-item" onClick={()=>choose(p.onOpen)}><FolderOpen size={16}/>打开项目</button>
          </div>}
          {error&&<p role="alert" className="p-2 text-red">{error}</p>}
        </div>}
      </div>}
      {showGoal && <div className="flex min-w-0 items-center gap-1">
        <span aria-hidden className="mr-1 text-ink-3">/</span>
        <SelectField label="当前目标" variant="inline" className="max-w-[35vw] font-medium max-sm:max-w-[42vw]"
          value={a.activeMissionId ?? ''} onChange={id=>id===newGoal ? p.onExplore() : p.onGoal(id)}
          options={a.preview || p.readOnly ? goalOptions : [...goalOptions,{value:newGoal,label:'新建目标',icon:Plus}]}/>
      </div>}
      {p.version&&<>
        <span aria-hidden className="hidden text-ink-3 lg:inline">/</span>
        {p.version}
        {p.nodeActions&&<div className="relative">
          <button aria-label="版本操作" title="版本操作" className="lt-icon" aria-expanded={menu==='actions'} onClick={e=>open('actions',e.currentTarget)}>
            <Ellipsis size={16}/>
          </button>
          {menu==='actions'&&<div ref={popup} className="lt-menu right-0 w-48" onClick={()=>setMenu(null)}>
            {p.nodeActions}
          </div>}
        </div>}
      </>}
      {!p.welcome&&!p.version&&(!showGoal || !['goal','briefing'].includes(p.view))&&<span aria-current="page" className={cn('shrink-0 whitespace-nowrap text-copy-13 font-medium',p.view==='pulse' && 'max-sm:hidden',showGoal && 'max-lg:hidden')}>
        <span aria-hidden className="mr-3 text-ink-3">/</span>{pages[p.view][0]}
      </span>}
      <div className="ml-auto flex shrink-0 items-center gap-0.5 sm:gap-1">
        {p.tools}
        {a.preview&&<><span className="shrink-0 text-copy-12 text-ink-2">只读预览</span>
          <button type="button" className="lt-top-button" onClick={p.onConnect}>连接项目</button></>}
        {!a.preview&&!p.readOnly&&<div className={cn("relative",example&&"md:hidden")}>
          <button aria-label="自主引擎" aria-expanded={menu==='engine'} onClick={e=>open('engine',e.currentTarget)}
            className={cn("lt-top-button text-[13px] text-ink-2",compactActions && "max-sm:hidden!")} title={engine}>
            <span className={cn('size-2 rounded-full',example?'bg-orange':active?'bg-green':a.connectionError?'bg-red':'bg-ink-3')}/>
            <span className={cn(p.version || (p.view!=='pulse' && active && p.tools)?'hidden':!p.welcome&&!example&&'max-lg:hidden',example&&!p.welcome&&'md:hidden',!p.welcome&&'max-sm:hidden')}>{engine}</span>
          </button>
          {menu==='engine'&&<div ref={popup} className="lt-menu right-0 w-72">
            <div className="grid gap-1.5 border-b border-line px-3 py-2.5">
              <strong className="font-medium">自主引擎</strong>
              <p className="text-[13px] text-ink-2">{example?'示例数据，不会执行真实任务':a.connectionError||(!a.hasToken?'尚未连接':active?(a.localConnect?'本机自动连接 · 事件同步正常':'事件同步正常'):'正在恢复连接…')}</p>
              {a.hasToken&&<span className="text-[13px] text-ink-2">{a.index.worker?.running?'调度器在线':'调度器未启动'} · {a.index.providers.length} 个可用后端</span>}
            </div>
            {a.hasToken&&<button className="lt-menu-item" onClick={()=>choose(a.refreshLive)}><RefreshCw size={15}/>同步</button>}
            {example?<button className="lt-menu-item" onClick={()=>choose(p.onHome)}>退出示例</button>:
              !a.localConnect&&<button className="lt-menu-item" onClick={()=>choose(p.onConnect)}>{a.hasToken?'更换令牌':'连接项目'}</button>}
            {a.hasToken&&!a.localConnect&&<button className="lt-menu-item" onClick={()=>choose(a.resetOnProjectSwitch)}><Unplug size={15}/>断开连接</button>}
          </div>}
        </div>}
        {p.welcome&&!p.readOnly&&research&&<button className="lt-top-button" onClick={p.onSettings} aria-label="设置"><Settings size={16}/>设置</button>}
        {p.onAttach&&<button className={cn("lt-top-button",!p.readOnly && "max-sm:hidden!")} title="接入 Coding Agent" aria-label="接入 Coding Agent" onClick={p.onAttach}><Terminal size={16}/><span className="hidden lg:inline">接入</span></button>}
        {p.onLead&&<button className="lt-top-button" aria-label="Lead 对话" title="Lead 对话 (⌘ / Ctrl + J)" aria-keyshortcuts="Meta+J Control+J" aria-expanded={p.leadOpen} onClick={p.onLead}><Bot size={17}/><span className="hidden sm:inline">Lead</span></button>}
      </div>
    </header>
  </>
}
