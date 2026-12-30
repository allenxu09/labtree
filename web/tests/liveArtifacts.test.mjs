import assert from 'node:assert/strict';
import test from 'node:test';
import {
  groupRunImages,
  parseFallbackCurve,
  parseFallbackImageMeta,
  pickDistinctOutputRuns,
  progressSummary,
} from '../src/autonomy/liveArtifacts.ts';

function img(relpath, mtime = 100) {
  const name = relpath.split('/').pop();
  return { path: `out:${relpath}`, name, relpath, size: 1024, mtime, kind: 'image' };
}

test('groupRunImages builds side-by-side Case x Variant matrix with natural sorting and metadata', () => {
  const files = [
    img('renders/CMP28-10_v7_stage1_free.png', 200),
    img('renders/CMP28-10_v6_prod.png', 190),
    img('renders/CMP28-2_v6_prod.png', 180),
    img('renders/CMP28-2_v7_stage1_free.png', 185),
    img('renders/CMP28-1_v6_prod.png', 170),
    img('renders/CMP28-1_v7_stage1_free.png', 175),
    img('astra_studio_showcase/biplane_01.png', 160),
    img('astra_studio_showcase/excavator_01.png', 150),
  ];
  const meta = {
    'out:renders/CMP28-1_v6_prod.png': {
      case_id: 'CMP28-1',
      family: 'helicopter',
      split: 'unseen',
      prompt: 'A rescue helicopter',
      badges: ['parts: 48'],
    },
  };

  const grouped = groupRunImages(files, meta, 'renders');
  assert.equal(grouped.mode, 'matrix');
  assert.deepEqual(grouped.variants, ['v6_prod', 'v7_stage1_free']);
  assert.deepEqual(grouped.rows.map(r => r.caseId), ['CMP28-1', 'CMP28-2', 'CMP28-10']);
  assert.equal(grouped.rows[0].family, 'helicopter');
  assert.equal(grouped.rows[0].split, 'unseen');
  assert.equal(grouped.rows[0].prompt, 'A rescue helicopter');
  assert.equal(grouped.rows[0].variants.v6_prod.file.name, 'CMP28-1_v6_prod.png');
  assert.equal(grouped.rows[0].variants.v7_stage1_free.file.name, 'CMP28-1_v7_stage1_free.png');
  assert.deepEqual(grouped.folders.map(f => [f.key, f.count]), [
    ['renders', 6],
    ['astra_studio_showcase', 2],
  ]);

  const showcase = groupRunImages(files, meta, 'astra_studio_showcase');
  assert.equal(showcase.mode, 'gallery');
  assert.equal(showcase.items.length, 2);
});

test('groupRunImages does not create sparse bogus matrices for showcase galleries with unique suffixes', () => {
  const files = [
    img('dragon_bird_01.png', 10),
    img('dragon_bird_02.png', 11),
    img('dragon_bird_03.png', 12),
    img('radar_truck_01.png', 13),
    img('radar_truck_02.png', 14),
    img('scorpion_bug_01.png', 15),
    img('scorpion_bug_02.png', 16),
    img('astra_12_categories_gallery.png', 17),
  ];
  const grouped = groupRunImages(files, undefined, '*');
  assert.equal(grouped.mode, 'gallery');
  assert.equal(grouped.variants.length, 0);
  assert.equal(grouped.items.length, 8);
});

test('groupRunImages handles multi-token case prefixes like c3_large and c3_medium', () => {
  const files = [
    img('renders/c3_large_live_v4.png', 10),
    img('renders/c3_large_v5b_prod.png', 11),
    img('renders/c3_medium_live_v4.png', 12),
    img('renders/c3_medium_v5b_prod.png', 13),
  ];
  const grouped = groupRunImages(files, undefined, 'renders');
  assert.equal(grouped.mode, 'matrix');
  assert.deepEqual(grouped.rows.map(r => r.caseId), ['c3_large', 'c3_medium']);
  assert.deepEqual(grouped.variants, ['live_v4', 'v5b_prod']);
});

test('fallback parsers extract curves, image metadata, and progress percentages', () => {
  const curve = parseFallbackCurve('v7-stage1-lora', 'out:v7-stage1-lora.json', [
    { step: 1, loss: 0.5, peak_bytes: 4000 },
    { step: 2, loss: 0.4, peak_bytes: 4000 },
    { step: 3, loss: 0.3, peak_bytes: 4000 },
  ]);
  assert.ok(curve);
  assert.deepEqual(curve.metrics, ['loss']);
  assert.equal(curve.points.length, 3);

  const meta = parseFallbackImageMeta({
    case: { id: 'CMP28-01', family: 'helicopter', split: 'unseen', prompt: 'Rescue heli' },
    row: { parts: 42, stop_reason: 'eos' },
  });
  assert.deepEqual(meta, {
    case_id: 'CMP28-01',
    family: 'helicopter',
    split: 'unseen',
    prompt: 'Rescue heli',
    badges: ['parts: 42', 'stop: eos'],
  });

  const prog = progressSummary({
    status: 'running',
    eta: '1200s remaining',
    workers: [{ name: 'sh02', regime: 'complex28_eval', eval_step: 66, total: 112, detail: 'CMP28-10' }],
  });
  assert.equal(prog.percent, 59);
  assert.equal(prog.currentStep, 66);
  assert.equal(prog.totalSteps, 112);
});

import { collapseSubNodesForGraph, compactRunLabel, compactVersion, goalOptionLabel, groupMajorVersions, humanizeRunSummary, isSubShardNode, parseStructuredPoints, shortGoalTitle } from '../src/autonomy/lineage.ts';

