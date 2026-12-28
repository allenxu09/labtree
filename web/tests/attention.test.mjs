import test from 'node:test';
import assert from 'node:assert/strict';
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
