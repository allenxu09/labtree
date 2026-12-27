"""Use real CPU jobs in disposable projects. No model or SSH calls."""

import subprocess
import sys
import unittest

from labtree.autonomy import batches
from labtree.autonomy.schema import Access, Batch, Target
from labtree.autonomy.storage import authorize, database
from tests import test_autonomy as fixtures

PREDICT = """
import json, os, pathlib
p=json.loads(os.environ['LABTREE_PARAMS'])
out=pathlib.Path(os.environ['LABTREE_OUTPUT'])
if 'input_file' in p:
    assert pathlib.Path(p['input_file']).read_text()=='weights'
(out/'weights.txt').write_text('weights')
(out/'result.json').write_text(json.dumps({'points':(p['seed']-1)*p.get('gain',1)}))
"""
CHECK = "import os, pathlib; print((pathlib.Path(os.environ['LABTREE_OUTPUT'])/'result.json').read_text())"


class BatchTest(unittest.TestCase):
    start = fixtures.AutonomyTest.start
    send = fixtures.AutonomyTest.send
    state = fixtures.AutonomyTest.state
    advance = fixtures.AutonomyTest.advance
    project_client = fixtures.AutonomyTest.project_client

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        policy = Access(
            targets={
                "local": Target(
                    commands={"predict": [sys.executable, "-c", PREDICT]},
                    evaluators={"measure": [sys.executable, "-I", "-c", CHECK]},
                )
            }
        )
        authorize(self.store, policy)
        self.start(limits={"runs": 12, "parallel": 4})
        self.send("fork", node="a", title="version A")
        self.cp = self.send(
            "checkpoint", node="a", name="CPU", version="v1", params={"gain": 3}
        )
        self.bench = self.protocol("revision-1")
        self.args = {
            "name": "test",
            "checkpoints": [self.cp],
            "protocols": [self.bench],
            "seeds": [1, 2],
        }

    def protocol(self, revision):
        return self.send(
            "protocol",
            name="bench",
            directions={"points": "max"},
            command="predict",
            evaluator="measure",
            dataset_version=revision,
        )

    def preview(self, **changes):
        with database(self.store, write=False) as db:
            return batches.preview(
                self.store, db, self.mid, Batch.model_validate(self.args | changes)
            )

    def submit(self, **changes):
        plan = self.preview(**changes)
        return self.send("batch", **(self.args | changes), plan_id=plan["plan_id"])

    def test_real_tasks_immutable_protocol_seed_reuse_and_selective_retry(self):
        client = self.project_client()
        path = f"/api/autonomy/missions/{self.mid}"
        preview = client.post(path + "/plan", json=self.args)
        self.assertEqual(preview.status_code, 200, preview.text)
        plan = preview.json()
        self.assertEqual(plan["count"], 2)
        self.assertEqual(self.state()["tasks"], [])
        cmd = self.args | {
            "op": "batch",
            "plan_id": plan["plan_id"],
            "only": [plan["cells"][1]["key"]],
        }
        made = client.post(
            path + "/actions", json=cmd, headers={"Idempotency-Key": "one"}
        )
        self.assertEqual(made.status_code, 200, made.text)
        self.assertEqual(
            client.post(
                path + "/actions", json=cmd, headers={"Idempotency-Key": "one"}
            ).json(),
            made.json(),
        )
        self.assertEqual(client.post(path + "/actions", json=cmd).status_code, 409)
        self.assertEqual(len(self.advance()), 1)
        plan = self.preview()
        self.assertEqual([c["state"] for c in plan["cells"]], ["missing", "done"])
        self.submit()
        self.assertEqual(len(self.advance()), 1)
        plan = self.preview()
        self.assertEqual(plan["count"], 0)
        self.assertTrue(all(c["score"] for c in plan["cells"]))
        scores = {
            event["id"]: event["body"]["values"]["points"]
            for event in self.state()["events"]
            if event["kind"] == "score"
        }
        self.assertEqual([scores[c["score"]] for c in plan["cells"]], [0, 3])
        self.assertEqual(self.preview(force=True)["count"], 2)
        self.assertEqual(
            self.preview(protocols=[self.protocol("revision-2")])["count"], 2
        )
        self.assertEqual(len(self.state()["tasks"]), 2)
        run = plan["cells"][0]["task"]
        evidence = next(
            e
            for e in self.state()["events"]
            if e["kind"] == "artifact" and e["body"]["run"] == run
        )
        (self.store.dir / evidence["body"]["path"]).write_text("changed")
        self.assertEqual(self.preview()["cells"][0]["state"], "invalid")

    def test_group_grid_cli_checks_and_failed_approval_is_atomic(self):
        self.assertEqual(
            len(self.preview(axes={"a": [1, 2], "b": [False, True]})["cells"]), 8
        )
        self.assertEqual(self.preview(cases=[{"a": 1}, {"b": 2}])["count"], 4)
        for changes in [
            {"axes": {"gain": [1]}},
            {"seeds": [1, 1]},
            {"params": {"seed": 4}},
            {"cases": [{}, {}]},
            {"axes": {"size": list(range(132))}},
            {"target": "other"},
        ]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.preview(**changes)
        plan = self.preview()
        self.send("change", limits={"runs": 1}, reason="reduce")
        with self.assertRaisesRegex(ValueError, "本轮还可"):
            self.send("batch", **self.args, plan_id=plan["plan_id"])
        self.assertFalse(self.state()["tasks"])
        self.submit(only=[plan["cells"][0]["key"]])
        self.assertEqual(len(self.state()["tasks"]), 1)

    def test_checkpoint_input_is_verified_and_delivered_to_run(self):
        self.submit(seeds=[1])
        self.advance()
        event = next(
            e
            for e in self.state()["events"]
            if e["kind"] == "artifact" and e["body"]["name"] == "weights.txt"
        )
        cp = self.send(
            "checkpoint",
            node="a",
            name="trained",
            version="step-1",
            artifact=event["id"],
        )
        self.submit(checkpoints=[cp], seeds=[2])
        self.advance()
        task = self.state()["tasks"][-1]
        self.assertEqual(task["request"]["inputs"], [cp, event["id"]])
        self.assertEqual(task["state"], "done", task["summary"])
        self.start()
        with self.assertRaisesRegex(ValueError, "当前目标"):
            self.preview()
        with self.assertRaisesRegex(ValueError, "当前目标"):
            self.send(
                "checkpoint",
                node="a",
                name="invalid",
                version="bad",
                artifact=event["id"],
            )

    def test_unknown_is_never_relaunched_and_code_drift_stops_claim(self):
        self.submit(seeds=[1])
        run = self.state()["tasks"][0]["id"]
        with database(self.store) as db:
            db.execute("UPDATE tasks SET state='unknown' WHERE id=?", (run,))
        self.assertFalse(self.preview(force=True)["cells"][0]["eligible"])
        with database(self.store) as db:
            db.execute("UPDATE tasks SET state='queued' WHERE id=?", (run,))
        (self.store.root / "model.py").write_text("different")
        self.advance()
        task = self.state()["tasks"][0]
        self.assertEqual(task["state"], "failed")
        self.assertIn("发生变化", task["summary"])
        self.assertFalse(
            (self.store.dir / "runs" / run / "output" / "result.json").exists()
        )
        self.assertTrue(self.preview()["cells"][0]["eligible"])

    def test_preview_cannot_expand_selection_or_cross_rounds(self):
        full = self.preview()
        one = self.preview(only=[full["cells"][0]["key"]])
        with self.assertRaisesRegex(ValueError, "重新预览"):
            self.send("batch", **self.args, plan_id=one["plan_id"])
        self.send("control", action="finish")
        self.advance()
        self.send("next_round", instruction="复验", limits={"runs": 5})
        with self.assertRaisesRegex(ValueError, "重新预览"):
            self.send("batch", **self.args, plan_id=full["plan_id"])
        self.assertEqual(self.state()["tasks"], [])

    def test_unborn_git_and_failed_rerun_keep_previous_score(self):
        subprocess.run(["git", "init", "-q", str(self.store.root)], check=True)
        (self.store.root / "entry.py").write_text("print('hello')")
        self.submit(seeds=[1])
        self.advance()
        first = self.preview()["cells"][0]
        self.assertEqual(first["state"], "done")
        self.submit(seeds=[1], force=True)
        retry = self.preview()["cells"][0]["task"]
        with database(self.store) as db:
            db.execute("UPDATE tasks SET state='failed' WHERE id=?", (retry,))
        chosen = self.preview()["cells"][0]
        self.assertEqual(chosen["task"], first["task"])
        self.assertEqual(chosen["attempts"], [first["task"], retry])
        self.assertEqual(chosen["score"], first["score"])
        self.assertFalse(chosen["eligible"])

    def test_interrupted_batch_resumes_verified_input_once(self):
        self.submit(seeds=[1])
        self.advance()
        weights = next(
            e
            for e in self.state()["events"]
            if e["kind"] == "artifact" and e["body"]["name"] == "weights.txt"
        )
        cp = self.send(
            "checkpoint", node="a", name="CPU", version="v2", artifact=weights["id"]
        )
        program = (
            """
import os, pathlib
if 'LABTREE_RESUME_FROM' not in os.environ:
    pathlib.Path(os.environ['LABTREE_CHECKPOINT']).write_text('step 1')
    raise SystemExit(75)
assert pathlib.Path(os.environ['LABTREE_RESUME_FROM']).read_text() == 'step 1'
"""
            + PREDICT
        )
        target = Target(
            commands={"predict": [sys.executable, "-c", program]},
            evaluators={"measure": [sys.executable, "-I", "-c", CHECK]},
            recovery={"predict": {"retries": 1}},
        )
        authorize(self.store, Access(targets={"local": target}))
        args = {"checkpoints": [cp], "seeds": [2]}
        self.submit(**args)
        self.advance()
        waiting = self.preview(**args, force=True)["cells"][0]
        self.assertEqual(waiting["state"], "queued")
        self.assertFalse(waiting["eligible"])
        self.assertEqual(len(waiting["attempts"]), 2)
        self.advance()
        finished = self.preview(**args)["cells"][0]
        self.assertEqual(
            finished["state"], "done", self.state()["tasks"][-1]["summary"]
        )
        self.assertEqual(finished["attempts"], waiting["attempts"])
        self.assertTrue(finished["score"])
        self.assertFalse(finished["eligible"])

    def test_reserved_devices_are_not_reintroduced_by_another_target(self):
        shared = Target(host="gpu", devices=["0", "1"], reserved=["1"])
        self.assertEqual(shared.schedulable, ["0"])
        with self.assertRaisesRegex(ValueError, "same host"):
            Access(
                primary="a",
                targets={"a": shared, "b": Target(host="gpu", devices=["1"])},
            )

    def test_explicit_demo_projection_is_frozen_and_separate_from_operator_access(self):
        from unittest.mock import patch

        from fastapi.testclient import TestClient

        from examples.benchmark_preview import benchmark_routes
        from labtree.server import create_app

        with patch("labtree.server.register_project"):
            private = TestClient(create_app(self.store.root))
            group = Batch.model_validate(self.args)
            preview = benchmark_routes(self.store, group, self.mid)
            demo = TestClient(create_app(self.store.root, benchmark=preview))
        state = demo.get("/api/state").json()
        self.assertTrue(state["benchmark_preview"])
        path = "/api/benchmark/" + state["project_id"]
        self.assertNotIn("benchmark_preview", private.get("/api/state").json())
        self.assertEqual(private.get(path).status_code, 404)
        self.assertEqual(demo.get("/api/autonomy").status_code, 403)
        self.assertEqual(
            demo.get("/api/autonomy/missions/" + self.mid).status_code, 403
        )
        self.send("message", text="private update")
        self.assertNotIn(
            "private update", demo.get(path + "/missions/" + self.mid).text
        )
        self.assertEqual(len(demo.get(path).json()["preview_plan"]["cells"]), 2)
        self.assertEqual(demo.get(path + "/artifacts/unknown").status_code, 404)
        self.assertNotIn(
            "private update", demo.get(path + "/missions/" + self.mid + "/report").text
        )
        self.assertEqual(
            demo.post(
                path + "/missions/" + self.mid + "/actions",
                json={"op": "message", "text": "test"},
            ).status_code,
            405,
        )
