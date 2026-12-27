import assert from 'node:assert/strict';
import test from 'node:test';
import { alignSamples, loadSamples, parseSamples, samplePrompt, searchSamples } from '../src/autonomy/samples.ts';

const sample = (id, correct, extra) => ({ id, input: '2+2', output: correct ? '4' : '5', correct, ...extra });
const lines = (...rows) => rows.map(row => JSON.stringify(row)).join('\r\n');

test('aligns by exact sample ID across different orders, preserving missing sides and zeroes', () => {
  const left = parseSamples(lines(sample('01', true), sample('1', false), sample('c', false),
    sample('d', true, { score: 0, elapsed_ms: 0 }), sample('e', true)));
  const right = parseSamples(JSON.stringify([
    sample('d', true), sample('c', false), sample('1', true), sample('01', false), sample('f', false),
  ], null, 2));
  const rows = alignSamples(left, right);
  assert.deepEqual(rows.map(row => [row.id, row.group]), [
    ['01', '仅 A 正确'], ['1', '仅 B 正确'], ['c', '都错误'], ['d', '都正确'], ['e', '未对齐'], ['f', '未对齐'],
  ]);
  assert.equal(rows[3].left.score, 0);
  assert.equal(rows[3].left.elapsed_ms, 0);
  assert.equal(rows[3].right.elapsed_ms, undefined);
  assert.equal(rows[4].right, undefined);
  assert.equal(rows[5].left, undefined);
  assert.equal(alignSamples(left)[0].group, '正确');
  assert.equal(alignSamples(left, parseSamples(''))[0].group, '未对齐');
});

test('same ID with contradictory input or answer is excluded from win counts', () => {
  const a = parseSamples(lines(sample('q', true), sample('r', false, { expected: '4' })));
  const b = parseSamples(lines(sample('q', false, { input: '3+2' }), sample('r', true, { expected: '6' })));
  assert.deepEqual(alignSamples(a, b).map(row => [row.group, row.reason]), [
    ['未对齐', '输入不同'], ['未对齐', '参考答案不同'],
  ]);
});

test('reports malformed and duplicate records instead of guessing or overwriting evidence', () => {
  const row = sample('id', true);
  assert.throws(() => parseSamples(lines(row, row)), /第 2 行.*重复/);
  assert.throws(() => parseSamples(lines(row) + '\n\n{'), /第 3 行.*JSON/);
  for (const bad of [{ id: ' ' }, { id: 4 }, { correct: 'false' }, { elapsed_ms: -1 }, { score: null },
    { input: null }, { output: {} }, { expected: false }]) {
    assert.throws(() => parseSamples(lines({ ...row, ...bad })), /第 1 行/);
  }
});

test('loads live evidence by event ID, supports inline demo and rejects oversized artifacts before fetching', async () => {
  const demo = lines(sample('demo', false));
  const artifact = { id: 'event1', body: { size: demo.length, demo_content: demo } };
  const calls = [];
  const client = { fetchArtifactBlob: async id => {
    calls.push(id);
    return { blob: new Blob([lines(sample('live', true))]) };
  } };
  assert.ok((await loadSamples(artifact, null)).has('demo'));
  assert.ok((await loadSamples(artifact, client)).has('live'));
  await assert.rejects(loadSamples({ body: {} }, null), /连接项目/);
  await assert.rejects(loadSamples({ ...artifact, body: { size: 9 * 1024 * 1024 } }, client), /超过/);
  assert.deepEqual(calls, ['event1']);
});

test('search covers both sides but Lead gets only the selected IDs in its draft', () => {
  const a = parseSamples(lines(sample('ID-1', true, { expected: '参考' }), sample('other', false)));
  const b = parseSamples(lines(sample('ID-1', false, { output: '<i>confidential</i>' })));
  const rows = alignSamples(a, b);
  for (const query of ['id-1', '参考', ' CONFIDENTIAL ']) {
    assert.deepEqual(searchSamples(rows, query).map(row => row.id), ['ID-1']);
  }
  const prompt = samplePrompt(['ID-1'], true);
  assert.match(prompt, /ID-1/);
  assert.doesNotMatch(prompt, /other|confidential|参考|2\+2/);
});

test('explicit inclusion copies only selected sample fields to the editable draft', () => {
  const a = parseSamples(lines(sample('wanted', true, { expected: '4', private_note:'do not include' }), sample('other', false)));
  const b = parseSamples(lines(sample('wanted', false)));
  const prompt = samplePrompt(['wanted'], true, alignSamples(a,b));
  const [item] = JSON.parse(prompt.split('\n').at(-1));
  assert.equal(item.id,'wanted');
  assert.equal(item.A.expected,'4');
  assert.equal(item.B.output,'5');
  assert.doesNotMatch(prompt,/other|private_note|do not include/);
});

test('ranking scores include negative margins and zero, without treating them as probabilities',()=>{
  const samples=parseSamples(lines(sample('x',true,{positive_score:-0.2}),sample('y',true,{positive_score:0,positive_label:'yes'})));
  assert.equal(samples.get('x').positive_score,-0.2);
  assert.equal(samples.get('y').positive_score,0);
  assert.throws(()=>parseSamples(lines(sample('x',true,{positive_score:'0.5'}))), /格式/);
});
