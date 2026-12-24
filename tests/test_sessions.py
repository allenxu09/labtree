"""End-to-end checks against the three native CLI wire formats, with no account calls."""

import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from labtree.autonomy.schema import Access
from labtree.autonomy.storage import authorize, database, tasks
from tests import test_autonomy as existing

CLI = r"""
import json, sys, pathlib, uuid, os
name=pathlib.Path(sys.argv[0]).name
profile=pathlib.Path(os.environ['LABTREE_HOME'])/'runtimes'/name
key={'codex':'CODEX_HOME','claude':'CLAUDE_CONFIG_DIR','agy':'HOME'}[name]
assert pathlib.Path(os.environ[key]) == profile
assert 'CODEX_THREAD_ID' not in os.environ
if name=='codex':
    assert os.environ['CODEX_SQLITE_HOME']==str(profile)
    assert (profile/'auth.json').read_text()=='test-login'
    assert 'personal' not in (profile/'config.toml').read_text()
flag={'codex':'resume','claude':'--resume','agy':'--conversation'}[name]
session=sys.argv[sys.argv.index(flag)+1] if flag in sys.argv else None
text=sys.argv[-1] if name=='agy' else sys.stdin.read()
data=json.loads(text.splitlines()[-1])
if session and data.get('task')=='missing':
    print('session not found', file=sys.stderr)
    sys.exit(1)
if session and data.get('task')=='ambiguous':
    print('{"type":"turn.started"}')
    print('session not found', file=sys.stderr)
    sys.exit(1)
if 'after' in data:
    assert session
if 'workspace-write' in sys.argv or 'acceptEdits' in sys.argv or 'accept-edits' in sys.argv:
    p=pathlib.Path('file.txt')
    p.write_text((p.read_text() if p.exists() else '')+'x')
body=json.dumps({'summary':'continued' if session else 'initial','next':'wait'})
session=session or str(uuid.uuid4())
if name=='codex':
    print(json.dumps({'type':'thread.started','thread_id':session}))
    print(json.dumps({'type':'item.completed','item':{'type':'agent_message','text':body}}))
    print(json.dumps({'type':'turn.completed','usage':{'input_tokens':120,'cached_input_tokens':80}}))
elif name=='claude':
    u={'input_tokens':20,'cache_creation_input_tokens':20,'cache_read_input_tokens':80,'output_tokens':8}
    print(json.dumps({'type':'assistant','message':{'usage':u}}))
    print(json.dumps({'type':'result','session_id':session,'result':body,'usage':u,'modelUsage':{'test':{'contextWindow':200000}}}))
else:
    u={'input_tokens':120,'cache_read_tokens':80,'output_tokens':8}
    print(json.dumps({'event':'step_update','step_update':{'step_type':'agent_response','state':'DONE','usage':u}}))
    print(json.dumps({'event':'result','result':{'conversation_id':session,'status':'SUCCESS','response':body,'usage':u}}))
"""

RPC = r"""
import sys,json,os,pathlib
assert pathlib.Path(os.environ['CODEX_HOME'])==pathlib.Path(os.environ['LABTREE_HOME'])/'runtimes'/'codex'
assert os.environ['CODEX_SQLITE_HOME']==os.environ['CODEX_HOME']
if '--help' in sys.argv:
    print('--listen')
    sys.exit()
assert sys.argv[1:] == ['app-server','--listen','stdio://']
def send(**data):
    print(json.dumps(data),flush=True)
for line in sys.stdin:
    message=json.loads(line)
    method=message['method']
    if method=='initialized':continue
    args=message['params']
    result={}
    if method.startswith('thread/'):
        assert args['approvalPolicy']=='never' and args['sandbox']=='read-only'
        if method=='thread/resume':assert args['threadId']=='native-1'
        result={'thread':{'id':'native-1'}}
    if method=='turn/start':
        prompt=json.loads(args['input'][0]['text'].splitlines()[-1])
        assert ('after' in prompt)==('again'==prompt['request']['text'])
        result={'turn':{'id':'turn'}}
    send(id=message['id'],result=result)
    if method!='turn/start':continue
    def notify(method, **p):
        send(method=method,params={'threadId':'native-1','turnId':'turn',**p})
    for n in [1,1,2]:
        notify('thread/tokenUsage/updated',tokenUsage={'last':{'inputTokens':100,'cachedInputTokens':75,'outputTokens':10},
            'total':{'totalTokens':9000+n*110},'modelContextWindow':100000})
    notify('item/completed',item={'type':'contextCompaction'})
    notify('item/completed',item={'type':'agentMessage','text':'{"summary":"done","next":"wait"}'})
    notify('turn/completed',turn={'id':'turn','status':'completed'})
"""


