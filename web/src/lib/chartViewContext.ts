import { armLabel, regimeLabel } from './aliases.ts';
import type { AliasGlossary, CurveResponse, CurveSeries, MetricSpec, ResearchNode } from '../types';
import type { Observation } from './observation';

// The viewport can tell us which plots are on screen, never which point the user meant.
export function chartViewContext(node:ResearchNode,shown:CurveSeries[],curves:CurveResponse,
  aliases:AliasGlossary|undefined, visible:MetricSpec[], colors:Map<string,string>,
  mode:'grouped'|'seeds', smoothing:number, logScale:boolean):Observation {
  const series:string[]=[];
  const experiments:string[]=[];
  let budget=3800;
  const size=(s:string)=>new TextEncoder().encode(s).length;
  for(const s of shown){
    const seeds=curves.runs.filter(r=>mode==='seeds' ? r.id===s.id :
      r.regime===s.regime && r.arm===s.arm).map(r=>r.seed).filter(Boolean);
    const label=[s.regime&&regimeLabel(s.regime,aliases),armLabel(s.arm,aliases),s.display_suffix].filter(Boolean).join(' ');
    const line=[label.slice(0,110),seeds.length&&'Seed '+[...new Set(seeds)].slice(0,8).join('/'),colors.get(s.id)]
      .filter(Boolean).join(' · ');
    budget-=size(line)+size(s.id)+8;
    if(budget<0||series.length>=32)break;
    series.push(s.id);
    experiments.push(line);
  }
  const plots=visible.slice(0,16).map(m=>m.label.slice(0,42)+' ('+m.key.slice(0,80)+')');
  return {
    kind:'version',node:node.id,title:'曲线页 · '+node.id,
    summary:node.title+' · 当前显示 '+shown.length+' 条曲线 · '+(logScale?'对数轴':'线性轴'),
    facts:[
      '这是当前 LabTree 工作台的界面状态。没有选定具体点或区间，不推测用户注视的位置。',
      plots.length?'视口内的指标卡片  '+plots.join('、'):'当前未确认具体指标卡片。',
      ...experiments, ...(shown.length>experiments.length?['另有 '+(shown.length-experiments.length)+' 条曲线未逐条列出。']:[]),
    ],
    series,mode,smoothing,observedAt:new Date().toISOString(),
  };
}
