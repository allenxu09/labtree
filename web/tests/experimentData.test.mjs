import assert from 'node:assert/strict';
import test from 'node:test';
import { differingParams, evaluations, methodMatcher } from '../src/lib/experimentData.ts';

test('same method in two regimes never shares an unlabelled result', () => {
  const l22 = { regime: 'L22', arm: 'router', value: 69.5 };
  const l27 = { regime: 'L27', arm: 'router', value: 75 };
  const legacy = { regime: '', arm: 'router', value: 80 };
  const matches = methodMatcher([l22, l27, legacy]);
  for (const results of [[l22, l27, legacy], [legacy, l27, l22]]) {
    assert.deepEqual(results.filter((row) => matches(l22, row)), [l22]);
    assert.deepEqual(results.filter((row) => matches(l27, row)), [l27]);
  }
  assert.ok(methodMatcher([l22, legacy])(l22, legacy));
});

test('fixed steps keep actual readings and missing metrics separate', () => {
  const columns = ['true', 'hack', 'undet', 'clean'].map((key) => ({ key, label: key }));
  const series = { metrics: {
    true: [{ step: 20, value: 63 }, { step: 80, value: 75 }],
    clean: [{ step: 40, value: 70 }],
  } };
  const probe = [{ step: 20, clean: 62.5, hack: 0, auc: 0.9 }];
  assert.deepEqual(evaluations(columns, series, probe), [
    { step: 20, values: { true: 63, hack: 0 } },
    { step: 40, values: { clean: 70 } },
    { step: 80, values: { true: 75 } },
  ]);
});

test('evaluation history includes every measured step in order, including gaps and zeroes', () => {
  const points = [80, 40, 0, 20].map((step) => ({ step, value: step / 2 }));
  const rows = evaluations([{ key: 'score' }], { metrics: { score: points } }, [{ step: 60, clean: 0 }]);
  assert.deepEqual(rows.map((ev) => [ev.step, ev.values.score]), [
    [0, 0], [20, 10], [40, 20], [60, 0], [80, 40],
  ]);
});

test('parameter differences skip empty plans, distinguish missing values and keep shared fields hidden', () => {
  const a = { hparams: { steps: 80, lr: 0.0004, enabled: false, weight: 0 } };
  const b = { hparams: { steps: '80', lr: 0.0002, enabled: true } };
  const queued = { hparams: {} };
  assert.deepEqual(differingParams([a, queued]), new Set());
  assert.deepEqual(differingParams([queued, b, a]), new Set(['lr', 'enabled', 'weight']));
});
