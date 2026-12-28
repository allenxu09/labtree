import assert from 'node:assert/strict';
import test from 'node:test';
import { linkedIdeas, probePlan } from '../src/autonomy/probe.ts';

test('one local plan keeps separate predictions and the reason for the dispute',()=>{
  const ideas=['width','mass'].map(id=>({id, body:{text:id, probe:'tilt to the left'}}));
  const dispute={body:{text:'What if tilted right?',probe:'tilt to the right',root:'width', evidence:['mass','expired','score-1']}};
  assert.deepEqual(linkedIdeas({ideas},dispute), ['width','mass']);
  const plan=probePlan(ideas,{width:'increase',mass:'unchanged'},dispute);
  assert.match(plan,/What if tilted right/);
  assert.match(plan,/width\n预测 · increase/);
  assert.match(plan,/mass\n预测 · unchanged/);
  assert.equal(plan.match(/tilt to the left/g).length,1);
  assert.match(plan,/tilt to the right/);
  assert.match(probePlan(ideas,{}),/待补充/);
});

test('a plan retains explicit preconditions and what would refute each prediction',()=>{
  const body={text:'width',assumptions:'rigid base',falsifier:'falls sooner'};
  const plan=probePlan([{id:'a',body}],{a:'more stable'});
  assert.match(plan,/前提 · rigid base/);
  assert.match(plan,/反证条件 · falls sooner/);
});