class SessionTest(unittest.TestCase):
    start = existing.AutonomyTest.start
    state = existing.AutonomyTest.state
    send = existing.AutonomyTest.send
    advance = existing.AutonomyTest.advance

    def setUp(self):
        existing.AutonomyTest.setUp(self)
        personal = self.root / "personal"
        personal.mkdir()
        (personal / "auth.json").write_text("test-login")
        (personal / "config.toml").write_text('model="example"\nnotify=["personal"]\n')
        env = patch.dict(
            os.environ, CODEX_HOME=str(personal), CLAUDE_CONFIG_DIR=str(personal),
            CODEX_SQLITE_HOME=str(personal), CODEX_THREAD_ID="desktop",
        )
        env.start()
        self.addCleanup(env.stop)
        self.providers = ["codex", "claude", "agy"]
        authorize(self.store, Access(providers=self.providers))
        for provider in self.providers:
            tool = self.bin / provider
            tool.write_text("#!" + sys.executable + "\n" + CLI)
            tool.chmod(0o700)

    def jobs(self):
        with database(self.store, write=False) as db:
            return tasks(db, self.mid, private=True)

    def ask(self, text, intent="execute"):
        self.send("lead", text=text, intent=intent)
        self.advance()
        job = self.jobs()[-1]
        self.assertEqual(job["state"], "done", job["summary"])
        return job

    def test_continuity_and_boundaries(self):
        for provider in self.providers:
            with self.subTest(provider=provider):
                self.start(providers=[provider])
                first = self.ask("first")
                self.send("message", text="new evidence")
                second = self.ask("second")
                self.assertEqual(first["session"], second["session"])
                self.assertEqual(first["workspace"], second["workspace"])
                self.assertIn("new evidence", second["context"])
                self.assertNotIn("strategy_history", second["context"])
                self.assertEqual(second["usage"]["input_tokens"], 120)
                self.assertEqual(second["usage"]["cached_input_tokens"], 80)
                chat = self.ask("question", "discuss")
                self.assertNotEqual(first["session"], chat["session"])
                self.assertEqual(
                    chat["session"], self.ask("advice", "suggest")["session"]
                )
                self.send("change", models={provider: "changed"}, reason="switch")
                changed = self.ask("third")
                self.assertNotEqual(second["session"], changed["session"])
                self.assertIn("mission", changed["context"])

    def test_old_profile_rebuilds_without_resuming_a_personal_thread(self):
        self.start(providers=["codex"])
        first = self.ask("initial")
        with database(self.store) as db:
            db.execute("UPDATE journal SET body=json_set(body,'$.signature','legacy') WHERE kind='provider'")
        second = self.ask("continue after migration")
        self.assertNotEqual(first["session"], second["session"])
        self.assertIn("initial", second["context"])
        self.assertEqual(os.environ["CODEX_THREAD_ID"], "desktop")

    def test_unlimited_round_still_has_task_timeouts_and_zero_blocks_experiments(self):
        self.start(providers=["codex"], limits={"turns": 0, "runs": 0})
        with self.assertRaisesRegex(ValueError, "budget exhausted"):
            self.send("lead", intent="execute", text="zero")
        self.send("change", reason="leave room for ideas", limits={"turns": None, "seconds": None, "parallel": None})
        job = self.ask("plan")
        remaining = json.loads(job["context"].splitlines()[-1])["limits_remaining"]
        self.assertEqual(remaining, {"turns": None, "runs": 0})
        self.assertAlmostEqual(job["deadline"] - job["started"], 900, places=1)
        self.send("sample", count=3, instruction="ideas")
        self.assertEqual(len(self.advance()), 3)
        self.assertEqual(self.state()["usage"]["round_tasks"], {"turns": 4, "runs": 0})

    def test_missing_session_rebuilds_but_started_turn_is_not_retried(self):
        self.start(providers=["codex"])
        self.ask("first")
        self.ask("missing")
        # The CLI sees the current request in request.text as well as task.
        self.assertEqual(self.jobs()[-1]["summary"], "initial")
        self.send("lead", text="ambiguous", intent="execute")
        self.advance()
        self.assertEqual(self.jobs()[-1]["state"], "failed")

    def test_edit_branch_keeps_prior_snapshots_and_independent_samples(self):
        self.start(providers=["claude"])
        for node in ("a", "b"):
            self.send("fork", node=node, title=node)
        for node in ("a", "a", "b"):
            self.send(
                "dispatch", kind="agent", node=node, edit=True, instruction="change"
            )
            self.advance()
        a, b, c = self.jobs()
        self.assertTrue(a["session"])
        self.assertEqual(a["session"], b["session"])
        self.assertNotEqual(a["session"], c["session"])
        self.assertEqual(
            [(Path(t["workspace"]) / "file.txt").read_text() for t in (a, b, c)],
            ["x", "xx", "x"],
        )
        self.send("sample", count=2, instruction="independent")
        self.advance()
        x, y = self.jobs()[-2:]
        self.assertNotEqual(x["session"], y["session"])
        self.assertNotIn("after", json.loads(x["context"].splitlines()[-1]))

    def test_codex_app_server_resume_and_usage(self):
        (self.bin / "codex").write_text("#!" + sys.executable + "\n" + RPC)
        self.start(providers=["codex"])
        with patch.dict(os.environ, LABTREE_CODEX_TRANSPORT="auto"):
            self.ask("first")
            job = self.ask("again")
        self.assertEqual(job["session"], "native-1")
        self.assertEqual(job["usage"]["input_tokens"], 200)
        self.assertEqual(job["usage"]["cached_input_tokens"], 150)
        self.assertEqual(job["usage"]["context_tokens"], 110)
        self.assertEqual(job["usage"]["compactions"], 1)
        self.assertEqual(job["usage"]["model_context_window"], 100000)

    def test_parallel_goals_and_next_round(self):
        self.start(providers=["agy"])
        goal_a = self.mid
        one = self.ask("private question for A", "discuss")
        self.start(providers=["agy"])
        goal_b = self.mid
        two = self.ask("different question", "discuss")
        self.assertNotEqual(two["session"], one["session"])
        self.assertNotIn("private question for A", two["context"])
        self.mid = goal_a
        self.assertEqual(self.ask("later A", "discuss")["session"], one["session"])
        self.send("protocol", name="metric", directions={"accuracy": "max"})
        self.send("control", action="finish")
        self.advance()
        self.assertEqual(self.state()["mission"]["state"], "completed")
        with database(self.store) as db:
            db.execute(
                "UPDATE missions SET created=created-999999 WHERE id=?", (goal_a,)
            )
        self.send(
            "next_round",
            instruction="continue now",
            limits={"seconds": 100, "turns": 1, "runs": 1},
        )
        self.advance()
        view = self.state()
        self.assertEqual(view["mission"]["id"], goal_a)
        self.assertEqual(view["mission"]["round"], 2)
        self.assertLess(view["usage"]["elapsed"], 100)
        self.assertEqual(view["tasks"][-1]["state"], "done")
        self.assertIn("metric", self.jobs()[-1]["context"])
        with self.assertRaisesRegex(ValueError, "budget exhausted"):
            self.send("lead", intent="discuss", text="too many")
        self.mid = goal_b
        self.assertEqual(self.state()["mission"]["round"], 1)
        self.assertEqual(len(self.jobs()), 1)

    def test_discussion_goal_is_inert_and_can_run_on_request(self):
        client = existing.AutonomyTest.project_client(self)
        base = "/api/autonomy/missions"
        res = client.post(
            base + "?discussion=true",
            json={"goal": "chat", "mode": "autonomous", "providers": ["claude"]},
        )
        self.assertEqual(res.status_code, 201, res.text)
        self.mid = res.json()["id"]
        self.assertFalse(self.advance())
        self.assertEqual(self.state()["mission"]["state"], "discussion")
        self.assertFalse(self.jobs())
        with self.assertRaises(ValueError):
            self.send("lead", intent="execute", text="run")
        self.send(
            "next_round", instruction="start", limits={"turns": 2, "seconds": 120}
        )
        self.assertEqual(self.state()["mission"]["round"], 1)
        self.assertEqual(len(self.advance()), 1)
        self.assertEqual(self.jobs()[0]["state"], "done")

    def test_completed_questions_reuse_only_read_only_history(self):
        import time

        self.start(providers=["claude"])
        active = self.ask("plan")
        self.send("control", action="finish")
        self.advance()
        client = existing.AutonomyTest.project_client(self)
        for question in ("first", "second"):
            res = client.post(
                f"/api/autonomy/missions/{self.mid}/actions",
                json={
                    "op": "lead",
                    "intent": "discuss",
                    "text": question,
                    "after_completion": True,
                },
            )
            self.assertEqual(res.status_code, 200, res.text)
            for _ in range(120):
                if self.jobs()[-1]["state"] in ("done", "failed"):
                    break
                time.sleep(0.05)
        first, second = self.jobs()[-2:]
        self.assertNotEqual(active["session"], first["session"])
        self.assertTrue(first["session"])
        self.assertEqual(self.state()["usage"]["round_tasks"], {"turns": 1, "runs": 0})
        self.assertEqual(first["session"], second["session"])
        self.assertEqual(self.state()["mission"]["state"], "completed")

    def test_near_window_rebuild_uses_last_context(self):
        self.start(providers=["claude"])
        one = self.ask("first")
        with database(self.store) as db:
            db.execute(
                "UPDATE tasks SET usage=? WHERE id=?",
                (
                    json.dumps(
                        {
                            "input_tokens": 2000000,
                            "context_tokens": 190000,
                            "model_context_window": 200000,
                        }
                    ),
                    one["id"],
                ),
            )
        two = self.ask("second")
        self.assertNotEqual(one["session"], two["session"])
        self.assertIn("mission", two["context"])
        self.assertEqual(
            [
                e["body"]["reset"]
                for e in self.state()["events"]
                if e["kind"] == "provider"
            ][-1],
            "window",
        )

    def test_independent_goals_can_run_concurrently_without_context_bleed(self):
        self.start(providers=["claude"], mode="autonomous")
        first = self.mid
        self.send("message", text="A evidence")
        self.start(providers=["claude"], mode="autonomous")
        second = self.mid
        self.send("message", text="B evidence")
        self.advance()
        b = self.jobs()[0]
        self.mid = first
        self.advance()
        a = self.jobs()[0]
        self.assertNotEqual(first, second)
        self.assertNotEqual(a["session"], b["session"])
        self.assertIn("A evidence", a["context"])
        self.assertNotIn("B evidence", a["context"])
        self.assertNotIn("A evidence", b["context"])

    def test_success_in_a_batch_waits_for_siblings_but_no_more_than_two_seconds(self):
        import time

        from labtree.autonomy import runner, scheduler
        from labtree.autonomy.storage import find, set_state

        self.start(providers=["claude"], mode="autonomous")
        with database(self.store) as db:
            ((lead, _),) = scheduler.tick(self.store, db, self.mid, time.time())
            db.execute(
                "UPDATE tasks SET state='done',ended=? WHERE id=?", (time.time(), lead)
            )
            from labtree.autonomy.schema import Dispatch
            from labtree.autonomy.service import queue

            for text in ("one", "two"):
                queue(
                    self.store,
                    db,
                    self.mid,
                    Dispatch(kind="agent", instruction=text),
                    lead,
                )
            set_state(db, self.mid, "waiting", "batch")
            claims = scheduler.tick(self.store, db, self.mid, time.time())
            jobs = [find(db, "tasks", ident) for ident, attempt in claims]
        runner.finish(self.store, jobs[0], 0, "first")
        state = self.state()["mission"]
        self.assertEqual(state["state"], "waiting")
        self.assertLessEqual(state["wake"], time.time() + 2)
        runner.finish(self.store, jobs[1], 0, "second")
        self.assertEqual(self.state()["mission"]["state"], "active")
