import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMatrix, matrixMetrics, catalog, delta, exportMatrix, formatDelta, measureText,
} from '../src/autonomy/evaluation.ts';
import { groupCells } from '../src/autonomy/runs.ts';

const event=(kind,id,body)=>({kind,id,body,mission:'m'});
const protocol=id=>event('protocol',id,{name:'bench_1',dataset_version:'v1',split:'test',command:'test',
  directions:{accuracy:'max',loss:'min'}});
const score=(run,value,extra={})=>event('score','s'+run,{run,protocol:'p',origin:'program',
  values:{accuracy:value,loss:value}, ...extra});
const cell=(node,seed,run)=>({node,seed,variant:{},key:node+seed,task:run,score:run?'s'+run:null,
  attempts:run?[run]:[],protocol:'p',state:run?'done':'missing',eligible:!run});
const setup=(events)=>({mission:{id:'m'},events:[protocol('p'),...events],tasks:[]});
const data=catalog(setup([score('a',0),score('b',.2),score('c',.2),score('d',.4),score('e',1),
  score('f',1,{passes:false}),score('g',1)]));
const plan=[cell('A',0,'a'),cell('A',1,'b'),cell('B',1,'c'),cell('B',0,'d'),
  cell('C',0,'e'),cell('C',1,null),cell('D',0,'f'),cell('D',1,'g')];

test('pairs equal seeds independent of order, preserves zeros, and excludes partial and below-threshold cells from ranking',()=>{
  const {rows,columns:[col]}=buildMatrix(data,[],'accuracy',plan);
  const [a,b,c,d]=rows.map(r=>r.cells.get(col.id));
  assert.equal(measureText('accuracy',a),'10.00% ± 14.14%');
  assert.equal(measureText('accuracy',c),'100.00%');
  assert.equal(formatDelta('accuracy',delta(b,a)),'+20.00 pt');
  assert.equal(delta(c,b),null);
  assert.equal(delta(d,b),null);
  assert.equal(delta({...b,entries:[{...b.entries[0],seed:2},b.entries[1]]},a),null);
  assert.deepEqual(col.ranks,[b.mean,a.mean]);
  assert.deepEqual(buildMatrix(data,[],'loss',plan).columns[0].ranks,[a.mean,b.mean]);
});

test('manual results from another source or protocol are distinct and do not get unpaired ranks',()=>{
  const snapshot=setup([protocol('v2'),score('x',0),score('x',.9,{origin:'human'}),score('z',.5,{protocol:'v2'})]);
  snapshot.events[2].id='human';
  snapshot.events.push({...score('y',1),mission:'elsewhere'});
  const {rows,columns}=buildMatrix(catalog(snapshot),[],'accuracy',null);
  assert.deepEqual(columns.map(c=>[c.protocol.id,c.origin]),[['p','program'],['p','human'],['v2','program']]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].cells.get(columns[0].id).mean,0);
  assert.ok(columns.every(c=>!c.ranks.length));
});

test('historic group uses only its own dispatches and their recoveries, independent of later reruns',()=>{
  const group=event('batch','group',{members:[{...cell('A',0,'first'),task:'first'}]});
  const snapshot=setup([group,event('recovery','r',{previous:'first',task:'retry'}),score('retry',.5),score('unrelated',.9)]);
  snapshot.tasks=['first','retry','unrelated'].map(id=>({id,mission:'m',kind:'run',
    request:{command:'test'},state:id==='first'?'interrupted':'done'}));
  const [result]=groupCells(snapshot,group);
  assert.equal(result.task,'retry');
  assert.equal(result.score,'sretry');
  assert.deepEqual(result.attempts,['first','retry']);
  assert.equal(result.eligible,false);
  assert.deepEqual(groupCells(snapshot,{...group,mission:'other'}),[]);
});

test('exports include evidence scope, coverage and constraints and escape spreadsheet, Markdown and TeX input',()=>{
  const {rows,columns}=buildMatrix(data,[{id:'A',title:'=bad("x") | <b> & 1%'}],'accuracy',plan);
  const dump=type=>exportMatrix(rows,columns,'accuracy',type);
  const csv=dump('csv');
  assert.match(csv,/"'=bad\(""x""\)/);
  assert.match(csv,/bench_1 · v1 · test · p · program/);
  assert.match(csv,/未齐 · 1\/2 · seed 0/);
  assert.match(csv,/未过门槛 · 2\/2/);
  assert.match(dump('md'),/\\\| &lt;b&gt; &amp;/);
  assert.match(dump('tex'),/bench\\_1/);
  assert.match(dump('tex'),/\\& 1\\%/);
});

test('re-evaluation offers new metrics without merging stale formulas, masking zeros, or rerunning the source',()=>{
  const original=score('a',.71);
  const derived=(id)=>event('protocol',id,{name:'bench_1',derived_from:'p',directions:{roc_auc:'max'}});
  const measured=(id,run,protocol,value)=>event('score',id,{run,protocol,origin:'program',values:{roc_auc:value}});
  const source=catalog(setup([original, score('b',.6), derived('v1'), measured('old','a','v1',.73),
    derived('v2'),measured('new','a','v2',0),measured('late','b','v1',.80),
    derived('v3'),measured('another-group','z','v3',1)]));
  const cells=[cell('A',0,'a'),cell('A',1,'b')];
  assert.deepEqual(matrixMetrics(source,cells),['accuracy','loss','roc_auc']);
  const stats=buildMatrix(source,[],'roc_auc',cells);
  assert.equal(stats.columns[0].protocol.id,'v2');
  const result=stats.rows[0].cells.get(stats.columns[0].id);
  assert.equal(result.count,1);
  assert.equal(result.mean,0);
  assert.equal(result.entries[0].score.id,'new');
  assert.ok(!result.entries[1].score && !result.entries[1].eligible);
  const other=buildMatrix(source,[],'roc_auc',[cell('A',0,'z')]);
  assert.equal(other.columns[0].protocol.id,'v3');
  const before=buildMatrix(source,[],'accuracy',cells);
  assert.equal(before.rows[0].cells.get(before.columns[0].id).entries[0].score.id,original.id);
});
