import assert from 'node:assert/strict';
import test from 'node:test';
import { parameters, planForm, previewCommand, reviewSelection } from '../src/autonomy/planForm.ts';

const initial = {
  op: 'batch', name: '复验', checkpoints: ['model-a'], protocols: ['proto-v1'],
  target: 'local', seeds: [0, 1], params: { enabled: false }, axes: { scale: [1, 3], option: ['a,b', 'c'] },
  gpus: 0, force: true, start: true, only: ['saved'], plan_id: 'obsolete',
};

test('preview preserves typed inputs without reusing an earlier selection, receipt or permission to rerun', () => {
  const cmd = previewCommand(planForm(initial));
  assert.deepEqual(cmd.axes, initial.axes);
  assert.deepEqual(cmd.params, { enabled: false });
  assert.deepEqual(cmd.checkpoints, ['model-a']);
  assert.deepEqual(cmd.protocols, ['proto-v1']);
  assert.deepEqual(cmd.seeds, [0, 1]);
  assert.equal(cmd.force, false);
  for (const field of ['only', 'plan_id', 'start', 'nodes', 'command', 'cases']) assert.equal(field in cmd, false);
});

test('switching to independent commands and explicit cases sends only the active controls', () => {
  const cmd = previewCommand({
    ...planForm(initial), source: 'nodes', nodes: ['branch-a', 'branch-b'], operation: 'command', command: 'eval',
    mode: 'cases', cases: ['{"size":"03","warmup":false}', '{"size":4,"warmup":true}'],
    seeds: '0，42  4294967295', timeout: '120', gpus: '2', force: true,
  });
  assert.deepEqual(cmd.cases, [{ size: '03', warmup: false }, { size: 4, warmup: true }]);
  assert.deepEqual(cmd.nodes, ['branch-a', 'branch-b']);
  assert.deepEqual(cmd.seeds, [0, 42, 4294967295]);
  assert.equal(cmd.timeout, 120);
  assert.equal(cmd.gpus, 2);
  assert.equal(cmd.command, 'eval');
  assert.equal(cmd.force, true);
  for (const field of ['axes', 'protocols', 'checkpoints']) assert.equal(field in cmd, false);
});

test('malformed seeds, grid rows and JSON parameters cannot silently change the expansion', () => {
  const draft = planForm(initial);
  for (const seeds of ['', '-1', '0.5', '4294967296', '1,01']) {
    assert.throws(() => previewCommand({ ...draft, seeds }), /随机种子/);
  }
  assert.throws(() => previewCommand({ ...draft, axes: [...draft.axes, draft.axes[0]] }), /重复/);
  assert.throws(() => previewCommand({ ...draft, axes: [{ name: 'lr', values: '[]' }] }), /非空数组/);
  assert.throws(() => previewCommand({ ...draft, mode: 'cases', cases: [''] }), /空行/);
  for (const text of ['[]', '{"k":[1]}', '{"k":null}', '{"k":1e400}', '{bad}']) {
    assert.throws(() => parameters(text, '固定参数'), /固定参数/);
  }
  assert.deepEqual(parameters('  ', '配置'), {});
});

const plan = {
  plan_id: 'latest', count: 2, remaining: 1, blocked: '超出本轮额度', over_budget: true,
  cells: [
    { key: 'one', state: 'missing', eligible: true },
    { key: 'two', state: 'failed', eligible: true },
    { key: 'cached', state: 'done', eligible: false },
    { key: 'active', state: 'running', eligible: false },
    { key: 'lost', state: 'unknown', eligible: false },
  ],
};

test('preselected and refreshed plans never silently expand into other combinations', () => {
  const selected = reviewSelection(plan, ['obsolete', 'two', 'cached', 'active', 'lost']);
  assert.deepEqual(selected.only, ['two']);
  assert.equal(selected.omitted, 4);
  assert.equal(selected.blocked, '');
  assert.deepEqual(reviewSelection(plan, []).only, []);
  assert.deepEqual(reviewSelection(plan, ['obsolete']).only, []);
  assert.ok(reviewSelection(plan, []).blocked);
});

test('a smaller selection clears only the run limit, never a GPU or mission restriction', () => {
  assert.equal(reviewSelection(plan).blocked, plan.blocked);
  assert.equal(reviewSelection(plan, ['one']).blocked, '');
  const denied = { ...plan, blocked: '机器 GPU 不足', over_budget: false };
  assert.equal(reviewSelection(denied, ['one']).blocked, denied.blocked);
  assert.equal(reviewSelection({ ...plan, remaining: 0 }, ['one']).blocked, plan.blocked);
});

test('a missing run stays visible above 17 reusable rows without changing the reviewed selection', () => {
  const reused = Array.from({ length: 17 }, (_, i) => ({ key: 'cached-' + i, state: 'done', eligible: false }));
  const missing = { key: 'missing', state: 'missing', eligible: true };
  const result = reviewSelection({ ...plan, count: 1, blocked: '', over_budget: false, cells: [...reused, missing] }, ['missing']);
  assert.deepEqual(result.eligible, [missing]);
  assert.deepEqual(result.skipped, reused);
  assert.deepEqual(result.only, ['missing']);
  assert.equal(result.blocked, '');
});
