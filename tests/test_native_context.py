"""Start a new local agent without launching a provider or importing other conversations."""

import json
import os
import shlex
import unittest
from unittest.mock import patch

from click.testing import CliRunner

from labtree.autonomy import (
    dialogues,
    goal_chat,
    intro,
    observations,
    scheduler,
    service,
)
from labtree.autonomy.schema import Access, Dispatch, Start
from labtree.autonomy.storage import authorize, database, history, record, tasks
from labtree.cli import main
from tests import test_autonomy as fixtures


class NativeContextTest(unittest.TestCase):
    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        authorize(self.store, Access(providers=["agy", "codex"], native_agent=True))
        self.store.add_node(node_id="v1", title="First")
        with database(self.store) as db:
            self.goal = service.start(
                self.store,
                db,
                Start(
                    goal="mechanism",
                    providers=["agy", "codex"],
                    limits={"turns": 3},
                    subagent={
                        "rules": {"review": {"provider": "codex", "locked": True}}
                    },
                ),
                discussion=True,
            )
            self.other = service.start(
                self.store,
                db,
                Start(goal="contrast", providers=["agy"]),
                discussion=True,
            )
            self.thread = dialogues.update(
                self.store,
                db,
                None,
                dialogues.Edit(
                    action="new",
                    goals=[self.goal],
                    provider="agy",
                ),
            )
            record(db, self.thread["channel"], "lead", {"text": "private question"})
            self.job = service.apply(
                self.store,
                db,
                self.goal,
                Dispatch(kind="agent", role="review", instruction="private task"),
            )

    def test_start_and_select_without_leaking_or_mutating(self):
        def counts():
            with database(self.store, write=False) as db:
                return [
                    (len(tasks(db, mid)), len(history(db, mid)))
                    for mid in [self.goal, self.other, self.thread["channel"]]
                ]

        initial = counts()
        result = CliRunner().invoke(main, ["--repo", str(self.store.root), "context"])
        self.assertEqual(result.exit_code, 0, result.output)
        first = json.loads(result.output)
        self.assertNotIn("private question", result.output)
        self.assertNotIn("private task", result.output)
        self.assertNotIn("LABTREE_GOAL", first["cli"])
        self.assertEqual(len(first["goals"]), 2)
        self.assertEqual(first["version"]["id"], "v1")
        data = intro.context(self.store, thread=self.thread["id"], visible=True)
        self.assertIsNone(data["observation"])
        self.assertEqual(len(data["goals"]), 1)
        self.assertIn(
            "LABTREE_GOAL=" + self.thread["channel"], shlex.split(data["cli"])
        )
        detail = data["goals"][0]
        self.assertEqual(detail["remaining_turns"], 2)
        self.assertTrue(detail["worker_rules"]["review"]["locked"])
        self.assertEqual(detail["open_tasks"][0]["id"], self.job)
        self.assertEqual(detail["open_tasks"][0]["provider"], "codex")
        self.assertEqual(detail["open_tasks"][0]["role"], "review")
        self.assertEqual(data["agent"]["provider"], "agy")
        self.assertGreater(data["cursor"], 0)
        self.assertNotIn("private question", json.dumps(data))
        self.assertNotIn("private task", json.dumps(data))
        self.assertEqual(initial, counts())

    def test_bound_session_cannot_switch_or_reuse_a_stale_segment(self):
        with patch.dict(os.environ, LABTREE_GOAL=self.thread["channel"]):
            with self.assertRaises(ValueError):
                intro.context(self.store, thread=self.other)
            with database(self.store) as db:
                changed = dialogues.update(
                    self.store, db, self.thread["id"], dialogues.Edit(action="clear")
                )
            with self.assertRaises(ValueError):
                intro.context(self.store)
        self.assertEqual(
            intro.context(self.store, thread=self.thread["id"])["channel"],
            changed["channel"],
        )
        with (
            patch.dict(os.environ, LABTREE_TASK=self.job),
            self.assertRaises(ValueError),
        ):
            intro.context(self.store)

    def test_external_agent_uses_only_the_current_shared_view_for_a_draw(self):
        channel = self.thread["channel"]
        with patch.object(goal_chat.shutil, "which", return_value="/fixture/agy"):
            link = goal_chat.configure(self.store, channel, "agy", True)
        view = observations.Visible(
            thread=self.thread["id"],
            tab="one",
            link=link["id"],
            item={
                "node": "v1",
                "kind": "chart",
                "title": "KL",
                "summary": "Step 28",
                "steps": [28],
                "facts": ["seed 43"],
                "observedAt": "2026-12-27T14:23:01Z",
            },
        )
        with database(self.store) as db:
            observations.publish_visible(self.store, db, channel, view)
        project = intro.context(self.store)
        sharing = [t["id"] for t in project["threads"] if t.get("shares_view")]
        self.assertEqual(sharing, [self.thread["id"]])
        self.assertNotIn("seed 43", json.dumps(project))
        args = [
            "--repo",
            str(self.store.root),
            "draw",
            "explain",
            "-n",
            "1",
            "--view",
            "visible",
            "--wait",
            "0",
            "--key",
        ]
        with (
            patch.dict(os.environ, LABTREE_GOAL=channel),
            patch.object(scheduler, "ensure_worker") as worker,
        ):
            result = CliRunner().invoke(main, [*args, "first"])
            self.assertEqual(result.exit_code, 0, result.output)
            observations.drop_visible(self.store, channel)
            stale = CliRunner().invoke(main, [*args, "second"])
            self.assertNotEqual(stale.exit_code, 0)
            self.assertIn("没有正在共享", stale.output)
            self.assertEqual(
                CliRunner().invoke(main, [*args, "first"]).output, result.output
            )
            worker.assert_called_once()
        with database(self.store, write=False) as db:
            self.assertEqual(len(history(db, self.goal, "observation")), 1)
            self.assertEqual(observations.current(db, self.goal)["steps"], [28])

    def test_global_skill_finds_import_from_a_clean_native_session(self):
        import subprocess
        import sys

        source = self.root / "research root"
        (source / ".labtree").mkdir(parents=True)
        work = source / "experiments"
        work.mkdir()
        (self.store.dir / "legacy.json").write_text(
            json.dumps(
                {
                    "source": str(source),
                    "mode": "import",
                    "revision": "one",
                    "created_at": "today",
                }
            )
        )
        args = [
            "--repo",
            str(self.store.root),
            "install-skill",
            "--target",
            "all",
            "--link-project",
            "--also-from",
        ]
        with patch.dict(os.environ, HOME=str(self.root)):
            wrong = CliRunner().invoke(main, [*args, str(work)])
            self.assertNotEqual(wrong.exit_code, 0)
            result = CliRunner().invoke(main, [*args, str(source)])
            self.assertEqual(result.exit_code, 0, result.output)

        def open_context(folder, cwd, *extra):
            installed = self.root / folder / "skills" / "labtree"
            return subprocess.run(
                [sys.executable, "-I", str(installed / "scripts/context.py"), *extra],
                env={"HOME": str(self.root), "PATH": "/usr/bin:/bin"},
                cwd=cwd,
                text=True,
                check=False,
                capture_output=True,
                timeout=10,
            )

        for folder in [".agents", ".gemini/config", ".codex", ".claude"]:
            first = open_context(folder, work)
            self.assertEqual(first.returncode, 0, first.stderr)
            data = json.loads(first.stdout)
            self.assertEqual(data["workspace"], str(self.store.root))
            self.assertIn(self.goal, [g["id"] for g in data["goals"]])
        detail = open_context(".agents", self.store.root, "--thread", self.thread["id"])
        self.assertEqual(json.loads(detail.stdout)["channel"], self.thread["channel"])
        self.assertEqual(list((source / ".labtree").iterdir()), [])
        other = self.root / "unrelated"
        (other / ".labtree").mkdir(parents=True)
        self.assertFalse(json.loads(open_context(".agents", other).stdout)["linked"])
        (source / ".labtree").rename(source / ".before")
        (source / ".labtree").mkdir()
        self.assertNotEqual(open_context(".agents", work).returncode, 0)