test('shortGoalTitle, goalOptionLabel, and parseStructuredPoints prevent wall-of-text dropdowns and paragraphs', () => {
  const longGoal = '推进 v7-astra-step-distill（Astra 交互式分步造复杂作品 + sh02 T4 两段式蒸馏闭环）：\n1) 突破 v6 局限\n2) 消除师生断层\n3) 执行两段式蒸馏';
  const short = shortGoalTitle(longGoal);
  assert.equal(short.title, '推进 v7-astra-step-distill');
  assert.equal(short.hasDetail, true);

  const missions = [
    { id: 'm2', created: 200, spec: { goal: longGoal } },
    { id: 'm1', created: 100, spec: { goal: '基于 sh02 远端服务器（ssh -p 30273 root@host）推进 v5 到 v6' } },
  ];
  assert.equal(goalOptionLabel(missions, missions[1]), 'G1 · 基于 sh02 远端服务器推进 v5 到 v6');
  assert.equal(goalOptionLabel(missions, missions[0]), 'G2 · 推进 v7-astra-step-distill');

  const parsed = parseStructuredPoints(longGoal);
  assert.equal(parsed.items.length, 3);
  assert.deepEqual(parsed.items.map(i => i.num), ['01', '02', '03']);
  assert.equal(parsed.items[0].text, '突破 v6 局限');

  const cap = compactVersion('v7 整合蒸馏版 · 12 类 36 件 Astra 多部件语料 + sh02 T4 两段式 SFT/DPO 闭环', 'v7-integrated-distill');
  assert.equal(cap.tag, 'v7');
  assert.equal(cap.code, 'v7-integrated-distill');
  assert.equal(cap.name, '整合蒸馏版');

  assert.equal(humanizeRunSummary('timeout', 'failed'), '运行超时');
  assert.equal(humanizeRunSummary('Job exited with 1. Check run logs.', 'failed'), '异常退出 (码 1)');
  assert.equal(compactRunLabel('导出 Astra 12类复杂多部件作品四视图画廊', 24), '导出 Astra 12类复杂多部件作品四视图画廊');

  const vNodes = [
    { id: 'v6-span-skeleton', title: 'v6 · 骨架规划', status: 'kept', parent: null },
    { id: 'v7-astra-step-distill', title: 'v7 · Astra 造样', status: 'bet', parent: 'v6-span-skeleton' },
    { id: 'v7-distill-engine', title: 'v7 蒸馏与评测引擎', status: 'bet', parent: 'v7-astra-step-distill' },
    { id: 'v7-studio-s1', title: 'v7 造样分片 S1', status: 'bet', parent: 'v7-astra-step-distill' },
    { id: 'v7-integrated-distill', title: 'v7 整合蒸馏版', status: 'bet', parent: 'v7-distill-engine', metrics_source: 'runs/v7', contributions: { 'v7-studio-s1': 'merge' } },
    { id: 'v8-data-s1', title: '双翼机扩样', status: 'bet', parent: 'v7-integrated-distill' },
    { id: 'v8-engine', title: '双流支撑与偏航引擎', status: 'bet', parent: 'v7-integrated-distill' },
    { id: 'v8-distill', title: '百件双流整合蒸馏', status: 'bet', parent: 'v8-engine', metrics_source: 'runs/v8-distill', contributions: { 'v8-data-s1': 'merge' } },
  ];
  assert.equal(isSubShardNode(vNodes[2]), true);
  assert.equal(isSubShardNode(vNodes[3]), true);
  assert.equal(isSubShardNode(vNodes[5]), true);
  assert.equal(isSubShardNode(vNodes[6]), true);
  assert.equal(isSubShardNode(vNodes[7]), false);
  const grouped = groupMajorVersions(vNodes);
  assert.deepEqual(grouped.map(g => g.key), ['v8', 'v7', 'v6']);
  assert.equal(grouped[0].primary.id, 'v8-distill');
  assert.equal(grouped[0].children.length, 2);
  assert.equal(grouped[1].primary.id, 'v7-integrated-distill');
  assert.equal(grouped[1].children.length, 3);

  const collapsed = collapseSubNodesForGraph(vNodes);
  assert.deepEqual(collapsed.visibleNodes.map(n => n.id), [
    'v6-span-skeleton',
    'v7-integrated-distill',
    'v8-distill',
  ]);
  assert.equal(collapsed.hiddenCount, 5);
  assert.equal(collapsed.collapsedCountByNode.get('v7-integrated-distill'), 3);
  assert.equal(collapsed.collapsedCountByNode.get('v8-distill'), 2);
  assert.equal(collapsed.resolveVisible('v8-engine'), 'v7-integrated-distill');
  assert.equal(collapsed.resolveVisible('v7-distill-engine'), 'v6-span-skeleton');

  // Active v8b-highrank must outrank parked v8-distill in groupMajorVersions
  const v8Active = [
    { id: 'v8-distill', title: '百件双流整合蒸馏', status: 'parked', metrics_source: 'runs/v8-distill', contributions: { 'v8-data-s1': 'merge' } },
    { id: 'v8b-highrank', title: '全层高秩快验版', status: 'bet', metrics_source: 'runs/v8b-highrank' },
  ];
  assert.equal(groupMajorVersions(v8Active)[0].primary.id, 'v8b-highrank');

  // Latest failed/stopped run must outrank an older done showcase run in pickDistinctOutputRuns
  const runs = [
    { id: 'run-old-v7', kind: 'run', state: 'done', created: 100, request: { output_dir: 'runs/v7-astra-step-distill/showcase' } },
    { id: 'run-new-v8b', kind: 'run', state: 'failed', created: 500, request: { output_dir: 'runs/v8b-highrank' } },
  ];
  assert.equal(pickDistinctOutputRuns(runs)[0].id, 'run-new-v8b');
});
