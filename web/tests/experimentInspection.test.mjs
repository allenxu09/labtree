import assert from 'node:assert/strict';
import test from 'node:test';
import { experimentObservation } from '../src/lib/experimentInspection.ts';
import { observationText } from '../src/lib/observation.ts';

const node = {id:'v7',title:'panel'};
const columns = [{key:'eval/clean',label:'真解',unit:'%',primary:true}];
const row = (arm,value) => ({
  arm,displayArm:arm,model:'model',regime:'same',benchmark:'test',
  runState:'done',source:'recorded', values:{'eval/clean':value},sems:{},
  seedRuns:[], hparams:{arm},
});

test('experiment evidence compares measured zeros in percentage points and keeps configuration differences', () => {
  const a = row('old', 0), b = row('new', 10);
  const item = experimentObservation(node,[a,b],columns,null,null);
  assert.equal(item.kind,'comparison');
  assert.match(item.summary,/B − A.*\+10 个百分点/);
  assert.match(observationText(item),/arm old → new/);
  b.regime = 'other';
  assert.match(experimentObservation(node,[a,b],columns,null,null).summary,/条件不同/);
});

test('a pinned evaluation never fills missing measurements from the live worker or a later seed', () => {
  const a = row('arm',null);
  a.worker = {eval_clean:85,eval_step:40};
  a.seedRuns = [{id:'run',seed:'43',values:{'eval/clean':85}}];
  const latest = experimentObservation(node,[a],columns,null,null);
  assert.match(observationText(latest),/85% 实时探针 Step 40/);
  const pinned = experimentObservation(node,[a],columns,null,20);
  assert.deepEqual(pinned.steps,[20]);
  assert.match(observationText(pinned),/Seed 43.*缺测/);
  assert.doesNotMatch(observationText(pinned),/85%/);
});

test('final scores with different sample sizes are distinct from same-step trace comparisons', () => {
  const a=row('A',70), b=row('B',80);
  a.seedRuns=[{id:'a',seed:'43',completed:true,samples:128,final_step:80,values:{}}];
  b.seedRuns=[{id:'b',seed:'43',completed:true,samples:64,final_step:80,values:{}}];
  const finals=experimentObservation(node,[a,b],columns,null,null);
  assert.match(finals.summary,/条件不同/);
  assert.match(observationText(finals),/最终样本数 128/);
  assert.match(experimentObservation(node,[a,b],columns,null,20).summary,/\+10 个百分点/);
});
