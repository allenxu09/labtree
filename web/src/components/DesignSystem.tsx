import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import NumberFlow from '@number-flow/react';
import { motion, MotionConfig } from 'motion/react';
import {
  Activity, ArrowUpRight, Blocks, Check, ChevronRight, CircleHelp, Clock3,
  Copy, FlaskConical, Inbox, Layers3, LoaderCircle, Menu, Monitor, Moon,
  Palette, PanelLeftClose, PanelLeftOpen, PanelRight, Play, Plus, RotateCcw,
  Search, SlidersHorizontal, SquareMousePointer, Sun, Table2, Type, X,
} from 'lucide-react';
import { LabTreeLogo } from './LabTreeLogo';
import { cn } from '../lib/utils';
import { loadUserPrefs, saveUserPrefs, type UserPrefs } from '../lib/prefs';
import { useAppearance } from '../lib/theme';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { SegmentedControl, StatusPill, Switch } from './ui/primitives';
import { Checkbox, EmptyState, Input, SectionTabs, SelectField, Skeleton } from './ui/controls';
import { ActionMenu, Hint, Layers, Surface, useNotifications } from './ui/layers';
import './design.css';

const pages = [
  ['runs','数据展示',Table2,'表格 状态 标签页 Sheet Table Tabs Status'],
  ['controls','基础控件',SlidersHorizontal,'按钮 输入 开关 选择 Button Input Switch Select Checkbox'],
  ['overlays','弹层与反馈',Layers3,'弹窗 通知 提示 菜单 空状态 Dialog Toast Tooltip Menu'],
  ['motion','动效',Activity,'过渡 数字 Motion'],
  ['colors','颜色',Palette,'Color'],
  ['type','字体',Type,'排版 Typography Geist'],
  ['timeline','时间线',Clock3,'Timeline'],
] as const;
const themes = [['system','跟随系统',Monitor],['light','浅色',Sun],['dark','深色',Moon]] as const;
const states = {
  running: { label: '运行中', tone: 'accent' },
  done: { label: '已完成', tone: 'green' },
  failed: { label: '失败', tone: 'red' },
  queued: { label: '排队中', tone: 'neutral' },
} as const;
type Run = { id: number; name: string; state: keyof typeof states; time: string; scores: number[] };
const samples: Run[] = [
  { id: 104, name:'Atlas 14B · HumanEval', state:'running', time:'12m 04s', scores:[42,50,46,52,51,59,57,66,64,71,70,75,72,74.8] },
  { id: 103, name:'Atlas 8B · GSM8K', state:'done', time:'8m 21s', scores:[58,56,65,69,64,65,71,72,72,75,79,78,81,82.1] },
  { id: 102, name:'Atlas 14B · MMLU-Pro', state:'failed', time:'1m 37s', scores:[] },
  { id: 101, name:'Atlas 8B · HumanEval', state:'done', time:'6m 40s', scores:[42,39,45,41,49,48,52,54,55,58,61,58,63,64.6] },
];
const filters = [{value:'all',label:'全部'},...Object.entries(states).map(([value,{label}])=>({value,label}))];

function Chart({ run }: { run: Run }) {
  const { scores } = run;
  const min = Math.min(...scores), range = Math.max(1,Math.max(...scores)-min);
  if (!scores.length) return <span className="text-ink-3">—</span>;
  const x = (i:number)=>i*108/(scores.length-1);
  const y = (value:number)=>23-21*(value-min)/range;
  return <svg viewBox="0 0 112 26" className="h-6 w-28 text-accent" aria-label="得分趋势" role="img">
    <polyline stroke="currentColor" strokeWidth="1.55" fill="none" strokeLinejoin="round"
      points={scores.map((n,i)=>x(i)+','+y(n)).join(' ')}/>
    <circle cx={108} cy={y(scores[scores.length-1])} r="2.35" fill="currentColor"/>
  </svg>;
}

