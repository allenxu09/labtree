import test from 'node:test';
import assert from 'node:assert/strict';
import { matrixObservation, sampleObservation } from '../src/autonomy/resultObservations.ts';
import { observationText } from '../src/lib/observation.ts';

test('a measurement references the displayed protocol and only computes paired differences', () => {
  const col = {id:'p',protocol:{id:'protocol',body:{split:'test'}},origin:'program',label:'bench'};
  const row = (node,seed,mean) => ({node,id:node,title:node,cells:new Map([['p',{
    mean, passed:true, count:1, expected:1, deviation:null,
    entries:[{seed,score:{id:'score-'+node,body:{values:{accuracy:mean}}},task:'run-'+node,state:'done'}],
  }]])});
  const item = matrixObservation(row('new',0,.5), col, 'accuracy', row('base',0,0));
  assert.match(item.summary,/较基线 \+50.00 pt/);
  assert.match(observationText(item),/Seed 0.*accuracy 0/);
  assert.ok(item.refs.includes('score-base'));
  assert.match(matrixObservation(row('new',1,.5),col,'accuracy',row('base',0,0)).summary,/不满足同条件/);
});

test('sample snapshots keep raw fields out even when the user opts to include them in the draft', () => {
  const left = {label:'A',artifact:{id:'file',body:{node:'v1',run:'r'}}};
  const rows = [{id:'chosen',group:'错误',left:{input:'private',output:'secret'}},{id:'other',group:'正确'}];
  const item = sampleObservation(left,undefined,['chosen']);
  assert.doesNotMatch(observationText(item),/错误|private|secret|other/);
  const included = sampleObservation(left,undefined,['chosen'],rows);
  assert.match(observationText(included),/错误/);
  assert.doesNotMatch(observationText(included),/private|secret|other/);
});
