import assert from 'node:assert/strict';
import test from 'node:test';
import { artifactIndex, fileLabel, jsonLinesTable, matchingArtifacts } from '../src/autonomy/artifacts.ts';

const mission = { id: 'goal' };
const task = (id, node, inputs = []) => ({ id, node, mission: mission.id, request: { inputs } });
function artifact(id, seq, run, path, extra = {}) {
  return {
    id, seq, created: seq, mission: mission.id, kind: 'artifact',
    body: { run, path, name: path.split('/').at(-1), sha256: 'digest-' + id, ...extra },
  };
}

test('revision history follows logical output paths and solution nodes, even after archival', () => {
  const tasks = [task('first', 'A'), task('next', 'A'), task('other', 'B')];
  const events = [
    artifact('new', 4, 'next', 'artifacts/file-23/table.csv', { logical_path: 'reports/table.csv' }),
    artifact('same-name', 2, 'first', 'artifacts/file-18/table.csv', { logical_path: 'raw/table.csv' }),
    artifact('old', 1, 'first', 'runs/first/output/reports/table.csv', { reference: true, label: '原始结果' }),
    artifact('branch', 3, 'other', 'reports/table.csv'),
  ];
  const { series, revisions } = artifactIndex({ mission, tasks, events });
  assert.deepEqual(matchingArtifacts(series, '', '*').map(x => x.event.id), ['new', 'branch', 'same-name']);
  assert.equal(revisions.get('new').revision, 2);
  const [historical] = matchingArtifacts(series, 'DIGEST-OLD', 'A');
  assert.equal(historical.revision, 1);
  assert.equal(historical.task.id, 'first');
  assert.equal(historical.event.body.reference, true);
  assert.equal(matchingArtifacts(series, '原始结果', 'B').length, 0);
});

test('legacy snapshot names group without their generated directories and break ties by sequence', () => {
  const events = [
    artifact('first', 1, 'run-a', 'artifacts/file-a/result.csv', { node: 'n' }),
    { ...artifact('last', 2, 'run-b', 'artifacts/file-b/result.csv', { node: 'n' }), created: 1 },
  ];
  const { series } = artifactIndex({ mission, tasks: [], events });
  assert.equal(series.size, 1);
  assert.equal(matchingArtifacts(series, '', 'n')[0].event.id, 'last');
});

test('source, checkpoint and score stay bound to the actual input version and run', () => {
  const tasks = [task('fit', 'A'), task('eval', 'B', ['ckpt', 'weights-1', 'foreign', 'foreign-ckpt'])];
  const events = [
    artifact('weights-1', 1, 'fit', 'weights.bin'),
    { id: 'ckpt', mission: 'goal', kind: 'checkpoint', body: { name: 'model', version: 'step-4', artifact: 'weights-1' } },
    artifact('weights-2', 2, 'fit', 'weights.bin'),
    artifact('result', 3, 'eval', 'metrics.csv'),
    { id: 'score', mission: 'goal', kind: 'score', body: { run: 'eval', values: { loss: 0 } } },
    { ...artifact('foreign', 4, 'eval', 'metrics.csv'), mission: 'other' },
    { id: 'foreign-ckpt', mission: 'other', kind: 'checkpoint', body: { artifact: 'weights-2' } },
    { id: 'wrong', mission: 'other', kind: 'score', body: { run: 'eval', values: { loss: 1 } } },
  ];
  const { revisions } = artifactIndex({ mission, tasks, events });
  const result = revisions.get('result');
  assert.equal(revisions.has('foreign'), false);
  assert.deepEqual(result.inputs, ['weights-1']);
  assert.deepEqual(revisions.get('weights-1').outputs, ['result']);
  assert.deepEqual(revisions.get('weights-2').outputs, []);
  assert.equal(revisions.get('weights-1').checkpoints[0].id, 'ckpt');
  assert.deepEqual(result.inputCheckpoints.map(c => c.body.version), ['step-4']);
  assert.deepEqual(result.scores.map(e => e.body.values.loss), [0]);
});

