import type {
  ArtifactBody, AutonomyNode, BatchCell, BatchCommand, CheckpointBody, JournalEvent, MissionSnapshot,
  ProtocolBody, RunParams, ScoreBody,
} from './types';

export type GroupEvent = JournalEvent<BatchCommand & {
  members: {key:string; code:string; task:string; node:string; checkpoint:string|null; protocol:string|null; seed:number; variant:RunParams}[];
}>;
export type InputVersion = JournalEvent<CheckpointBody>;
export type Benchmark = JournalEvent<ProtocolBody>;
export type ResultFile = JournalEvent<ArtifactBody>;
type Score = JournalEvent<ScoreBody>;

export function catalog(snapshot: MissionSnapshot) {
  const inputs: InputVersion[] = [], protocols: Benchmark[] = [], groups: GroupEvent[] = [];
  const scores = new Map<string, Score>();
  const samples = new Map<string, ResultFile>();
  const files = new Map<string, ResultFile[]>();
  for (const event of snapshot.events) {
    if (event.mission !== snapshot.mission.id) continue;
    const b = event.body;
    if (event.kind === 'checkpoint') inputs.push(event);
    if (event.kind === 'protocol') protocols.push(event);
    if (event.kind === 'batch') groups.push(event);
    if (event.kind === 'score') scores.set(event.id, event);
    if (event.kind === 'artifact') {
      const items = files.get(b.run) ?? [];
      items.push(event);
      files.set(b.run, items);
      if (b.name==='samples.scored.jsonl'||(/^samples\.jsonl?$/.test(b.name)&&samples.get(b.run)?.body.name!=='samples.scored.jsonl')) {
        samples.set(b.run, event);
      }
    }
  }
  const superseded = new Set(protocols.map(p=>p.body.supersedes));
  const current = protocols.filter(p=>p.body.command && !superseded.has(p.id));
  return { inputs, protocols, groups: groups.reverse(), current, scores, samples, files };
}

export type Catalog = ReturnType<typeof catalog>;

export function recipe(group: GroupEvent): BatchCommand {
  const { members, only, plan_id, ...command } = group.body;
  return { ...command, force:false, start:false };
}

export function matrixMetrics(data:Catalog, cells:BatchCell[]|null) {
  const protocols = new Set(cells ? cells.map(c=>c.protocol) : [...data.scores.values()].map(s=>s.body.protocol));
  const keys = new Set<string>();
  for (const p of data.protocols) {
    if (p.body.derived_from) {
      if (cells && !protocols.has(p.body.derived_from)) continue;
      for (const score of data.scores.values()) if(score.body.protocol===p.id) {
        for(const k of Object.keys(score.body.values)) keys.add(k);
      }
    } else if (protocols.has(p.id)) {
      for (const k of Object.keys(p.body.directions)) keys.add(k);
    }
  }
  return [...keys];
}

export function describeParams(variant: RunParams) {
  return Object.entries(variant).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>k+'='+String(v)).join(' · ');
}

export function aggregate(numbers: number[]) {
  if (numbers.length === 0) return {mean:null, deviation:null};
  const mean = numbers.reduce((sum,n)=>sum+n,0)/numbers.length;
  const deviation = numbers.length < 2 ? null :
    Math.sqrt(numbers.reduce((sum,n)=>sum+(n-mean)**2,0)/(numbers.length-1));
  return {mean, deviation};
}

export interface Entry {
  key: string; task: string | null; state: BatchCell['state']; attempts: string[];
  seed: number | null; score?: Score; eligible: boolean;
}

export interface Measurement {
  entries: Entry[];
  count: number;
  expected: number;
  mean: number | null;
  deviation: number | null;
  passed: boolean;
}

export interface MatrixRow {
  id: string;
  title: string;
  detail: string;
  node: string;
  cells: Map<string, Measurement>;
}

export interface MatrixColumn {
  id: string;
  protocol: Benchmark;
  origin: string;
  label: string;
  ranks: number[];
}

