import assert from 'node:assert/strict';
import test from 'node:test';
import { materialLabel, neutralQuestion, observationMaterial, sampleCommand, sampleIssue } from '../src/autonomy/sampling.ts';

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
  assert.equal(fuse.instruction, data.instruction);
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

test('a frozen observation keeps its original identity and reuses only a matching target record',()=>{
  const item={kind:'chart',node:'bird',title:'angle',metric:'tilt',facts:['30°'],steps:[20],observedAt:'2026-12-28T06:00Z'};
  const source={kind:'observation',id:'obs-1',mission:'old',body:item};
  const origin={mission:{id:'current'},events:[],earlier:[source]};
  const target={events:[{...source,id:'other',body:{...item,steps:[30]}}]};
  const draft=observationMaterial(item,undefined,origin,target);
  assert.equal(draft.source,'obs-1');
  assert.equal(draft.localId,undefined);
  assert.match(draft.sourceName,/历史对话/);
  assert.equal(observationMaterial(item,'obs-1',origin,{events:[source]}).localId,'obs-1');
  const copy={...source,id:'local',body:{...item,refs:['obs-1']}};
  assert.equal(observationMaterial(item,'obs-1',origin,{events:[copy]}).localId,'local');
  assert.equal(observationMaterial({...item,steps:[99]},undefined,origin,{events:[copy]}).localId,undefined);
});

test('neutral drafts use only the typed phenomenon and metric, and never override hand-written questions',()=>{
  assert.equal(neutralQuestion('','tilt'),'');
  const question=neutralQuestion('stacked blocks fall','tilt');
  assert.match(question,/stacked blocks fall/);
  assert.match(question,/tilt/);
  assert.doesNotMatch(question,/old-version|idea-a|idea-b/);
  const edited=sampleCommand('independent',{...data,instruction:'My own full question.'});
  assert.equal(edited.instruction,'My own full question.');
});

test('semantic comparison is a deliberate review of selected ideas, separate from drawing',()=>{
  const grouped=sampleCommand('group',data);
  assert.equal(grouped.grouping_review,true);
  assert.equal(grouped.context,'review');
  assert.equal(grouped.role,'review');
  assert.equal(grouped.node,null);
  assert.match(sampleIssue('group',1,['codex'],[{kind:'idea'},{kind:'observation'}]),/想法/);
  assert.equal(sampleIssue('group',1,['codex'],[{kind:'idea'},{kind:'idea'}]),'');
  assert.equal(sampleCommand('independent',data).grouping_review,undefined);
});

test('per-model subsets never restore deselected evidence or leak into a blind or grouping draw',()=>{
  const draft={...data,routes:[
    {provider:'codex',inputs:['idea-a','removed']},
    {provider:'claude',inputs:[]},
    {provider:'codex'},
  ]};
  const scoped=sampleCommand('inherit',draft);
  assert.deepEqual(scoped.routes.map(r=>r.inputs),[['idea-a'],[],undefined]);
  assert.equal(scoped.count,3);
  for(const approach of ['independent','group']){
    const draw=sampleCommand(approach,draft);
    assert.ok(draw.routes.every(r=>!('inputs' in r)));
    assert.deepEqual(draw.inputs,approach==='independent'?[]:data.inputs);
  }
});
