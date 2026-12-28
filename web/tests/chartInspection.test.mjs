import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectChart, contextualChart } from '../src/lib/chartInspection.ts';
import { observationText } from '../src/lib/observation.ts';

const metric = { key: 'train/kl', label: 'KL', unit: '' };
const series = (id, values, regime = '') => ({
  id, arm: id, regime, metrics: { [metric.key]: values.map(([step, value, n = 1]) => ({step, value, n})) },
});
const select = (visible, extra = {}) => ({
  node: {id:'v7', title:'GRAZE'}, metric, mode:'grouped', smoothing:0, logScale:false,
  visible, label:s => s.id, runs:[], ...extra,
});

test('a KL peak keeps exact neighbours, the chosen series and the same-step contrast after refresh', () => {
  const a = series('passing_s43', [[27,.029944],[28,.063844],[29,.014011]]);
  const b = series('graze_s43', [[28,.006877]]);
  const view = select([b,a], {smoothing:.5, source:'panel', runs:[
    {id:'panel/a', arm:a.arm, regime:'', seed:'43',config:{probe_layer:27,access_key:'PRIVATE',model:'/PRIVATE/dir',cmd:'private script'}},
    {id:'panel/b', arm:b.arm, regime:'', seed:'',config:{probe_layer:27}},
  ]});
  const {observation, rows} = inspectChart(view, {start:28, end:28, focus:a.id});
  const snapshot = observationText(observation);
  assert.deepEqual(observation.series, [a.id,b.id]);
  assert.equal(rows[0].delta, '+0.056967');
  assert.equal(rows[1].value, '0.063844');
  assert.equal(rows[1].displayed, '0.046894');
  assert.match(snapshot, /局部峰值/);
  assert.match(snapshot, /Step 27 0.029944.*\+0.0339.*Step 29 0.014011.*-0.049833/);
  assert.match(snapshot, /Seed 43（名称标记）/);
  assert.match(snapshot, /probe_layer=27/);
  assert.doesNotMatch(snapshot, /private/i);
  a.metrics[metric.key][1].value = 99;
  view.runs[0].config.probe_layer = 42;
  assert.equal(observationText(observation),snapshot);
});

test('a range compares only common samples and distinguishes missing points from a measured zero', () => {
  const a = series('a', [[0,0],[3,2],[6,10]]);
  const b = series('b', [[0,3],[1,99],[3,1]]);
  const c = series('c', [[3,4]], 'another');
  const {rows, observation} = inspectChart(select([a,b,c,series('none',[])]), {start:0,end:6});
  assert.deepEqual(observation.steps,[0,6]);
  assert.equal(rows[0].value,'4');
  assert.equal(rows[0].min,'Step 0 0');
  assert.equal(rows[1].delta,'-1 · 2 步');
  assert.equal(rows[1].trend,'端点缺测');
  assert.equal(rows[2].delta,'条件不同');
  assert.equal(rows[3].value,'缺测');
  const missing = inspectChart(select([a,b]),{start:1,end:1,focus:'a'});
  assert.equal(missing.rows[0].value,'缺测');
  assert.equal(missing.rows[1].delta,'无共同点');
});

test('the grouped point count is independent of which Seeds supplied it', () => {
  const data = series('arm', [[28,1,2]]);
  const runs = [0,43].map(seed => ({arm:'arm', regime:'', id:String(seed), seed:'', config:{seed}}));
  const runSeries = [series('0',[[28,0],[28,2]]),series('43',[[29,8]])];
  const pin = {start:28,end:28};
  const grouped = inspectChart(select([data],{runs,runSeries}),pin).rows[0];
  assert.equal(grouped.seed,'均值 n=2 · Seed 0、Seed 43 缺测');
  const single = inspectChart(select([runSeries[0]],{runs,runSeries,mode:'seeds'}),pin).rows[0];
  assert.equal(single.seed,'Seed 0');
  assert.equal(single.value,'2');
});

