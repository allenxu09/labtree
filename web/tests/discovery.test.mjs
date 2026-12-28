import assert from 'node:assert/strict';
import test from 'node:test';
import { experimentRows, methodMatcher } from '../src/lib/experimentData.ts';

test('new runs remain visible before the first sample and after a summary-only finish', () => {
  const runs = [
    {arm:'warmup', regime:'A', completed:false},
    {arm:'warmup', regime:'B', completed:true, summary:{score:0}},
    {arm:'warmup', regime:'A', completed:false},
    {arm:'traced', regime:'A', completed:false},
  ];
  const traced = {arm:'traced', regime:'A', metrics:{score:[{step:8, value:2}]}};
  const rows = experimentRows([], [traced], [{key:'score'}], methodMatcher(runs), true, runs);
  assert.deepEqual(rows.map(({row, source, curveOnly}) => [row.arm, row.regime, row.values, source, curveOnly]), [
    ['traced', 'A', {score:2}, 'trace', true],
    ['warmup', 'A', {}, 'pending', true],
    ['warmup', 'B', {score:0}, 'summary', false],
  ]);
});
