"""No model calls. All proposals and evidence are local journal fixtures."""

import unittest

from labtree.autonomy import exploration
from tests import test_autonomy as fixtures


class MechanismReviewTest(unittest.TestCase):
    start = fixtures.AutonomyTest.start
    send = fixtures.AutonomyTest.send
    state = fixtures.AutonomyTest.state

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        self.start()

    def pool(self):
        return exploration.summarize(self.state())

    def test_undo_restores_distinct_labels_without_overwriting_newer_changes(self):
        a = self.send("idea", text="Widen base", mechanism="width")
        b = self.send("idea", text="Shift mass")
        change = self.send("regroup", ideas=[a, b], mechanism="balance", reason="Shared test")
        self.send("regroup", ideas=[a], mechanism="geometry", reason="More specific")
        self.send("regroup", undo=change, reason="Not the same mechanism")
        self.assertEqual(self.pool()["mechanisms"], {"geometry": 1, "未分类": 1})
        self.assertEqual({i["id"] for i in self.state()["ideas"]}, {a, b})
        with self.assertRaisesRegex(ValueError, "已撤销"):
            self.send("regroup", undo=change, reason="Retry")
        self.start()
        with self.assertRaisesRegex(ValueError, "同一目标"):
            self.send("regroup", undo=change, reason="Different goal")

    def test_local_candidates_explain_matches_and_leave_untested_ideas_visible(self):
        first = self.send("idea", text="Expand", mechanism="Chain of Thought")
        second = self.send("idea", text="Reason", mechanism="CoT")
        self.send("idea", text="Scale", mechanism="拓宽底座", prediction="倾角超过 20 度")
        self.send("idea", text="Scale differently", mechanism="加宽底座")
        self.send("idea", text="Mass", mechanism="降低重心", prediction="倾角超过 20 度")
        self.send("idea", text="Unclassified", mechanism=" 未分类 ")
        before = self.state()["events"]
        pool = self.pool()
        reasons = {(c["left"], c["right"]): c["reason"] for c in pool["candidates"]}
        self.assertIn("缩写", reasons["Chain of Thought", "CoT"])
        self.assertIn("底座", reasons["拓宽底座", "加宽底座"])
        self.assertIn("预测相同", reasons["拓宽底座", "降低重心"])
        self.assertEqual(len(pool["minority"]), 5)
        self.assertEqual(self.state()["events"], before)
        self.send("regroup", ideas=[first, second], mechanism="CoT", reason="Acronym")
        self.assertNotIn(first, self.pool()["minority"])
        self.assertEqual(len(self.pool()["ideas"]), 6)
        self.send("idea", text="A new spelling", mechanism="Chain of Thought")
        self.assertTrue(any("曾用分类" in c["reason"] for c in self.pool()["candidates"]))

    def test_shared_probe_counted_once_while_both_predictions_get_their_outcome(self):
        from labtree.autonomy import insights, service
        from labtree.autonomy.schema import Access, Idea, Target
        from labtree.autonomy.storage import authorize, database

        authorize(self.store, Access(
            providers=["codex"], targets={"local": Target(commands={"tilt": ["fixture_only"]})},
        ))
        self.start(providers=["codex"])
        self.send("sample", instruction="One test", method="contrast", count=3,
                  routes=[{"provider": "codex", "model": "test-model", "perspective": "cost"}])
        first, failed, _ = self.state()["tasks"]
        with database(self.store) as db:
            for job, state in ((first, "done"), (failed, "failed")):
                db.execute("UPDATE tasks SET started=created,state=? WHERE id=?", (state, job["id"]))
            a, b = [
                service.apply(self.store, db, self.mid, Idea(text=label, mechanism=label), source=first["id"])
                for label in ("width", "mass")
            ]
        protocol = self.send("protocol", name="angle", dataset_version="v1", directions={"tilt": "max"})
        run = self.send("dispatch", kind="run", idea=a, command="tilt", instruction="fixture", protocol=protocol)
        with database(self.store) as db:
            db.execute("UPDATE tasks SET started=created,state='done' WHERE id=?", (run,))
        score = self.send("score", run=run, protocol=protocol, values={"tilt": 30})
        self.send("verification", predictions={a: "high", b: "low"}, outcomes={a: "verified", b: "refuted"},
                  text="fixture", evidence=[score])
        batch = self.pool()["batches"][0]
        self.assertEqual((batch["count"], batch["attempts"], batch["failures"]), (3, 2, 1))
        self.assertEqual((batch["mechanisms"], batch["new"]), (2, 2))
        self.assertEqual((batch["observations"], batch["conclusive_attempts"]), (1, 1))
        self.assertEqual(batch["outcomes"], {"verified": 1, "refuted": 1})
        group, = insights.strategies(self.state())["strategies"]
        self.assertEqual((group["method"], group["model"], group["perspective"]), ("contrast", "test-model", "cost"))
        self.assertEqual(group["refs"]["observations"], [run])
        self.assertEqual(group["refs"]["conclusive_attempts"], [first["id"]])
        self.assertEqual(group["counts"]["new_mechanisms"], 2)
        self.send("protocol", name="angle", dataset_version="v2", supersedes=protocol)
        view = self.state()
        with database(self.store, write=False) as db:
            exploration.annotate(self.store, db, view)
        self.assertEqual(view["exploration"]["batches"][0]["conclusive_attempts"], 0)
        self.assertEqual(insights.strategies(view)["strategies"][0]["counts"]["observations"], 0)
