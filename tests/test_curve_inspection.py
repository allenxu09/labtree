import json
import tempfile
import unittest
from pathlib import Path

from click.testing import CliRunner

from labtree.cli import main
from labtree.models import MetricSpec, ProjectConfig
from labtree.store import LabTreeStore


class CurveInspection(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.store = LabTreeStore(self.root)
        self.store.init(ProjectConfig(name="Test", metrics=[
            MetricSpec(key="eval/score", summary_key="score", label="Score", primary=True, unit="%", scale=100),
        ]))
        self.store.add_node(node_id="v1", title="Test", metrics_source="runs")
        for name, seed, lr in [("a", 42, 0.1), ("a", 43, 0.1), ("b", 43, 0.2)]:
            run = self.root / "runs" / "dataset" / name / str(seed)
            run.mkdir(parents=True)
            (run / "config.json").write_text(json.dumps({
                "seed": seed, "arm": name, "optimizer": {"lr": lr}, "shared": 2,
                "secret": "PRIVATE", "access_token": "PRIVATE", "command": "PRIVATE", "api_key": 123 if name == "a" else 456,
                "model": "/PRIVATE/model", "dataset_path": "/PRIVATE/folder",
            }))
            (run / "metrics.jsonl").write_text("\n".join(json.dumps({
                "step": step, "eval": {"score": (seed - 40) / 7}, "loss": step / 7,
            }) for step in range(21, 36)))
            (run / "summary.json").write_text(json.dumps({"score": 0.75 if name == "a" else 0.5}))

    def invoke(self, *arguments, error=False):
        result = CliRunner().invoke(main, ["--repo", str(self.root), *arguments])
        self.assertNotIn("PRIVATE", result.output)
        if error:
            self.assertNotEqual(result.exit_code, 0)
            return result.output
        self.assertEqual(result.exit_code, 0, result.output)
        return json.loads(result.output)

    def test_grouped_default_single_seed_raw_and_inclusive_steps(self):
        grouped = self.invoke("curves", "v1", "--metric", "eval/score", "--run", "dataset/a")
        self.assertEqual(grouped["mode"], "grouped")
        self.assertEqual(grouped["units"], {"eval/score": "%"})
        self.assertEqual(len(grouped["series"]), 1)
        points = grouped["series"][0]["metrics"]["eval/score"]
        self.assertEqual((len(points), points[-1]["n"]), (10, 2))
        raw = self.invoke("curves", "v1", "--run", "a", "--run", "dataset/b", "--seed", "43",
                          "--metric", "eval/score", "--steps", "23:34", "--raw")
        self.assertEqual([r["seed"] for r in raw["series"]], ["43", "43"])
        self.assertEqual(raw["units"], {"eval/score": "ratio"})
        self.assertEqual(raw["display_scale"], {"eval/score": 100})
        points = raw["series"][0]["metrics"]["eval/score"]
        self.assertEqual([p["step"] for p in points], list(range(23, 35)))
        self.assertEqual(points[0]["value"], 3 / 7)
        single = self.invoke("curves", "v1", "--run", "runs/dataset/a/42", "--steps", "28", "--metric", "loss")
        self.assertEqual(single["mode"], "seeds")
        self.assertEqual(single["series"][0]["metrics"], {"loss": [{"step": 28, "value": 4, "n": 1}]})

    def test_failed_filter_never_falls_back_to_all_curves(self):
        for invalid in [
            ("--metric", "missing"), ("--run", "unknown"), ("--seed", "4"), ("--steps", "35:24"),
            ("--run", "a", "--run", "runs/dataset/a/43"), ("--run", "runs/dataset/a/42", "--seed", "43"),
        ]:
            with self.subTest(invalid=invalid):
                output = self.invoke("curves", "v1", *invalid, error=True)
                self.assertNotIn('"series"', output)

    def test_compare_requires_unique_runs_and_unique_version_and_omits_sensitive_parameters(self):
        self.invoke("compare", "a", "b", error=True)
        args = ("compare", "runs/dataset/a/43", "b", "--diff-only")
        result = self.invoke(*args)
        self.assertEqual(result["parameters"], {"arm": ["a", "b"], "optimizer/lr": [0.1, 0.2]})
        self.assertEqual(result["final"], {"eval/score": [75, 50]})
        self.assertEqual(result["details"], {})
        self.store.add_node(node_id="v2", title="Other", metrics_source="runs")
        self.assertIn("--version", self.invoke(*args, error=True))
        result = self.invoke("compare", "runs/dataset/a/43", "b", "--version", "v1")
        self.assertNotIn("api_key", result["parameters"])
        self.assertEqual(result["parameters"]["shared"], [2, 2])