test('contextual chart questions resolve one metric and optional steps without a model', () => {
  const visible = [series('a', [[0,1],[2,5],[7,0]]), series('b', [[0,3],[2,6]])];
  const view = select(visible, { metrics:[
    {...metric, label:'底座偏移 · KL', smooth:false},
    {...metric, key:'train/step_kl', label:'单步偏移 · StepKL'},
  ], smoothing:.6 });
  const summary = contextualChart('底座偏移为什么涨了？', view);
  assert.equal(summary.metric,'train/kl');
  assert.equal(summary.smoothing,0);
  assert.match(observationText(summary),/最高 Step 2 5/);
  assert.match(observationText(summary),/b 最新 Step 2 原始 6/);
  assert.deepEqual(contextualChart('第27层的底座偏移',view).steps,[0,7]);
  assert.deepEqual(contextualChart('KL 第 0 至 2 步',view).steps,[0,2]);
  assert.deepEqual(contextualChart('train/kl Step 4',view).steps,[4]);
  assert.match(observationText(contextualChart('KL Step 4',view)),/缺测/);
  assert.equal(contextualChart('StepKL',view),undefined);
  assert.equal(contextualChart('KL 和单步偏移',view),undefined);
  assert.equal(contextualChart('帮我写摘要',view),undefined);
  assert.equal(contextualChart('这张图呢？',{...view,expandedChartKey:'train/kl'}).metric,'train/kl');
});

test('explicit versions, hidden runs and individual seeds never fall back to another visible experiment', () => {
  const a = series('passing',[[28,1]]);
  const run = {id:'run-one',arm:'passing',regime:'',seed:'43',eval_every:80,final_step:80,samples:128};
  const hidden = {id:'run-two',arm:'alternative',regime:'',seed:'42'};
  const view = select([a],{metrics:[{...metric,smooth:false}],runs:[run,hidden]});
  assert.equal(contextualChart('v6 KL Step28', view), undefined);
  assert.equal(contextualChart('alternative KL',view), undefined);
  assert.equal(contextualChart('s42 的 KL',view),undefined);
  const item = contextualChart('v7 Seed 43 KL Step 28',view);
  assert.match(observationText(item),/每 80 步评测 · 最终评测 Step 80 · 最终样本数 128/);
  const mixed = {...view,runs:[run,{...run,id:'run-three',seed:'42'}]};
  assert.equal(contextualChart('Seed 43 KL',mixed),undefined);
  assert.equal(contextualChart('Seed 43 KL',{...mixed,mode:'seeds',visible:[{...a,id:run.id,seed:'43'}]}).mode,'seeds');
});

test('same-step differences mark different contributing seeds even when both methods list the same runs', () => {
  const rows = [series('a', [[28,2]]),series('b', [[28,1]])];
  const runs = rows.flatMap(({arm}) => ['42','43'].map(seed => ({arm,regime:'',id:arm+seed,seed})));
  const runSeries = [series('a42',[[28,2]]),series('a43',[]),series('b42',[]),series('b43',[[28,1]])];
  const result = inspectChart(select(rows,{runs,runSeries}),{start:28,end:28});
  assert.equal(result.rows[1].delta,'+1 · 跨 Seed');
});

test('a deliberate selection handles deictic questions, but never overrides an explicit mismatch', () => {
  const a = series('a', [[27,1],[28,5],[29,1]]);
  const view = select([a], {metrics:[{...metric,smooth:false}]});
  const item = inspectChart(view,{start:28,end:28,focus:a.id}).observation;
  assert.equal(contextualChart('',view,item),item);
  assert.equal(contextualChart('这个怎么回事',view,item),item);
  a.metrics[metric.key][1].value=900;
  assert.equal(contextualChart('KL Step 28',view,item),item);
  assert.equal(contextualChart('train/another_metric 怎么了',view,item),undefined);
  assert.equal(contextualChart('s42 这一步',view,item),undefined);
  assert.equal(contextualChart('v6 这个怎么回事',view,item),undefined);
  assert.equal(contextualChart('这个怎么回事',{...view,visible:[]},item),undefined);
  assert.deepEqual(contextualChart('换成第 27 步',view,item).steps,[27]);
  assert.equal(inspectChart(view,{start:28,end:28,focus:'not-here'}),undefined);
});

