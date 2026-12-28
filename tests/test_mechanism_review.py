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