function RunTable() {
  const [rows, setRows] = useState(samples);
  const [filter,setFilter] = useState('all');
  const [active,setActive] = useState<Run | null>(null);
  const [creating,setCreating] = useState(false);
  const [name,setName] = useState('');
  const [query,setQuery] = useState('');
  const toast=useNotifications();
  const matches=rows.filter(r=>(filter==='all'||filter===r.state)&&r.name.toLowerCase().includes(query.trim().toLowerCase()));
  function clone(run:Run) { setActive(null);setName(run.name+' · 副本');setCreating(true); }
  function create(event:FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    setRows(prev=>[{id:prev[0].id+1,name:name.trim(),time:'—',state:'queued',scores:[]},...prev]);
    setFilter('all');setQuery('');setCreating(false);
    toast.add({title:'已添加到示例列表',description:'刷新页面后恢复初始数据。'});
  }
  return <section id="runs" className="scroll-mt-20">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="flex items-center gap-2 text-heading-18">运行记录<Badge variant="secondary">示例数据</Badge></h1>
      <Button onClick={()=>{setName('');setCreating(true)}}><Plus size={15}/>新建示例</Button>
    </div>
    <div className="mt-4 rounded-lg border border-line bg-surface shadow-btn">
      <div className="lt-sample-toolbar">
        <SectionTabs label="运行状态" options={filters} value={filter} onChange={setFilter}/>
        <label className="flex min-w-0 items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-ink-2 focus-within:border-ink-3">
          <Search size={15}/><input aria-label="搜索运行" type="search" placeholder="搜索运行…" value={query}
            onChange={e=>setQuery(e.target.value)} className="h-[30px] w-full min-w-0 text-[13px] text-ink outline-none"/>
        </label>
      </div>
      <table className="lt-sample-table">
        <thead><tr><th>任务</th><th>状态</th><th>得分</th><th>趋势</th><th>耗时</th><th><span className="sr-only">操作</span></th></tr></thead>
        <tbody>{matches.map(run=>{
          const status=states[run.state];
          return <tr key={run.id}>
            <td><button className="flex w-full items-center gap-2 font-medium hover:underline" onClick={()=>setActive(run)}>
              <span className="lt-marker" data-state={run.state}><FlaskConical size={14}/></span>
              <span className="truncate">{run.name}</span>
            </button></td>
            <td><StatusPill tone={status.tone}>{status.label}</StatusPill></td>
            <td>{run.scores.length?run.scores[run.scores.length-1].toFixed(1)+'%':'—'}</td>
            <td><Chart run={run}/></td><td className="text-ink-2">{run.time}</td>
            <td><ActionMenu label={run.name+' 操作'} items={[
              {label:'查看详情',icon:<PanelRight size={15}/>,onClick:()=>setActive(run)},
              {label:'复制为新示例',icon:<Copy size={15}/>,onClick:()=>clone(run)},
            ]}/></td>
          </tr>
        })}</tbody>
      </table>
      {!matches.length&&<EmptyState icon={<Inbox size={20}/>} action={<Button variant="outline" size="sm" onClick={()=>{setQuery('');setFilter('all')}}>清除筛选</Button>}>没有符合条件的运行</EmptyState>}
    </div>
    <Surface sheet title="运行详情" open={!!active} onClose={()=>setActive(null)}>
      {active&&<div className="grid gap-5 p-5">
        <div className="flex items-center gap-2"><Badge>#{active.id}</Badge><StatusPill tone={states[active.state].tone}>{states[active.state].label}</StatusPill></div>
        <h2 className="break-words text-heading-18">{active.name}</h2>
        {active.state==='failed'&&<div className="rounded-md bg-red-tint p-3 text-red">显存不足，评测已停止。</div>}
        <dl className="grid grid-cols-[1fr_auto] items-center gap-4 border-y border-line py-4 text-copy-13">
          <dt>运行时间</dt><dd className="text-right">{active.time}</dd><dt>得分趋势</dt><dd className="text-right"><Chart run={active}/></dd>
          <dt>数据来源</dt><dd className="text-right">本地示例</dd>
        </dl>
        <Button className="justify-self-start" variant="outline" onClick={()=>clone(active)}><Copy size={14}/>复制为新示例</Button>
      </div>}
    </Surface>
    <Surface title="新建示例" open={creating} onClose={()=>setCreating(false)}>
      <form onSubmit={create} className="grid gap-4 p-5">
        <label className="grid gap-2 text-label-13">任务名称<Input autoFocus maxLength={80} required placeholder="例如 Atlas 8B · MMLU-Pro" value={name} onChange={e=>setName(e.target.value)}/></label>
        <p className="text-copy-13 text-ink-2">仅在此页预览，不会启动实际任务。</p>
        <div className="flex justify-end gap-2"><Button variant="outline" type="button" onClick={()=>setCreating(false)}>取消</Button>
          <Button disabled={!name.trim()}>添加示例</Button></div>
      </form>
    </Surface>
  </section>;
}

