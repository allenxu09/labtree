"""Persistent conversation boundaries, with local project data only."""

import json
import unittest

from labtree.autonomy import dialogues, progress, service
from labtree.autonomy.schema import Access, Start
from labtree.autonomy.storage import authorize, database, record
from tests import test_autonomy as fixtures


class ConversationsTest(unittest.TestCase):
    state = fixtures.AutonomyTest.state
    start = fixtures.AutonomyTest.start
    project_client = fixtures.AutonomyTest.project_client

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        authorize(self.store, Access(providers=["codex", "claude", "agy"], native_agent=True))
        self.store.add_node(node_id="v1", title="Initial")
        self.start(providers=["codex"], scope={"nodes": ["v1"]})
        self.client = self.project_client()
        self.base = "/api/autonomy/conversations"
        with database(self.store) as db:
            self.first = record(db, self.mid, "lead", {"text": "original question", "intent": "discuss"})
            self.reply = record(
                db,
                self.mid,
                "lead_reply",
                {"text": "original response", "target": self.first},
                "codex",
            )
            self.other = service.start(
                self.store, db, Start(goal="Other", providers=["agy"]), discussion=True
            )
            record(db, self.other, "lead", {"text": "unrelated private conversation"})
            record(
                db,
                self.mid,
                "message",
                {"text": "private note", "targets": ["agent-x"]},
            )

    def change(self, action, ident=None, receipt=None, **params):
        url = self.base + ("?thread=" + ident if ident else "")
        res = self.client.post(
            url,
            json={"action": action, **params},
            headers={"Idempotency-Key": receipt} if receipt else {},
        )
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def view(self, ident):
        res = self.client.get(self.base + "/" + ident)
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def frame(self, channel):
        with database(self.store, write=False) as db:
            return progress.turn(
                self.store,
                db,
                channel,
                "continue",
                {"id": "new"},
                "lead-local",
                first=True,
            )

    def test_switch_clear_and_late_reply_keep_project_and_threads_independent(self):
        first = self.change(
            "switch",
            self.mid,
            channel=self.mid,
            provider="claude",
            receipt="move",
            effort="high",
        )
        self.assertEqual(
            first,
            self.change(
                "switch",
                self.mid,
                channel=self.mid,
                provider="claude",
                receipt="move",
                effort="high",
            ),
        )
        self.assertIn("original response", self.frame(first["channel"]))
        self.assertNotIn("private note", self.frame(first["channel"]))
        self.assertEqual(self.state()["mission"]["spec"]["providers"], ["codex"])
        current = self.change("clear", self.mid, channel=first["channel"])
        with database(self.store) as db:
            record(db, first["channel"], "lead_reply", {"text": "late reply"})
        view = self.view(self.mid)
        self.assertEqual(current["id"], self.mid)
        self.assertEqual(view["mission"]["spec"]["providers"], ["claude"])
        self.assertIn("late reply", str(view["earlier"]))
        self.assertEqual(view["events"][0]["kind"], "separator")
        frame = self.frame(current["channel"])
        self.assertNotIn("original response", frame)
        self.assertNotIn("late reply", frame)
        self.assertNotIn("unrelated private", frame)
        self.assertIn("Try another mechanism", frame)
        self.assertFalse(view["tasks"])
        self.assertEqual(len(self.client.get("/api/autonomy").json()["missions"]), 2)
        stale = self.client.post(
            self.base + "?thread=" + self.mid,
            json={"action": "clear", "channel": self.mid},
        )
        self.assertEqual(stale.status_code, 409)

    def test_fork_cuts_off_future_messages_and_compact_keeps_public_evidence(self):
        fork = self.change(
            "fork",
            self.mid,
            at=self.reply,
            goals=[self.mid, self.other],
            versions=["v1"],
        )
        with database(self.store) as db:
            record(db, self.mid, "lead", {"text": "not in fork"})
        self.assertNotIn("not in fork", str(self.view(fork["id"])))
        self.assertIn("original response", self.frame(fork["channel"]))
        self.assertNotIn("private note", self.frame(fork["channel"]))
        compact = self.change("compact", fork["id"], note="Important decision")
        self.assertIn("Important decision", self.frame(compact["channel"]))
        self.assertIn("original response", self.frame(compact["channel"]))
        self.assertEqual(self.view(fork["id"])["thread"]["versions"], ["v1"])
        review = self.change("switch", fork["id"], provider="agy", transfer="review")
        self.assertNotIn("original response", self.frame(review["channel"]))
        older = self.change("fork", fork["id"], at=self.first)
        self.assertIn("original question", self.frame(older["channel"]))
        self.assertNotIn("original response", str(self.view(older["id"])["earlier"]))
        self.assertNotIn("Important decision", self.frame(older["channel"]))
        with database(self.store) as db:
            late = record(db, self.mid, "lead", {"text": "after fork point"})
        invalid = self.client.post(self.base + "?thread=" + fork["id"], json={"action": "fork", "at": late})
        self.assertEqual(invalid.status_code, 409)

    def test_create_archive_no_model_and_no_other_goal_messages(self):
        fresh = self.change("new", goals=[self.mid], tags=["review", "review"], provider="agy")
        self.change("edit", fresh["id"], pinned=True, title="Title")
        self.change("edit", fresh["id"], archived=True)
        idx = self.client.get("/api/autonomy").json()
        row = next(c for c in idx["conversations"] if c["id"] == fresh["id"])
        self.assertTrue(row["pinned"] and row["archived"])
        self.assertEqual(row["tags"], ["review"])
        self.assertNotIn("unrelated private", json.dumps(idx))
        self.assertFalse(self.view(fresh["id"])["tasks"])
        res = self.client.post(
            "/api/autonomy/missions/" + fresh["channel"] + "/actions",
            json={
                "op": "lead",
                "thread": fresh["id"],
                "intent": "discuss",
                "text": "hello",
                "after_completion": True,
            },
        )
        self.assertEqual(res.status_code, 409)
        self.assertNotIn("original response", self.frame(fresh["channel"]))
        with database(self.store) as db:
            self.assertEqual(dialogues.get(db, self.mid)["channel"], self.mid)
