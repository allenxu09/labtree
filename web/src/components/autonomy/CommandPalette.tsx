import { taskActivity } from '../../autonomy/activity';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FileImage, GitBranch, MessageSquare, PlayCircle, Search } from 'lucide-react';
import type { AutonomyNode, MissionSnapshot } from '../../autonomy/types';
import { TASK_STATE_META } from '../../autonomy/lineage';
import type { NavView } from '../Sidebar';
import { pages, primaryPages, goalPages, researchPages, snapshotPages } from './WorkspaceHeader';

export interface PaletteItem {
  id: string;
  kind: 'page' | 'node' | 'task' | 'artifact' | 'feedback' | 'decision';
  title: string;
  subtitle: string;
  page?: NavView;
}

interface CommandPaletteProps {
  open: boolean;
  nodes: AutonomyNode[];
  snapshot: MissionSnapshot | null;
  research: boolean;
  readOnly: boolean;
  onSelect: (item: PaletteItem) => void;
  onClose: () => void;
}

const icons = { node: GitBranch, task: PlayCircle, artifact: FileImage, feedback: MessageSquare, decision: MessageSquare };
export function CommandPalette({ open, nodes, snapshot, research, readOnly, onSelect, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!open) return;
    const el = dialog.current!;
    setQuery('');
    setActiveIdx(0);
    el.showModal();
    el.querySelector('input')?.focus();
    return () => el.close();
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    if (!open) return [];
    const tabs: NavView[] = readOnly ? snapshotPages : [...primaryPages, ...(snapshot ? goalPages : []), ...(research ? researchPages.slice(snapshot?1:0) : []), 'settings'];
    const out: PaletteItem[] = tabs.map(page => ({
      id:page, kind:'page', page, title:pages[page][0], subtitle:page === 'settings' ? '目标设置 · 模型 · 预算' : page==='evaluations'?'描述评测需求 · 指标与结果':'工作区',
    }));
    for (const node of nodes) {
      out.push({id:node.id, kind:'node', title:node.title, subtitle:'节点 · '+node.id});
    }
    const activity = snapshot && taskActivity(snapshot);
    for (const t of snapshot?.tasks ?? []) {
      out.push({
        id:t.id, kind:'task', title:activity?.get(t.id)?.title || t.id,
        subtitle: TASK_STATE_META[t.state].label + ' · ' + t.id,
      });
    }
    for (const ev of snapshot?.events ?? []) {
      const b = ev.body;
      if (ev.kind === 'artifact') {
        out.push({id:ev.id, kind:'artifact', title:String(b.label || b.name || ev.id), subtitle:'产物 · '+(b.node || b.name || ev.id)});
      } else if (ev.kind === 'feedback' || ev.kind === 'decision') {
        out.push({id:ev.id, kind:ev.kind, title:String(b.text || b.winner || ev.id), subtitle:(ev.kind === 'decision' ? '决策' : '反馈')+' · '+ev.id});
      }
    }
    const q = query.trim().toLowerCase();
    return out.filter(i=>[i.title,i.id,i.subtitle].some(v=>v.toLowerCase().includes(q))).slice(0,40);
  }, [open, nodes, snapshot, research, readOnly, query]);

  const go=(item:PaletteItem)=>{onClose();onSelect(item)};
  if(!open) return null;
  return (
    <dialog ref={dialog} aria-label="搜索工作区" className="lt-search"
      onCancel={onClose} onClick={e=>{if(e.target===e.currentTarget)onClose()}}>
      <div className="flex h-12 items-center gap-2.5 border-b border-line px-3.5 text-ink-2">
        <Search size={16}/>
        <input role="combobox" aria-label="搜索" aria-expanded="true" aria-controls="search-results"
          aria-activedescendant={items.length ? 'result-'+activeIdx : undefined}
          autoComplete="off" placeholder="搜索…" className="h-9 min-w-0 flex-1 text-sm text-ink outline-none"
          value={query} onChange={e=>{setQuery(e.target.value);setActiveIdx(0)}}
          onKeyDown={e=>{
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter' && items[activeIdx]) { e.preventDefault(); go(items[activeIdx]); }
            if (items.length && (e.key==='ArrowUp'||e.key==='ArrowDown')) {
              e.preventDefault();
              const next=(activeIdx+(e.key==='ArrowDown'?1:-1)+items.length)%items.length;
              setActiveIdx(next);
              dialog.current?.querySelector('#result-'+next)?.scrollIntoView({block:'nearest'});
            }
          }}/>
        <button className="rounded border border-line px-1.5 py-0.5 text-xs hover:bg-hover" aria-label="关闭搜索" onClick={onClose}>Esc</button>
      </div>
      <div id="search-results" role="listbox" aria-label="结果" className="max-h-[min(21rem,65dvh)] overflow-y-auto p-1.5">
        {!items.length && <p className="px-3 py-6 text-center text-sm text-ink-3">没有匹配的结果</p>}
        {items.map((item,i)=>{
          const Icon = item.page ? pages[item.page][1] : icons[item.kind as keyof typeof icons];
          return <button key={item.kind+item.id} type="button" tabIndex={-1} id={'result-'+i}
            role="option" aria-selected={i===activeIdx}
            onClick={()=>go(item)} onMouseMove={()=>setActiveIdx(i)}
            className="flex w-full items-center gap-3 rounded-md px-3 py-1.5 text-left aria-selected:bg-hover">
            <Icon size={16} className="text-ink-2"/>
            <span className="grid min-w-0 flex-1">
              <span className="truncate text-sm font-medium">{item.title}</span>
              <span className="truncate text-[13px] leading-[18px] text-ink-2">{item.subtitle}</span>
            </span>
          </button>
        })}
      </div>
    </dialog>
  );
}
