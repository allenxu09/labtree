"""Unit tests for labtree store, metrics, brief compiler, and FastAPI endpoints."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from labtree.brief import compile_brief
from labtree.metrics import comparable_parent, compute_parent_deltas, resolve_node_metrics
from labtree.models import GpuProbeConfig, MetricRow, MetricSpec, ProjectConfig, ResearchNode
from labtree.probe import GpuProbeRunner
from labtree.server import create_app
from labtree.store import LabTreeStore


class LabTreeTests(unittest.TestCase):
    def test_probe_history_is_scoped_to_node_and_regime(self) -> None:
        runner = GpuProbeRunner(Path.cwd())
        cfg = GpuProbeConfig(command="mock-probe", auto_sync=False)
        waves = [{"arm": "router", "regime": regime} for regime in ("L22", "L27")]
        workers = [
            {"name": "router", "regime": "L22", "eval_step": 20, "eval_clean": 69.5},
            {"name": "router", "regime": "L27", "eval_step": 20, "eval_clean": 75.0},
        ]
        with patch("labtree.probe.subprocess.run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = json.dumps({"node_id": "v7", "workers": workers})
            runner.poll(cfg)
            run.return_value.stdout = json.dumps({"node_id": "v7", "waves": waves[::-1]})
            rows = runner.poll(cfg, force=True)["data"]["waves"]
            self.assertEqual([row["eval_history"][0]["clean"] for row in rows], [75.0, 69.5])
            run.return_value.stdout = json.dumps({"node_id": "v8", "waves": waves})
            self.assertEqual(runner.poll(cfg, force=True)["data"]["waves"], waves)

    def test_parent_delta_needs_an_unambiguous_comparable_reference(self) -> None:
        spec = MetricSpec(key="true", label="True ↑", unit="%", scale=100, primary=True)
        cfg = ProjectConfig(name="Demo", metrics=[spec])
        current = MetricRow(arm="router", regime="L27", is_ours=True, values={"true": 75})
        other_layer = current.model_copy(update={"regime": "L22", "values": {"true": 70}})
        other_arm = current.model_copy(update={"arm": "other"})
        matched = current.model_copy(update={"values": {"true": 74}})
        for refs in ([other_layer], [other_arm], [matched, matched]):
            self.assertIsNone(compute_parent_deltas([current], refs, cfg)[0].get("delta_primary"))
        result = compute_parent_deltas([current], [other_layer, matched], cfg)
        self.assertEqual(result[0]["delta_primary"], 1)

        node = ResearchNode(id="v2", title="V2", model="4B", benchmark="A", created_at="", updated_at="")
        self.assertTrue(comparable_parent(node, node.model_copy(update={"id": "v1"}), cfg))
        rescaled = spec.model_copy(update={"scale": 1})
        for change in ({"model": "8B"}, {"benchmark": "B"}, {"metric_specs": [rescaled]}):
            self.assertFalse(comparable_parent(node, node.model_copy(update=change), cfg))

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
