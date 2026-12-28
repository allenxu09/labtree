import json
import tempfile
import unittest
from pathlib import Path

from labtree.metrics import load_curves_from_dir, load_metrics_from_source
from labtree.models import MetricSpec, ProjectConfig


class ExperimentDiscovery(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.cfg = ProjectConfig(name="Demo", metrics=[
            MetricSpec(key="eval/score", summary_key="final_score", label="Score", primary=True),
        ])

    def write(self, folder, file, data):
        path = self.root / "runs" / folder / file
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(data if isinstance(data, str) else json.dumps(data))

    def curves(self):
        return load_curves_from_dir(self.root, "runs", self.cfg)

    def test_runs_appear_before_a_reading_then_keep_trace_and_summary_separate(self):
        self.write("checkpoint", "config.json", {"hidden_size": 128})
        self.write("new", "args.json", {"seed": 0, "method": "test", "api_key": "private"})
        pending = self.curves()
        self.assertEqual(pending["series"], [])
        self.assertEqual(pending["run_series"], [])
        self.assertEqual(len(pending["runs"]), 1)
        run = pending["runs"][0]
        self.assertEqual((run["status"], run["seed"], run["values"]), ("pending", "0", {}))
        self.assertNotIn("api_key", run["config"])
        self.write("new", "metrics.jsonl", '{"step":5,"eval":{"score":7}}\n{"step":')
        active = self.curves()
        run = active["runs"][0]
        self.assertEqual((run["status"], run["summary"], run["last_step"]), ("partial", {}, 5))
        self.assertEqual(active["run_series"][0]["id"], run["id"])
        self.assertEqual(active["run_series"][0]["seed"], "0")
        self.assertNotIn("seed", active["series"][0])
        self.write("new", "summary.json", {"completed": True, "final_score": 0})
        self.write("old", "summary.json", {"seed": 43, "steps": 8, "final_score": 3})
        self.write("bad", "summary.json", {"status": "failed", "final_score": 9})
        final = self.curves()
        runs = {r["arm"]: r for r in final["runs"]}
        self.assertEqual(runs["bad"]["status"], "failed")
        self.assertEqual(runs["new"]["values"], {"eval/score": 7})
        self.assertEqual(runs["new"]["summary"], {"eval/score": 0})
        self.assertEqual((runs["old"]["seed"], runs["old"]["last_step"]), ("43", 8))
        self.assertEqual([s["arm"] for s in final["series"]], ["new"])
        rows = load_metrics_from_source(self.root, "runs", self.cfg)
        self.assertEqual({r.arm for r in rows}, {"old", "new"})

    def test_a_single_run_or_report_does_not_discover_unrelated_directories(self):
        self.write("selected", "summary.json", {"final_score": 7})
        self.write("selected", "metrics.jsonl", {"step": 1, "eval": {"score": 6}})
        self.write("selected/unrelated", "config.json", {"seed": 42})
        self.write("selected/unrelated", "metrics.jsonl", {"step": 1, "eval": {"score": 3}})
        self.write("selected", "report.json", {"regimes": {}})
        for filename in ("summary.json", "metrics.jsonl"):
            data = load_curves_from_dir(self.root, f"runs/selected/{filename}", self.cfg)
            self.assertEqual([r["id"] for r in data["runs"]], ["runs/selected"])
        report = load_curves_from_dir(self.root, "runs/selected/report.json", self.cfg)
        self.assertEqual(report["runs"], [])
        rows = load_metrics_from_source(self.root, "runs/selected/summary.json", self.cfg)
        self.assertEqual([r.values["eval/score"] for r in rows], [7])

    def test_shared_directory_without_seed_evidence_is_not_a_replication(self):
        for folder, value in [("method/retry", 1), ("method/other", 3), ("method/42", 5)]:
            self.write(folder, "metrics.jsonl", {"step": 4, "eval": {"score": value}})
        curves = self.curves()
        self.assertEqual(len(curves["series"]), 3)
        self.assertEqual(curves["comparisons"], [])

    def test_same_named_runs_with_different_nested_conditions_are_not_averaged(self):
        for seed in (42, 43):
            folder = f"dataset/router/{seed}"
            self.write(folder, "config.json", {"seed": seed, "model": {"layer": 7 if seed == 42 else 9}})
            self.write(folder, "summary.json", {"final_score": seed})
            self.write(folder, "metrics.jsonl", {"step": 1, "eval": {"score": seed}})
        data = self.curves()
        self.assertEqual(len(data["series"]), 2)
        rows = load_metrics_from_source(self.root, "runs", self.cfg)
        self.assertEqual({r.values["eval/score"] for r in rows}, {42, 43})
        self.write("dataset/router/43", "config.json", {"seed": 43, "model": {"layer": 7}})
        self.assertEqual(self.curves()["series"][0]["metrics"]["eval/score"][0]["n"], 2)
        self.write("dataset/router/43", "config.json", {"seed": 42, "model": {"layer": 7}})
        self.assertEqual(len(self.curves()["series"]), 2)

    def test_explicit_summary_path_does_not_use_another_evaluations_score(self):
        self.cfg.metrics[0].summary_key = "greedy/score"
        self.write("old", "summary.json", {"score": 7, "sampled": {"score": 8}})
        self.assertEqual(load_metrics_from_source(self.root, "runs", self.cfg), [])
        self.assertEqual(self.curves()["runs"][0]["summary"], {})

    def trial(self, folder, method, seed, score, *, n=10, **extra):
        self.write(folder, "config.json", {
            "method": method, "seed": seed, "model": "a", "dataset": "x", "output_dir": folder,
            "eval_every": 5, **extra,
        })
        self.write(folder, "summary.json", {"steps": 20, "n": n, "final_score": score})

    def test_match_renamed_runs_by_config_and_compare_only_final_values(self):
        self.trial("old", "a", 42, 0)
        self.trial("totally-different", "a", 43, 7, eval_every=20)
        self.trial("b", "b", 42, 5)
        self.trial("b_s43", "b", 43, 4)
        self.write("b_s43", "metrics.jsonl", {"step": 20, "eval": {"score": 9}})
        data = self.curves()
        self.assertEqual([c["kind"] for c in data["comparisons"]], ["paired", "paired", "reversal"])
        self.assertIn("eval_every", data["comparisons"][-1]["fields"])
        self.assertEqual({r["samples"] for r in data["runs"]}, {10})
        self.trial("b_s43", "b", 43, 4, dataset="y")
        self.assertEqual({c["kind"] for c in self.curves()["comparisons"]}, {"paired", "conditions"})
        self.trial("b", "b", 42, 5, dataset="y")
        self.assertEqual([c["kind"] for c in self.curves()["comparisons"]], ["paired", "paired"])

    def test_equal_seed_means_and_sample_variances_preserve_scaled_final_precision(self):
        self.cfg.metrics[0].scale = 100
        self.cfg.metrics[0].unit = "%"
        self.trial("a42", "a", 42, 0.734375)
        self.trial("a43", "a", 43, 0.7734375, eval_every=20)
        self.trial("b42", "b", 42, 0.8125)
        self.trial("b43", "b", 43, 69.53125)  # Already in percent.
        a, b, reversal = self.curves()["comparisons"]
        self.assertEqual(reversal["kind"], "reversal")
        self.assertEqual(reversal["statistics"], a["statistics"] + b["statistics"])
        for stats, variance in zip(reversal["statistics"], [7.62939453125, 68.66455078125]):
            self.assertEqual((stats["n"], stats["mean"]), (2, 75.390625))
            self.assertEqual(stats["sample_variance"], variance)
            self.assertAlmostEqual(stats["sample_stddev"], variance ** 0.5)

    def test_tiny_rank_reversal_uses_the_matched_summary_path_before_rounding(self):
        self.cfg.metrics[0].summary_key = "greedy/score"
        for i, score in enumerate([12.0001, 12.0003, 12.0002, 12.0002]):
            seed = 42 + i % 2
            name = str(i)
            self.write(name, "config.json", {"method": "a" if i < 2 else "b", "seed": seed})
            self.write(name, "summary.json", {"greedy": {"score": score}, "score": 5})
        reversal = self.curves()["comparisons"][-1]
        self.assertEqual(reversal["kind"], "reversal")
        self.assertAlmostEqual(reversal["statistics"][0]["mean"], 12.0002)
        self.assertGreater(reversal["statistics"][0]["sample_variance"], 0)
        self.assertEqual(reversal["statistics"][1]["sample_variance"], 0)

    def test_project_summary_tracks_archived_versions_and_independent_metric_definitions(self):
        from fastapi.testclient import TestClient

        from labtree.server import create_app
        from labtree.store import LabTreeStore

        self.trial("a1", "a", 42, 0)
        self.trial("a2", "a", 43, 7)
        self.trial("b1", "b", 42, 5)
        self.trial("b2", "b", 43, 4)
        self.write("current", "config.json", {"seed": 44, "method": "c"})
        store = LabTreeStore(self.root)
        store.init(self.cfg)
        store.add_node(node_id="old", title="Prior", metrics_source="runs")
        other = MetricSpec(key="eval/other", summary_key="other", label="Other", primary=True)
        store.add_node(node_id="new", title="Other", metrics_source="runs", metric_specs=[other])
        store.add_node(node_id="latest", title="Latest")
        client = TestClient(create_app(self.root))
        old, new, _ = client.get("/api/state").json()["nodes"]
        self.assertEqual(old["curve_summary"]["reversals"], 1)
        self.assertEqual(new["curve_summary"]["reversals"], 0)
        self.assertEqual(new["curve_summary"]["missing"], 4)
        self.assertEqual(len(old["curve_summary"]["completed_ids"]), 4)
        self.write("current", "summary.json", {"final_score": 2})
        update = client.get("/api/state").json()["nodes"][0]["curve_summary"]
        self.assertEqual(update["completed"], 5)
        self.assertIn("runs/current", update["completed_ids"])

    def test_missing_or_conflicting_evidence_never_produces_a_ranking(self):
        self.trial("a", "method", 42, 7)
        self.trial("b", "method", 43, 0)
        for summary, kind in [
            ({"completed": False}, "incomplete"),
            ({"other_score": 15}, "incomplete"),
            ({"steps": 20, "final_score": 9}, "conditions"),
            ({"steps": 20, "n": 8, "final_score": 9}, "conditions"),
            ({"steps": 8, "n": 10, "final_score": 9}, "conditions"),
            ({"seed": 3, "steps": 20, "n": 10, "final_score": 9}, "conditions"),
        ]:
            with self.subTest(summary=summary):
                self.write("b", "summary.json", summary)
                comparisons = self.curves()["comparisons"]
                self.assertEqual([c["kind"] for c in comparisons], [kind])
                self.assertNotIn("statistics", comparisons[0])
        self.trial("retry", "method", 42, 10)
        self.assertEqual([c["kind"] for c in self.curves()["comparisons"]], ["duplicate"])
