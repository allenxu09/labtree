import assert from 'node:assert/strict';
import test from 'node:test';
import { buildIterations } from '../src/autonomy/iteration.ts';

const base = {id:'v1',status:'kept'};
const child = {id:'v2',parent:'v1',status:'bet'};
const snapshot = events=>({mission:{state:'active'},tasks:[],ideas:[],pending:[],events,
  comparisons:{test:{directions:{accuracy:'max'}},loss:{directions:{mse:'min'}}}});
const score = (node,protocol,values,origin='evaluator')=>({kind:'score',body:{node,protocol,values,origin}});

test('score deltas use the latest matching protocol, source and key with the recorded direction',()=>{
  const read = events=>buildIterations([base,child],snapshot(events),0).get('v2').metric;
  const current = score('v2','test',{cost:2,accuracy:0.924});
  const others = [score('v1','old',{accuracy:0.3}),score('v1','test',{cost:1}),
    score('v1','test',{accuracy:0.7},'human')];
  assert.equal(read([...others,current]).delta,null);
  const result = read([score('v1','test',{accuracy:0.9}),...others,current]);
  assert.equal(result.value,'92.4%');
  assert.equal(result.parent,'90%');
  assert.equal(result.delta,'+2.4%');
  const loss = read([score('v1','loss',{mse:0.02}),score('v2','loss',{mse:0})]);
  assert.equal(loss.delta,'-0.02');
  assert.equal(loss.improved,true);
});

test('legacy rows use recorded display units and require one comparable parent arm',()=>{
  const spec = {key:'acc',label:'Accuracy',primary:true,in_table:true,scale:100,unit:'%',higher_is_better:true};
  const row = {arm:'a',regime:'small',values:{acc:92}};
  const read = (metrics, overrides={})=>buildIterations([
    {...base,metrics,effective_metrics:[spec],...overrides},
    {...child,metrics:[{...row,values:{loss:0.4,acc:90.9}}],effective_metrics:[spec]},
  ],null,0).get('v2').metric;
  assert.equal(read([row]).delta,'-1.1%');
  assert.equal(read([row]).improved,false);
  assert.equal(read([row,row]).delta,null);
  assert.equal(read([{...row,arm:'b'}]).delta,null);
  assert.equal(read([{...row,values:{loss:0.1}}]).delta,null);
  assert.equal(read([row],{effective_metrics:[{...spec,scale:1}]}).delta,null);
});

test('iteration notes trace challenges through the linked idea and keep unrelated claims separate',()=>{
  const data = snapshot([
    {kind:'fork',body:{node:'v2',idea:'idea-1'}},
    {kind:'argument',id:'a',body:{kind:'challenge',target:'idea-1',text:'leakage?'}},
    {kind:'argument',id:'b',body:{kind:'response',root:'idea-1',target:'a',text:'split by user'}},
    {kind:'argument',id:'c',body:{kind:'challenge',node:'v1',text:'baseline?'}},
  ]);
  data.tasks.push({node:'v2',state:'running',request:{idea:'idea-1'}});
  const entry = buildIterations([base,child],data,0).get('v2');
  assert.equal(entry.runningCount,1);
  assert.equal(entry.ideas.size,1);
  assert.deepEqual(entry.notes.map(n=>[n.id,n.rebuttal]),[['a',true],['b',false]]);
});
