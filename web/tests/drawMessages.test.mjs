import assert from 'node:assert/strict';
import test from 'node:test';
import { drawMessages, drawProgress } from '../src/components/autonomy/drawMessages.ts';

const task = (task,batch,state,summary='')=>({task,batch,state,summary,instruction:'internal prompt'});
const work = [{id:'reused',tasks:[
  task('prior','older','done','earlier answer'),
  task('a','draw','running'),
  task('other',null,'running'),
  task('b','draw','done','second answer'),
  task('c','draw','queued'),
]}];
const card = {kind:'sample_card',id:'card',body:{batch:'draw',work:'reused',instruction:'private prompt'}};
const delivery = (task,batch,state,text)=>({kind:'delivery',body:{task,batch,state,text,work:'reused'}});

test('shared work stays in dispatch order and only matching deliveries belong to the card',()=>{
  const {cards,covered}=drawMessages([card,delivery('b','draw','done','second answer')],work,[]);
  const rows=cards.get('card');
  assert.deepEqual(rows.map(r=>r.task),['a','b','c']);
  assert.equal(drawProgress(rows),'抽卡中 1/3');
  assert.equal(rows[1].text,'second answer');
  assert.doesNotMatch(JSON.stringify(rows),/prompt|earlier answer/);
  assert.equal(covered.get('other'),undefined);
  assert.equal(covered.get('prior'),undefined);
});

test('a local draw uses member order and can display public receipts without a Lead reply',()=>{
  const event={...card,kind:'sample',body:{...card.body,members:[{task:'b'},{task:'a'}]}};
  const {cards}=drawMessages([event,delivery('a','draw','failed','time limit'),delivery('b','draw','done','result')],[],[]);
  const rows=cards.get('card');
  assert.deepEqual(rows.map(r=>r.text),['result','time limit']);
  assert.equal(drawProgress(rows),'抽卡结束 · 完成 1/2 · 失败 1');
});

test('a missing or transferred batch cannot swallow another batch’s public delivery',()=>{
  const {cards,covered}=drawMessages([card,delivery('prior','older','done','earlier answer')],[],[]);
  assert.equal(cards.size,0);
  assert.equal(covered.size,0);
});

test('linked cards show the exposure mix and model tags without leaking instructions',()=>{
  const members=['blind','scoped','context'].map((exposure,i)=>({
    task:['a','b','c'][i],exposure,provider:'codex',model:'m'+i,strategy:'role'+i,perspective:'lens'+i,
    prompt:'private prompt',
  }));
  const event={...card,body:{...card.body,members}};
  const rows=drawMessages([event],work,[]).cards.get('card');
  assert.equal(drawProgress(rows),'抽卡中 1/3 · 1 盲抽 · 1 带观察 · 1 带历史');
  assert.deepEqual(rows.map(r=>r.model),['m0','m1','m2']);
  assert.equal(rows[1].strategy,'role1');
  assert.equal(rows[2].perspective,'lens2');
  assert.doesNotMatch(JSON.stringify(rows),/prompt/);
});
