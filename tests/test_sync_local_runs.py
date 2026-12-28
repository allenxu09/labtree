import json
import tempfile
import unittest
from pathlib import Path

from examples.sync_local_runs import sync_local_runs


class LocalRunSync(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.src = self.root / "source"
        self.dst = self.root / "mirror"
        self.state = self.root / "state.json"
        self.src.mkdir()
        self.dst.mkdir()

    def sync(self, **kwargs):
        return sync_local_runs(self.src, self.dst, self.state, **kwargs)

    def run_dir(self, name):
        path = self.src / name
        path.mkdir()
        (path / "config.json").write_text(json.dumps({"method": "a", "seed": 42, "steps": 2}))
        return path

    def test_ignore_history_then_append_only_complete_rows_and_seal_the_final(self):
        self.run_dir("old")
        remote = self.dst / "remote-only"
        remote.mkdir()
        self.assertEqual(self.sync(init=True, dry_run=True)["baseline"], 1)
        self.assertFalse(self.state.exists())
        self.sync(init=True)
        remote.rmdir()
        self.run_dir("remote-only")
        new = self.run_dir("new")
        (new / "other.log").write_text("not part of the experiment")
        nested = new / "nested"
        nested.mkdir()
        (nested / "config.json").write_text('{"seed":1}')
        self.assertEqual(self.sync(dry_run=True)["added"], ["new"])
        self.assertFalse(any(self.dst.iterdir()))
        self.assertEqual(self.sync()["added"], ["new"])
        copied = self.dst / "new"
        self.assertEqual([p.name for p in copied.iterdir()], ["config.json"])
        first = '{"step":1}\n'
        (new / "metrics.jsonl").write_text(first + '{"step":')
        self.assertEqual(self.sync()["updated"], ["new"])
        self.assertEqual((copied / "metrics.jsonl").read_text(), first)
        (new / "metrics.jsonl").write_text(first + '{"step":2}\n')
        (new / "summary.json").write_text('{"seed":42,"completed":true}')
        self.assertEqual(self.sync()["updated"], ["new"])
        self.assertEqual({p.name for p in copied.iterdir()}, {"config.json", "metrics.jsonl", "summary.json"})
        (new / "summary.json").write_text('{"changed":true}')
        self.assertEqual(self.sync()["updated"], [])
        self.assertNotIn("changed", (copied / "summary.json").read_text())
        self.assertFalse((self.dst / "old").exists())
        self.assertFalse((self.dst / "remote-only").exists())
        from labtree.metrics import load_curves_from_dir
        from labtree.models import ProjectConfig
        runs = load_curves_from_dir(self.root.resolve(), "mirror", ProjectConfig(name="test"))["runs"]
        self.assertEqual([(r["arm"], r["completed"], r["last_step"]) for r in runs], [("new", True, 2)])

    def test_ignore_other_owners_and_reject_changes_to_an_existing_prefix(self):
        self.sync(init=True)
        self.run_dir("remote")
        self.run_dir("existing")
        (self.dst / "existing").mkdir()
        (self.dst / "existing" / "config.json").write_text("original")
        local = self.run_dir("local")
        (local / "metrics.jsonl").write_text('{"step":1}\n')
        self.assertEqual(self.sync(exclude=["remote"])["added"], ["local"])
        (local / "metrics.jsonl").write_text('{"step":2}\n')
        self.assertIn("local", self.sync()["skipped"])
        (self.dst / "local" / "metrics.jsonl").write_text("user")
        self.assertIn("local", self.sync()["skipped"])
        self.assertEqual((self.dst / "local" / "metrics.jsonl").read_text(), "user")
        self.assertFalse((self.dst / "remote").exists())
        self.assertEqual((self.dst / "existing" / "config.json").read_text(), "original")

    def test_no_link_traversal_invalid_final_or_directory_replacement(self):
        self.sync(init=True)
        private = self.root / "private"
        private.mkdir()
        (private / "config.json").write_text('{"seed":1}')
        (self.src / "linked").symlink_to(private, target_is_directory=True)
        (self.run_dir("file") / "metrics.jsonl").symlink_to(private / "config.json")
        (self.run_dir("hard") / "metrics.jsonl").hardlink_to(private / "config.json")
        (self.dst / "other").symlink_to(private, target_is_directory=True)
        self.run_dir("other")
        partial = self.run_dir("mismatch")
        (partial / "summary.json").write_text('{"completed":true,"seed":8}')
        early = self.run_dir("early")
        (early / "metrics.jsonl").write_text('{"step":1}\n')
        (early / "summary.json").write_text('{"completed":true}')
        result = self.sync()
        self.assertEqual(set(result["skipped"]), {"file", "hard", "mismatch", "early"})
        self.assertEqual(result["added"], [])
        self.assertEqual((private / "config.json").read_text(), '{"seed":1}')
        self.dst.rename(self.root / "previous")
        self.dst.mkdir()
        with self.assertRaisesRegex(ValueError, "changed"):
            self.sync()
