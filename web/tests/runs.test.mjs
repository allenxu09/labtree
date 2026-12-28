import assert from 'node:assert/strict';
import test from 'node:test';
import { AutonomyClient } from '../src/autonomy/client.ts';
import { matchingRuns, runElapsed, runIndex, runSteps } from '../src/autonomy/runs.ts';

const mission = { id: 'goal' };
const nodes = [{ id: 'a', title: '加宽底座' }, { id: 'b', title: '轻量方案' }];
const job = (id, created, extra) => ({
  mission: 'goal', kind: 'run', id, created, node: 'a', state: 'done',
  request: { command: 'Predict', params: { seed: 0 } }, started: null, ended: null, ...extra,
});
const event = (seq, kind, body, created = seq) => ({ mission: 'goal', id: kind + '-' + seq, seq, kind, body, created });

test('live run files preserve nested filenames and use the same authenticated request as logs', async t => {
  const client = new AutonomyClient({ token: 'Session tab' });
  const path = 'out:图表/a+b & c#1.png';
  const { signal } = new AbortController();
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input, 'http://localhost');
    assert.equal(options.headers.Authorization, 'Session tab');
    assert.equal(options.signal, signal);
    if (url.pathname === '/api/autonomy/missions/goal/runs/run-1/live') {
      return Response.json({ started: 5, files: [{ path }] });
    }
    assert.equal(url.pathname, '/api/autonomy/missions/goal/runs/run-1/file');
    assert.equal(url.searchParams.get('path'), path);
    return new Response('preview', { headers: { 'Content-Type': 'image/png' } });
  });
  const info = await client.liveRun('goal', 'run-1', signal);
  assert.equal(runElapsed(info.started, 203.4), '3 分 18 秒');
  const blob = await client.runFileBlob('goal', 'run-1', info.files[0].path, signal);
  assert.equal(blob.type, 'image/png');
});

test('indexes only the selected goal and real runs, keeping a failed metric gate separate from execution', () => {
  const tasks = [job('a1', 2), job('b1', 6, { node: 'b' }), job('elsewhere', 8, { mission: 'elsewhere' }),
    job('note', 4, { kind: 'agent' })];
  const events = [
    event(1, 'start', {}), event(5, 'round', {}),
    event(8, 'score', { run: 'a1', values: { acc: 0 }, origin: 'program', passes: false }),
    event(3, 'score', { run: 'a1', values: { acc: 1 }, origin: 'human' }),
    event(4, 'artifact', { run: 'a1', name: 'samples.jsonl' }),
    { ...event(9, 'score', { run: 'a1', values: { acc: 1 } }), mission: 'elsewhere' },
    { ...event(10, 'artifact', { run: 'a1', name: 'wrong' }), mission: 'elsewhere' },
  ];
  const data = runIndex({ mission, tasks, events }, nodes);
  assert.deepEqual(data.ordered.map(r => [r.task.id, r.round]), [['b1', 2], ['a1', 1]]);
  const run = data.runs.get('a1');
  assert.equal(run.task.state, 'done');
  assert.equal(run.scores[0].body.values.acc, 0);
  assert.equal(run.scores[0].body.passes, false);
  assert.deepEqual(run.scores.map(s => s.body.origin), ['program', 'human']);
  assert.deepEqual(run.files.map(f => f.body.name), ['samples.jsonl']);
  assert.ok(!data.references.has('score-9'));
});

test('recovery preserves batch and attempt order without borrowing artifacts or merging independent launches', () => {
  const tasks = [job('c', 30), job('independent', 40), job('a', 10, { state: 'interrupted' }), job('b', 20, { state: 'interrupted' })];
  const events = [
    event(11, 'batch', { name: '试跑', members: [{ task: 'a' }] }),
    event(30, 'recovery', { previous: 'b', task: 'c' }),
    event(20, 'recovery', { previous: 'a', task: 'b' }),
    event(31, 'artifact', { run: 'c', name: 'weights' }),
  ];
  const { runs } = runIndex({ mission, tasks, events }, nodes);
  assert.deepEqual(runs.get('b').attempts.map(t => t.id), ['a', 'b', 'c']);
  assert.equal(runs.get('c').group.id, 'batch-11');
  assert.equal(runs.get('a').files.length, 0);
  assert.equal(runs.get('c').files.length, 1);
  assert.equal(runs.get('independent').group, undefined);
});

test('search matches exact numeric seeds alongside commands, version, status and batch names', () => {
  const tasks = [job('r1', 1), job('r2', 2, { node: 'b', state: 'failed', request: { command: 'predict', params: { seed: 1 } } }),
    job('r10', 3, { request: { command: 'predict', params: { seed: 10 } } })];
  const events = [event(4, 'batch', { name: '试跑', members: [{ task: 'r1' }] })];
  const { ordered } = runIndex({ mission, tasks, events }, nodes);
  const ids = (query, version = '*', state = '*') => matchingRuns(ordered, version, state, query).map(r => r.task.id);
  assert.deepEqual(ids('试跑 seed=0'), ['r1']);
  assert.deepEqual(ids('PREDICT seed 1'), ['r2']);
  assert.deepEqual(ids('轻量', 'a'), []);
  assert.deepEqual(ids('predict', 'b', 'failed'), ['r2']);
  assert.deepEqual(ids('predict', 'b', 'done'), []);
});

test('reconnection stays within one run and sparse historical records use only known timestamps', () => {
  const tasks = [job('r', 1, { started: 2, ended: 9 }), job('old', 11, { state: 'unknown' })];
  const events = ['queued', 'claimed', 'started', 'lost', 'reconnected', 'started', 'result']
    .map((kind, i) => event(i + 1, kind, { task: 'r', reconnect: i === 5, state: 'done' }));
  const { runs } = runIndex({ mission, tasks, events }, nodes);
  assert.deepEqual(runSteps(runs.get('r')).map(s => s.label),
    ['加入队列', '调度器领取', '开始执行', '连接中断，状态待核实', '重新连接原作业', '恢复跟踪原作业', '已完成']);
  assert.deepEqual(runSteps(runs.get('old')), [{ at: 11, label: '登记运行' }]);
});