export function buildMatrix(
  data: Catalog, nodes: AutonomyNode[], metric: string,
  plan: BatchCell[] | null,
) {
  const seedCount = plan ? new Set(plan.map(c=>c.seed)).size : 1;
  const nodeLabels = new Map(nodes.map(n=>[n.id,n.title]));
  const inputById = new Map(data.inputs.map(i=>[i.id,i.body]));
  const protocolById = new Map(data.protocols.map(p=>[p.id,p]));
  const rows = new Map<string,MatrixRow>();
  const columns = new Map<string,MatrixColumn>();
  function insert(row: Omit<MatrixRow,'cells'>, protocolId: string, origin: string, entry:Entry) {
    const proto = protocolById.get(protocolId);
    if (!proto || !Object.hasOwn(proto.body.directions,metric)) return;
    const key = JSON.stringify([protocolId,origin]);
    if (!columns.has(key)) columns.set(key,{id:key,protocol:proto,origin,label:proto.body.name,ranks:[]});
    const r = rows.get(row.id) ?? {...row, cells: new Map<string,Measurement>()};
    rows.set(row.id,r);
    const m = r.cells.get(key) ?? {entries: [],mean:null,deviation:null,count:0,expected:seedCount,passed:false};
    m.entries.push(entry);
    r.cells.set(key,m);
  }
  if (plan) {
    // Each re-evaluation has its own immutable definition. Never mix attempts
    // from an older formula into a newer one to fill a missing seed.
    const latest = new Map<string,string>();
    const runs = new Set(plan.map(item=>item.task));
    const byProtocol = new Map<string,Map<string,Score>>();
    for (const score of data.scores.values()) {
      if (!runs.has(score.body.run)||score.body.origin!=='program'||score.body.values[metric]==null) continue;
      const proto=protocolById.get(score.body.protocol);
      const source=proto?.body.derived_from;
      if (!source || !proto) continue;
      const results=byProtocol.get(proto.id)??new Map<string,Score>();
      results.set(score.body.run,score);
      byProtocol.set(proto.id,results);
    }
    // Later runs can still use an older persistent rule. Choose the definition
    // by its registration date within this group, not the last score to arrive.
    for (const p of data.protocols) {
      if(p.body.derived_from&&byProtocol.has(p.id)) latest.set(p.body.derived_from,p.id);
    }
    for (const item of plan) {
      if (!item.protocol) continue;
      const cp = item.checkpoint && inputById.get(item.checkpoint);
      const revision=latest.get(item.protocol);
      const selected=revision ? (item.task ? byProtocol.get(revision)?.get(item.task) : undefined)
        : item.score ? data.scores.get(item.score) : undefined;
      const variant = describeParams(item.variant);
      const id = JSON.stringify([item.node,item.checkpoint,Object.entries(item.variant).sort()]);
      insert({
        id, node:item.node, title:cp ? cp.name : nodeLabels.get(item.node) ?? item.node,
        detail:[cp ? cp.version : '', variant].filter(Boolean).join(' · '),
      },revision??item.protocol,'program',{
        key:item.key, task:item.task, state:item.state, attempts:item.attempts, seed:item.seed, eligible:!revision&&item.eligible,
        score:item.state==='done' ? selected : undefined,
      });
    }
  } else {
    // Results outside a managed plan have no guaranteed pairing. Keep individual runs separate.
    for (const event of data.scores.values()) {
      const b=event.body, node=b.node ?? '';
      const origin=b.origin ?? event.source;
      const colId=JSON.stringify([b.protocol,origin]);
      const id=JSON.stringify([node,b.run]);
      rows.get(id)?.cells.delete(colId);
      insert({id,node,title:nodeLabels.get(node) || node || b.run,detail:b.run},b.protocol,origin,{
        key:event.id,task:b.run,state:'done',attempts:[b.run],seed:null,score:event,eligible:false,
      });
    }
  }
  for (const col of columns.values()) {
    const values = new Set<number>();
    for (const r of rows.values()) {
      const cell = r.cells.get(col.id);
      if (!cell) continue;
      const nums = cell.entries.map(e=>e.score?.body.values[metric]).filter((v):v is number=>typeof v==='number' && Number.isFinite(v));
      Object.assign(cell,aggregate(nums));
      cell.count=nums.length;
      cell.passed = cell.entries.every(e=>e.score?.body.passes!==false);
      if (plan && comparable(cell) && cell.mean!==null) values.add(cell.mean);
    }
    const direction=col.protocol.body.directions[metric]==='min'?1:-1;
    if (values.size>1) col.ranks=[...values].sort((a,b)=>(a-b)*direction).slice(0,2);
  }
  return {rows:[...rows.values()], columns:[...columns.values()]};
}

