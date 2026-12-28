import json
import os
import shlex
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from labtree.autonomy import evidence, resources, scheduler, service
from labtree.autonomy.api import isolated_app
from labtree.autonomy.schema import Access, Budget, Start, Target, parse_command
from labtree.autonomy.storage import authorize, database, operator, tasks
from labtree.models import ProjectConfig
from labtree.store import LabTreeStore


class AutonomyTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.store = LabTreeStore(self.root / "demo")
        self.bin = self.root / "bin"
        self.bin.mkdir()
        # The only providers visible to the subprocesses are fixtures.
        env = patch.dict(
            os.environ, LABTREE_HOME=str(self.root / "operator"), LABTREE_CODEX_TRANSPORT="exec", PATH=f"{self.bin}:/usr/bin:/bin"
        )
        env.start()
        self.addCleanup(env.stop)
        reg = patch("labtree.autonomy.storage.REGISTRY_PATH", self.root / "operator" / "projects.json")
        reg.start()
        self.addCleanup(reg.stop)
        self.store.init(ProjectConfig(name="Preview"))
        authorize(self.store, Access())

    def start(self, **options):
        with database(self.store) as db:
            self.mid = service.start(self.store, db, Start(goal="Try another mechanism", **options))

    def send(self, op, **kwargs):
        with database(self.store) as db:
            return service.apply(
                self.store, db, self.mid, parse_command.validate_python({"op": op, **kwargs})
            )

    def state(self):
        with database(self.store, write=False) as db:
            return evidence.overview(db, self.mid)

    def advance(self):
        with database(self.store) as db:
            claims = scheduler.tick(self.store, db, self.mid, time.time())
        processes = [scheduler.launch(self.store, *c) for c in claims]
        for p in processes:
            self.assertEqual(p.wait(timeout=12), 0)
        return claims

    def project_client(self):
        client = TestClient(isolated_app(self.store))
        client.headers["Authorization"] = "Bearer " + (operator(self.store) / "token").read_text()
        return client

    def test_local_command_is_private_scoped_and_obeys_run_limits(self):
        from click.testing import CliRunner

        from labtree.cli import main

        def submit():
            return CliRunner().invoke(main, [
                "--repo", str(self.store.root), "run", "--goal", self.mid, "--version", "demo",
                "--", sys.executable, "-c",
                "import os,pathlib,sys; pathlib.Path(os.environ['LABTREE_OUTPUT'],'proof.txt').write_text(sys.argv[1])",
                "spaces & literal $SYMBOL",
            ])

        self.store.add_node(node_id="demo", title="Demo")
        authorize(self.store, Access(providers=["agy"]))
        with database(self.store) as db:
            self.mid = service.start(self.store, db, Start(goal="Demo", providers=["agy"], limits=Budget(runs=1)),
                                     discussion=True)
        with patch.object(scheduler, "ensure_worker", return_value={"running": True}):
            self.assertNotEqual(submit().exit_code, 0)
            authorize(self.store, Access(providers=["agy"], native_agent=True))
            queued = submit()
            self.assertEqual(queued.exit_code, 0, queued.output)
            job = json.loads(queued.output)["task"]
            self.assertIn("exhausted", submit().output)
        self.assertNotIn("literal", json.dumps(self.state()))
        self.assertEqual(len(self.advance()), 1)
        self.assertEqual(self.state()["tasks"][0]["state"], "done")
        self.assertEqual((evidence.output_dir(self.store,job)/"proof.txt").read_text(), "spaces & literal $SYMBOL")
        with database(self.store) as db:
            self.mid = service.start(self.store, db, Start(goal="Disabled", providers=["agy"], limits=Budget(runs=0)),
                                     discussion=True)
        self.assertIn("exhausted", submit().output)
        self.assertEqual(self.state()["mission"]["state"],"discussion")
        self.assertFalse(self.state()["tasks"])

    def test_project_chat_has_no_round_and_cli_delegation_stays_on_goal(self):
        from click.testing import CliRunner

        from labtree.cli import main

        authorize(self.store, Access(providers=["agy", "claude"], native_agent=True))
        with database(self.store) as db:
            project = service.project_chat(self.store, db)
            goal = service.start(self.store, db, Start(goal="Explore", providers=["agy","claude"],
                subagent={"provider":"claude","model":"sonnet","effort":"high"}), discussion=True)
        self.mid = project
        self.send("change", reason="model", models={"agy":"carbon"})
        with self.assertRaisesRegex(ValueError,"项目对话"):
            self.send("change", reason="bad", goal="v7")
        with self.assertRaisesRegex(ValueError,"项目对话"):
            self.send("next_round", instruction="start", limits={"runs":1})
        payload=json.dumps({"op":"dispatch","kind":"agent","instruction":"check"})
        def call(mid):
            return CliRunner().invoke(main,["--repo",str(self.store.root),"action",mid,payload,"--start","--key","verify"])
        with patch.object(scheduler,"ensure_worker") as worker:
            self.assertNotEqual(call(project).exit_code,0)
            first=call(goal)
            self.assertEqual(first.exit_code,0,first.output)
            self.assertEqual(first.output,call(goal).output)
            worker.assert_called_once()
        self.assertEqual(self.state()["tasks"],[])
        self.mid=goal
        jobs=self.state()["tasks"]
        self.assertEqual(len(jobs),1)
        self.assertEqual(jobs[0]["kind"],"agent")
        self.assertEqual(jobs[0]["request"]["provider"],"claude")
        self.assertEqual(jobs[0]["request"]["effort"],"high")
        self.assertEqual(jobs[0]["request"]["model"],"sonnet")

    def test_shared_results_reach_progress_without_private_turns_or_paths(self):
        from labtree.autonomy import progress
        from labtree.autonomy.storage import record

        self.store.add_node(node_id="a", title="A")
        with database(self.store) as db:
            other=service.start(self.store, db, Start(goal="Other",mode="manual"))
            goal=service.start(self.store, db, Start(goal="Current",mode="manual",scope={"nodes":["a"]}))
            record(db,other,"lead",{"text":"private another user request"})
            record(db,other,"lead_reply",{"text":"private response"})
            record(db,other,"score",{"node":"a","origin":"program","values":{"recall":.72},"protocol":"holdout"})
            record(db,other,"artifact",{"node":"a","name":"result.csv","path":"private/results.csv"})
            record(db,other,"score",{"node":"unrelated","values":{"recall":.61}})
            summary=progress.overview(self.store,db,goal)
            self.assertEqual([r["values"] for r in summary["scores"]],[{"recall":.72}])
            self.assertEqual(summary["scores"][0]["goal"],other)
            self.assertEqual(summary["artifacts"][0]["name"],"result.csv")
            self.assertNotIn("private",json.dumps(summary))

    def test_finished_follow_up_is_single_read_only_and_keeps_original_deadline(self):
        cli = self.bin / "codex"
        cli.write_text(
            "#!"
            + sys.executable
            + "\n"
            + r"""
import json,sys
data=json.loads(sys.stdin.read().splitlines()[-1])
assert data['request']['intent']=='discuss'
assert data['limits_remaining']=={'runs':0,'turns':0}
assert "features.shell_tool=false" in sys.argv
answer={'summary':'answer','next':'continue','actions':[{'op':'fork','node':'no','title':'unauthorized'}]}
print(json.dumps({'type':'item.completed','item':{'type':'agent_message','text':json.dumps(answer)}}))
"""
        )
        cli.chmod(0o700)
        authorize(self.store, Access(providers=["codex"]))
        self.start(providers=["codex"], limits=Budget(turns=0, seconds=60))
        client = self.project_client()
        url = "/api/autonomy/missions/" + self.mid + "/actions"
        payload = {
            "op": "lead",
            "text": "What happened?",
            "after_completion": True,
            "intent": "discuss",
        }
        self.assertEqual(client.post(url, json=payload).status_code, 409)
        self.send("control", action="finish")
        self.advance()
        self.assertEqual(self.state()["mission"]["state"], "completed")
        with database(self.store) as db:
            db.execute(
                "UPDATE missions SET created=created-3600 WHERE id=?", (self.mid,)
            )
        before = self.state()
        self.assertEqual(
            client.post(url, json=payload | {"intent": "execute"}).status_code, 409
        )
        self.assertEqual(
            client.post(url, json=payload | {"after_completion": False}).status_code,
            409,
        )
        headers = {"Idempotency-Key": "question-1"}
        reply = client.post(url, json=payload, headers=headers)
        self.assertEqual(reply.status_code, 200, reply.text)
        self.assertEqual(
            client.post(url, json=payload, headers=headers).json(), reply.json()
        )
        for _ in range(100):
            state = self.state()
            if state["tasks"][0]["state"] in ("done", "failed"):
                break
            time.sleep(0.05)
        self.assertEqual([t["state"] for t in state["tasks"]], ["done"], state["tasks"])
        self.assertEqual(
            [e["body"]["text"] for e in state["events"] if e["kind"] == "lead_reply"],
            ["answer"],
        )
        self.assertEqual(state["mission"]["state"], "completed")
        self.assertEqual(before["mission"]["spec"], state["mission"]["spec"])
        self.assertEqual(before["usage"]["elapsed"], state["usage"]["elapsed"])
        self.assertFalse(self.store.get_node("no"))
        self.assertFalse(scheduler.worker_status(self.store)["running"])

    def test_large_lead_prompt_preserves_question_constraints_and_references(self):
        from labtree.autonomy import agents
        from labtree.autonomy.storage import find

        authorize(self.store, Access(providers=["codex"]))
        self.start(providers=["codex"])
        self.send("fork", node="anchor", title="Selected reference")
        self.send("memory", kind="constraint", text="Never submit")
        for _ in range(20):
            self.send("message", text="historical data " * 700)
        self.send(
            "lead", intent="discuss", text="Which change helped?", targets=["anchor"]
        )
        with database(self.store, write=False) as db:
            job = find(db, "tasks", self.state()["tasks"][-1]["id"])
            prompt = agents.prompt(self.store, db, job)
        self.assertLessEqual(agents.continuity.estimate(prompt), 16000)
        data = json.loads(prompt.splitlines()[-1])
        self.assertTrue(data["context_compacted"])
        self.assertEqual(data["request"]["text"], "Which change helped?")
        self.assertEqual(data["references"][0]["id"], "anchor")
        self.assertIn("Never submit", data["constraints"])
        with self.assertRaisesRegex(ValueError, "16,000"):
            agents.bounded_prompt(["system"], {"goal": "不可丢失的约束 " * 5200})

    def test_tab_session_requires_cookie_and_same_origin_and_can_disconnect(self):
        client = self.project_client()
        path = "/api/autonomy"
        self.assertEqual(client.post(path + "/session").status_code, 403)
        client.headers["sec-fetch-site"] = "same-origin"
        response = client.post(path + "/session")
        self.assertIn("HttpOnly", response.headers["set-cookie"])
        self.assertNotIn((operator(self.store) / "token").read_text(), response.text)
        client.headers["authorization"] = "Session " + response.json()["tab"]
        self.assertEqual(client.get(path).status_code, 200)
        self.assertEqual(
            client.get(path, headers={"sec-fetch-site": "same-site"}).status_code, 403
        )
        self.assertEqual(
            TestClient(isolated_app(self.store))
            .get(path, headers=client.headers)
            .status_code,
            403,
        )
        cookie = dict(client.cookies)
        self.assertEqual(client.delete(path + "/session").status_code, 204)
        client.cookies.update(cookie)
        self.assertEqual(client.get(path).status_code, 403)

    def test_only_authorized_model_suggestions_are_read(self):
        client = self.project_client()
        path = "/api/autonomy/models/codex"
        self.assertEqual(client.get(path).status_code, 403)
        authorize(self.store, Access(providers=["codex"]))
        (self.root / "models_cache.json").write_text(
            json.dumps(
                {
                    "models": [
                        {
                            "slug": "example",
                            "supported_reasoning_levels": [{"effort": "medium"}],
                            "prompt": "private",
                        },
                    ]
                }
            )
        )
        with patch.dict(os.environ, CODEX_HOME=str(self.root)):
            self.assertEqual(client.get(path).json(), {"example": ["medium"]})

    def test_agy_model_picker_separates_acp_levels_and_keeps_named_variants(self):
        client = self.project_client()
        path = "/api/autonomy/models/agy"
        sample = (
            "Fetching available models...\n"
            "example-high\tExample (High)\n"
            "example-xhigh\tExample (Extra)\n"
            "orchestrator-neon\tOrchestrator (Neon)\n"
            "standalone-high\tStandalone\n"
        )
        with patch("labtree.autonomy.agents.subprocess.check_output", return_value=sample) as read:
            self.assertEqual(client.get(path + "?details=true").status_code, 403)
            read.assert_not_called()
            authorize(self.store, Access(providers=["agy"]))
            self.assertIn("example-high", client.get(path).json())
            result = client.get(path + "?details=true").json()
            self.assertEqual(result["source"], "runtime")
            self.assertEqual(result["names"], {
                "example": "Example",
                "orchestrator-neon": "Orchestrator (Neon)",
                "standalone-high": "Standalone",
            })
            self.assertEqual(result["levels"]["example"], ["high", "xhigh"])
            self.assertEqual(read.call_count, 2)

    def test_agy_local_suggestions_only_for_local_workbench(self):
        from labtree.autonomy import profiles
        authorize(self.store, Access(providers=["agy"]))
        client = TestClient(isolated_app(self.store), client=("127.0.0.1", 50000))
        client.headers["Authorization"] = self.project_client().headers["Authorization"]
        path = "/api/autonomy/models/agy?details=true"
        def catalog(args, **kwargs):
            self.assertEqual(args, ["agy", "models"])
            if kwargs["env"]["HOME"] == str(profiles.directory("agy")):
                raise subprocess.CalledProcessError(1, args, stderr=b"private details")
            return "demo-low\tDemo (Low)\n"

        with patch("labtree.autonomy.agents.subprocess.check_output", side_effect=catalog) as read:
            self.assertEqual(client.get(path).json()["source"], "unavailable")
            self.assertEqual(read.call_count, 1)
            response = client.get(path, headers={"sec-fetch-site": "same-origin"})
            self.assertEqual(response.json(), {
                "source": "local", "names": {"demo": "Demo"}, "levels": {"demo": ["low"]},
            })
            self.assertEqual(profiles.environment("agy")["HOME"], str(profiles.directory("agy")))
            self.assertEqual(client.get(path, headers={"sec-fetch-site": "same-origin"}).json(), response.json())
            self.assertEqual(read.call_count, 3)
            self.assertEqual(client.get(path).json()["source"], "unavailable")

    def test_rejected_fork_does_not_dispatch_on_an_unrelated_existing_node(self):
        from labtree.autonomy import agents, runner
        from labtree.autonomy.storage import find

        target = Target(commands={"train": ["unused"]})
        authorize(self.store, Access(providers=["codex"], targets={"local": target}))
        self.start(providers=["codex"])
        self.send("fork", node="existing", title="old route")
        self.send("lead", intent="execute", text="propose new routes")
        with database(self.store) as db:
            job = find(db, "tasks", self.state()["tasks"][0]["id"])
            prompt = agents.prompt(self.store, db, job)
            self.assertIn("fork.idea", prompt)
            self.assertIn("parked", prompt)
            runner.handle_turn(
                self.store,
                db,
                job,
                {
                    "summary": "proposals",
                    "actions": [
                        {
                            "op": "idea",
                            "text": "idea",
                            "sources": ["description with spaces"],
                        },
                        {"op": "fork", "node": "existing", "title": "collision"},
                        {
                            "op": "dispatch",
                            "kind": "run",
                            "node": "existing",
                            "command": "train",
                            "instruction": "no",
                        },
                        {"op": "fork", "node": "new", "title": "valid"},
                        {
                            "op": "dispatch",
                            "kind": "run",
                            "node": "new",
                            "command": "train",
                            "instruction": "yes",
                        },
                        {
                            "op": "verdict",
                            "node": "new",
                            "status": "rejected",
                            "reason": "unused",
                            "evidence": [],
                        },
                    ],
                },
            )
        state = self.state()
        self.assertEqual(
            [t["node"] for t in state["tasks"] if t["kind"] == "run"], ["new"]
        )
        errors = [e["body"] for e in state["events"] if e["kind"] == "rejected"]
        self.assertEqual(
            [r["op"] for r in errors], ["idea", "fork", "dispatch", "verdict"]
        )
        self.assertIn("idea.sources", errors[0]["field"])
        self.assertNotIn("description with spaces", errors[0]["reason"])
        self.assertEqual(errors[2]["node"], "existing")
        self.assertIn("verdict.status", errors[3]["field"])

    def test_agy_effort_follows_only_the_selected_model(self):
        authorize(self.store, Access(providers=["agy"]))
        cli = self.bin / "agy"
        cli.write_text(
            "#!" + sys.executable + "\n"
            + r"""
import json,sys
args=sys.argv
model=args[args.index("--model")+1]
level=args[args.index("--effort")+1] if "--effort" in args else ""
assert (model,level) in {("carbon",""), ("neon","xhigh"), ("sonnet","medium")}, (model,level)
print(json.dumps({"event":"result","result":{"status":"SUCCESS","response":'{"summary":"ok"}'}}))
"""
        )
        cli.chmod(0o700)
        self.start(
            providers=["agy"], models={"agy":"neon"}, efforts={"agy":"xhigh"},
            subagent={"provider":"agy","model":"carbon"}, limits=Budget(parallel=3),
        )
        for overrides in ({}, {"model":"neon"}, {"model":"sonnet","effort":"medium"}):
            self.send("dispatch", kind="agent", instruction="check", context="fresh", **overrides)
        self.advance()
        view = self.state()
        self.assertEqual([t["state"] for t in view["tasks"]], ["done"]*3)
        self.assertEqual(
            {(e["body"]["model"],e["body"]["effort"]) for e in view["events"] if e["kind"]=="provider"},
            {("carbon",""), ("neon","xhigh"), ("sonnet","medium")},
        )

    def test_lead_and_child_runtime_routing(self):
        providers = ["codex", "claude", "agy"]
        authorize(self.store, Access(providers=providers))
        for name in providers:
            script = self.bin / name
            script.write_text(
                "#!"
                + sys.executable
                + "\n"
                + r"""
import json, sys, pathlib
name = pathlib.Path(sys.argv[0]).name
args = sys.argv
if name == 'codex':
    assert args[args.index('-m')+1]=='lead-model'
    assert 'model_reasoning_effort="high"' in args
    data=json.loads(sys.stdin.read().splitlines()[-1])
    assert data['mission']['subagent']['instructions']=='审阅交给 agy'
    body={'summary':'plan','actions':[
        {'op':'sample','instruction':'explore','count':1},
        {'op':'dispatch','kind':'agent','provider':'agy','model':'review-model','effort':'low','instruction':'review'}]}
    print(json.dumps({'type':'item.completed','item':{'type':'agent_message','text':json.dumps(body)}}))
else:
    assert args[args.index('--model')+1] == ('sonnet' if name=='claude' else 'review-model')
    assert args[args.index('--effort')+1] == ('medium' if name=='claude' else 'low')
    print(json.dumps({'type':'result','result':json.dumps({'summary':'done'})}))
"""
            )
            script.chmod(0o700)
        self.start(
            providers=providers,
            models={"codex": "lead-model"},
            efforts={"codex": "high"},
        )
        self.send(
            "change",
            subagent={
                "provider": "claude",
                "model": "sonnet",
                "effort": "medium",
                "instructions": "审阅交给 agy",
            },
            reason="test",
        )
        self.send("lead", intent="execute", text="compare")
        self.advance()
        self.advance()
        state = self.state()
        calls = [
            event["body"] for event in state["events"] if event["kind"] == "provider"
        ]
        self.assertEqual(
            {(c["provider"], c["model"], c["effort"]) for c in calls},
            {
                ("codex", "lead-model", "high"),
                ("claude", "sonnet", "medium"),
                ("agy", "review-model", "low"),
            },
        )
        self.assertEqual([t["state"] for t in state["tasks"]], ["done"] * 3)
        with self.assertRaises(ValueError):
            self.send(
                "change", providers=["codex"], reason="would disable the child provider"
            )
        with self.assertRaises(ValueError):
            self.send(
                "dispatch",
                kind="agent",
                instruction="unsupported",
                provider="claude",
                effort="ultra",
            )

    def test_drafts_are_inert_with_a_live_worker_and_start_once(self):
        client = self.project_client()
        path = "/api/autonomy/missions"
        spec = {"goal": "isolated", "mode": "assisted", "draft": True, "limits": {"seconds": 60}}
        self.assertEqual(client.post(path + "?background=true", json=spec).status_code, 409)
        self.assertEqual(client.get("/api/autonomy").json()["missions"], [])
        ident = client.post(path, json=spec).json()["id"]
        path += "/" + ident
        with database(self.store) as db:
            self.assertEqual(scheduler.tick(self.store, db, ident, time.time() + 7200), [])
        self.assertEqual(
            client.post(path + "/actions", json={"op": "control", "action": "resume"}).status_code, 409
        )
        self.assertEqual(client.get(path).json()["usage"]["elapsed"], 0)
        self.assertFalse(scheduler.worker_status(self.store)["running"])
        # One unrelated active mission keeps the real isolated worker alive.
        self.start()
        proc = scheduler.background(self.store)
        try:
            for _ in range(100):
                status = client.get("/api/autonomy").json()["worker"]
                if status["running"]:
                    break
                time.sleep(0.03)
            self.assertEqual(status["pid"], proc.pid)
            self.assertEqual(client.get(path).json()["mission"]["state"], "draft")
            for _ in range(2):
                response = client.post(path + "/start")
                self.assertEqual(response.json()["worker"]["pid"], proc.pid)
            view = client.get(path).json()
            self.assertEqual(view["mission"]["state"], "active")
            self.assertEqual([e["kind"] for e in view["events"]], ["draft", "start"])
        finally:
            proc.terminate()
            proc.wait(timeout=5)
        self.assertFalse(scheduler.worker_status(self.store)["running"])

    def test_versions_can_be_linked_to_two_goals_without_sharing_activity(self):
        self.start()
        first = self.mid
        self.send("fork", node="baseline", title="First version")
        self.send("fork", node="sibling", title="Second version")
        idea = self.send("idea", text="Existing idea")
        self.start(draft=True, scope={"ideas":[idea]})
        client = self.project_client()
        url = f"/api/autonomy/missions/{self.mid}/actions"
        def link(nodes):
            return client.post(url, json={"op":"change", "scope":{"nodes":nodes}, "reason":"选择关联版本"})

        def versions():
            return {m["id"]:m["version_ids"] for m in client.get("/api/autonomy").json()["missions"]}

        self.assertEqual(link(["baseline"]).status_code, 200)
        self.assertEqual(versions(), {first:["baseline","sibling"], self.mid:["baseline"]})
        self.assertEqual(self.state()["mission"]["spec"]["scope"]["ideas"], [idea])
        self.assertFalse(self.state()["tasks"])
        self.assertEqual(link(["missing"]).status_code, 409)
        self.assertEqual(versions()[self.mid], ["baseline"])
        self.assertEqual(link([]).status_code, 200)
        self.assertEqual(versions(), {first:["baseline","sibling"], self.mid:[]})
        self.assertEqual(len(self.store.load_nodes()), 2)

    def test_project_memory_and_scoped_launch_revalidate_authorization(self):
        self.start()
        self.send("fork", node="seed", title="baseline")
        idea = self.send("idea", text="old but useful")
        decision = self.send("decision", text="which direction?")
        self.send("feedback", text="ordinary note")
        client = self.project_client()
        index = client.get("/api/autonomy").json()
        self.assertEqual([e["id"] for e in index["project"]["ideas"]], [idea])
        self.assertEqual([e["id"] for e in index["project"]["decisions"]], [decision])
        self.send("reply", target=decision, text="later", state="deferred")
        self.assertEqual(client.get("/api/autonomy").json()["project"]["decisions"], [])
        spec = {"goal": "scoped", "draft": True, "mode": "autonomous", "providers": ["codex"]}
        path = "/api/autonomy/missions"
        self.assertEqual(client.post(path, json=spec | {"scope": {"nodes": ["missing"]}}).status_code, 409)
        mid = client.post(path, json=spec | {"scope": {"nodes": ["seed"], "ideas": [idea]}}).json()["id"]
        self.assertEqual(client.post(path + "/" + mid + "/start").status_code, 409)
        self.assertEqual(client.get(path + "/" + mid).json()["mission"]["state"], "draft")
        authorize(self.store, Access(providers=["codex"]))
        with database(self.store) as db:
            service.activate(self.store, db, mid)
            self.assertEqual(service.mission(db, mid)[1].scope.ideas, [idea])

    def test_lead_turns_are_serial_and_conversation_does_not_execute(self):
        provider = self.bin / "codex"
        provider.write_text(
            "#!"
            + sys.executable
            + "\n"
            + r"""
import json,sys
data=json.loads(sys.stdin.read().splitlines()[-1])
question=data["request"]
assert data["starting_points"][0]["id"]=="base"
assert data["starting_points"][1]["evidence"]["text"]=="project idea"
assert data["references"][0]["id"]=="base"
assert any(e["role"]=="coding-agent" and e["text"]=="outside note" for e in data["conversation"])
if question["intent"]!="discuss":
    assert any(e["text"]=="answered discuss" for e in data["conversation"])
if question["intent"]!="execute":
    assert "features.shell_tool=false" in sys.argv
answer={"summary":"answered "+question["intent"],"next":"finish","actions":[
        {"op":"fork","node":"child","parent":"base","title":"experiment"}]}
print(json.dumps({"type":"item.completed","item":{"type":"agent_message","text":json.dumps(answer)}}))
"""
        )
        provider.chmod(0o700)
        self.start()
        self.send("fork", node="base", title="base")
        idea = self.send("idea", text="project idea")
        authorize(self.store, Access(providers=["codex"]))
        self.start(providers=["codex"], scope={"nodes": ["base"], "ideas": [idea]})
        with self.assertRaises(ValueError):
            self.send("lead", intent="discuss", text="why?", targets=["unknown"])
        with database(self.store) as db:
            note = parse_command.validate_python({"op": "message", "text": "outside note"})
            service.apply(self.store, db, self.mid, note, source="coding-agent")
            with self.assertRaises(ValueError):
                action = parse_command.validate_python({"op": "control", "action": "stop"})
                service.apply(self.store, db, self.mid, action, source="coding-agent")
        first = self.send("lead", intent="discuss", text="why?", targets=["base"])
        self.advance()
        self.assertIsNone(self.store.get_node("child"))
        self.send("lead", intent="suggest", text="next?", targets=["base"])
        self.send("lead", intent="execute", text="do it", targets=["base"])
        self.assertEqual(len(self.advance()), 1)
        self.assertIsNone(self.store.get_node("child"))
        self.advance()
        view = self.state()
        self.assertEqual([t["state"] for t in view["tasks"]], ["done"] * 3, view["tasks"])
        replies = [e["body"] for e in view["events"] if e["kind"] == "lead_reply"]
        self.assertEqual([r["intent"] for r in replies], ["discuss", "suggest", "execute"])
        self.assertEqual(replies[0]["target"], first)
        self.assertEqual(self.store.get_node("child").parent, "base")
        self.assertEqual(view["mission"]["state"], "active")

    def test_external_discussion_attach_and_retry(self):
        from click.testing import CliRunner

        from labtree.cli import main

        runner = CliRunner()
        self.start(mode="manual")
        self.send("message", text="private to first mission")
        self.start(mode="manual")
        question = self.send("decision", text="Which branch?", blocking=True)
        args = ["--repo", str(self.store.root), "autonomy", "attach", self.mid]
        result = runner.invoke(main, args)
        self.assertEqual(result.exit_code, 0, result.output)
        self.assertNotIn("private to first mission", result.output)
        self.assertNotIn((operator(self.store) / "token").read_text(), result.output)
        snapshot = json.loads(result.output)
        self.assertEqual(snapshot["pending"][0]["id"], question)
        post = [*args, "--post", "-", "--key", "round-1"]
        first = runner.invoke(main, post, input="建议保留对照组。")
        self.assertEqual(first.exit_code, 0, first.output)
        self.assertEqual(first.output, runner.invoke(main, post, input="建议保留对照组。").output)
        self.assertNotEqual(runner.invoke(main, post, input="different").exit_code, 0)
        delta = runner.invoke(main, [*args, "--after", str(snapshot["cursor"])])
        updates = json.loads(delta.output)["updates"]
        self.assertEqual(len(updates), 1)
        self.assertEqual(updates[0]["source"], "coding-agent")
        self.assertEqual(updates[0]["text"], "建议保留对照组。")
        api = self.project_client().get("/api/autonomy/missions/" + self.mid).json()
        self.assertEqual(api["events"][-1]["id"], json.loads(first.output)["id"])
        self.assertEqual(api["tasks"], [])
        self.assertEqual(api["pending"], [question])
        self.assertEqual(api["mission"]["state"], snapshot["state"])
        self.start(draft=True)
        self.assertNotEqual(runner.invoke(main, [*args[:-1], self.mid, "--post", "note"]).exit_code, 0)

    def test_project_onboarding_uses_only_the_running_interpreter(self):
        from labtree.server import create_app

        venv = self.root / "LabTree preview"
        venv.mkdir()
        python = venv / "python"
        entry = venv / "labtree"
        with patch("labtree.server.register_project"), patch("labtree.server.list_projects", return_value=[]):
            client = TestClient(create_app(self.store.root))
            with patch.object(sys, "executable", str(python)), patch.object(sys, "prefix", str(venv)):
                data = client.get("/api/projects").json()
                guide = data["onboarding"]
                self.assertEqual(set(guide), {"cli", "home"})
                self.assertEqual(guide["home"], str(self.root / "operator"))
                self.assertEqual(shlex.split(guide["cli"]), [str(python), "-m", "labtree.cli"])
                entry.touch(mode=0o700)
                guide = client.get("/api/projects").json()["onboarding"]
                self.assertEqual(shlex.split(guide["cli"]), [str(entry)])

    def test_project_creation_preserves_existing_configuration(self):
        from labtree.server import create_app

        before = self.store.config_path.read_bytes()
        with patch("labtree.server.register_project"), patch("labtree.server.list_projects", return_value=[]):
            client = TestClient(create_app(self.store.root))
            target = {"path": str(self.store.root), "name": "replacement"}
            self.assertEqual(client.post("/api/projects/create", json=target).status_code, 409)
            self.assertEqual(
                client.post("/api/projects/switch", json={"path": target["path"]}).status_code, 200
            )
            self.assertEqual(self.store.config_path.read_bytes(), before)
            self.assertFalse((self.store.root / "AGENTS.md").exists())
            self.assertEqual(
                client.post(
                    "/api/projects/create",
                    json={"name": "new", "path": str(self.root / "new"), "with_agents_md": False},
                ).status_code,
                200,
            )
            self.assertFalse((self.root / "new" / ".labtree" / "runtime.db").exists())

    def test_isolation_api_retry_and_dag(self):
        other = LabTreeStore(self.root / "manual")
        other.init(ProjectConfig(name="Manual"))
        with self.assertRaises(ValueError):
            isolated_app(other)
        self.assertFalse((other.dir / "runtime.db").exists())
        client = TestClient(isolated_app(self.store))
        url = "/api/autonomy"
        self.assertEqual(client.get(url).status_code, 403)
        client.headers["Authorization"] = "Bearer " + (operator(self.store) / "token").read_text()
        mid = client.post(url + "/missions", json={"goal": "test"}).json()["id"]
        post = url + f"/missions/{mid}/actions"
        for node in ("a", "b"):
            cmd = {"op": "fork", "title": node, "node": node}
            r = client.post(post, json=cmd, headers={"Idempotency-Key": node})
            self.assertEqual(r.json(), client.post(post, json=cmd, headers={"Idempotency-Key": node}).json())
        fork = {"op": "fork", "title": "combine", "node": "c", "parent": "a", "contributions": {"b": "frame"}}
        self.assertEqual(client.post(post, json=fork).status_code, 200)
        self.assertEqual(client.post(post, json=fork).status_code, 409)
        self.assertEqual(client.get(url).json()["nodes"][-1]["contributions"], {"b": "frame"})
        self.assertEqual(
            client.post(
                post,
                json={"op": "dispatch", "kind": "run", "node": "a", "command": "sh", "instruction": "test"},
            ).status_code,
            409,
        )
        self.assertEqual(client.post(post, json={"op": "control", "action": "shell"}).status_code, 422)

    def test_revision_and_evaluator_outside_workspace(self):
        def git(*args):
            return subprocess.check_output(["git", "-C", str(self.store.root), *args], text=True)

        git("init", "-q")
        script = self.store.root / "model.py"
        script.write_text("raise AssertionError('old')\n")
        git("add", "model.py")
        git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "baseline")
        script.write_text(
            "import os, pathlib\npathlib.Path(os.environ['LABTREE_OUTPUT'],'x').write_text('3')\n"
        )
        dirty = git("diff")
        evaluator = "import json,os,pathlib;print(json.dumps({'x':int(pathlib.Path(os.environ['LABTREE_OUTPUT'],'x').read_text())}))"
        target = Target(
            commands={"try": [sys.executable, "model.py"]},
            evaluators={"measure": [sys.executable, "-c", evaluator]},
        )
        authorize(self.store, Access(targets={"local": target}))
        self.start(limits=Budget(runs=1))
        pid = self.send("protocol", name="numeric", evaluator="measure", directions={"x": "max"})
        self.send("fork", node="model", title="candidate")
        run = self.send(
            "dispatch", kind="run", node="model", command="try", protocol=pid, instruction="predict"
        )
        self.assertEqual(len(self.advance()), 1)
        view = self.state()
        self.assertEqual(view["tasks"][0]["state"], "done", view)
        self.assertTrue(view["comparisons"][pid]["fronts"]["program"])
        self.assertEqual(git("diff"), dirty)
        self.assertEqual(git("diff", "--cached"), "")
        with self.assertRaises(ValueError):
            self.send("dispatch", kind="run", node="model", command="try", instruction="again")
        path = evidence.output_dir(self.store, run) / "x"
        ref = self.send("artifact", run=run, path="x", reference=True)
        path.write_text("changed")
        snap = next(e for e in view["events"] if e["kind"] == "artifact")
        with database(self.store) as db:
            self.assertEqual(evidence.artifact(self.store, db, snap["id"]).read_text(), "3")
            with self.assertRaises(ValueError):
                evidence.artifact(self.store, db, ref)
        with self.assertRaises(ValueError):
            self.send("artifact", run=run, path="../../../tree.jsonl")

    def test_interventions_and_device_accounting(self):
        self.start()
        self.send("fork", node="a", title="first")
        self.send("fork", node="b", title="second")
        for node in ("a", "b"):
            self.send("decision", text="review", node=node, blocking=True)
        self.send("control", action="pause")
        self.send("feedback", text="reviewed")
        self.assertEqual(self.state()["mission"]["state"], "paused")
        t = Target(devices=["0"])
        self.assertEqual(resources.reserve(self.store, "one", t, 1), ["0"])
        self.assertIsNone(resources.reserve(self.store, "two", t, 1))
        resources.release("one")
        self.assertEqual(resources.reserve(self.store, "two", t, 1), ["0"])

    def test_named_provider_quota_failure_never_silently_falls_back(self):
        (self.bin / "codex").write_text("#!/bin/sh\necho 'quota exceeded' >&2\nexit 1\n")
        (self.bin / "agy").write_text("#!" + sys.executable + "\n" + FIXTURE)
        for tool in self.bin.iterdir():
            tool.chmod(0o700)
        authorize(self.store, Access(providers=["codex", "agy"]))
        self.start(providers=["codex", "agy"])
        self.send("dispatch", kind="agent", provider="codex", context="fresh", instruction="alternate")
        self.send("fork", node="example", title="example")
        self.send("dispatch", kind="agent", provider="codex", edit=True, node="example", instruction="edit")
        self.advance()
        view = self.state()
        self.assertEqual(
            [(t["provider"], t["state"]) for t in view["tasks"]], [("codex", "failed"), ("codex", "failed")]
        )
        self.assertFalse([e for e in view["events"] if e["kind"] == "fallback"])

    def test_evaluator_version_and_branch_blocker(self):
        target = Target(
            commands={"train": [sys.executable, "-c", "exit(0)"]},
            evaluators={"check": [sys.executable, "check.py"]},
        )
        (self.store.root / "check.py").write_text('print("{}")')
        authorize(self.store, Access(targets={"local": target}))
        self.start()
        pid = self.send("protocol", name="check", evaluator="check")
        for name in ("a", "b"):
            self.send("fork", node=name, title=name)
            self.send(
                "dispatch",
                kind="run",
                node=name,
                command="train",
                instruction="run",
                protocol=pid if name == "a" else None,
            )
        q = self.send("decision", node="a", text="hold a", blocking=True)
        self.assertEqual(len(self.advance()), 1)
        self.assertEqual([t["state"] for t in self.state()["tasks"]], ["held", "done"])
        (self.store.root / "check.py").write_text('print("{ }")')
        self.send("reply", target=q, state="resolved", text="continue")
        self.send("control", action="resume", node="a")
        self.advance()
        self.assertIn("Evaluator changed", self.state()["tasks"][0]["summary"])

    def test_pause_stop_and_unknown_job_dont_duplicate(self):
        target = Target(
            commands={"slow": [sys.executable, "-c", "import time; time.sleep(20)"]}, devices=["0"]
        )
        authorize(self.store, Access(targets={"local": target}))
        self.start(limits=Budget(gpus=1))
        self.send("fork", node="test", title="test")
        a = self.send("dispatch", kind="run", node="test", command="slow", instruction="test")
        with database(self.store) as db:
            (claim,) = scheduler.tick(self.store, db, self.mid, time.time())
        supervisor = scheduler.launch(self.store, *claim)
        for _ in range(100):
            if (evidence.output_dir(self.store, a).parent / "stdout").exists():
                break
            time.sleep(0.05)
        self.send("control", action="pause")
        self.assertEqual(self.state()["tasks"][0]["state"], "running")
        self.send("control", action="emergency", task=a)
        self.assertEqual(supervisor.wait(timeout=7), 0)
        self.assertEqual(self.state()["tasks"][0]["state"], "cancelled")
        self.send("control", action="resume")
        b = self.send("dispatch", kind="run", node="test", command="slow", instruction="lost", gpus=1)
        with database(self.store) as db:
            (claim,) = scheduler.tick(self.store, db, self.mid, time.time())
            self.assertEqual(scheduler.tick(self.store, db, self.mid, time.time() + 20), [])
        self.assertEqual(self.state()["tasks"][-1]["state"], "unknown")
        self.assertTrue(resources.resources())
        self.send("control", action="reconcile", task=b, note="Confirmed absent in local fixture")
        self.assertFalse(resources.resources())

    def mock_remote(self):
        # Exercise the real supervisor in a separate directory. The ssh and rsync
        # replacements below have no network transport and cannot reach a cluster.
        host = self.root / "host"
        host.mkdir()
        ssh = self.bin / "ssh"
        ssh.write_text(
            "#!"
            + sys.executable
            + "\n"
            + r"""
from pathlib import Path
import subprocess, sys
home = Path(__file__).parent.parent / "host"
action = sys.argv[-1]
assert sys.argv[-2] == "test-host"
if "remote.py start" in action:
    subprocess.run(["/bin/sh","-c",action],cwd=home,check=True)
    sys.exit(255)  # lose the acknowledgement after the job starts
sys.exit(subprocess.run(["/bin/sh","-c",action], cwd=home).returncode)
"""
        )
        rsync = self.bin / "rsync"
        rsync.write_text(
            "#!"
            + sys.executable
            + "\n"
            + r"""
import sys, shutil
from pathlib import Path
def local(name):
    if name.startswith("test-host:"):
        return Path(__file__).parent.parent / "host" / name.split(":",1)[1]
    return Path(name)
dest = local(sys.argv[-1])
for name in sys.argv[4:-1]:
    if name.startswith("--"):
        continue
    source = local(name)
    if source.is_dir():
        shutil.copytree(source,dest,dirs_exist_ok=True)
    else:
        shutil.copy2(source,dest)
"""
        )
        ssh.chmod(0o700)
        rsync.chmod(0o700)
        return host

    def test_remote_reconnect_recovers_outputs_without_relaunch(self):
        host = self.mock_remote()
        script = "import pathlib,os;pathlib.Path(os.environ['LABTREE_OUTPUT'],'remote.txt').write_text('ok')"
        policy = Access(
            primary="pool",
            targets={"pool": Target(host="test-host", commands={"run": [sys.executable, "-c", script]})},
        )
        authorize(self.store, policy)
        self.start()
        idea = self.send("idea", text="test remote")
        ident = self.send("dispatch", kind="run", idea=idea, instruction="probe", command="run")
        self.advance()
        self.assertEqual(self.state()["tasks"][0]["state"], "unknown", self.state())
        self.assertEqual(scheduler.reconnect(self.store, ident).wait(timeout=15), 0)
        self.assertEqual(self.state()["tasks"][0]["state"], "done", self.state())
        self.assertEqual((evidence.output_dir(self.store, ident) / "remote.txt").read_text(), "ok")
        self.assertEqual(len(list(host.rglob("claimed"))), 1)

    def test_remote_checkpoint_resumes_with_original_inputs(self):
        host = self.mock_remote()
        script = r"""
import os, pathlib
if 'LABTREE_RESUME_FROM' in os.environ:
    data=pathlib.Path(os.environ['LABTREE_RESUME_FROM']).read_text()
    pathlib.Path(os.environ['LABTREE_OUTPUT'],'remote.txt').write_text(data+'-continued')
else:
    pathlib.Path(os.environ['LABTREE_CHECKPOINT']).write_text('7')
    raise SystemExit(75)
"""
        target = Target(
            host="test-host", commands={"probe": [sys.executable, "-c", script]}, recovery={"probe": {}}
        )
        authorize(self.store, Access(primary="remote", targets={"remote": target}))
        self.start()
        idea = self.send("idea", text="continue")
        ident = self.send("dispatch", kind="run", idea=idea, instruction="remote", command="probe")
        for index in range(2):
            self.advance()
            interrupted = self.state()["tasks"][-1]
            self.assertEqual(interrupted["state"], "unknown")
            with database(self.store) as db:
                self.assertEqual(scheduler.due_reconnections(self.store, db, self.mid, time.time()), [])
                ready = scheduler.due_reconnections(self.store, db, self.mid, time.time() + 20)
                self.assertEqual(ready, [interrupted["id"]])
            self.assertEqual(scheduler.reconnect(self.store, ready[0]).wait(timeout=15), 0)
        first, second = self.state()["tasks"]
        self.assertEqual(first["id"], ident)
        self.assertEqual([first["state"], second["state"]], ["interrupted", "done"])
        self.assertEqual(
            (evidence.output_dir(self.store, second["id"]) / "remote.txt").read_text(), "7-continued"
        )
        self.assertEqual(len(list(host.rglob("claimed"))), 2)

    def test_lead_orders_isolated_edit_then_real_run_and_human_review(self):
        path = self.bin / "codex"
        path.write_text("#!" + sys.executable + "\n" + SCRIPTED_LEAD)
        path.chmod(0o700)
        script = self.store.root / "experiment.py"
        script.write_text("raise RuntimeError('baseline')\n")
        policy = Access(
            providers=["codex"],
            targets={"local": Target(commands={"check": [sys.executable, "experiment.py"]})},
        )
        authorize(self.store, policy)
        self.start(mode="autonomous", providers=["codex"], subagent={"provider":"codex"})
        for _ in range(5):
            self.advance()
        view = self.state()
        self.assertEqual([t["kind"] for t in view["tasks"]], ["lead", "agent", "lead", "run", "lead"], view)
        self.assertEqual(view["mission"]["state"], "waiting")
        self.assertEqual(script.read_text(), "raise RuntimeError('baseline')\n")
        self.assertEqual(
            next(e["body"]["name"] for e in view["events"] if e["kind"] == "artifact"), "prototype.txt"
        )
        self.send("reply", target=view["pending"][0], state="resolved", text="Keep the prototype")
        self.advance()
        self.advance()
        self.assertEqual(self.state()["mission"]["state"], "completed")

    def test_natural_budget_preview_and_partial_edits(self):
        from datetime import datetime

        from labtree.autonomy import budget

        now = datetime(2026, 12, 24, 20, 0).timestamp()  # noqa: DTZ001 - local controller clock
        parsed = budget.preview("30 分钟，并行 3 个任务，12 个 Agent 任务，实验不限")
        self.assertEqual(parsed["changes"], {"seconds": 1800, "parallel": 3, "turns": 12, "runs": None})
        self.assertFalse(parsed["warnings"] or parsed["unparsed"])
        unlimited = budget.preview("时间不限，并行不限，Agent 任务不限，0 次实验")
        self.assertEqual(unlimited["changes"], {"seconds": None, "parallel": None, "turns": None, "runs": 0})
        self.assertIsNone(unlimited["deadline"])
        self.assertTrue(budget.preview("不限")["warnings"])
        self.assertTrue(budget.preview("实验不限，2 次实验")["warnings"])
        phrase = "今晚跑到明早八点，最多用两张 A100，4 个 Agent，单次 20 分钟，12 次实验，16 GPU-hours"
        result = budget.preview(phrase, now=now)
        self.assertEqual(result["warnings"], [])
        self.assertEqual(
            result["changes"],
            {"seconds": 43200, "gpus": 2, "parallel": 4, "task_seconds": 1200, "runs": 12, "gpu_hours": 16},
        )
        self.start(budget_text="4 hours, 3 agents, 6 runs, 8 gpu-hours, no extra cost")
        self.send("change", budget_text="再跑两小时", reason="extend")
        self.send("change", limits={"parallel": 1}, reason="reduce")
        old = self.state()["mission"]["spec"]["limits"]
        self.assertEqual(
            (old["cost_usd"], old["parallel"], old["runs"], old["seconds"], old["gpu_hours"]),
            (0, 1, 6, 21600, 8),
        )
        with self.assertRaises(ValueError):
            self.send("change", budget_text="2小时，3小时", reason="ambiguous")
        self.assertEqual(old, self.state()["mission"]["spec"]["limits"])
        client = TestClient(isolated_app(self.store))
        client.headers["Authorization"] = "Bearer " + (operator(self.store) / "token").read_text()
        response = client.post("/api/autonomy/budget/preview", json={"text": "10 turns", "mission": self.mid})
        self.assertEqual(response.json()["changes"], {"turns": 10})
        self.assertEqual(old, self.state()["mission"]["spec"]["limits"])

    def test_unlimited_experiments_keep_command_permissions_and_task_timeouts(self):
        target = Target(commands={"check": [sys.executable, "-c", "pass"]})
        authorize(self.store, Access(targets={"local": target}))
        self.start(limits=Budget(runs=0, task_seconds=30))
        self.send("fork", node="a", title="experiment")
        run = {"kind": "run", "node": "a", "instruction": "run"}
        with self.assertRaisesRegex(ValueError, "budget exhausted"):
            self.send("dispatch", command="check", **run)
        self.send("change", budget_text="实验不限，时间不限", reason="continue")
        with self.assertRaisesRegex(ValueError, "allowlist"):
            self.send("dispatch", command="other", **run)
        self.send("dispatch", command="check", **run)
        self.advance()
        task = self.state()["tasks"][0]
        self.assertEqual(task["state"], "done")
        self.assertEqual(task["deadline"] - task["started"], 30)

    def test_local_resume_keeps_dependency_and_consumes_another_run(self):
        program = r"""
import os
from pathlib import Path
if 'LABTREE_RESUME_FROM' not in os.environ:
    Path(os.environ['LABTREE_CHECKPOINT']).write_text('step 7')
    raise SystemExit(75)
assert Path(os.environ['LABTREE_RESUME_FROM']).read_text()=='step 7'
Path(os.environ['LABTREE_OUTPUT'],'result').write_text('step 8')
"""
        t = Target(
            commands={"train": [sys.executable, "-c", program], "check": [sys.executable, "-c", "pass"]},
            recovery={"train": {"retries": 1}},
        )
        authorize(self.store, Access(targets={"local": t}))
        self.start(limits=Budget(runs=3))
        self.send("fork", node="a", title="model")
        ident = self.send("dispatch", kind="run", node="a", instruction="run", command="train")
        after = self.send(
            "dispatch", kind="run", node="a", instruction="check", command="check", after=[ident]
        )
        self.advance()
        first, second, resume = self.state()["tasks"]
        self.assertEqual(
            (first["state"], second["state"], resume["origin"]), ("interrupted", "queued", ident)
        )
        self.assertEqual(self.advance()[0][0], resume["id"])
        self.assertEqual((evidence.output_dir(self.store, resume["id"]) / "result").read_text(), "step 8")
        self.assertEqual(self.advance()[0][0], after)
        self.assertEqual(self.state()["tasks"][1]["state"], "done")
        with self.assertRaises(ValueError):
            self.send("dispatch", kind="run", node="a", instruction="excess", command="train")

    def test_bad_checkpoint_and_budget_never_start_from_zero(self):
        code = "import os,pathlib;pathlib.Path(os.environ['LABTREE_CHECKPOINT']).write_text('x');exit(75)"
        target = Target(commands={"train": [sys.executable, "-c", code]}, recovery={"train": {}})
        authorize(self.store, Access(targets={"local": target}))
        self.start(limits=Budget(runs=3))
        idea = self.send("idea", text="resumable")
        first = self.send("dispatch", kind="run", idea=idea, instruction="probe", command="train")
        self.advance()
        (evidence.output_dir(self.store, first) / "checkpoint.bin").write_text("altered")
        self.advance()
        tasks = self.state()["tasks"]
        self.assertEqual(len(tasks), 2)
        self.assertIn("Checkpoint changed", tasks[-1]["summary"])
        self.send("dispatch", kind="run", idea=idea, instruction="last", command="train")
        self.advance()
        self.assertIn("budget exhausted", self.state()["tasks"][-1]["summary"])

    def test_structured_failure_preserves_an_edit_for_named_handoff(self):
        codex = self.bin / "codex"
        codex.write_text(
            "#!"
            + sys.executable
            + "\n"
            + r"""
import sys, pathlib
if 'workspace-write' in sys.argv:
    pathlib.Path('progress').write_text("partial")
print('{"type":"turn.failed","error":{"message":"rate_limit"}}')
"""
        )
        agy = self.bin / "agy"
        agy.write_text(
            "#!"
            + sys.executable
            + "\n"
            + r"""
import sys, pathlib
if "accept-edits" in sys.argv:
    assert pathlib.Path("progress").read_text()=="partial"
    assert "handoff" in sys.argv[-1]
    pathlib.Path("progress").write_text("completed")
print('{"event":"result","result":{"status":"OK","response":"ok"}}')
"""
        )
        for p in (codex, agy):
            p.chmod(0o700)
        providers = ["codex", "agy"]
        authorize(self.store, Access(providers=providers))
        self.start(providers=providers)
        self.send("fork", node="a", title="candidate")
        failed = self.send("dispatch", kind="agent", provider="codex", instruction="edit", edit=True, node="a")
        self.send("dispatch", kind="agent", provider="agy", instruction="read")
        self.advance()
        self.assertEqual(
            [(t["provider"], t["state"]) for t in self.state()["tasks"]],
            [("codex", "failed"), ("agy", "done")],
        )
        new = self.send("handoff", task=failed, provider="agy", instruction="finish")
        self.send("dispatch", kind="agent", provider="agy", instruction="read")
        self.advance()
        with database(self.store) as db:
            old, _, continued, last = tasks(db, self.mid, private=True)
            self.assertEqual((continued["id"], continued["state"], last["provider"]), (new, "done", "agy"))
            self.assertEqual((Path(old["workspace"]) / "progress").read_text(), "partial")
            self.assertEqual((Path(continued["workspace"]) / "progress").read_text(), "completed")

    def test_opted_in_transfer_redirects_dependent_work(self):
        for name in ("codex", "claude"):
            tool = self.bin / name
            tool.write_text(
                "#!"
                + sys.executable
                + "\n"
                + r"""
import sys, pathlib
if pathlib.Path(sys.argv[0]).name=="codex":
    pathlib.Path("draft").write_text("v1")
    print("HTTP 503",file=sys.stderr)
    sys.exit(1)
assert pathlib.Path("draft").read_text()=="v1"
pathlib.Path("draft").write_text("v2")
print('{"type":"result","result":"ok"}')
"""
            )
            tool.chmod(0o700)
        providers = ["codex", "claude"]
        check = "from pathlib import Path; assert Path('draft').read_text()=='v2'"
        policy = Access(
            providers=providers,
            handoff_edits=True,
            targets={"local": Target(commands={"check": [sys.executable, "-c", check]})},
        )
        authorize(self.store, policy)
        self.start(providers=providers,subagent={"provider":"codex","rules":{"recover":{"provider":"claude"}}})
        self.send("fork", node="transfer", title="test")
        first = self.send("dispatch", kind="agent", node="transfer", edit=True, instruction="prepare")
        self.send(
            "dispatch", kind="run", node="transfer", command="check", instruction="use v2", after=[first]
        )
        self.advance()
        self.advance()
        self.advance()
        view = self.state()
        self.assertEqual([job["state"] for job in view["tasks"]], ["interrupted", "done", "done"], view)
        self.assertEqual(view["tasks"][-1]["provider"], "claude")

    def test_recall_preserves_relevant_memory_and_drops_corrected_preferences(self):
        from labtree.autonomy import agents

        authorize(self.store, Access(providers=["codex"]))
        self.start(providers=["codex"])
        self.send("memory", kind="fact", text="小样本训练需要复验")
        for i in range(16):
            self.send("memory", kind="experience", text=f"Other topic {i}")
        source = self.send("dispatch", kind="agent", provider="codex", instruction="小样本训练")
        vote = self.send("feedback", kind="choice", targets=["a", "b"], winner="a", scope="project")
        with database(self.store) as db:
            cmd = parse_command.validate_python(
                {"op": "memory", "kind": "preference", "text": "Prefer version A", "evidence": [vote]}
            )
            service.apply(self.store, db, self.mid, cmd, source)
            data = list(agents.memories(self.store, db))
            self.assertTrue(data[-1]["provisional"])
            task = db.execute("SELECT * FROM tasks WHERE id=?", (source,)).fetchone()
            self.assertIn("小样本训练需要复验", agents.prompt(self.store, db, task))
        self.send("feedback", kind="correction", targets=[vote], text="retract")
        with database(self.store) as db:
            self.assertFalse(any(e["kind"] == "preference" for e in agents.memories(self.store, db)))

    def test_sample_attribution_and_feedback_correction(self):
        for name in ("claude", "agy"):
            path = self.bin / name
            path.write_text("#!" + sys.executable + "\n" + FIXTURE)
            path.chmod(0o700)
        providers = ["claude", "agy"]
        authorize(
            self.store,
            Access(
                providers=providers,
                targets={"local": Target(commands={"probe": [sys.executable, "-c", "pass"]})},
            ),
        )
        self.start(providers=providers, limits=Budget(turns=2))
        with self.assertRaises(ValueError):
            self.send("sample", count=3, instruction="fail as a unit", providers=providers)
        self.assertFalse(self.state()["tasks"])
        self.send("sample", count=2, instruction="try", perspectives=["speed", "size"], providers=providers)
        self.advance()
        left, right = self.state()["ideas"]
        self.send("fork", node="a", title="left", idea=left["id"])
        self.send("fork", node="b", title="right", idea=right["id"])
        self.send("fork", node="ab", title="merged", parent="a", contributions={"b": "structure"})
        run = self.send("dispatch", kind="run", command="probe", node="ab", instruction="check")
        self.advance()
        for _ in range(2):
            vote = self.send("feedback", kind="choice", targets=["a", "b"], winner="a", scope="project")
        client = TestClient(isolated_app(self.store))
        client.headers["Authorization"] = "Bearer " + (operator(self.store) / "token").read_text()
        url = f"/api/autonomy/missions/{self.mid}/insights"
        result = client.get(url).json()
        self.assertEqual({row["perspective"] for row in result["strategies"]}, {"speed", "size"})
        self.assertTrue(all(row["refs"]["runs"] == [run] for row in result["strategies"]))
        self.assertEqual(result["preferences"][0]["candidate"], "a")
        self.send("feedback", kind="correction", targets=[vote], text="ignore my second selection")
        self.assertFalse(client.get(url).json()["preferences"])

    def test_managed_loop_and_fresh_sampling(self):
        # Real process boundaries and synthetic provider envelopes, no paid calls.
        for name in ("codex", "claude", "agy"):
            path = self.bin / name
            path.write_text("#!" + sys.executable + "\n" + FIXTURE)
            path.chmod(0o700)
        providers = ["codex", "agy", "claude"]
        authorize(self.store, Access(providers=providers))
        self.start(providers=providers, mode="autonomous", ideas_only=True,
                   subagent={"rules":{"explore":{"provider":"claude"},"review":{"provider":"agy"}}})
        self.send("memory", kind="preference", text="historical-secret")
        self.assertEqual(len(self.advance()), 1)
        self.assertEqual(self.state()["mission"]["state"], "waiting", self.state())
        self.assertEqual(len(self.advance()), 2)
        self.assertEqual(len(self.state()["ideas"]), 2, self.state())
        with database(self.store) as db:
            jobs = tasks(db, self.mid, private=True)
            self.assertIn("historical-secret", jobs[0]["context"])
            for j in jobs[1:]:
                self.assertNotIn("historical-secret", j["context"])
                self.assertTrue(j["session"])
                self.assertFalse((Path(j["workspace"]) / ".labtree").exists())
        self.send("feedback", kind="directive", text="choose the simpler solution")
        self.advance()
        self.advance()
        self.assertEqual(self.state()["mission"]["state"], "completed", self.state())
        self.assertTrue((self.store.dir / "reports" / f"{self.mid}.md").is_file())


