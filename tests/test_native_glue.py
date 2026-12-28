"""The native CLI and browser share one project, without requiring a chat link."""

import json
import os
import unittest
from unittest.mock import patch

from labtree.autonomy import agents, dialogues, goal_chat, observations, scheduler, service
from labtree.cli import main
from labtree.autonomy.schema import Access, Idea, Start
from labtree.autonomy.storage import authorize, database, find, history, record, tasks
from tests import test_cooperation as fixtures


class NativeGlueTest(unittest.TestCase):
    invoke = fixtures.CooperationTest.invoke
    start = fixtures.CooperationTest.start
    project_client = fixtures.CooperationTest.project_client
    advance = fixtures.CooperationTest.advance

    def setUp(self):
        fixtures.CooperationTest.setUp(self)
        self.store.add_node(node_id="v1", title="Baseline")
        self.item = {
            "node": "v1", "kind": "chart", "title": "KL", "summary": "Peak",
            "steps": [28], "facts": ["seed 43"], "observedAt": "2026-12-27T14:23:01Z",
        }
        self.worker = self.enterContext(patch.object(scheduler, "ensure_worker"))

    def publish(self, item, tab="one", status=200):
        response = self.client.put("/api/autonomy/visible", json={"tab": tab, "item": item})
        self.assertEqual(response.status_code, status, response.text)

    def test_transient_project_view(self):
        self.assertEqual(self.invoke("view"), {"view": None})
        self.publish(self.item)
        for change in ({"kind": "sample"}, {"kind": "log"}, {"node": "missing"}, {"facts": ["x" * 32000]}):
            self.publish(self.item | change, status=409)
        self.publish(None, tab="old")
        self.assertEqual(self.invoke("view"), {"view": self.item, "guidance": observations.GUIDANCE})
        self.assertEqual(self.invoke("context")["view"], self.item)
        self.assertEqual(self.invoke("context", "--visible")["observation"], self.item)
        self.assertIsNone(self.invoke("context", "--thread", self.mid, "--visible")["observation"])
        with patch("labtree.autonomy.observations.time.time", return_value=9000000000):
            self.assertEqual(self.invoke("view"), {"view": None})
            self.assertIsNone(self.invoke("context")["view"])
        self.publish(self.item)
        self.publish(None)
        self.assertIsNone(self.invoke("context")["view"])
        with database(self.store, write=False) as db:
            self.assertFalse(tasks(db, self.mid))
            self.assertEqual([e["kind"] for e in history(db, self.mid)], ["start"])
        self.worker.assert_not_called()

    def test_blind_rebuttal_and_live_context(self):
        self.publish(self.item)
        pool = [{"provider": "agy", "model": "test"}]
        self.client.put("/api/autonomy/routing", json={"explore_pool": pool}).raise_for_status()
        args = ("ask", "Find a confound", "--role", "rebut", "--to", "claude", "--blind", "--wait", "0")
        first = self.invoke(*args)
        self.assertTrue(first["pending"])
        self.assertEqual((first["goal"], first["role"], first["provider"]), (self.mid, "rebut", "claude"))
        self.assertNotEqual(self.invoke(*args)["task"], first["task"])
        with database(self.store) as db:
            job = find(db, "tasks", first["task"])
            self.assertEqual(json.loads(job["request"])["context"], "fresh")
            prompt = agents.prompt(self.store, db, job)
            self.assertIn("rebut", prompt)
            self.assertNotIn("Try another mechanism", prompt)
            self.assertNotIn("seed 43", prompt)
            db.execute("UPDATE tasks SET state='running',provider='claude' WHERE id=?", (first["task"],))
        context = self.invoke("context")
        self.assertEqual(context["explore_pool"][0]["model"], "test")
        self.assertEqual([t["id"] for t in context["running"]], [first["task"]])

    def test_bound_view_precedes_project_and_supports_explicit_inputs(self):
        self.publish(self.item)
        self.start(providers=["agy"])
        link = goal_chat.configure(self.store, self.mid, "agy", True)
        selected = self.item | {"steps": [40]}
        with database(self.store) as db:
            observations.publish_visible(self.store, db, self.mid, observations.Visible(
                thread=self.mid, tab="bound", link=link["id"], item=selected,
            ))
            idea = service.apply(self.store, db, self.mid, Idea(text="Test drift"))
        with patch.dict(os.environ, LABTREE_GOAL=self.mid):
            self.assertEqual(self.invoke("view")["view"], selected)
            self.assertEqual(self.invoke("context")["view"], selected)
            self.invoke("ask", "Review", "--to", "agy", "--input", idea, "--view", "--wait", "0")
        with database(self.store, write=False) as db:
            [saved] = history(db, self.mid, "observation")
            self.assertEqual(saved["body"], selected)
            self.assertEqual(tasks(db, self.mid)[0]["request"]["inputs"], [idea, saved["id"]])
        self.assertEqual(self.invoke("view")["view"], self.item)

    def test_native_draw_freezes_project_view_once_for_scoped_cards_only(self):
        self.publish(self.item)
        card = {"exposure": "scoped", "view": "visible"}
        recipe = {"instruction": "Explain", "cards": [card, {"exposure": "blind"}, card]}
        self.invoke("draw", "--goal", self.mid, "--key", "batch", "--spec", json.dumps(recipe), "--wait", "0")
        with database(self.store, write=False) as db:
            [saved] = history(db, self.mid, "observation")
            self.assertEqual([t["request"]["inputs"] for t in tasks(db, self.mid)],
                             [[saved["id"]], [], [saved["id"]]])

    def test_view_retry_uses_original_evidence_and_returns_answer(self):
        self.publish(self.item)
        args = ("ask", "Explain", "--to", "claude", "--role", "review", "--view", "--key", "peak")
        first = self.invoke(*args, "--wait", "0")
        self.publish(None)
        self.assertEqual(self.invoke(*args, "--wait", "0"), first)
        self.assertIn("--key", self.invoke(*args, "--model", "other", fail=True))
        self.worker.assert_called_once()
        with database(self.store) as db:
            [job] = tasks(db, self.mid)
            [view] = history(db, self.mid, "observation")
            self.assertEqual(view["body"], self.item)
            self.assertEqual(job["request"]["context"], "review")
            self.assertEqual(job["request"]["inputs"], [view["id"]])
            evidence = service.apply(self.store, db, self.mid, Idea(text="Check seed"), first["task"])
        self.advance()
        answer = self.invoke(*args)
        self.assertEqual(answer, first | {
            "pending": False, "state": "done", "summary": "fixture public reply", "evidence": [evidence],
        })

    def test_binding_and_goal_selection(self):
        with database(self.store) as db:
            other = service.start(self.store, db, Start(
                goal="Discuss", providers=["codex"], limits={"turns": 1},
                subagent={"rules": {"review": {"provider": "codex", "model": "configured"}}},
            ), discussion=True)
            thread = dialogues.update(self.store, db, None, dialogues.Edit(action="new", goals=[other]))
        args = ("ask", "Review", "--wait", "0")
        self.assertIn("--goal", self.invoke(*args, fail=True))
        with patch.dict(os.environ, LABTREE_GOAL=thread["channel"]):
            result = self.invoke(*args)
            self.assertEqual((result["goal"], result["model"]), (other, "configured"))
            self.assertIn("budget", self.invoke(*args, fail=True))
            self.assertIn("关联", self.invoke(*args, "--goal", self.mid, fail=True))
        edit = self.invoke("ask", "Implement", "--role", "implement", "--goal", self.mid,
                           "--version", "v1", "--to", "codex", "--wait", "0")
        with database(self.store, write=False) as db:
            self.assertTrue(json.loads(find(db, "tasks", edit["task"])["request"])["edit"])
            self.assertEqual(find(db, "missions", other)["state"], "discussion")

    def test_permissions_locks_and_rejected_capture(self):
        args = ("ask", "Check", "--wait", "0")
        self.assertIn("--to", self.invoke(*args, fail=True))
        self.assertIn("--blind", self.invoke(*args, "--blind", "--view", fail=True))
        self.publish(self.item)
        rule = {"provider": "claude", "model": "locked", "effort": "high", "locked": True}
        self.client.put("/api/autonomy/routing", json={"review": rule}).raise_for_status()
        for option, override in (("--to", "agy"), ("--model", "other"), ("--effort", "low")):
            self.assertIn("锁定", self.invoke(*args, "--view", option, override, fail=True))
        authorize(self.store, Access(providers=["codex"], native_agent=True))
        self.assertIn("授权", self.invoke(*args, fail=True))
        authorize(self.store, Access(providers=self.providers, native_agent=False))
        self.assertIn("权限", self.invoke(*args, fail=True))
        authorize(self.store, Access(providers=self.providers, native_agent=True))
        with database(self.store) as db:
            self.assertFalse(history(db, self.mid, "observation"))
            record(db, self.mid, "decision", {"blocking": True, "text": "Pending"})
        self.assertIn("待决定", self.invoke(*args, fail=True))
        self.worker.assert_not_called()

    def test_native_draw_auto_selects_goal_key_and_explore_inherits_providers(self):
        # Fresh native draw works without --goal or --key when one open goal exists
        self.client.put("/api/autonomy/routing", json={"explore_pool": [{"provider": "codex"}]}).raise_for_status()
        batch = self.invoke("draw", "Auto goal draw", "-n", "1", "--wait", "0")
        self.assertEqual(len(batch["cards"]), 1)
        # explore without explicit --provider inherits project authorized providers
        res = self.cli.invoke(
            main,
            ["--repo", str(self.store.root), "explore", "New auto goal", "--mode", "assisted", "--budget", "6 turns"],
        )
        self.assertEqual(res.exit_code, 0, res.output)
        created = res.output.strip().splitlines()[-1]
        with database(self.store, write=False) as db:
            spec = json.loads(find(db, "missions", created)["spec"])
            self.assertEqual(spec["providers"], self.providers)

    def test_explore_pool_routes_single_delegation_and_claude_settings_sync_env_only(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from labtree.autonomy import profiles, routing
        from labtree.autonomy.schema import Dispatch

        cmd = Dispatch(kind="agent", role="explore", instruction="Study repo", provider="codex")
        rules = {"explore_pool": [{"provider": "agy", "model": "m1"}, {"provider": "codex", "model": "m2", "effort": "high"}]}
        self.assertTrue(routing.resolve(cmd, rules, operator=False))
        self.assertEqual((cmd.provider, cmd.model, cmd.effort), ("codex", "m2", "high"))

        with TemporaryDirectory() as tmp:
            src = Path(tmp) / "src.json"
            dst = Path(tmp) / "dst.json"
            src.write_text(json.dumps({"env": {"ANTHROPIC_BASE_URL": "https://example.test"}, "hooks": {"bad": True}}))
            profiles._claude_settings(src, dst)
            copied = json.loads(dst.read_text())
            self.assertEqual(copied, {"env": {"ANTHROPIC_BASE_URL": "https://example.test"}})

    def test_live_activity_streams_safe_tool_labels(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from labtree.autonomy import agy_acp, live

        label = agy_acp._tool_summary({
            "title": "Run command",
            "rawInput": {"CommandLine": "SECRET=abc python3 /abs/path/build_diag.py --flag"},
        })
        self.assertIn("build_diag.py", label)
        self.assertNotIn("SECRET", label)
        self.assertNotIn("abc", label)

        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            turn = live.Turn(folder, 100.0)
            turn.accept("tool", label, at=105.0)
            turn.accept("status", "写入 decoupled_decoder.py", at=112.0)
            turn.flush()
            saved = json.loads((folder / "public.json").read_text())
            self.assertEqual(saved["tools"], 1)
            self.assertEqual(saved["activity"], "写入 decoupled_decoder.py")
            self.assertEqual([s["label"] for s in saved["steps"]], [label, "写入 decoupled_decoder.py"])



