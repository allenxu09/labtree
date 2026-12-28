import assert from 'node:assert/strict';
import test from 'node:test';
import { materialLabel, sampleCommand, sampleIssue } from '../src/autonomy/sampling.ts';

const data = {
  instruction: 'Measure stability', method: '', count: 3, constraints: '  CPU only\n\nno edits',
  routes: [{provider:'claude',model:'first'},{provider:'claude',model:'second',perspective:'tilt'}],
  context: 'focused', inputs: ['idea-a','idea-b'], node: 'old-version',
};

test('switching to an independent draw removes the selected sources and version', () => {
  const fresh = sampleCommand('independent', data);
  assert.equal(fresh.context,'fresh');
  assert.equal(fresh.node, null);
  assert.deepEqual(fresh.inputs, []);
  assert.deepEqual(fresh.constraints, ['CPU only','no edits']);
  assert.equal(fresh.instruction, 'Measure stability');
  assert.deepEqual(fresh.routes, data.routes);
  const fuse = sampleCommand('fuse',data);
  assert.deepEqual(fuse.inputs, data.inputs);
  assert.equal(fuse.node, data.node);
  assert.match(fuse.instruction,/sources/);
});

test('a fusion must reference two ideas, a rebuttal must have a specific target', () => {
  const ideas = data.inputs.map(id=>({id,kind:'idea'}));
  assert.match(sampleIssue('fuse',3,['claude'],ideas.slice(1)),/两个/);
  assert.equal(sampleIssue('fuse',3,['claude'],ideas),'');
  assert.match(sampleIssue('challenge',1,['claude'],[{kind:'score'}]),/质疑/);
  assert.equal(sampleIssue('challenge',1,['claude'],[{kind:'argument'}]),'');
  assert.match(sampleIssue('independent',1,['claude','codex'],[]),/增加次数/);
  assert.ok(sampleIssue('independent',1,[''],[]));
});

test('private messages and internal assignments never appear in the material picker',()=>{
  assert.equal(materialLabel({kind:'message',body:{targets:['agent'],text:'private'}}),'');
  assert.equal(materialLabel({kind:'decision',body:{assignment:{},text:'delegate'}}),'');
  assert.match(materialLabel({kind:'idea',body:{text:'wider base'}}),/wider base/);
});