test('large chart selections retain the focus and a direct control while disclosing omissions', () => {
  const visible = Array.from({length:100},(_,i)=>series('method-'+i, [[27,1],[28,i],[29,1]],i>97?'chosen':'other'));
  const runs = visible.map(s => ({id:'run-'+s.id, arm:s.arm,regime:s.regime,seed:'42',config:{name:'a'.repeat(40)}}));
  const item = inspectChart(select(visible,{runs}), {start:28,end:28,focus:'method-99'}).observation;
  assert.deepEqual(item.series.slice(0,2),['method-99','method-98']);
  assert.match(observationText(item),/局部峰值/);
  assert.match(item.summary,/精简.*未列出/);
  assert.ok(Buffer.byteLength(JSON.stringify(item))<6000);
  assert.ok(item.refs.length<=64 && item.facts.length<=128);
});

function traceWithUpdates(id, peak, paired, stepKL) {
  const s = series(id, [[28,peak],[29,.01],[32,paired]]);
  const at = (step,value) => ({step,value,n:1});
  s.metrics.rollout = [at(28,7),at(29,8),at(32,8)];
  s.metrics.sub_step = [at(28,4),at(29,1),at(32,4)];
  s.metrics['train/step_kl'] = [at(28,stepKL)];
  return s;
}

test('KL evidence keeps each displayed method’s rollout, single-update KL and raw next-rollout counterpart', () => {
  const visible = [traceWithUpdates('a',.063844,.011094,.000416),traceWithUpdates('b',.006877,.009565,.000471)];
  const runs = visible.map(s => ({arm:s.arm, regime:s.regime, id:'run/'+s.arm, seed:'43'}));
  const runSeries = visible.map((s,i)=>({...s,id:runs[i].id,seed:'43'}));
  const view = select(visible,{runs,runSeries,metrics:[{...metric,smooth:true}],smoothing:.5});
  const item = contextualChart('KL Step 28',view);
  assert.equal(item.mode,'grouped');
  assert.deepEqual(item.steps,[28]);
  assert.match(observationText(item),/rollout=7，sub_step=4.*train\/step_kl 0.000416.*Step 29 进入 rollout=8，sub_step=1.*同位置 Step 32 train\/kl 0.011094/);
  assert.match(observationText(item),/train\/step_kl 0.000471.*同位置 Step 32 train\/kl 0.009565/);
  assert.doesNotMatch(observationText(item),/单 Seed 原始值/);
});

test('a true single seed follows actual update coordinates, even with a nonuniform cadence or missing step KL', () => {
  const s=series('run-a',[[7,4],[8,8],[10,1],[20,0]]);
  const at=(step,value)=>({step,value,n:1});
  s.metrics.rollout=[at(7,2),at(8,3),at(10,3),at(20,4)];
  s.metrics.sub_step=[at(7,2),at(8,1),at(10,2),at(20,2)];
  const view=select([s],{mode:'seeds'});
  const inspect=()=>observationText(inspectChart(view,{start:7,end:7}).observation);
  assert.match(inspect(),/rollout=2，sub_step=2.*Step 8 进入 rollout=3.*同位置 Step 10 train\/kl 1/);
  assert.doesNotMatch(inspect(),/train\/step_kl/);
  s.metrics['train/kl']=s.metrics['train/kl'].filter(p=>p.step!==10);
  assert.doesNotMatch(inspect(),/同位置/);
});

test('a grouped mean of different rollout positions is not an actual update', () => {
  const a=traceWithUpdates('a',2,4,.001), b=traceWithUpdates('b',4,8,.003);
  a.metrics.rollout[0].value=6;
  b.metrics.rollout[0].value=8;
  const s=traceWithUpdates('aggregate',3,6,.002);
  for (const points of Object.values(s.metrics)) for (const p of points) p.n=2;
  const runs=[a,b].map((r,i)=>({arm:s.arm,regime:s.regime,id:r.id,seed:String(i)}));
  const view=select([s],{runs,runSeries:[a,b]});
  const inspect=()=>observationText(inspectChart(view,{start:28,end:28}).observation);
  assert.match(inspect(),/同组未平滑均值.*train\/step_kl 0.002/);
  assert.doesNotMatch(inspect(),/rollout=|sub_step=|同位置/);
  b.metrics['train/step_kl']=[];
  assert.doesNotMatch(inspect(),/train\/step_kl/);
});
