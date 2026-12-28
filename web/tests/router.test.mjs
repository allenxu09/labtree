import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRouteUrl, parseLocation, projectKey, matchesProject } from '../src/lib/router.ts';

test('same-name imported copies have independent bookmarks and preferences',()=>{
  const record=project_id=>({name:'圆形边界',path:'/tmp/'+project_id,project_id,legacy:{mode:'import',revision:'same'}});
  const first=record('abc123'), second=record('def456');
  const key=projectKey(first);
  assert.equal(key,projectKey({...first,config:{name:first.name},repo_root:first.path}));
  assert.notEqual(key,projectKey(second));
  assert.ok(matchesProject(first,key));
  assert.ok(!matchesProject(second,key));
  assert.ok(!matchesProject(first,first.name));
  assert.equal(projectKey({...first,legacy:null}),first.name);
});

test('history carries the goal and exact run only on matching routes',()=>{
  for(const tab of ['runs','artifacts','evaluations','charts']){
    const route=new URL(buildRouteUrl({projectName:'多目标',nodeId:'demo',tab,runId:'run-43',goalId:'mission-a',chartKey:'accuracy'}),'http://localhost/');
    const parsed=parseLocation(route.pathname,route.search);
    assert.equal(parsed.tab,tab);
    assert.equal(parsed.goalId,'mission-a');
    assert.equal(parsed.runId,tab==='runs'||tab==='artifacts'?'run-43':null);
    assert.equal(parsed.chartKey,tab==='charts'?'accuracy':null);
  }
});

test('a named comparison survives Back or reload but blind mode hides the version IDs',()=>{
  const options={projectName:'测试',tab:'compare',goalId:'g',nodeId:'base'};
  const pair={left:'artifact-a',right:'artifact-b'};
  const url=new URL(buildRouteUrl({...options,comparison:pair}),'http://localhost');
  assert.deepEqual(parseLocation(url.pathname,url.search).comparison,pair);
  const blind=buildRouteUrl({...options,comparison:{...pair,blind:true}});
  assert.match(blind,/blind=1/);
  assert.doesNotMatch(blind,/node=|left=|right=|artifact-/);
});

test('a metric deep link stays scoped to its goal and only to evaluation pages',()=>{
  const options={projectName:'示例',metric:'roc_auc',goalId:'m1'};
  for (const tab of ['evaluations','compare','runs']) {
    const u=new URL(buildRouteUrl({...options,tab}),'http://localhost/');
    assert.equal(parseLocation(u.pathname,u.search).metric,tab==='evaluations'?'roc_auc':'');
  }
});

test('the project entry is independent of the last goal and version',()=>{
  const ctx = {projectName:'GRAZE',goalId:'goal-a',nodeId:'v7'};
  assert.equal(buildRouteUrl({...ctx,tab:'versions'}),'/graze/versions');
  assert.equal(buildRouteUrl({...ctx,tab:'briefing'}),'/graze/briefing?goal=goal-a');
  assert.equal(parseLocation('/graze/briefing','?goal=goal-a').openLead,false);
});

test('old page links open a visualization, optionally with the Lead drawer',()=>{
  for (const page of ['pulse','goal','conversation','dispatch','notes','session','sessions']) {
    const chat=['pulse','goal','conversation'].includes(page);
    for (const prefix of ['/graze','']) {
      const project=parseLocation(prefix+'/'+page,'');
      assert.equal(project.projectSlug,prefix?'graze':null);
      assert.equal(project.tab,'versions');
      assert.equal(project.openLead,chat);
      const goal=parseLocation(prefix+'/'+page,'?goal=goal-a&node=v7');
      assert.equal(goal.tab,'briefing');
      assert.equal(goal.goalId,'goal-a');
      assert.equal(goal.nodeId,'v7');
      assert.equal(goal.openLead,chat);
    }
  }
});

test('legacy chat bookmarks retain the conversation independently of the workspace goal',()=>{
  const ctx={projectName:'Bird',goalId:'mission-1',threadId:'mission-chat-2'};
  for(const [page,query] of [['pulse',''],['goal','&goal=mission-1'],['conversation','&goal=mission-1']]) {
    const route=parseLocation('/bird/'+page,'?chat=mission-chat-2'+query);
    const url=new URL(buildRouteUrl({...route,projectName:'Bird'}),'http://localhost/');
    assert.equal(url.pathname,query?'/bird/briefing':'/bird/versions');
    const parsed=parseLocation(url.pathname,url.search);
    assert.equal(parsed.threadId,ctx.threadId);
    assert.equal(parsed.goalId,query?ctx.goalId:null);
    assert.ok(parsed.openLead);
  }
  assert.equal(buildRouteUrl({...ctx,tab:'charts'}),'/bird/charts?goal=mission-1');
  assert.equal(parseLocation('/bird/goal','?goal=mission-1').threadId,null);
});

test('opening the idea pool keeps its goal and does not leak into charts',()=>{
  const opts={projectName:'bird',goalId:'mission-1',ideas:true};
  const url=new URL(buildRouteUrl({...opts,tab:'explore'}),'http://localhost/');
  assert.equal(parseLocation(url.pathname,url.search).ideas,true);
  assert.equal(parseLocation(url.pathname,url.search).goalId,'mission-1');
  assert.equal(buildRouteUrl({...opts,tab:'charts'}),'/bird/charts?goal=mission-1');
});
