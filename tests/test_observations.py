import json
import unittest

from click.testing import CliRunner

from labtree.autonomy import dialogues, observations
from labtree.autonomy.schema import Access
from labtree.autonomy.storage import authorize, database
from labtree.cli import main
from tests import test_autonomy as fixtures


class ObservationTest(unittest.TestCase):
    start = fixtures.AutonomyTest.start
    project_client = fixtures.AutonomyTest.project_client
    state = fixtures.AutonomyTest.state

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        authorize(self.store, Access(providers=["agy", "codex"], native_agent=True))
        self.store.add_node(node_id="v7", title="Results")
        self.start(providers=["agy"], scope={"nodes": ["v7"]})
        self.base = f"/api/autonomy/missions/{self.mid}/observations"
        self.client = self.project_client()
        self.item = {
            "kind": "chart", "node": "v7", "title": "底座偏移", "summary": "Step 28 峰值",
            "facts": ["Seed 43 的原始值为 0.063844"], "observedAt": "2026-12-28T05:32:44Z",
            "metric": "train/kl", "steps": [28], "series": ["a/43"], "smoothing": 0.5,
        }

    def capture(self):
        res = self.client.post(self.base, json={"thread": self.mid, "item": self.item},
                               headers={"Idempotency-Key": "selection"})
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()["id"]

    def test_freeze_read_and_roundtrip_without_model(self):
        ident = self.capture()
        self.assertEqual(self.capture(), ident)
        expected = dict(self.item, id=ident)
        self.assertEqual(self.client.get(self.base + "/" + ident).json(), expected)
        self.assertEqual(self.state()["tasks"], [])
        for args in ([ident], ["--thread", self.mid]):
            result = CliRunner().invoke(main, ["--repo", str(self.store.root), "inspect", *args])
            self.assertEqual(result.exit_code, 0, result.output)
            self.assertEqual(json.loads(result.output), expected)
        self.item["steps"] = [29]
        self.assertEqual(self.client.post(self.base, json={"thread": self.mid, "item": self.item},
                         headers={"Idempotency-Key": "selection"}).status_code, 409)

    def test_no_observation_leak_after_clear(self):
        ident = self.capture()
        with database(self.store) as db:
            changed = dialogues.update(self.store, db, self.mid, dialogues.Edit(action="clear"))
            self.assertIsNone(observations.current(db, changed["channel"]))
            with self.assertRaises(ValueError):
                observations.resolve(db, changed["channel"], ident)
            with self.assertRaises(ValueError):
                observations.resolve(db, self.mid, ident, "v8")
        self.assertEqual(self.client.post(self.base, json={"thread": self.mid, "item": self.item}).status_code, 409)

    def test_evidence_reaches_native_and_restricted_turns_without_mutating_user_input(self):
        from labtree.autonomy import agents, progress, service
        from labtree.autonomy.schema import Lead
        from labtree.autonomy.storage import find

        selection = self.capture()
        with database(self.store) as db:
            qid = service.ask_lead(self.store, db, self.mid,
                                   Lead(focus="v7", text="怎么回事？", intent="discuss", observation=selection))
            job = db.execute("SELECT * FROM tasks WHERE origin=?", (qid,)).fetchone()
            question = service.lead_request(db, job)
            self.assertEqual(question["text"], "怎么回事？")
            native = progress.turn(self.store, db, self.mid, question["text"], question, job["id"], first=True)
            restricted = agents.prompt(self.store, db, job)
            for prompt in (native, restricted):
                self.assertIn("0.063844", prompt)
                self.assertIn("train/kl", prompt)
                self.assertIn("怎么回事？", prompt)
            self.assertEqual(find(db, "journal", qid)["kind"], "lead")
            with self.assertRaises(ValueError):
                service.ask_lead(self.store, db, self.mid, Lead(text="?", intent="discuss", observation=qid))
