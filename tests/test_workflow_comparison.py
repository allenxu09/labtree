"""Synthetic receipts exercise reporting. No provider or billing service is contacted."""

import json
import tempfile
import unittest
from pathlib import Path

from click.testing import CliRunner

from examples import workflow_comparison as workflows
from labtree.autonomy.schema import Budget
from labtree.autonomy.storage import database
from tests import test_local_comparison as fixtures


class WorkflowComparison(unittest.TestCase):
    def test_existing_four_scripted_controls_are_never_performance_evidence(self):
        fixture = fixtures.LocalComparison()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        args = ["--repo", str(fixture.store.root), "--fixed"]
        for mode, strategy, providers in [
            ("skill", "solo", []), ("native", "native", []),
            ("single", "managed", ["codex"]), ("mixed", "mixed", ["claude", "agy"]),
        ]:
            fixture.case(strategy, providers)
            args.extend(["--" + mode, fixture.mid])
        result = CliRunner().invoke(workflows.main, args)
        self.assertEqual(result.exit_code, 0, result.output)
        report = json.loads(result.output)
        self.assertEqual(report["source"], "fixed_replay")
        self.assertFalse(any(report["comparable"].values()))
        self.assertEqual(len(report["problems"]), 1, report["problems"])
        for mode, row in report["workflows"].items():
            # These controls supply a probe but no prediction.
            self.assertEqual((row["proposals"], row["mechanisms"]), (2, 2))
            self.assertEqual(row["counts"]["testable"], 0)
            self.assertEqual(row["counts"]["outcomes"], {})
            self.assertEqual(len(row["native_results"]), 2 if mode == "native" else 0)
            self.assertIsNone(row["usage"]["cost_usd"])
            self.assertIsNone(row["usage"]["requests"])
            self.assertNotIn("workspace", row)
            self.assertNotIn("session", row)
        self.assertEqual(report["workflows"]["single"]["tasks"], {"lead": 1, "agent": 2})
        with database(fixture.store) as db:
            mid = report["workflows"]["native"]["id"]
            usage = {"requests": 1, "cost_usd": 0.12, "first_text_seconds": 0.03}
            db.execute("UPDATE tasks SET usage=? WHERE mission=?", (json.dumps(usage), mid))
            native = workflows.recorded(fixture.store, db, mid)
            self.assertEqual(native["managed_usage"]["requests"], 1)
            self.assertIsNone(native["usage"]["requests"])
            self.assertIsNone(native["usage"]["cost_usd"])
            self.assertGreaterEqual(native["timing"]["first_text_seconds"], 0.03)
        fixture.send("idea", text="Tilt", mechanism="width", prediction="Angle rises", probe="Tilt test")
        with database(fixture.store, write=False) as db:
            measured = workflows.recorded(fixture.store, db, fixture.mid)
            self.assertEqual([i["outcome"] for i in measured["testable"]], ["untested"])

    def test_public_native_receipts_do_not_turn_one_parent_request_into_a_total(self):
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp) / "public.json"
            payload = {
                "id": "external", "question": "Bird", "limits": Budget().model_dump(), "provider": "codex",
                "native_results": [{"id": "receipt", "provider": "codex", "text": "Proposal"}],
                "usage": {"requests": 1, "input_tokens": 400, "cost_usd": 0.25},
                "ideas": [{"id": "idea", "prediction": "Leans less", "probe": "Tilt test", "outcome": "verified"}],
            }
            report.write_text(json.dumps(payload))
            row = workflows.public_report(report)
            self.assertIsNone(row["usage"]["requests"])
            self.assertIsNone(row["usage"]["cost_usd"])
            self.assertIsNone(row["timing"]["first_text_seconds"])
            self.assertEqual(row["testable"][0]["outcome"], "unverified")
            payload["includes_children"] = True
            payload["usage"] = {"requests": 7, "input_tokens": 500, "cost_usd": 0}
            report.write_text(json.dumps(payload))
            row = workflows.public_report(report)
            self.assertEqual(row["usage"]["requests"], 7)
            self.assertEqual(row["usage"]["cost_usd"], 0)
            self.assertIsNone(row["usage"]["output_tokens"])

    def test_mismatched_questions_or_limits_block_comparison(self):
        rows = {}
        for name in ("skill", "native", "single", "mixed"):
            rows[name] = {
                "id": name, "source": "labtree", "problems": [], "question": "Bird",
                "limits": Budget().model_dump(), "providers": ["codex", "agy"] if name == "mixed" else ["codex"],
                "tasks": {"agent": 2} if name in ("single", "mixed") else {"lead": 1},
                "usage": workflows._totals([{"requests": 3, "cost_usd": 0.125}]),
                "timing": dict.fromkeys(workflows.TIMING),
                "testable": [], "native_results": [{"id": "notice"}] if name == "native" else [],
            }
        report = workflows.compare(rows)
        self.assertTrue(report["comparable"]["cost_usd"])
        self.assertIsNone(rows["skill"]["review"]["misattributions"])
        self.assertFalse(report["comparable"]["misattributions"])
        audit = {r["id"]: {"misattributions": []} for r in rows.values()}
        audit["mixed"]["misattributions"] = ["event-a","event-a"]
        rows["mixed"]["worker_models"] = [("agy", "first"), ("agy", "second")]
        reviewed = workflows.compare(rows, audit=audit)
        self.assertTrue(reviewed["comparable"]["misattributions"])
        self.assertEqual(reviewed["workflows"]["mixed"]["review"]["misattributions"], ["event-a"])
        self.assertFalse(reviewed["comparable"]["human_interventions"])
        self.assertEqual(rows["mixed"]["review_counts"]["misattributions"], 1)
        self.assertIsNone(rows["mixed"]["review_counts"]["human_interventions"])
        self.assertFalse(report["comparable"]["input_tokens"])
        self.assertFalse(report["comparable"]["verification"])
        for row in rows.values():
            row["testable"] = [{"mechanism": "tilt", "outcome": "verified", "protocol": "same"}]
        self.assertTrue(workflows.compare(rows)["comparable"]["verification"])
        rows["mixed"]["testable"][0]["outcome"] = "recheck"
        self.assertFalse(workflows.compare(rows)["comparable"]["verification"])
        rows["skill"]["question"] = "Different"
        rows["mixed"]["limits"]["turns"] += 1
        self.assertFalse(any(workflows.compare(rows)["comparable"].values()))
        self.assertIsNone(workflows._totals([{"requests": 1}, {}])["requests"])
