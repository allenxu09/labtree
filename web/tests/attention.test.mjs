import test from 'node:test';
import assert from 'node:assert/strict';
import { chartViewContext } from '../src/lib/chartViewContext.ts';
import { compareWithPrevious } from '../src/lib/observation.ts';

test('the previous view is included only for a requested comparison and never replaces current measurements',()=>{
  const previous={node:'v7',title:'KL · Step 27',facts:['原始 0.029944'],observedAt:'earlier',summary:'Step 27'};
  const now={...previous,title:'KL · Step 28',facts:['原始 0.063844'],observedAt:'later',summary:'Step 28'};
  assert.equal(compareWithPrevious('这个怎么了',now,previous),now);
  assert.equal(compareWithPrevious('刚才那个怎么了',now,previous),previous);
  const combined=compareWithPrevious('和刚才那个比呢',now,previous);
  assert.equal(combined.observedAt,'later');
  assert.match(combined.facts.join(' '),/0.063844.*0.029944/);
  assert.deepEqual(now.facts,['原始 0.063844']);
  assert.equal(compareWithPrevious('和刚才那个比呢',now,{...previous,node:'other'}),now);
});


test('without a point, the Agent still gets the page, displayed experiments and on-screen metrics',()=>{
  const runs=[{id:'visible/43',arm:'visible',regime:'',seed:'43'},{id:'private/42',arm:'hidden',seed:'42'}];
  const view=chartViewContext({id:'v7',title:'Countdown'},[{id:'visible',arm:'visible',regime:''}],
    {runs},{arms:{visible:'GRAZE'}},[{key:'train/true_rate',label:'训练真解题'}],
    new Map([['visible','#2563eb']]),'grouped',.5,false);
  assert.match(view.title,/曲线页/);
  assert.match(view.facts.join(' '),/训练真解题.*train\/true_rate.*GRAZE.*Seed 43.*#2563eb/);
  assert.doesNotMatch(JSON.stringify(view),/hidden|private/);
  assert.equal(view.steps,undefined);
  assert.equal(view.metric,undefined);
});