function Block({ id, label, icon, children }: { id:string; label:string; icon:ReactNode; children:ReactNode }) {
  return <section id={id} className="lt-design-block scroll-mt-20">
    <h2>{icon}{label}</h2>{children}
  </section>;
}

function Examples({ animated, onAnimate, reduced }: { animated:boolean; onAnimate:(enabled:boolean)=>void; reduced:boolean }) {
  const [mode,setMode]=useState<'list'|'grid'>('list');
  const [checked,setChecked]=useState(true);
  const [gpu,setGpu]=useState('2');
  const [loading,setLoading]=useState(false);
  const [dialog,setDialog]=useState<'dialog'|'sheet'|null>(null);
  const [step,setStep]=useState(0);
  const t=useNotifications();
  const notify=(title:string)=>t.add({title});
  useEffect(()=>{
    if(!loading)return;
    const id=setTimeout(()=>setLoading(false),1600);
    return ()=>clearTimeout(id);
  },[loading]);
  const values=[61.4,68.8,73.2,84.9];
  const score=values[step];
  return <div className="lt-design-grid">
    <Block id="controls" icon={<SlidersHorizontal size={16}/>} label="基础控件">
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={()=>notify('已触发主要操作')}>主要按钮</Button>
        <Button variant="outline" onClick={()=>setLoading(true)} disabled={loading}>{loading&&<LoaderCircle size={14} className="animate-spin"/>}{loading?'加载中':'加载示例'}</Button>
        <Button variant="ghost" disabled>禁用</Button>
      </div>
      <div className="lt-demo-row">
        <SegmentedControl label="视图" size="sm" options={[{value:'list',label:'列表'},{value:'grid',label:'网格'}]} value={mode} onChange={setMode}/>
        <SelectField label="设备数量" value={gpu} options={['1','2','4','8'].map(value=>({value,label:value+' 张 GPU'}))} onChange={setGpu}/>
      </div>
      <div className="lt-demo-row"><Checkbox label="保留检查点" checked={checked} onChange={setChecked}/>
        <Badge variant={checked?'kept':'outline'}>{checked?'已启用':'已关闭'}</Badge></div>
    </Block>
    <Block id="overlays" icon={<Layers3 size={16}/>} label="弹层与反馈">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" onClick={()=>setDialog('sheet')}><PanelRight size={14}/>侧面板</Button>
        <Button variant="outline" onClick={()=>setDialog('dialog')}>对话框</Button>
        <Button variant="outline" onClick={()=>notify('示例已保存')}>通知</Button>
        <Hint text="按 Esc 关闭弹层，焦点回到入口"><Button variant="ghost" size="icon" aria-label="键盘提示"><CircleHelp size={16}/></Button></Hint>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <StatusPill tone="green">已完成</StatusPill><StatusPill tone="accent">运行中</StatusPill>
        <StatusPill tone="orange">待确认</StatusPill><StatusPill tone="red">失败</StatusPill>
      </div>
      <div className="lt-demo-row" aria-live="polite">
        {loading?<><Skeleton className="w-36"/><Skeleton className="w-14"/></>:<>
          <span className="inline-flex items-center gap-2"><Check size={14} className="text-green"/>{mode==='list'?'列表':'网格'}视图</span>
          <span className="text-ink-2">{gpu} 张 GPU</span>
        </>}
      </div>
      <Surface open={!!dialog} title="示例设置" sheet={dialog==='sheet'} onClose={()=>setDialog(null)}>
        <div className="grid gap-5 p-5">
          <p className="text-ink-2">使用 {gpu} 张 GPU，{checked?'保留':'跳过'}检查点。设置只影响本页示例。</p>
          <Button className="justify-self-end" onClick={()=>{setDialog(null);notify('已确认示例设置')}}>确认</Button>
        </div>
      </Surface>
    </Block>
    <Block id="motion" icon={<Activity size={16}/>} label="动效">
      <div className="lt-demo-row">
        <span className="flex items-center gap-2 font-mono text-[22px] font-medium tabular-nums">
          <NumberFlow animated={!reduced} format={{minimumFractionDigits:1}} value={score} suffix="%"/>
        </span>
        <Button variant="outline" onClick={()=>setStep((step+1)%values.length)}>{step===3?<RotateCcw size={14}/>:<Play size={14}/>}{step===3?'重置':'下一步'}</Button>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-hover" role="progressbar" aria-label="示例进度" aria-valuenow={score}>
        <motion.div animate={{scaleX:score/100}} initial={false} transition={{duration:reduced?0:.25}} className="h-full origin-left rounded-full bg-accent"/>
      </div>
      <div className="lt-demo-row"><span>界面动效{animated&&reduced?' · 系统已减少动态效果':''}</span>
        <Switch label="界面动效" checked={animated} onChange={onAnimate}/></div>
    </Block>
    <Block id="colors" icon={<Palette size={16}/>} label="语义颜色">
      {['ink','accent','green','orange','red'].map(token=>
        <button key={token} className="group flex min-h-6 items-center gap-2 text-copy-13" onClick={async()=>{
          try { await navigator.clipboard.writeText('var(--'+token+')'); notify('已复制 --'+token); }
          catch { t.add({type:'error',title:'无法写入剪贴板'}); }
        }}>
          <span className="h-5 w-10 rounded border border-line" style={{background:'var(--'+token+')'}}/>
          <code>--{token}</code><Copy size={13} className="ml-auto opacity-50 group-hover:opacity-100"/>
        </button>)}
    </Block>
    <Block id="type" icon={<Type size={16}/>} label="字体与排版">
      <div className="lt-demo-row"><strong className="text-heading-18">实验工作台</strong><span>18 / 24</span></div>
      <div className="lt-demo-row"><span className="text-copy-14">Geist · 正文</span><span>14 / 20</span></div>
      <div className="lt-demo-row"><code>Geist Mono · 012345</code><span>13 / 20</span></div>
    </Block>
    <Block id="timeline" icon={<Clock3 size={16}/>} label="时间线">
      <ol className="lt-demo-line">{['创建运行','载入检查点','完成评测'].map((item,i)=>
        <li key={item}><span>{item}</span><time>14:{['20:00','20:05','26:40'][i]}</time></li>)}</ol>
    </Block>
  </div>;
}

