import assert from 'node:assert/strict';
import test from 'node:test';
import { attachHypotheses, experimentHypotheses } from '../src/lib/experimentHypotheses.ts';
import { experimentChanges, runHistory } from '../src/lib/experimentChanges.ts';
import { experimentRows, methodMatcher } from '../src/lib/experimentData.ts';

test('new runs remain visible before the first sample and after a summary-only finish', () => {
  const runs = [
    {arm:'warmup', regime:'A', completed:false},
    {arm:'warmup', regime:'B', completed:true, summary:{score:0}},
    {arm:'warmup', regime:'A', completed:false},
    {arm:'traced', regime:'A', completed:false},
  ];
  const traced = {arm:'traced', regime:'A', metrics:{score:[{step:8, value:2}]}};
  const rows = experimentRows([], [traced], [{key:'score'}], methodMatcher(runs), true, runs);
  assert.deepEqual(rows.map(({row, source, curveOnly}) => [row.arm, row.regime, row.values, source, curveOnly]), [
    ['traced', 'A', {score:2}, 'trace', true],
    ['warmup', 'A', {}, 'pending', true],
    ['warmup', 'B', {score:0}, 'summary', false],
  ]);
});


const node = {id:'version'};
const metrics = [{key:'score', label:'准确率 ↑', unit:'%', in_table:true, primary:true}];
const run = {id:'runs/base', arm:'base', regime:'', seed:'42', last_step:0, status:'pending', completed:false, values:{}};

test('a new run can be tracked before a reading without inventing a live worker or Step 0', () => {
  const data = {runs:[run], available_metrics:metrics};
  const gpu = {ok:true, data:{node_id:'another', workers:[{name:'base',step:7}]}};
  const first = experimentChanges(node, data, gpu, {});
  assert.match(first.headline, /新增 1 项/);
  assert.match(first.notices[0].summary, /等待首条记录/);
  assert.doesNotMatch(first.notices[0].summary, /Step|运行中/);
  gpu.data.node_id = node.id;
  const next = experimentChanges(node, data, gpu, first.current);
  assert.equal(next.unread, 0);
  assert.match(next.notices[0].summary, /运行中 · Step 7/);
  data.runs = [{...run, status:'completed', completed:true, summary:{score:0}}];
  const final = experimentChanges(node, data, null, first.current);
  assert.match(final.notices[0].summary, /0%/);
  assert.equal(final.unread, 1);
  assert.equal(experimentChanges(node, data, null, final.current).notices.length, 0);
});

test('rank reversal references include each measurement and cadence, never commands or a trace value', () => {
  const runs = [1,9,3,6].map((score, i) => ({
    ...run, id:`trial-${i}`, arm:i<2?'base':'trial', seed:String(i%2+42),
    status:'completed', completed:true, summary:{score}, last_step:8, final_step:8, samples:12,
    command:'not-for-chat', values:{score:888}, eval_every:i===0?2:8,
  }));
  const data = {runs, available_metrics:metrics, comparisons:[
    {kind:'reversal', metric:'score', runs:runs.map(r=>r.id), fields:['eval_every']},
  ]};
  const aliases = {arms:{base:'基线 (s42)', trial:'新方法 (s42)'}};
  const [notice] = experimentChanges(node, data, null, runHistory(runs), aliases).notices;
  assert.equal(notice.title, '排名翻转 · 基线 与 新方法');
  assert.match(notice.summary, /1% < 3%.*9% > 6%.*n=12.*2\/8/);
  assert.equal(notice.facts.length, 4);
  assert.deepEqual(notice.refs, runs.map(r=>r.id));
  assert.doesNotMatch(JSON.stringify(notice), /888|not-for-chat/);
});

test('only explicit version, prediction and claim links accompany the measurement', () => {
  const snapshot = {
    tasks: [{node:'version',request:{idea:'idea'},id:'task'}],
    events: [
      {id:'fork',kind:'fork',body:{node:'version',idea:'idea'}},
      {id:'claim',kind:'argument',body:{kind:'claim',node:'version',text:'recorded',evidence:['artifact']}},
      {id:'verify',kind:'verification',body:{node:'version',predictions:{idea:'test'},evidence:['score']}},
      {id:'other',kind:'fork',body:{node:'other',parent:'version',idea:'ignore'}},
    ],
    ideas: [{id:'idea',body:{prediction:'expectation'}},{id:'ignore',body:{text:'unrelated'}}],
  };
  const links = experimentHypotheses({...node,bet:'hypothesis'}, {snapshot,claims:[
    {id:'paper',title:'paper statement',node_ids:['version']},
    {id:'wrong',title:'unrelated',node_ids:['other']},
  ]});
  const notice = attachHypotheses({facts:['measured'],refs:['run']},links);
  assert.deepEqual(notice.refs,['run','version','claim','artifact','idea','task','fork','verify','score','paper']);
  assert.match(notice.facts.join(' '), /hypothesis.*recorded.*expectation.*paper statement/);
  assert.doesNotMatch(JSON.stringify(notice), /unrelated/);
  assert.match(attachHypotheses({facts:[]},[]).facts[0], /暂无明确关联/);
});

test('a new completion survives switching from project to version, and missing final values stay visible', () => {
  const final = {...run,completed:true,status:'completed',summary:{score:0}};
  const data = {runs:[final], available_metrics:metrics};
  const fresh = experimentChanges(node,data,null,runHistory([final]),undefined,new Set([final.id]));
  assert.equal(fresh.unread,1);
  assert.match(fresh.headline,/新完成 1 项/);
  final.summary = {};
  const missing = experimentChanges(node,data,null,runHistory([final]));
  assert.match(missing.headline,/主指标缺测/);
  assert.equal(missing.unread,0);
});
