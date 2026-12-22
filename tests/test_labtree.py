"""Unit tests for labtree store, metrics, brief compiler, and FastAPI endpoints."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from labtree.brief import compile_brief
from labtree.metrics import compute_parent_deltas, resolve_node_metrics
from labtree.models import MetricRow, MetricSpec, ProjectConfig
from labtree.server import create_app
from labtree.store import LabTreeStore


class LabTreeTests(unittest.TestCase):
    def test_append_only_folding_lineage_and_search(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            store = LabTreeStore(root)
            store.init(ProjectConfig(name="SparseRouter", subtitle="NeurIPS 2027"))

            store.add_node(
                node_id="v1-dense",
                title="Dense Baseline",
                status="dead",
                bet="Test static top-k routing on 7B",
                verdict="Expert collapse on tail tokens",
                key_files=["src/router.py"],
                sessions=["antigravity:s1"],
            )
            store.add_node(
                node_id="v2-balanced",
                parent="v1-dense",
                title="Adaptive Load-Balanced Router",
                status="bet",
                bet="Entropy-regularized routing beats static top-k on MATH-500",
                key_files=["scripts/eval_math500.py"],
                metrics=[
                    MetricRow(arm="adaptive_router", regime="math500", values={"eval/acc": 58.0, "eval/imbalance": 4.2}, seeds=3, is_ours=True),
                    MetricRow(arm="topk_baseline", regime="math500", values={"eval/acc": 49.5, "eval/imbalance": 18.0}, seeds=3),
                ],
            )
            store.add_debate(
                "v2-balanced",
                by="codex",
                topic="Why auxiliary loss caused routing oscillation",
                takeaway="Decay aux weight linearly after warmup steps.",
                session_id="codex:c1",
            )

            nodes = store.load_nodes()
            self.assertEqual([n.id for n in nodes], ["v1-dense", "v2-balanced"])
            self.assertEqual(store.active_node().id, "v2-balanced")
            self.assertEqual([a.id for a in store.ancestors("v2-balanced")], ["v1-dense"])
            self.assertEqual([h.id for h in store.search("oscillation")], ["v2-balanced"])
            self.assertEqual([h.id for h in store.search("router.py")], ["v1-dense"])

            brief = compile_brief(store, audience="codex")
            self.assertIn("v2-balanced", brief)
            self.assertIn("Expert collapse", brief)
            self.assertIn("adaptive_router", brief)
            self.assertIn("codex:c1", brief)

    def test_live_metrics_loader_and_api(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            run_dir = root / "runs" / "math500" / "adaptive_router" / "42"
            run_dir.mkdir(parents=True)
            (run_dir / "summary.json").write_text(
                json.dumps(
                    {
                        "completed": True,
                        "final_acc": 0.625,
                        "final_imbalance": 0.04,
                    }
                ),
                encoding="utf-8",
            )

            store = LabTreeStore(root)
            cfg = ProjectConfig(
                name="Demo",
                ours_patterns=["adaptive_router"],
                metrics=[
                    MetricSpec(
                        key="eval/acc",
                        summary_key="final_acc",
                        label="Accuracy ↑",
                        group="eval",
                        scale=100.0,
                        unit="%",
                        primary=True,
                    ),
                    MetricSpec(
                        key="eval/imbalance",
                        summary_key="final_imbalance",
                        label="Imbalance ↓",
                        group="eval",
                        scale=100.0,
                        unit="%",
                        higher_is_better=False,
                    ),
                ],
            )
            store.init(cfg)
            store.add_node(
                node_id="v1",
                title="Old",
                status="dead",
                verdict="Weak",
                metrics=[MetricRow(arm="adaptive_router", regime="math500", values={"eval/acc": 48.3, "eval/imbalance": 16.7}, is_ours=True)],
            )
            store.add_node(
                node_id="v2",
                parent="v1",
                title="New",
                status="bet",
                metrics_source="runs",
            )

            live = resolve_node_metrics(root, store.get_node("v2"), cfg)
            self.assertEqual(len(live), 1)
            self.assertEqual(live[0].values["eval/acc"], 62.5)
            deltas = compute_parent_deltas(live, resolve_node_metrics(root, store.get_node("v1"), cfg), cfg)
            self.assertEqual(deltas[0]["delta_primary"], 14.2)

            client = TestClient(create_app(root))
            res = client.get("/api/state")
            self.assertEqual(res.status_code, 200)
            payload = res.json()
            self.assertEqual(payload["active_node_id"], "v2")
            self.assertEqual(payload["nodes"][1]["metrics"][0]["delta_primary"], 14.2)

            upd = client.post("/api/nodes/v2/status", json={"status": "kept", "verdict": "Passed!"})
            self.assertEqual(upd.status_code, 200)
            self.assertEqual(store.get_node("v2").status, "kept")

            br = client.get("/api/brief/v2?audience=agy")
            self.assertEqual(br.status_code, 200)
            self.assertIn("Passed!", br.json()["markdown"])


if __name__ == "__main__":
    unittest.main()
