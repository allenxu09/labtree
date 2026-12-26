"""Price and scheduling tests with virtual device names and CPU-only commands."""

import sys
import time
import unittest

from labtree.autonomy import batches, scheduler
from labtree.autonomy.schema import Access, Batch, Target
from labtree.autonomy.storage import authorize, database
from tests import test_autonomy as fixtures


class ComputeBudgetTest(unittest.TestCase):
    start = fixtures.AutonomyTest.start
    send = fixtures.AutonomyTest.send
    state = fixtures.AutonomyTest.state
    advance = fixtures.AutonomyTest.advance

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        self.configure(2.0)

    def configure(self, rate):
        target = Target(
            devices=["reserved", "a", "b", "c"],
            reserved=["reserved"],
            hourly_rate=rate,
            commands={"cpu": [sys.executable, "-c", "pass"]},
        )
        authorize(self.store, Access(targets={"local": target}))

    def setup_goal(self, cap):
        self.start(
            limits={"gpus": 3, "cost_usd": cap, "parallel": 3, "task_seconds": 900}
        )
        self.send("fork", node="v1", title="virtual devices")

    def queue(self):
        return self.send(
            "dispatch", kind="run", node="v1", command="cpu", gpus=1, instruction="test"
        )

    def test_concurrent_claims_share_one_allowance_and_exclude_reserved_devices(self):
        self.setup_goal(0.75)
        for _ in range(3):
            self.queue()
        now = time.time()
        with database(self.store) as db:
            claims = scheduler.tick(self.store, db, self.mid, now)
        self.assertEqual(len(claims), 2)
        status = self.state()
        a, b, waiting = status["tasks"]
        self.assertEqual([a["devices"], b["devices"]], [["a"], ["b"]])
        self.assertEqual([a["deadline"] - now, b["deadline"] - now], [900, 450])
        self.assertEqual(waiting["state"], "queued")
        self.assertAlmostEqual(status["usage"]["round_gpu"]["committed_usd"], 0.75)
        with self.assertRaisesRegex(ValueError, "预留"):
            self.send("change", limits={"cost_usd": 0.70}, reason="too small")

    def test_actual_cpu_fixture_preserves_rate_through_finish_and_price_changes(self):
        self.setup_goal(1)
        self.queue()
        self.advance()
        self.configure(8)
        self.queue()
        self.advance()
        tasks = self.state()["tasks"]
        self.assertEqual([t["state"] for t in tasks], ["done", "done"])
        self.assertEqual([t["usage"]["gpu_hourly_usd"] for t in tasks], [2, 8])
        cost = sum(
            (t["ended"] - t["started"]) * rate / 3600
            for t, rate in zip(tasks, (2, 8), strict=True)
        )
        totals = self.state()["usage"]["round_gpu"]
        self.assertAlmostEqual(totals["estimated_usd"], cost)
        self.assertAlmostEqual(totals["committed_usd"], cost)
        self.assertIsNone(self.state()["usage"]["reported_usd"])

    def test_missing_free_and_repriced_rates_are_distinct(self):
        self.setup_goal(0)
        with self.assertRaisesRegex(ValueError, "付费"):
            self.queue()
        self.configure(None)
        with self.assertRaisesRegex(ValueError, "单价"):
            self.queue()
        self.configure(0)
        command = Batch(name="price check", nodes=["v1"], command="cpu", gpus=1)
        with database(self.store, write=False) as db:
            plan = batches.preview(self.store, db, self.mid, command)
        self.assertEqual(plan["hourly_rate"], 0)
        self.assertEqual(plan["gpu_hours_per_run"], 0.25)
        self.queue()
        self.configure(3)
        with self.assertRaisesRegex(ValueError, "重新预览"):
            self.send(
                "batch",
                **command.model_dump(exclude={"op", "plan_id"}),
                plan_id=plan["plan_id"],
            )
        self.assertEqual(self.advance(), [])
        self.assertEqual(self.state()["mission"]["state"], "paused")
        self.assertEqual(self.state()["tasks"][0]["state"], "queued")

    def test_unknown_historical_price_is_not_replaced_by_current_price(self):
        self.configure(None)
        self.setup_goal(None)
        self.queue()
        self.advance()
        self.configure(1.5)
        self.assertIsNone(self.state()["usage"]["round_gpu"]["estimated_usd"])
        with self.assertRaisesRegex(ValueError, "未记录单价"):
            self.send("change", limits={"cost_usd": 10}, reason="unknown prior rate")
