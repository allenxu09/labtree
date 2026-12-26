import assert from 'node:assert/strict';
import test from 'node:test';
import { computeOverview } from '../src/autonomy/compute.ts';

const target = { remote: true, host: 'box', commands: ['eval'], devices: ['0', '1'], hourly_rate: 2 };
const index = { worker: { running: true }, project: { path: '/example' }, targets: { gpu: target }, leases: [] };
const request = { target: 'gpu', command: 'eval', gpus: 1 };
const task = (id, state, data) => ({
  mission: 'goal', kind: 'run', id, state, request, usage: {gpu_hourly_usd:2}, created: 3600, started: null, ended: null,
  node: 'a', devices: [], deadline: null, ...data,
});
const event = (kind, body) => ({ id: kind, kind, mission: 'goal', body });
function overview(tasks, { events = [], limits = {}, resources = index } = {}) {
  const mission = {
    id: 'goal', state: 'active', created: 0, round_started: 3600,
    spec: { mode: 'assisted', limits: { gpus: 4, parallel: 4, seconds: 5400, ...limits } },
  };
  return computeOverview({ mission, tasks, events }, resources, 7200);
}

test('counts uncertain slots, includes failed compute, and separates round reservations from goal cost', () => {
  const data = overview([
    task('previous', 'failed', { created: 0, started: 0, ended: 1800, devices: ['0'] }),
    task('agent', 'running', { kind: 'agent', request: {}, started: 4800 }),
    task('other', 'running', { mission: 'elsewhere', started: 0, devices: ['2'] }),
    task('lost', 'unknown', { started: 5400, deadline: 9000, devices: ['0', '1'] }),
    task('queued', 'queued'),
  ], { limits: { parallel: 2 } });
  assert.deepEqual(data.queue.map(r => r.task.id), ['lost', 'agent', 'queued']);
  assert.equal(data.queue.at(-1).reason, '已达并发上限');
  assert.equal(data.occupied, 2);
  assert.equal(data.unknown, 1);
  assert.equal(data.gpuCount, 2);
  assert.equal(data.deadline, 9000);
  assert.equal(data.hours, 1.5);
  assert.equal(data.roundHours, 1);
  assert.equal(data.committed, 2);
  assert.equal(data.cost, 3);
  assert.equal(data.roundCost, 2);
  assert.equal(data.committedCost, 4);
});

test('only assigned devices count, and missing prices, missing times and free GPU time stay distinct', () => {
  const done = task('done', 'done', { started: 3600, ended: 7200, devices: ['0'] });
  const price = hourly_rate => ({ ...index, targets: { gpu: { ...target, hourly_rate } } });
  assert.equal(overview([done], { resources: price(null) }).cost, 2);
  assert.equal(overview([done], { resources: price(9) }).cost, 2);
  assert.equal(overview([{...done,usage:{}}], { resources: price(9) }).cost, null);
  assert.equal(overview([{...done,usage:{gpu_hourly_usd:0}}], { resources: price(9) }).cost, 0);
  assert.equal(overview([task('new', 'queued')], { resources: price(null) }).cost, 0);
  assert.equal(overview([{ ...done, ended: null }]).hours, null);
  assert.equal(overview([{ ...done, started: null }]).cost, null);
  assert.equal(overview([{ ...done, devices: [] }]).cost, null);
});

test('distinguishes reservations, host-specific leases, foreign projects and unreported usage', () => {
  const leases = [
    { host: 'other', device: '2', task: 'lost', project: '/example' },
    { host: 'box', device: '1', task: 'lost', project: '/example' },
    { host: 'box', device: '3', task: 'lost', project: '/another' },
  ];
  const resources = { ...index, leases, targets: {
    gpu: { ...target, devices: ['0', '0', '1', '2', '3'], reserved: ['0'] },
  } };
  const tasks = [task('lost', 'unknown', { devices: ['1'], started: 4800 }),
    task('needs-two', 'queued', { request: { ...request, gpus: 2 } })];
  const data = overview(tasks, { resources });
  const devices = data.machines[0].devices;
  assert.equal(devices.length, 4);
  assert.ok(devices[0].reserved);
  assert.equal(devices[1].task.id, 'lost');
  assert.equal(devices[2].status, '未见租约');
  assert.equal(devices[3].status, '其他项目');
  assert.equal(devices[3].task, undefined);
  assert.match(data.queue[1].reason, /租约/);
  const reconciled = { ...tasks[0], state: 'interrupted', ended: 7000 };
  assert.match(overview([reconciled], { resources }).machines[0].devices[1].status, /未释放/);
  assert.equal(overview([], { resources: { ...index, leases: {} } }).machines[0].devices[0].status, '租约未知');
});

test('tracks dependencies through retries and respects pending decisions and GPU-hour commitments', () => {
  const tasks = [
    task('first', 'interrupted', { started: 3600, ended: 4500, devices: ['0'] }),
    task('retry', 'running', { started: 4500, deadline: 8100, devices: ['0'] }),
    task('next', 'queued', { request: { ...request, after: ['first'] } }),
  ];
  const events = [event('recovery', { previous: 'first', task: 'retry' })];
  const dependent = () => overview(tasks, { events }).queue.at(-1);
  assert.equal(dependent().deps[0].id, 'retry');
  assert.match(dependent().reason, /等待依赖/);
  tasks[1] = { ...tasks[1], state: 'failed', ended: 7200 };
  assert.match(dependent().reason, /依赖未成功/);
  tasks[1] = { ...tasks[1], state: 'done' };
  events.push(event('decision', { blocking: true, node: 'a', text: '确认数据' }));
  assert.match(dependent().reason, /确认数据/);
  events.push(event('reply', { target: 'decision', state: 'resolved' }));
  assert.equal(dependent().reason, '等待调度器领取');
  tasks[1] = { ...tasks[1], state: 'running', ended: null };
  tasks[2] = task('next', 'queued');
  assert.match(overview(tasks, { events, limits: { gpu_hours: 1.25 } }).queue.at(-1).reason, /预算/);
});

test('cost limits reserve unfinished work and require a known rate for paid dispatch',()=>{
  const live=task('working','running',{started:5400,deadline:9000,devices:['0']});
  const pending=task('queued','queued');
  const capped=overview([live, pending],{limits:{cost_usd:2}});
  assert.equal(capped.roundCost,1);
  assert.equal(capped.committedCost,2);
  assert.match(capped.queue.at(-1).reason,/费用已用完/);
  const unknown=overview([pending],{limits:{cost_usd:5},resources:{...index,targets:{gpu:{...target,hourly_rate:null}}}});
  assert.match(unknown.queue[0].reason,/未知/);
});
