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
