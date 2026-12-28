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
