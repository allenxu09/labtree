import assert from 'node:assert/strict';
import test from 'node:test';
import { createDemoBundle, demoIndex } from '../src/autonomy/demoData.ts';
import { workspaceNavigation } from '../src/lib/workspaceNavigation.ts';
import { loadUserPrefs } from '../src/lib/prefs.ts';

const index = { leases: [], targets: {} };
const empty = { mission: { id: 'goal' }, tasks: [], events: [], pending: [] };
const state = { config: {} };

test('a workspace always has five primary views with a single experiment entry', () => {
  for (const snapshot of [null, empty]) {
    const { primary, more } = workspaceNavigation(index, snapshot, state, null);
    assert.deepEqual(primary, ['versions', 'charts', snapshot ? 'runs' : 'overview', 'explore', 'compare']);
    assert.deepEqual(more, []);
  }
});

test('read-only snapshots are limited to experiment records and charts', () => {
  const snapshot = { ...state, legacy: { mode: 'readonly' } };
  assert.deepEqual(workspaceNavigation(index, empty, snapshot, null), { primary: ['overview', 'charts'], more: [] });
});

test('operational pages reflect available evidence and resources', () => {
  const nav = (snapshot, project = state) => workspaceNavigation(index, snapshot, project, null).more;
  assert.deepEqual(nav({ ...empty, events: [{ kind: 'protocol' }] }), ['logs', 'evaluations']);
  assert.deepEqual(nav({ ...empty, events: [{ kind: 'artifact' }] }), ['logs', 'artifacts']);
  assert.deepEqual(nav({ ...empty, tasks: [{ kind: 'run', state: 'done', devices: [] }] }), ['tasks', 'logs', 'compute', 'artifacts']);
  assert.deepEqual(nav({ ...empty, tasks: [{ kind: 'lead', state: 'done', devices: [] }] }), ['tasks', 'logs']);
  assert.deepEqual(nav(empty, { config: { gpu_probe: {} } }), ['compute']);
  const bundle = createDemoBundle();
  const id = 'mission-demo-bird';
  assert.deepEqual(workspaceNavigation(demoIndex(bundle, id), bundle.snapshots[id], null, null).more,
    ['tasks', 'logs', 'compute', 'evaluations', 'artifacts']);
});

test('pending assignments and tasks needing intervention keep their controls reachable', () => {
  const assignment = { kind: 'decision', id: 'route', body: { assignment: {} } };
  const snapshot = { ...empty, events: [assignment], pending: ['route'] };
  assert.ok(workspaceNavigation(index, snapshot, state, null).more.includes('tasks'));
  for (const status of ['running', 'queued', 'held', 'unknown', 'stopping']) {
    const tasks = [{ kind: 'agent', state: status, devices: [] }];
    assert.deepEqual(workspaceNavigation(index, { ...empty, tasks }, state, null).more, ['tasks', 'logs', 'compute']);
  }
});

test('paper requires actual claims, files or storyline data from this project', () => {
  const project = { config: { paper_repo: '/paper' } };
  assert.deepEqual(workspaceNavigation(index, empty, project, { configured: true, claims: [], reviews: [{}] }).more, []);
  assert.deepEqual(workspaceNavigation(index, empty, { config: { paper_claims: [{}] } }, null).more, ['storyline']);
  for (const key of ['pdfs', 'sections', 'links', 'deliverables', 'figures', 'claims']) {
    const paper = { [key]: [{}] };
    assert.deepEqual(workspaceNavigation(index, empty, project, paper).more, ['storyline']);
    assert.deepEqual(workspaceNavigation(index, empty, null, paper).more, []);
  }
});

test('old chat landing preferences migrate to the overview and explicit preferences survive', () => {
  assert.equal(loadUserPrefs().defaultTab, 'versions');
  try {
    for (const defaultTab of ['pulse', 'goal', 'conversation', 'charts', 'explore']) {
      globalThis.window = { localStorage: { getItem: () => JSON.stringify({ defaultTab }) } };
      assert.equal(loadUserPrefs().defaultTab, ['charts', 'explore'].includes(defaultTab) ? defaultTab : 'versions');
    }
  } finally {
    delete globalThis.window;
  }
});
