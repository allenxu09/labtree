"""Creative sampling controls, exercised without a provider or worker."""

import unittest

from labtree.autonomy import agents
from labtree.autonomy.schema import Access, Dispatch
from labtree.autonomy.storage import authorize
from tests import test_autonomy as fixtures


class SamplingTest(unittest.TestCase):
    start = fixtures.AutonomyTest.start
    send = fixtures.AutonomyTest.send
    state = fixtures.AutonomyTest.state
    project_client = fixtures.AutonomyTest.project_client

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        self.providers = ["claude", "codex"]
        authorize(self.store, Access(providers=self.providers))
        self.start(providers=self.providers)

    def test_changed_prompt_or_model_is_rejected_before_execution(self):
        req = Dispatch(kind="agent", context="fresh", instruction="Test width", provider="claude")
        job = {"kind": "agent", "provider": "claude", "request": req.model_dump_json()}
        text = agents.prompt(None, None, job)
        req.expected_prompt = agents.prompt_signature(req.model_dump(), text)
        job["request"] = req.model_dump_json()
        self.assertEqual(agents.prompt(None, None, job), text)
        for change in [{"model": "different"}, {"constraints": ["Extra condition"]}]:
            job["request"] = req.model_copy(update=change).model_dump_json()
            with self.assertRaisesRegex(ValueError, "重新预览"):
                agents.prompt(None, None, job)

    def test_each_draw_keeps_its_model_and_perspective_even_for_one_provider(self):
        routes = [
            {"provider": "claude", "model": "first", "effort": "high", "perspective": "width"},
            {"provider": "codex", "model": "second", "effort": "minimal", "perspective": "height"},
            {"provider": "claude", "model": "third", "perspective": "direction"},
        ]
        self.send("sample", instruction="Test", count=4, routes=routes)
        batch = next(e["body"] for e in self.state()["events"] if e["kind"] == "sample")
        jobs = {t["id"]: t["request"] for t in self.state()["tasks"]}
        for item, route in zip(batch["members"], routes + routes[:1], strict=True):
            self.assertEqual(item["perspective"], route["perspective"])
            self.assertEqual(jobs[item["task"]]["instruction"], "Test\nPerspective: " + route["perspective"])
            for key in ("provider", "model", "effort"):
                self.assertEqual(jobs[item["task"]][key], route.get(key, ""))

    def test_draws_cannot_bypass_user_routes_or_partially_queue(self):
        from labtree.autonomy import service
        from labtree.autonomy.schema import Sample
        from labtree.autonomy.storage import database

        self.start(providers=self.providers, subagent={
            "rules": {"explore": {"provider": "claude", "model": "locked", "locked": True}}
        })
        routes = [{"provider": "claude"}, {"provider": "claude", "model": "other"}]
        with self.assertRaisesRegex(ValueError, "锁定"):
            self.send("sample", instruction="Test", count=2, routes=routes)
        with database(self.store) as db, self.assertRaisesRegex(ValueError, "操作者"):
            service.apply(self.store, db, self.mid, Sample(instruction="Test", routes=routes), source="native")
        self.assertFalse(self.state()["tasks"])
        self.send("sample", instruction="Test", count=1, routes=routes[:1])
        self.assertEqual(self.state()["tasks"][0]["request"]["model"], "locked")
