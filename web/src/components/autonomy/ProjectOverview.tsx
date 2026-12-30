import { useState } from 'react';
import { ArrowRight, ChevronRight, GitBranch, GitCompare, Plus, Target } from 'lucide-react';
import { compactVersion, goalCodeMap, goalOptionLabel, groupMajorVersions, MISSION_STATE_META, recordedVersionStatus, runProgress, shortGoalTitle, versionCaption } from '../../autonomy/lineage';
import type { AutonomyIndexResponse, AutonomyNode, MissionRow } from '../../autonomy/types';
import { experimentHypotheses, type HypothesisSources } from '../../lib/experimentHypotheses';
import { ExperimentHypotheses, useCompletedRuns } from '../ExperimentHypotheses';
import { Button } from '../ui/button';
import { SelectField } from '../ui/controls';
import { StatusPill } from '../ui/primitives';
import { providerName } from './ActionForm';

interface Props extends HypothesisSources {
  index: AutonomyIndexResponse;
  versions: AutonomyNode[];
  onGoal: (id: string) => void;
  onNew?: () => void;
  onTree: (id: string) => void;
  onCompare: (left: string, right: string) => void;
  onRecords?: (id: string, tab: 'overview'|'charts') => void;
}

function links(goal: MissionRow) {
  return goal.version_ids ?? goal.spec.scope?.nodes ?? [];
}

function linkedLabel(versions: AutonomyNode[]) {
  if (!versions.length) return '未关联版本';
  const groups = groupMajorVersions(versions);
  const keys = groups.map(g => g.key);
  if (groups.length <= 3 && keys.every(k => /^v\d+/i.test(k))) {
    const suffix = versions.length > groups.length ? `（${versions.length} 节点）` : '';
    return '关联 ' + keys.join('、') + suffix;
  }
  return versions.length > groups.length
    ? `关联 ${groups.length} 大版本（${versions.length} 节点）`
    : `关联 ${versions.length} 个版本`;
}

function ChangeBadge({node}: {node: AutonomyNode}) {
  const summary = node.curve_summary!;
  const {recent} = useCompletedRuns(node, summary.completed_ids ?? []);
  const gaps = summary.runs - summary.completed + (summary.missing ?? 0);
  const alerts = [
    recent.size && `新完成 ${recent.size}`, summary.reversals && `排名翻转 ${summary.reversals}`,
    gaps && `待补记录 ${gaps}`,
  ].filter(Boolean);
  if (!alerts.length) return null;
  return <span className="shrink-0 text-xs tabular-nums text-accent-ink" title={alerts.join(' · ')}>
    {alerts[0]}{alerts.length>1 && <span className="hidden xl:inline"> · {alerts.slice(1).join(' · ')}</span>}
  </span>;
}

