import assert from 'node:assert/strict';
import test from 'node:test';
import { applyDemoAction, createDemoBundle, demoGoal, demoIndex, demoUrl } from '../src/autonomy/demoData.ts';
import { nodesForGoal } from '../src/autonomy/lineage.ts';

test('demo goals share a project but not versions or conversations', () => {
  const bundle = createDemoBundle();
  const bird = demoIndex(bundle, demoGoal('?sample=bird'));
  const science = demoIndex(bundle, demoGoal('?sample=science'));
  assert.ok(bird.missions.length > 1);
  const seen = new Set();
  for (const {id, spec} of bird.missions) {
    const project = demoIndex(bundle, id);
    assert.equal(project.project.name, bird.project.name);
    assert.notEqual(spec.goal, bird.project.name);
    const versions = nodesForGoal(project.nodes, bundle.snapshots[id]);
    assert.ok(versions.length >= 2);
    for (const version of versions) {
      assert.ok(!seen.has(version.id));
      seen.add(version.id);
    }
    const url = new URL(demoUrl('/example/compare?node='+versions[0].id, id), 'http://localhost');
    assert.equal(demoGoal(url.search), id);
    assert.equal(url.searchParams.get('node'), versions[0].id);
  }
  assert.ok(science.nodes.every(n=>!seen.has(n.id)));
  assert.equal(demoGoal('?sample=science&goal='+bird.missions[1].id),science.missions[0].id);
  const [first, second] = bird.missions;
  const { next } = applyDemoAction(bundle,second.id,{op:'lead',intent:'discuss',text:'检查重心'});
  assert.equal(next.snapshots[second.id].events.at(-1).body.text, '检查重心');
  assert.equal(next.snapshots[first.id],bundle.snapshots[first.id]);
});

test('a new goal has no inherited versions unless branches are referenced', () => {
  const nodes = ['base','sibling','child'].map(id=>({id}));
  const snap = {mission:{spec:{}},tasks:[],events:[]};
  assert.deepEqual(nodesForGoal(nodes,snap),[]);
  snap.events.push({kind:'fork',body:{node:'child',parent:'base'}});
  assert.deepEqual(nodesForGoal(nodes,snap).map(n=>n.id),['base','child']);
});
