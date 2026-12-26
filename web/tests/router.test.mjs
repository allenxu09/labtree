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