FIXTURE = r"""
import json, sys, pathlib
name = pathlib.Path(sys.argv[0]).name
prompt = sys.argv[-1] if name == "agy" else sys.stdin.read()
if name == "codex":
    assert "--json" in sys.argv
    if "choose the simpler solution" in prompt:
        body = {"summary": "two candidates", "next":"finish"}
    else:
        body = {"summary":"sample", "actions":[
            {"op":"dispatch","kind":"agent","context":"fresh","instruction":"explore","role":"explore" if provider=="claude" else "review","provider":provider}
            for provider in ("claude","agy")], "next":"wait"}
    print(json.dumps({"type":"thread.started","thread_id":"fixture"}))
    print(json.dumps({"type":"item.completed","item":{"type":"agent_message","text":json.dumps(body)}}))
else:
    assert "stream-json" in sys.argv
    body = json.dumps({"summary":"candidate","actions":[{"op":"idea","text":"idea","mechanism":name}]})
    if name == "agy":
        print(json.dumps({"event":"result","result":{"conversation_id":"agy-test","status":"OK","response":body}}))
    else:
        print(json.dumps({"type":"result","session_id":"claude-test","result":body}))
"""

SCRIPTED_LEAD = r"""
import sys, json, pathlib
data=json.loads(sys.stdin.read().splitlines()[-1])
jobs=data.get("jobs",[])
body={"summary":"step","next":"wait"}
if data["task"]=="prepare":
    pathlib.Path("experiment.py").write_text("import os,pathlib\npathlib.Path(os.environ['LABTREE_OUTPUT'],'prototype.txt').write_text('tested')\n")
elif not any(j["kind"]=="agent" for j in jobs):
    body["actions"]=[{"op":"fork","node":"trial","title":"Candidate"},
                     {"op":"dispatch","kind":"agent","edit":True,"node":"trial","instruction":"prepare"}]
elif not any(j["kind"]=="run" for j in jobs):
    body["actions"]=[{"op":"dispatch","kind":"run","node":"trial","command":"check","instruction":"measure"}]
elif any(e["kind"]=="reply" and e["body"]["text"]=="Keep the prototype" for e in data["recent"]):
    body["next"]="finish"
else:
    body["actions"]=[{"op":"decision","text":"Keep this?","blocking":True}]
print(json.dumps({"type":"item.completed","item":{"type":"agent_message","text":json.dumps(body)}}))
"""
