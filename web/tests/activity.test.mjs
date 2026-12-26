import assert from 'node:assert/strict';
import test from 'node:test';
import { comparison, followUp, parallel, rejectionReason, runBatches, taskActivity, runLabel, scoreCoverage, taskResult } from '../src/autonomy/activity.ts';

test('a dispatched batch is not necessarily parallel', () => {
  const tasks = [
    { kind: 'run', origin: 'lead-a', id: 'x', node: 'a', started: 1, ended: 4 },
    { kind: 'run', origin: 'lead-a', id: 'y', node: 'b', started: 4, ended: 5 },
    { kind: 'run', origin: 'lead-b', id: 'z', node: 'c', started: 5, ended: 7 },
  ];
  const [first,second] = runBatches(tasks);
  assert.equal(first.length, 2);
  assert.equal(parallel(second), false);
  assert.equal(parallel(first), false);
  first[1].started = 3;
  assert.equal(parallel(first), true);
});

test('displayed parent changes require the same protocol and origin', () => {
  const current = {protocol: 'p', origin: 'program', values:{accuracy:0.81305723}};
  const previous = {body:{...current, values:{accuracy:0.77423066}}};
  assert.equal(comparison(current, [previous]).text, '+3.88 个百分点');
  assert.equal(comparison({...current,protocol:'v2'}, [previous]), undefined);
  assert.equal(comparison({...current,origin:'agent'}, [previous]), undefined);
});

test('titles use accepted actions, rejected records remain traceable to later evidence', () => {
  const failed = {seq:1,id:'r',source:'lead-a',kind:'rejected',body:{reason:'validation error\nfork.contributions.idea-X\n...'}};
  const events = [failed,
    {seq:2,source:'lead-b',kind:'fork',body:{node:'trial',title:'验证新假设'}},
    {seq:3,source:'lead-b',kind:'queued',body:{kind:'run',node:'trial'}}];
  const tasks = ['lead-a','lead-b'].map(id=>({kind:'lead',origin:'scheduler',id,request:{instruction:'Assess progress and decide the next step.'}}));
  const activity = taskActivity({tasks, events});
  assert.match(activity.get('lead-a').title, /分叉未创建/);
  assert.match(activity.get('lead-b').title, /派发实验 · 验证新假设/);
  assert.match(rejectionReason(failed.body), /提案 ID/);
  assert.equal(followUp(events,[failed]).source,'lead-b');
  assert.equal(followUp(events,[{...failed,seq:4}]),undefined);
});

test('an evaluated open hypothesis does not show as running on a closed mission', async () => {
  const { buildNodeSummaries } = await import('../src/autonomy/lineage.ts');
  const node = {id: 'baseline', status: 'bet'};
  const snap = {mission:{state:'completed'}, tasks:[], pending:[], events:[
    {kind:'score', body:{node:'baseline', values:{accuracy:0.7}}}
  ]};
  assert.equal(buildNodeSummaries([node],snap,0).get(node.id).status.label,'已评测');
  assert.equal(node.status,'bet');
  snap.mission.state = 'active';
  assert.equal(buildNodeSummaries([node],snap,0).get(node.id).status.label,'探索中');
});

test('cache coverage counts only measured requests and isolates first requests', async () => {
  const { runtimeTotals } = await import('../src/autonomy/usage.ts');
  const task = { provider:'codex', session:'a', kind:'lead', started:1 };
  const totals = runtimeTotals({
    tasks: [
      {...task,id:'one',usage:{input_tokens:500,cached_input_tokens:400,first_input_tokens:100,first_cached_tokens:20}},
      {...task,id:'two',usage:{input_tokens:100,cached_input_tokens:80,context_tokens:95,model_context_window:1000}},
      {id:'three',kind:'agent',started:2,usage:{input_tokens:300}},
    ],
    events: [{ kind:'provider', body:{task:'two',continued_from:'one'}}],
  });
  assert.equal(totals.input,900);
  assert.equal(totals.cache,'80.0%');
  assert.equal(totals.firstCache,'20.0%');
  assert.equal(totals.sessions,1);
  assert.equal(totals.reused,1);
  assert.equal(totals.context,95);
  assert.equal(totals.partial,true);
});

test('grouped launches stay together, while cross-seed parent deltas and arbitrary last scores are hidden',()=>{
  const run=(id,seed)=>({kind:'run',id,node:'n',origin:'human',request:{params:{benchmark:'edge',seed}}});
  const a=run('a',0), b=run('b',42), c=run('c',0);
  const groups=new Map([['a',{id:'batch-1'}],['b',{id:'batch-1'}]]);
  assert.deepEqual(runBatches([a,b,c],groups),[[a,b],[c]]);
  assert.equal(runLabel(a),'edge · seed 0');
  const jobs=new Map([a,b,c].map(t=>[t.id,t]));
  const score=(run,value,protocol='p')=>({body:{run,protocol,origin:'program',values:{accuracy:value}}});
  const prior=score('a',.8), other=score('b',.9), current=score('c',.82);
  assert.equal(comparison(current.body,[other],undefined,jobs),undefined);
  assert.equal(comparison(current.body,[prior,other],undefined,jobs).text,'+2.00 个百分点');
  assert.equal(scoreCoverage([prior]),'准确率 80.00%');
  assert.equal(scoreCoverage([prior,other,score('c',.71,'new')]),'2 个基准 · 3 次评分');
});

test('a measured job summary exposes the seed, metrics and output count instead of raw JSON',()=>{
  const job={kind:'run',request:{params:{benchmark:'边界',seed:0}},
    summary:'Measured {"accuracy":0.925,"recall":0}, 2 outputs'};
  assert.equal(taskResult(job),'边界 · seed 0 · 准确率 92.50% · 召回率 0.00% · 2 份成果');
  assert.equal(taskResult({...job,kind:'agent'}),job.summary);
  assert.equal(taskResult(job,'Measured {bad}, 2 outputs'),'Measured {bad}, 2 outputs');
});