export function ProjectOverview({index, versions, onGoal, onNew, onTree, onCompare, onRecords, snapshot, claims}: Props) {
  const [filter, setFilter] = useState('all');
  const goals = [...index.missions].sort((a,b)=>a.created-b.created);
  const goalCodes = goalCodeMap(goals);
  const visible = [...versions].filter(n=>filter==='all' || (filter==='none'
    ? !goals.some(g=>links(g).includes(n.id))
    : goals.some(g=>g.id===filter && links(g).includes(n.id))));
  const groups = groupMajorVersions(visible);
  const selected = groups[0]?.primary;
  const previous = selected && (visible.find(n=>n.id===selected.parent) ?? groups[1]?.primary);
  const countStyle = "ml-2 rounded-md bg-hover-2 px-1.5 py-0.5 text-xs font-normal tabular-nums text-ink-2";

  return <div className="mx-auto grid w-full max-w-[1344px] min-w-0 grid-cols-1 gap-7 px-4 py-5 text-ink sm:px-6 sm:py-6">
    <section aria-labelledby="project-goals" className="grid min-w-0 gap-3">
      <header className="flex items-center justify-between gap-2">
        <h1 id="project-goals" className="text-heading-14">项目目标 <span className={countStyle}>{goals.length}</span></h1>
        {onNew && <Button onClick={onNew}><Plus size={15}/>新建目标</Button>}
      </header>
      {goals.length ? <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-[repeat(auto-fit,minmax(340px,1fr))]">
        {goals.map(g=>{
          const status=MISSION_STATE_META[g.state];
          const related=versions.filter(n=>links(g).includes(n.id));
          const pending=index.project?.decisions.filter(ev=>ev.mission===g.id).length;
          const lead=g.spec.providers[0];
          const code = goalCodes.get(g.id);
          const { title: short } = shortGoalTitle(g.spec.goal, 34);
          return <button key={g.id} onClick={()=>onGoal(g.id)} title={short}
            className="group grid min-w-0 content-between gap-4 rounded-lg border border-line bg-surface p-4 text-left shadow-btn transition-colors hover:border-line-strong">
            <span className="flex min-w-0 items-center gap-2.5">
              {code ? <span className="shrink-0 rounded bg-inset px-1.5 py-0.5 font-mono text-xs font-semibold text-ink-2">{code}</span>
                : <Target size={16} className="shrink-0 text-ink-2"/>}
              <span className="truncate min-w-0 flex-1 text-heading-14">{short}</span>
              <ArrowRight size={16} className="shrink-0 text-ink-3 transition-transform group-hover:translate-x-0.5 group-hover:text-ink"/>
            </span>
            <span className="flex flex-wrap items-center gap-x-3 gap-y-2 text-copy-13 text-ink-2">
              {pending ? <StatusPill tone="orange">{pending} 项待决定</StatusPill> :
                <StatusPill tone={status.tone}>{status.label}</StatusPill>}
              {lead && <span>{providerName[lead]}</span>}
              <span className="ml-auto truncate" title={related.map(n=>n.title).join('\n')}>{linkedLabel(related)}</span>
            </span>
          </button>
        })}
      </div> : <div className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-copy-13 text-ink-2">
        {onNew?'新建一个目标，和 Lead 讨论你想解决的问题。':'暂无目标'}
      </div>}
    </section>

    <section className="grid min-w-0 gap-3" aria-labelledby="project-versions">
      <header className="flex flex-wrap items-center gap-2">
        <h2 id="project-versions" className="mr-auto text-heading-14">版本历史 <span className={countStyle}>{groups.length} 大版本 · {visible.length} 节点</span></h2>
        {goals.length>0 && versions.length>0 && <SelectField label="按目标筛选版本" value={filter} onChange={setFilter}
          className="max-w-36 sm:max-w-60" options={[{value:'all',label:'全部版本'},
            ...goals.map(g=>({value:g.id,label:goalOptionLabel(goals, g, 26)})), {value:'none',label:'未关联目标'}]}/>}
        {previous && <Button variant="outline" onClick={()=>onCompare(selected.id,previous.id)} aria-label="对照版本" title="对照版本">
          <GitCompare size={15}/><span className="max-sm:sr-only">对照版本</span>
        </Button>}
      </header>
      {groups.length ? <div className="min-w-0 divide-y divide-line rounded-lg border border-line bg-surface">
        {groups.map(({ primary: n, children })=>{
          const {name,tag,code,fullName}=compactVersion(n.title, n.id);
          const status=recordedVersionStatus(n);
          const linked=goals.filter(g=>links(g).includes(n.id));
          const metrics=n.metrics?.length || 0;
          return <details key={n.id} className="group min-w-0">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2.5 px-3 py-2.5 text-sm hover:bg-hover [&::-webkit-details-marker]:hidden">
              <ChevronRight size={14} className="shrink-0 text-ink-3 transition-transform group-open:rotate-90"/>
              {tag ? <span className="w-8 shrink-0 rounded bg-inset py-0.5 text-center font-mono text-xs font-medium text-ink-2">{tag}</span> :
                <GitBranch size={15} className="shrink-0 text-ink-3"/>}
              <span className="min-w-0 flex-1 truncate font-medium" title={n.title}>{name}</span>
              <code className="hidden shrink-0 rounded bg-hover px-1.5 py-0.5 font-mono text-[11px] text-ink-3 sm:inline">{code}</code>
              {children.length > 0 && (
                <span className="shrink-0 rounded bg-inset px-1.5 py-0.5 text-xs tabular-nums text-ink-2">
                  +{children.length} 子分支
                </span>
              )}
              {!!n.curve_summary?.runs && <ChangeBadge key={n.metrics_source} node={n}/>}
              {runProgress(n)&&<span className="hidden shrink-0 text-copy-13 tabular-nums text-ink-2 lg:block" title={n.curve_summary?.updated||''}>{runProgress(n)}</span>}
              <span className="hidden w-24 text-right text-copy-13 text-ink-2 md:block" title={linked.map(g=>g.spec.goal).join('\n')}>
                {linked.length>0 && '关联 '+linked.length+' 个目标'}
              </span>
              <StatusPill className="ml-1 w-[5.25rem] shrink-0 sm:ml-4" tone={status.tone}>{status.label}</StatusPill>
            </summary>
            <div className="grid min-w-0 gap-3 px-4 pb-4 pt-1 text-copy-13 text-ink-2 sm:pl-[4.5rem]">
              {fullName !== name && <p className="text-ink"><span className="mr-2 font-medium text-ink-3">完整名称</span>{fullName}</p>}
              {!!n.curve_summary?.runs && <ExperimentHypotheses links={experimentHypotheses(n, {
                snapshot, claims, ideas: index.project?.ideas,
              })}/>}
              {!!(n.verdict || (!n.curve_summary?.runs && n.bet)) && <p className="line-clamp-3 max-w-[85ch] break-words leading-relaxed">
                <span className="mr-2 font-medium text-ink">{n.verdict?'历史结论':'待验证的想法'}</span>{n.verdict || n.bet}
              </p>}
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                {linked.length ? <><span>关联目标</span>{linked.map(g=><button key={g.id} onClick={()=>onGoal(g.id)}
                  className="max-w-full truncate text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink">{goalOptionLabel(goals, g, 30)}</button>)}</> :
                  <span>未关联目标</span>}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={()=>onTree(n.id)}><GitBranch size={14}/>查看演化树</Button>
                {onRecords && <Button size="sm" variant="outline" onClick={()=>onRecords(n.id,'overview')}>
                  实验记录{metrics>0?' · '+metrics:''}</Button>}
                {onRecords && n.metrics_source && <Button size="sm" variant="outline" onClick={()=>onRecords(n.id,'charts')}>曲线</Button>}
              </div>
              {children.length > 0 && (
                <details className="rounded-md border border-line bg-page px-3 py-2">
                  <summary className="cursor-pointer text-xs font-medium text-ink-2 hover:text-ink">
                    展开下级子分支与分片 ({children.length})
                  </summary>
                  <div className="mt-2 divide-y divide-line-soft">
                    {children.map(child => {
                      const cCap = compactVersion(child.title, child.id);
                      const cStatus = recordedVersionStatus(child);
                      return (
                        <div key={child.id} className="flex flex-wrap items-center gap-2 py-1.5 text-xs">
                          <code className="shrink-0 rounded bg-surface px-1.5 py-0.5 font-mono text-[11px] text-ink-2">{child.id}</code>
                          <button type="button" onClick={() => onTree(child.id)} className="min-w-0 flex-1 truncate text-left font-medium text-ink hover:underline">
                            {cCap.name}
                          </button>
                          {onRecords && child.metrics_source && (
                            <button type="button" onClick={() => onRecords(child.id, 'charts')} className="text-accent-ink hover:underline">曲线</button>
                          )}
                          <StatusPill tone={cStatus.tone}>{cStatus.label}</StatusPill>
                        </div>
                      );
                    })}
                  </div>
                </details>
              )}
            </div>
          </details>
        })}
      </div> : <p className="rounded-lg border border-dashed border-line py-6 text-center text-copy-13 text-ink-2">
        {filter==='all'?'还没有项目版本。':'没有符合筛选条件的版本。'}
      </p>}
    </section>
  </div>;
}
