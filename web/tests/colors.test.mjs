import assert from 'node:assert/strict';
import test from 'node:test';
import { lab } from 'd3-color';
import { CHART_PALETTE, seriesColors } from '../src/lib/colors.ts';

function distance(a, b) {
  const x = lab(a), y = lab(b);
  return Math.hypot(x.l - y.l, x.a - y.a, x.b - y.b);
}

test('two visible seeds get distinct hues even with a full cache of hidden experiments', () => {
  const saved = Object.fromEntries(CHART_PALETTE.map((hex, i) => [`hidden-${i}`, hex]));
  saved.s42 = '#7C3AED';
  saved.s43 = 'hsl(263, 58%, 52%)';
  const ids = Object.keys(saved);
  const shown = ['s42', 's43'];
  const colors = seriesColors(ids, shown, saved);
  assert.equal(colors.get('s42'), saved.s42);
  assert.ok(distance(colors.get('s42'), colors.get('s43')) > 50);
  assert.equal(new Set(colors.values()).size, ids.length);
  assert.deepEqual(seriesColors(ids.reverse(), shown, Object.fromEntries(colors)), colors);
});

test('adding a similar cached color preserves the first selection and honors manual overrides', () => {
  const ids = ['new', 'first'];
  const shown = ['first', 'new'];
  const saved = {first:'#7C3AED', new:'#886FFF'};
  const automatic = seriesColors(ids, shown, saved);
  assert.equal(automatic.get('first'), saved.first);
  assert.ok(distance(automatic.get('first'), automatic.get('new')) > 50);
  const pinned = seriesColors(ids, shown, saved, {new:'#7c3aed'});
  assert.equal(pinned.get('new'), '#7c3aed');
  assert.ok(distance(pinned.get('first'), pinned.get('new')) > 50);
});

test('large comparisons do not cycle the swatches or force a near duplicate at the end', () => {
  const ids = Array.from({length: 48}, (_, i) => String(i));
  const colors = [...seriesColors(ids, ids, {}).values()];
  assert.equal(new Set(colors).size, ids.length);
  for (const [index, color] of colors.entries()) {
    for (const earlier of colors.slice(0, index)) {
      assert.ok(distance(earlier, color) > (index < 6 ? 45 : 10));
    }
  }
});
