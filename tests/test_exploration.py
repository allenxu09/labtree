"""The logical outcomes below are assertions on synthetic records, never on model quality."""

import sys
import unittest
from pathlib import Path

from labtree.autonomy import agents, insights
from labtree.autonomy.schema import Access, Target
from labtree.autonomy.storage import authorize, database, find, tasks
from tests import test_autonomy as fixtures


class ExplorationTest(unittest.TestCase):
    start = fixtures.AutonomyTest.start
    send = fixtures.AutonomyTest.send
    advance = fixtures.AutonomyTest.advance
    state = fixtures.AutonomyTest.state
    project_client = fixtures.AutonomyTest.project_client

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        providers = ["claude", "agy"]
        for tool in providers:
            path = self.bin / tool
            path.write_text("#!" + sys.executable + "\n" + fixtures.FIXTURE)
            path.chmod(0o700)
        authorize(
            self.store,
            Access(
                providers=providers,
                targets={
                    "local": Target(
                        commands={
                            "probe": [sys.executable, "-c", "pass"],
                            "broken": [sys.executable, "-c", "exit(2)"],
                        }
                    )
                },
            ),
        )
        self.start(providers=providers)
        self.client = self.project_client()

    def view(self):
        result = self.client.get("/api/autonomy/missions/" + self.mid)
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def test_mixed_card_previews_match_workers_and_scope_inherited_inputs(self):
        self.send("memory", kind="constraint", text="private method")
        self.send("idea", text="prior solution")
        evidence = self.send("message", text="selected measurement")
        spec = {
            "count": 3, "inputs": [evidence],
            "routes": [
                {"provider": "agy", "exposure": "blind", "inputs": [], "prompt": "start over"},
                {"provider": "claude", "exposure": "scoped", "prompt": "explain measurement"},
                {"provider": "agy", "exposure": "context", "prompt": "look for gaps"},
            ],
        }
        preview = self.client.post("/api/autonomy/sample/preview?mission_id=" + self.mid, json=spec)
        self.assertEqual(preview.status_code, 200, preview.text)
        cards = preview.json()
        self.assertEqual([c["context"] for c in cards], ["fresh", "review", "full"])
        self.assertNotIn("selected measurement", cards[0]["prompt"])
        self.assertIn("selected measurement", cards[1]["prompt"])
        for marker in ("private method", "prior solution"):
            self.assertNotIn(marker, cards[0]["prompt"])
            self.assertNotIn(marker, cards[1]["prompt"])
            self.assertIn(marker, cards[2]["prompt"])
        self.send("sample", **spec, confirmations=[c["signature"] for c in cards])
        self.assertEqual(len(self.state()["tasks"]), 3)

    def test_blind_prompt_does_not_expose_goal_versions_or_memory_and_coverage_keeps_sources(
        self,
    ):
        self.send("memory", kind="constraint", text="old-method-A")
        self.send("idea", text="tried this", mechanism="AGY")
        self.send(
            "sample",
            count=2,
            instruction="Make a bird",
            constraints=["At most 20 bricks"],
            perspectives=["lateral tilt", "balance"],
            providers=["claude", "agy"],
        )
        with database(self.store, write=False) as db:
            preview = agents.prompt(self.store, db, find(db, "tasks", tasks(db, self.mid)[0]["id"]))
        dry = self.client.post(
            "/api/autonomy/sample/preview",
            json={
                "instruction": "Make a bird",
                "count": 2,
                "constraints": ["At most 20 bricks"],
                "perspectives": ["lateral tilt", "balance"],
                "providers": ["claude", "agy"],
            },
        )
        self.assertEqual(dry.status_code, 200, dry.text)
        self.assertEqual(dry.json()[0]["prompt"], preview)
        self.assertEqual(len(self.state()["tasks"]), 2)
        self.assertEqual(len(self.advance()), 2)
        with database(self.store, write=False) as db:
            jobs = tasks(db, self.mid, private=True)
        self.assertEqual(preview, jobs[0]["context"])
        self.assertNotEqual(jobs[0]["workspace"], jobs[1]["workspace"])
        for job in jobs:
            self.assertIn("At most 20 bricks", job["context"])
            for private in ("old-method-A", "Try another mechanism", "tried this"):
                self.assertNotIn(private, job["context"])
            self.assertFalse((Path(job["workspace"]) / ".labtree").exists())
        view = self.view()
        batch = view["exploration"]["batches"][0]
        self.assertEqual(
            (batch["count"], batch["completed"], batch["mechanisms"], batch["new"]),
            (2, 2, 2, 1),
        )
        self.send(
            "regroup",
            ideas=batch["ideas"],
            mechanism="agy",
            reason="Same support triangle",
        )
        updated = self.view()
        self.assertEqual(len(updated["ideas"]), 3)
        self.assertEqual(updated["exploration"]["batches"][0]["new"], 0)
        self.assertEqual(len(insights.strategies(updated)["mechanisms"]["agy"]), 3)
        self.assertEqual(len(updated["work"]), 1)
        self.assertEqual(len(updated["work"][0]["tasks"]), 2)

    def test_single_probe_competing_predictions_dissent_and_changed_conditions(self):
        a = self.send("idea", text="widen base", mechanism="width", prediction="angle increases")
        b = self.send("idea", text="lower centre", mechanism="mass", prediction="angle unchanged")
        self.send("fork", node="bird", idea=a, title="Bird", criteria="tilt")
        self.assertIn(a, insights.strategies(self.state())["unexplored"])
        arg = self.send("argument", kind="claim", target=a, node="bird", text="A remains upright")
        challenge = self.send("argument", kind="challenge", target=arg, text="Tilt in the other direction")
        response = self.send(
            "argument",
            kind="response",
            target=challenge,
            text="Measure both directions",
        )
        minority = self.send("argument", kind="dissent", target=response, text="Height might dominate")
        pid = self.send("protocol", name="angle", dataset_version="v1", directions={"tilt": "max"})
        run = self.send(
            "dispatch",
            kind="run",
            node="bird",
            command="probe",
            instruction="fixture",
            protocol=pid,
        )
        self.advance()
        score = self.send("score", run=run, protocol=pid, values={"tilt": 30})
        data = {
            "predictions": {a: "tilt>=25", b: "tilt<25"},
            "outcomes": {a: "verified", b: "refuted"},
            "text": "fixture",
        }
        with self.assertRaisesRegex(ValueError, "引用"):
            self.send("verification", **data)
        ref = self.send("verification", evidence=[score], target=challenge, **data)
        final = self.send("argument", kind="conclusion", text="30", target=response, evidence=[ref])
        before = self.view()
        self.assertEqual(
            [before["exploration"]["ideas"][i]["status"] for i in (a, b)],
            ["verified", "refuted"],
        )
        self.assertEqual(len([t for t in before["tasks"] if t["kind"] == "run"]), 1)
        self.send("protocol", name="angle", dataset_version="v2", supersedes=pid)
        after = self.view()
        self.assertEqual(after["exploration"]["ideas"][a]["status"], "recheck")
        self.assertEqual(after["exploration"]["ideas"][b]["status"], "recheck")
        events = {e["id"]: e for e in after["events"]}
        self.assertIn("review", events[final])
        self.assertEqual(events[minority]["body"]["text"], "Height might dominate")
        self.assertEqual(events[ref]["body"]["outcomes"][a], "verified")
        self.assertEqual(events[ref]["body"]["basis"]["dataset_version"], "v1")

    def test_changed_evaluator_marks_only_its_own_conclusions(self):
        file = self.store.root / "review.py"
        file.write_text("print(1)")
        authorize(
            self.store,
            Access(
                providers=["claude", "agy"],
                targets={"local": Target(evaluators={"check": [sys.executable, "review.py"]})},
            ),
        )
        protocol = self.send("protocol", name="stability", evaluator="check")
        claim = self.send("argument", kind="claim", protocol=protocol, text="stable on fixture")
        other = self.send("argument", kind="claim", text="a separate question")
        self.assertFalse(next(e for e in self.view()["events"] if e["id"] == claim).get("review"))
        file.write_text("print(2)")
        events = {e["id"]: e for e in self.view()["events"]}
        self.assertIn("评测器已变化", events[claim]["review"])
        self.assertNotIn("review", events[other])

    def test_failure_is_not_refutation_and_wrong_scope_rejected(self):
        ident = self.send("idea", text="two feet")
        run = self.send("dispatch", kind="run", idea=ident, command="broken", instruction="fixture")
        self.advance()
        self.assertEqual(
            self.view()["exploration"]["ideas"][ident]["status"],
            "implementation_failed",
        )
        with self.assertRaisesRegex(ValueError, "没有成功"):
            self.send(
                "verification",
                run=run,
                predictions={ident: "tilt"},
                outcomes={ident: "refuted"},
                text="failed",
            )
        self.start(providers=["claude"])
        with self.assertRaises(ValueError):
            self.send("argument", kind="challenge", target=ident, text="unrelated")