test('only an explicitly linked image from this goal can supply a companion preview', () => {
  const events = [
    artifact('source', 1, 'build', 'model.glb'),
    artifact('cover', 2, 'render', 'cover.png', { preview_of: 'source' }),
    artifact('script', 3, 'render', 'payload.html', { preview_of: 'source' }),
    { ...artifact('foreign', 4, 'render', 'cover.png', { preview_of: 'source' }), mission: 'other' },
  ];
  const tasks = [{ ...task('render', 'outside'), mission: 'other' }];
  const { revisions } = artifactIndex({ mission, tasks, events });
  assert.equal(revisions.get('source').preview.id, 'cover');
  assert.deepEqual(revisions.get('cover').inputs, ['source']);
  assert.equal(revisions.get('cover').task, undefined);
  assert.equal(revisions.get('cover').node, null);
});

test('identical output filenames form separate histories by execution conditions, while exact reruns are revisions', () => {
  function run(id, overrides = {}) {
    return { ...task(id, 'A'), kind: 'run', request: {
      inputs: ['cp-a'], command: 'eval', protocol: 'protocol-a', target: 'local',
      params: { seed: 0, temperature: 0.1 }, ...overrides,
    } };
  }
  const tasks = [
    run('run-1'), run('run-10', { params: { temperature: 0.1, seed: 0 }, instruction: '复验', gpus: 0 }),
    run('other-protocol', { protocol: 'protocol-b' }),
    run('other-seed', { params: { seed: 1, temperature: 0.1 } }),
    run('other-params', { params: { seed: 0, temperature: 0.5 } }),
    run('other-input', { inputs: ['cp-b'] }),
    run('other-target', { target: 'remote' }),
    run('other-command', { command: 'evaluate' }),
  ];
  const events = [
    { mission: 'goal', id: 'cp-a', kind: 'checkpoint', body: { version: 'v1' } },
    { mission: 'goal', id: 'cp-b', kind: 'checkpoint', body: { version: 'v1' } },
    { mission: 'goal', id: 'protocol-a', kind: 'protocol', body: { name: '质量基准' } },
    { mission: 'goal', id: 'protocol-b', kind: 'protocol', body: { name: '效率基准' } },
    ...tasks.map(({ id }, i) => artifact('file-' + id, i + 1, id, 'samples.jsonl')),
  ];
  const { series, revisions } = artifactIndex({ mission, tasks, events });
  assert.equal(series.size, tasks.length - 1);
  assert.equal(revisions.get('file-run-10').revision, 2);
  const [older] = matchingArtifacts(series, '质量基准', 'A', 'run-1');
  assert.equal(older.event.id, 'file-run-1');
  assert.equal(older.revision, 1);
  assert.match(older.context, /seed 0 · 质量基准/);
  assert.doesNotMatch(older.context, /protocol-a/);
  assert.equal(matchingArtifacts(series, '效率基准', '*', 'run-1').length, 0);
  assert.equal(matchingArtifacts(series, '', '*', 'run').length, 0);
});

test('JSON Lines previews are bounded and preserve readable values, labels disambiguate two runs',()=>{
  const item={id:'edge-0',correct:false,score:0,output:'<i>text</i>'};
  const rows=jsonLinesTable(Array(120).fill(JSON.stringify(item)).join('\n'));
  assert.equal(rows.length,101);
  assert.deepEqual(rows[1],['edge-0','错误','0','<i>text</i>']);
  assert.deepEqual(jsonLinesTable('not json'),[]);
  const body={name:'samples.jsonl',run:'run-123456',node:'n'};
  assert.match(fileLabel(body,{request:{params:{seed:0,benchmark:'边界'}}},'方案 A'),/方案 A · 边界 · seed 0/);
  assert.notEqual(fileLabel(body),fileLabel({...body,run:'run-123457'}));
});
