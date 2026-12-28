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
        self.root = Path(tmp.name)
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