export default function DesignSystem(){
  const [prefs,setPrefs]=useState(loadUserPrefs);
  const {reducedMotion}=useAppearance(prefs);
  const change=(patch:Partial<UserPrefs>)=>{const value={...prefs,...patch};setPrefs(value);saveUserPrefs(value)};
  const [compact,setCompact]=useState(false);
  const [drawer,setDrawer]=useState(false);
  const [search,setSearch]=useState(false);
  const [query,setQuery]=useState('');
  const [hash,setHash]=useState(location.hash || '#runs');
  function go(key:string) {
    setDrawer(false);setSearch(false);setQuery('');
    window.history.pushState(null,'','#'+key);
    setHash('#'+key);
    document.getElementById(key)?.scrollIntoView({behavior:reducedMotion?'instant':'smooth',block:'start'});
  }
  useEffect(()=>{
    document.title='组件库 · LabTree';
    const keydown=(e:KeyboardEvent)=>{
      if(e.key==='Escape') setDrawer(false);
      if(!document.querySelector('[role="dialog"]')&&(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){
        e.preventDefault();setSearch(true);
      }
    };
    const sync=()=>setHash(location.hash||'#runs');
    if(location.hash)document.getElementById(location.hash.slice(1))?.scrollIntoView();
    window.addEventListener('keydown',keydown);window.addEventListener('hashchange',sync);
    return ()=>{window.removeEventListener('keydown',keydown);window.removeEventListener('hashchange',sync)};
  },[]);
  const matches=pages.filter(([id,name,,tags])=>(name+id+tags).toLowerCase().includes(query.trim().toLowerCase()));
  return <MotionConfig reducedMotion={reducedMotion?'always':'never'}><Layers>
    <div className="lt-design" data-folded={compact} data-menu={drawer}>
      {drawer&&<button className="fixed inset-0 z-30 bg-black/30 md:hidden" aria-label="关闭目录" onClick={()=>setDrawer(false)}/>}
      <aside className="lt-design-nav">
        <div className="lt-demo-row h-[52px]">
          <a href="/design" className="flex items-center gap-2 px-2 font-semibold"><LabTreeLogo className="size-5"/><span>LabTree</span></a>
          <button className="lt-icon max-md:hidden!" aria-label={compact?'展开导航':'收起导航'} onClick={()=>setCompact(!compact)}>
            {compact?<PanelLeftOpen size={16}/>:<PanelLeftClose size={16}/>}
          </button>
          <button className="lt-icon md:hidden!" aria-label="关闭导航" onClick={()=>setDrawer(false)}><X size={16}/></button>
        </div>
        <button className="lt-design-find" onClick={()=>setSearch(true)} aria-label="查找组件">
          <Search size={15}/><span>查找组件</span><kbd>⌘ K</kbd>
        </button>
        <nav className="mt-3 grid gap-0.5" aria-label="组件分类">
          {pages.map(([id,label,Icon],index)=><button key={id} className={cn('lt-nav relative',index===4&&'mt-3')} aria-current={hash==='#'+id?'location':undefined}
            onClick={()=>go(id)} aria-label={label} title={compact?label:undefined}>
            {hash==='#'+id&&<motion.span className="absolute inset-0 rounded-md bg-hover-2" layoutId="guide-active" transition={{duration:reducedMotion?0:.18}}/>}
            <Icon size={16} className="relative"/><span className="relative">{label}</span>
          </button>)}
        </nav>
        <a href="/example/versions?sample=bird" className="lt-nav mt-auto" aria-label="示例工作台"><Blocks size={16}/><span>示例工作台</span><ArrowUpRight className="ml-auto" size={14}/></a>
      </aside>
      <div className="flex h-dvh min-w-0 flex-col">
        <header className="flex h-[52px] shrink-0 items-center gap-3 border-b border-line bg-page px-3 text-sm sm:px-6">
          <button aria-label="打开目录" onClick={()=>setDrawer(true)} className="lt-icon md:hidden!"><Menu size={16}/></button>
          <SquareMousePointer size={16} className="text-ink-2 max-sm:hidden"/>
          <span className="font-medium">设计系统</span><ChevronRight className="text-ink-3" size={13}/><span className="text-ink-2">组件库</span>
          <div className="ml-auto flex rounded-lg border border-line bg-surface p-0.5">
            {themes.map(([value,label,Icon])=><Hint text={label} key={value}>
              <button aria-label={label} aria-pressed={prefs.theme===value} onClick={()=>change({theme:value})}
                className="lt-icon size-7! aria-pressed:bg-hover-2 aria-pressed:text-ink"><Icon size={15}/></button>
            </Hint>)}
          </div>
        </header>
        <main className="flex-1 overflow-auto">
          <div className="mx-auto grid max-w-[1180px] gap-5 p-4 sm:p-6 lg:p-8">
            <RunTable/>
            <Examples reduced={reducedMotion} animated={prefs.animationsEnabled} onAnimate={animationsEnabled=>change({animationsEnabled})}/>
          </div>
        </main>
      </div>
    </div>
    <Surface open={search} title="查找组件" onClose={()=>{setSearch(false);setQuery('')}}>
      <div className="grid gap-1 p-3">
        <Input autoFocus placeholder="名称或关键词…" aria-label="组件关键词" value={query} onChange={e=>setQuery(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&matches[0])go(matches[0][0])}}/>
        {matches.map(([id,label,Icon])=><button key={id} className="lt-nav" onClick={()=>go(id)}><Icon size={15}/>{label}</button>)}
        {!matches.length&&<p className="p-4 text-center text-ink-2">没有匹配的组件</p>}
      </div>
    </Surface>
  </Layers></MotionConfig>
}
