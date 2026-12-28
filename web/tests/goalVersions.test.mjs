import assert from 'node:assert/strict';
import test from 'node:test';
import { applyDemoAction, createDemoBundle, demoGoal, demoIndex, demoUrl } from '../src/autonomy/demoData.ts';
import { buildNodeSummaries, nodesForGoal, shortGoalTitle, versionCaption, recordedVersionStatus, runProgress, recordTime, replyVersions, versionQueue } from '../src/autonomy/lineage.ts';

test('goal headings keep the first phrase and flag hidden instructions', () => {
  const title = '提升模型在长文本上的准确率';
  assert.deepEqual(shortGoalTitle('  ' + title + '  '), { title, hasDetail: false });
  assert.deepEqual(shortGoalTitle(title + '  \r\n先跑基线'), { title, hasDetail: true });
  for (const mark of '：:。；;（(') {
    assert.deepEqual(shortGoalTitle(title + mark + '先跑基线', title.length), { title, hasDetail: true });
  }
  assert.deepEqual(shortGoalTitle('目标：' + title, 10), { title: '目标：提升模型在长文…', hasDetail: true });
  assert.equal(shortGoalTitle('a'.repeat(41) + '🔍more').title, 'a'.repeat(41) + '🔍…');
});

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

test('settled evaluations have a result even while their goal stays open for further work',()=>{
  const nodes=[{id:'version',status:'bet'}];
  const snapshot={mission:{state:'active'},events:[{kind:'score',body:{node:'version',run:'first'}}],
    tasks:[{id:'first',node:'version',kind:'run',state:'done'}],pending:[]};
  const label=()=>buildNodeSummaries(nodes,snapshot,0).get('version').status.label;
  assert.equal(label(),'已评测');
  snapshot.tasks.push({id:'run',node:'version',state:'unknown'});
  assert.equal(label(),'待核实');
  snapshot.tasks[1].state='done';
  nodes[0].status='kept';
  assert.equal(label(),'保留方案');
});

test('linking an existing project version to a second goal shares no conversations or copies', () => {
  const bundle=createDemoBundle();
  const project=demoIndex(bundle,demoGoal('?sample=bird'));
  const [first,second]=project.missions;
  const node=first.version_ids[0];
  const link=nodes=>({op:'change',reason:'调整关联版本',scope:{nodes,ideas:[]}});
  const {next}=applyDemoAction(bundle,second.id,link([node]));
  const shared=demoIndex(next,second.id);
  assert.equal(shared.nodes.filter(n=>n.id===node).length,1);
  assert.ok(shared.missions.filter(m=>m.version_ids.includes(node)).length===2);
  assert.equal(next.snapshots[first.id],bundle.snapshots[first.id]);
  const unlinked=applyDemoAction(next,second.id,link([])).next;
  assert.deepEqual(demoIndex(unlinked,second.id).missions.map(m=>m.version_ids),project.missions.map(m=>m.version_ids));
});

test('version captions separate the identifier without altering user titles',()=>{
  assert.deepEqual(versionCaption('v7 · Countdown-Code (2610.17062) + GRAFT'),{tag:'v7',name:'Countdown-Code + GRAFT'});
  assert.equal(versionCaption('A · 版本重构 (2026)').name,'A · 版本重构 (2026)');
});

test('an imported version with a pending verdict does not imply a running job', () => {
  const snap = {mission:{state:'discussion'},tasks:[],events:[],pending:[]};
  const nodes = [
    {id:'idea',status:'bet',signal:'waiting'},
    {id:'baseline',status:'bet',signal:'waiting',metrics:[{arm:'base'}]},
    {id:'closed',status:'dead',signal:'good'},
  ];
  const summaries = buildNodeSummaries(nodes,snap,0);
  assert.equal(summaries.get('idea').status.label,'待验证');
  assert.equal(summaries.get('baseline').status.label,'待结论');
  assert.equal(summaries.get('closed').status.label,'假设证伪');
});


test('a completed run and a negative version conclusion can coexist', () => {
  const version={status:'bet',signal:'bad',curve_summary:{runs:1,completed:1,latest_step:60}};
  assert.equal(recordedVersionStatus(version).label,'未通过');
  assert.equal(runProgress(version),'第 60 步 · 运行完成');
  assert.equal(runProgress({curve_summary:{runs:1,completed:0,latest_step:28}}),'第 28 步');
  assert.equal(runProgress({curve_summary:{runs:23,completed:23,latest_step:80}}),'23/23 组完成');
  assert.equal(runProgress({}),'');
  const cleared={updated_at:'2026-12-27 17:27:47 UTC+8', curve_summary:{runs:0,completed:0,updated:null}};
  assert.equal(runProgress(cleared),'暂无曲线');
  assert.equal(recordTime(cleared),'12-27 17:27');
});

test('Lead uses the live queue for its own version, including runs without curves', () => {
  const gpu={ok:true,data:{node_id:'v7',done_total:23,total_runs:27,workers:[{step:8,total_steps:80}]}};
  const node={curve_summary:{runs:24,completed:23,latest_step:80},queue:versionQueue('v7',gpu)};
  assert.equal(runProgress(node),'23/27 组完成');
  assert.equal(node.queue.step,8);
  assert.equal(runProgress({...node,curve_summary:{runs:31,completed:31}}),'31/31 组完成');
  assert.equal(runProgress({...node,queue:versionQueue('v6',gpu)}),'24 组曲线');
  assert.equal(versionQueue('v7',{...gpu,ok:false}),undefined);
});

test('a missing version in a historical reply cannot acquire unrelated action buttons', () => {
  const nodes=[{id:'v6-before',title:'v6 · Before'},{id:'v7-today',title:'v7 · Today'}];
  const old=replyVersions('`v8-retired` 28/60\n\n对照 v7 和 v6',nodes);
  assert.equal(old.historical,'v8-retired');
  assert.deepEqual(old.mentioned,[]);
  assert.deepEqual(replyVersions('v7 和 v6 对照',nodes).mentioned.map(n=>n.id),['v7-today','v6-before']);
  assert.deepEqual(replyVersions('v70',nodes).mentioned,[]);
});
