import os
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
        self.store.init(ProjectConfig(name="Preview"))
        self.bin = self.root / "bin"
        self.bin.mkdir()
        # The only providers visible to the subprocesses are fixtures.
        env = patch.dict(
            os.environ, LABTREE_HOME=str(self.root / "operator"), PATH=f"{self.bin}:/usr/bin:/bin"
        )
        env.start()
        self.addCleanup(env.stop)
        reg = patch("labtree.autonomy.storage.REGISTRY_PATH", self.root / "operator" / "projects.json")
        reg.start()
        self.addCleanup(reg.stop)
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

    def test_provider_quota_fallback_does_not_replay_edits(self):
        (self.bin / "codex").write_text("#!/bin/sh\necho 'quota exceeded' >&2\nexit 1\n")
        (self.bin / "agy").write_text("#!" + sys.executable + "\n" + FIXTURE)
        for tool in self.bin.iterdir():
            tool.chmod(0o700)
        authorize(self.store, Access(providers=["codex", "agy"]))
        self.start(providers=["codex", "agy"])
        self.send("dispatch", kind="agent", context="fresh", instruction="alternate")
        self.send("fork", node="example", title="example")
        self.send("dispatch", kind="agent", edit=True, node="example", instruction="edit")
        self.advance()
        view = self.state()
        self.assertEqual(
            [(t["provider"], t["state"]) for t in view["tasks"]], [("agy", "done"), ("codex", "failed")]
        )
        self.assertEqual(len([e for e in view["events"] if e["kind"] == "fallback"]), 1)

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

    def test_remote_reconnect_recovers_outputs_without_relaunch(self):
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
        self.start(mode="autonomous", providers=["codex"])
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

    def test_managed_loop_and_fresh_sampling(self):
        # Real process boundaries and synthetic provider envelopes, no paid calls.
        for name in ("codex", "claude", "agy"):
            path = self.bin / name
            path.write_text("#!" + sys.executable + "\n" + FIXTURE)
            path.chmod(0o700)
        providers = ["codex", "agy", "claude"]
        authorize(self.store, Access(providers=providers))
        self.start(providers=providers, mode="autonomous", ideas_only=True)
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
            {"op":"dispatch","kind":"agent","context":"fresh","instruction":"explore","provider":provider}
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