export function comparable(cell:Measurement) {
  const seeds = new Set(cell.entries.map(e=>e.seed));
  return cell.passed && !seeds.has(null) && seeds.size===cell.expected &&
    cell.count===cell.expected && cell.entries.length===cell.count;
}

export function delta(cell:Measurement, baseline:Measurement | undefined) {
  if (cell.mean==null || baseline?.mean==null || cell===baseline) return null;
  if (!comparable(cell) || !comparable(baseline) || cell.count!==baseline.count) return null;
  const seeds = new Set(baseline.entries.map(e=>e.seed));
  if (!cell.entries.every(e=>seeds.has(e.seed))) return null;
  return cell.mean-baseline.mean;
}

const percentage = (metric:string)=>['acc','accuracy','recall','precision','f1','specificity','fnr','fpr'].includes(metric);

export function formatDelta(metric:string, value:number) {
  const number=Math.abs(value);
  const sign=value>0?'+':value<0?'−':'';
  return sign+(percentage(metric)&&number<=1 ? (number*100).toFixed(2)+' pt' : String(Number(number.toFixed(6))));
}

export function formatEstimate(metric:string, value:number) {
  if (metric==='roc_auc') return value.toFixed(4);
  return percentage(metric) && value>=0 && value<=1
    ? (value*100).toFixed(2)+'%' : String(Number(value.toFixed(6)));
}

export function measureText(metric:string, cell:Measurement) {
  if (cell.mean===null) return '—';
  let label=formatEstimate(metric,cell.mean);
  if (cell.deviation!==null) label+=' ± '+formatEstimate(metric,cell.deviation);
  return label;
}

const tex = (s:string)=>s.replace(/[\\%$&#_{}~^]/g,c=>({
  '\\':'\\textbackslash{}','~':'\\textasciitilde{}','^':'\\textasciicircum{}',
} as Record<string,string>)[c] ?? '\\'+c);

export function exportMatrix(rows:MatrixRow[], cols:MatrixColumn[], metric:string, format:'csv'|'tex'|'md') {
  const cells = [
    ['方案 / '+metric,...cols.map(col=>[col.label,col.protocol.body.dataset_version,col.protocol.body.split,
      col.protocol.id,col.origin].filter(Boolean).join(' · '))],
    ...rows.map(r=>[[r.title,r.detail].filter(Boolean).join(' · '),...cols.map(c=>{
      const v=r.cells.get(c.id);
      if(!v) return '—';
      const measured=v.entries.filter(e=>e.score?.body.values[metric]!=null).map(e=>e.seed).filter(s=>s!=null);
      const notes = [
        !v.passed && '未过门槛',
        v.count<v.expected && '未齐',
        v.entries[0]?.seed!=null && v.count+'/'+v.expected,
        measured.length && 'seed '+measured.join(','),
      ].filter(Boolean);
      return measureText(metric,v)+(notes.length?' ['+notes.join(' · ')+']':'');
    })]),
  ].map(r=>r.map(v=>v.replace(/[\r\n]+/g,' ')));
  if(format==='csv')return '\ufeff'+cells.map(r=>r.map(v=>'"'+(/^\s*[=+@-]/.test(v)?"'":'')+v.replaceAll('"','""')+'"').join(',')).join('\r\n');
  if(format==='tex')return ['\\begin{tabular}{l'+'r'.repeat(cols.length)+'}', ...cells.map(r=>r.map(tex).join(' & ')+' \\\\'), '\\end{tabular}'].join('\n');
  const lines=cells.map(r=>'| '+r.map(v=>v.replaceAll('\\','\\\\').replaceAll('|','\\|').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')).join(' | ')+' |');
  lines.splice(1,0,'| --- |'+' ---: |'.repeat(cols.length));
  return lines.join('\n');
}
