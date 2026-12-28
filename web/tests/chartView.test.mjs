import assert from 'node:assert/strict';
import test from 'node:test';
import {chartActivity,mergeChartView,visibleSeriesIds} from '../src/lib/chartView.ts';

test('chart activity stays scoped to a successful probe of the current version', () => {
  const probe = {ok:true, data:{node_id:'v7', workers:[{name:'training', step:0}]}};
  assert.equal(chartActivity('v8', probe, []), undefined);
  assert.equal(chartActivity('v7', {...probe, ok:false}, []), undefined);
  assert.equal(chartActivity('v7', probe, [])[0].worker.step, 0);
  assert.deepEqual(chartActivity('v7', {ok:true, data:{node_id:'v7', workers:[]}}, []), []);
});

test('a new worker is visible before sync without mislabelling the old curve', () => {
  const series = [{id:'mask', arm:'mask', regime:''}];
  const aliases = {arms:{mask:'朴素灰区置零'}};
  const data = {node_id:'v7', workers:[{name:'mask_s43', step:72, total_steps:80}],
    waves:[{arm:'mask', regime:'wave_a', total:1, done:1, hparams:{seed:42}}]};
  const [live] = chartActivity('v7', {ok:true, data}, series, [], aliases);
  assert.equal(live.title, '朴素灰区置零');
  assert.equal(live.subtitle, 'Seed 43');
  assert.equal(live.seriesId, undefined);
  assert.deepEqual(live.previous, {id:'mask', seed:'42'});
  const runs = ['42','43'].map(seed => ({arm:'mask', regime:'', id:'mask/'+seed, seed}));
  assert.equal(chartActivity('v7', {ok:true, data}, series, runs)[0].seriesId, 'mask');
  assert.equal(chartActivity('v7', {ok:true, data}, runs, runs)[0].seriesId, 'mask/43');
});

test('only one unambiguous curve can be linked to a live worker', () => {
  const series = ['L22','L27'].map(regime => ({id:regime+'/graft', arm:'graft', regime}));
  const activity = worker => chartActivity('v7', {ok:true, data:{node_id:'v7', workers:[worker]}}, series)[0];
  assert.equal(activity({name:'graft'}).seriesId, undefined);
  assert.equal(activity({name:'graft_frozen'}).seriesId, undefined);
  assert.equal(activity({name:'graft', regime:'L27'}).seriesId, 'L27/graft');
});

test('restore exactly the selected runs when more curves arrive, without losing the pre-solo selection',()=>{
  const choice={visible:['a','b'],solo:['d']};
  const ids=['a','b','c','d','new'];
  assert.deepEqual(visibleSeriesIds(ids,choice),choice);
  assert.deepEqual(visibleSeriesIds(ids,{visible:[]}).visible,[]);
  assert.deepEqual(visibleSeriesIds(['a','b'],choice),{visible:['a','b'],solo:undefined});
  assert.deepEqual(visibleSeriesIds(ids,undefined,new Set(['a','c'])).visible,['b','d','new']);
});

test('a per-mode write preserves sibling versions and can remove a previous solo',()=>{
  const saved={seriesPanelOpen:true,selections:{a:{grouped:{visible:['1'],solo:['2']},seeds:{visible:['s42']}},b:{grouped:{visible:['3']}}}};
  const view=mergeChartView(saved,{selections:{a:{grouped:{visible:['1']}}}});
  assert.deepEqual(view.selections.a.grouped,{visible:['1']});
  assert.deepEqual(view.selections.a.seeds,saved.selections.a.seeds);
  assert.equal(view.seriesPanelOpen,true);
  assert.deepEqual(view.selections.b,saved.selections.b);
});
