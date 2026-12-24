import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from click.testing import CliRunner
from fastapi.testclient import TestClient

from labtree.brief import BRIEF_CHARS, compile_brief
from labtree.cli import main
from labtree.models import ProjectConfig
from labtree.server import create_app
from labtree.store import LabTreeStore


class HandoffTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.store = LabTreeStore(self.root)
        self.store.init(ProjectConfig(name="Router"))
        self.store.add_node(node_id="a", title="Experiment A", verdict="provisional verdict")
        self.store.add_node(node_id="b", title="Experiment B")

    def cli(self, *args):
        result = CliRunner().invoke(main, ["--repo", str(self.root), *args])
        self.assertEqual(result.exit_code, 0, result.output or str(result.exception))
        return result.output

    def test_cross_branch_original_evidence_is_bounded_and_traceable(self):
        self.store.update_node("b", verdict="Noisy estimate on a different split")
        self.store.update_node("b", verdict="Superseded")
        self.store.add_debate("b", topic="Cache", takeaway="x" * 900 + "leakage in folds", evidence="split.py:83")
        for i in range(8):
            self.store.add_debate("b", topic="Unrelated", takeaway=str(i))
        hit = self.cli("search", "leakage", "--history")
        self.assertIn("leakage in folds", hit)
        self.assertIn("split.py:83", hit)
        self.assertIn("[b ", hit)
        self.assertLess(len(hit), 400)
        self.assertIn("Noisy estimate", self.cli("search", "noisy", "--history"))
        self.assertEqual(len(self.cli("search", "unrelated", "--history", "--limit", "2").splitlines()), 2)
        self.assertNotIn("leakage", self.cli("brief", "a"))

    def test_round_is_scoped_and_independent_until_cross_check(self):
        for node in ("a", "b"):
            self.cli("debate", node, "--round", "r1", "--role", "lead", "--topic", "Leakage?",
                     "--state", "working", "--takeaway", f"check {node}")
        for role in ("code", "literature", "idea", "review"):
            self.cli("debate", "a", "--round", "r1", "--role", role, "--state", "pending", "--takeaway", "check split")
            self.cli("debate", "a", "--round", "r1", "--role", role, "--by", "worker",
                     "--takeaway", f"{role} finding", "--evidence", f"{role}.txt")
        self.cli("debate", "a", "--round", "r1", "--role", "lead", "--takeaway", "defer scaling",
                 "--dissent", "split differs", "--next", "rescore")
        brief = self.cli("brief", "a")
        self.assertIn("split differs", brief)
        self.assertIn("rescore", brief)
        self.assertNotIn("code finding", brief)
        self.assertNotIn("defer scaling", self.cli("brief", "b"))
        review = self.cli("brief", "a", "--for", "review")
        self.assertNotIn("defer scaling", review)
        self.assertNotIn("provisional verdict", review)
        report = self.cli("brief", "a", "--round", "r1")
        self.assertIn("code.txt", report)
        self.assertIn("review finding", report)
        self.assertNotIn("pending", report)
        self.cli("debate", "a", "--round", "r1", "--role", "review", "--takeaway", "objection")
        self.assertIn("revisit", self.cli("brief", "a"))
        with self.assertRaises(ValueError):
            self.store.add_debate("a", round_id="r1", role="lead", topic="Different question", takeaway="oops")

    def test_neutral_handoff_keeps_instructions_under_budget_and_legacy_api_works(self):
        self.store.add_debate("a", topic="Verify", by="codex", session_id="codex:real", takeaway="check seeds")
        self.store.update_node("a", key_files=[f"{i}/" + "x" * 500 for i in range(10)])
        with patch("labtree.server.register_project"):
            client = TestClient(create_app(self.root))
        for audience in ("work", "review", "paper"):
            res = client.get("/api/brief/a", params={"audience": audience})
            self.assertEqual(res.status_code, 200)
            brief = res.json()["markdown"]
            self.assertNotRegex(brief.lower(), "agy|codex|antigravity")
            self.assertLessEqual(len(brief), BRIEF_CHARS)
            self.assertIn("Partial handoff", brief)
            self.assertIn("--history", brief)
        self.assertIn("Independent Review", self.cli("brief", "a", "--for", "codex"))
        self.assertIn("codex:real", self.cli("sessions", "a"))
        self.assertEqual(client.get("/api/brief/a?audience=agy").status_code, 200)

    def test_session_source_does_not_determine_role(self):
        with patch.dict("os.environ", {"CODEX_THREAD_ID": "abc", "ANTIGRAVITY_CONVERSATION_ID": ""}):
            self.cli("session", "a", "--current", "--role", "work", "--title", "Train", "--at", "2026-01-01")
        self.store.add_debate("a", topic="Code", takeaway="OK", session_id="codex:abc")
        rec, = self.store.get_node("a").session_records
        self.assertEqual((rec.id, rec.role, rec.title), ("codex:abc", "work", "Train"))
