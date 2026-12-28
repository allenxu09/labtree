"""Conversation-led sampling. Only synthetic CLI providers are visible here."""

import json
import os
import unittest
from unittest.mock import patch

from click.testing import CliRunner

from labtree.autonomy import (
    agents,
    cooperation,
    dialogues,
    observations,
    routing,
    runner,
    scheduler,
    service,
)
from labtree.autonomy.schema import Access, Budget, Lead, Start
from labtree.autonomy.storage import (
    authorize,
    database,
    find,
    history,
    mission,
    record,
    tasks,
)
from labtree.cli import main
from tests import test_autonomy as fixtures


class ConversationDrawTest(unittest.TestCase):
    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        self.store.add_node(node_id="v7", title="GRAZE")
        authorize(self.store, Access(providers=["agy", "codex"], native_agent=True))
        with database(self.store) as db:
            self.mid = service.start(
                self.store,
                db,
                Start(
                    goal="private goal",
                    providers=["agy", "codex"],
                    limits=Budget(turns=5, runs=0),
                    subagent={
                        "rules": {
                            "explore": {
                                "provider": "codex",
                                "model": "chosen",
                                "locked": True,
                            }
                        }
                    },
                ),
                discussion=True,
            )
            self.thread = dialogues.update(
                self.store,
                db,
                None,
                dialogues.Edit(
                    action="new",
                    goals=[self.mid],
                    provider="agy",
                    model="neon",
                    effort="high",
                ),
            )
            self.channel = self.thread["channel"]
            self.view = observations.capture(
                self.store,
                db,
                self.channel,
                observations.Capture(
                    thread=self.thread["id"],
                    item={
                        "kind": "chart",
                        "node": "v7",
                        "title": "底座偏移",
                        "summary": "Step 28",
                        "facts": ["KL 0.063844 · seed 43"],
                        "observedAt": "2026-12-27T04:03:00Z",
                    },
                ),
            )
            record(db, self.channel, "message", {"text": "private opinion"})
            self.ask(db, "针对这个尖峰抽两张卡，只要假设，别跑实验")
        worker = patch.object(scheduler, "ensure_worker")
        self.worker = worker.start()
        self.addCleanup(worker.stop)

    def ask(self, db, text):
        request = service.ask_lead(
            self.store,
            db,
            self.channel,
            Lead(
                thread=self.thread["id"],
                intent="discuss",
                text=text,
                after_completion=True,
                observation=self.view,
            ),
        )
        self.lead = db.execute(
            "SELECT id FROM tasks WHERE origin=?", (request,)
        ).fetchone()[0]
        db.execute(
            "UPDATE tasks SET state='running',provider='agy' WHERE id=?", (self.lead,)
        )

    def invoke(self, *args, fail=False, terminal=False):
        with patch.dict(
            os.environ,
            LABTREE_GOAL=self.channel,
            LABTREE_TASK="" if terminal else self.lead,
        ):
            result = CliRunner().invoke(
                main, ["--repo", str(self.store.root), "draw", *args]
            )
        if fail:
            self.assertNotEqual(result.exit_code, 0)
            return result.output
        self.assertEqual(result.exit_code, 0, result.output or repr(result.exception))
        return json.loads(result.output)

    def test_owned_batch_shares_only_selected_facts_and_returns_stable_order(self):
        args = (
            "解释更新尖峰",
            "-n",
            "2",
            "--view",
            self.view,
            "--lens",
            "数据",
            "--lens",
            "优化",
            "--wait",
            "0",
        )
        batch = self.invoke(*args)
        self.assertEqual([i["perspective"] for i in batch["cards"]], ["数据", "优化"])
        self.assertEqual(self.invoke(*args)["sample"], batch["sample"])
        self.worker.assert_called_once()
        self.assertIn(
            "本轮已抽过卡", self.invoke("重复提交", "--key", "other", fail=True)
        )
        with database(self.store) as db:
            self.assertEqual(mission(db, self.mid)[0]["state"], "discussion")
            self.assertEqual(len(tasks(db, self.mid)), 2)
            self.assertEqual(len(history(db, self.mid, "observation")), 1)
            self.assertEqual(
                history(db, self.channel, "sample_card")[0]["body"]["work"],
                batch["work"],
            )
            for i in batch["cards"]:
                self.assertEqual((i["provider"], i["model"]), ("codex", "chosen"))
                job = find(db, "tasks", i["task"])
                prompt = agents.prompt(self.store, db, job)
                self.assertIn("0.063844", prompt)
                self.assertNotIn("private", prompt)
                self.assertEqual(
                    cooperation.assignment(db, job["id"])["turn"], self.lead
                )
                self.assertEqual(json.loads(job["request"])["context"], "review")
        for i in reversed(batch["cards"]):
            with database(self.store, write=False) as db:
                job = find(db, "tasks", i["task"])
            runner.finish(
                self.store,
                job,
                0,
                i["perspective"],
                answer={
                    "summary": i["perspective"],
                    "actions": [
                        {"op": "sample", "instruction": "nested"},
                        {"op": "idea", "text": i["perspective"], "probe": "按步比较"},
                        {"op": "idea", "text": "duplicate"},
                    ],
                },
            )
        result = self.invoke(*args)
        self.assertFalse(result["pending"])
        self.assertIn("按步比较", result["cards"][0]["summary"])
        self.assertEqual([i["idea"]["text"] for i in result["cards"]], ["数据", "优化"])
        with database(self.store, write=False) as db:
            self.assertEqual(len(tasks(db, self.mid)), 2)
            self.assertEqual(len(history(db, self.mid, "idea")), 2)
            self.assertEqual(
                [e["body"]["card"] for e in cooperation.inbox(db, self.channel)], [2, 1]
            )
            ref = history(db, self.mid, "idea")[0]["body"]["sources"][0]
            self.assertEqual(
                observations.resolve(db, self.mid, ref)["refs"], [self.view]
            )

    def test_blind_no_history_no_partial_dispatch_and_scope_checks(self):
        self.assertIn("Not enough", self.invoke("盲抽", "-n", "6", fail=True))
        self.assertIn("关联", self.invoke("无关", "--goal", "mission-other", fail=True))
        self.assertIn("本次提问", self.invoke("其他视图", "--view", "other", fail=True))
        self.worker.assert_not_called()
        batch = self.invoke("探索新机制", "--wait", "0")
        with database(self.store, write=False) as db:
            self.assertEqual(len(tasks(db, self.mid)), 3)
            self.assertFalse(history(db, self.mid, "observation"))
            job = find(db, "tasks", batch["cards"][0]["task"])
            text = agents.prompt(self.store, db, job)
            self.assertNotIn("0.063844", text)
            self.assertNotIn("private", text)
            self.assertEqual(json.loads(job["request"])["context"], "fresh")

    def test_explicit_tools_for_one_batch_respect_locks_and_project_scope(self):
        with database(self.store) as db:
            self.ask(db, "这次让 agy 抽三张，先别跑实验")
        self.assertIn("已锁定", self.invoke("三个方案", fail=True))
        self.worker.assert_not_called()
        with database(self.store) as db:
            self.mid = service.start(
                self.store,
                db,
                Start(
                    goal="other",
                    providers=["agy", "codex"],
                    models={"agy": "carbon", "codex": "worker"},
                ),
                discussion=True,
            )
            self.thread = dialogues.update(
                self.store,
                db,
                None,
                dialogues.Edit(
                    action="new",
                    goals=[self.mid],
                    provider="agy",
                    model="neon",
                    effort="high",
                ),
            )
            self.channel = self.thread["channel"]
            self.view = None
            self.ask(db, "让 Codex 和 agy 各抽两个假设")
        self.assertIn("数量不足", self.invoke("解释", "-n", "1", fail=True))
        cards = self.invoke("解释", "-n", "4", "--wait", "0")["cards"]
        self.assertEqual([c["model"] for c in cards], ["worker", "neon"] * 2)
        self.assertFalse(routing.draw_team("比如让 Codex 和 agy 各抽两张"))
        self.assertFalse(routing.draw_team("别让 Codex 和 agy 各抽两张"))
        with database(self.store) as db:
            self.ask(db, "再抽一张")
        self.assertEqual(
            self.invoke("解释", "-n", "1", "--wait", "0")["cards"][0]["model"], "neon"
        )

    def test_explicit_opt_out_and_blind_request_override_a_bad_tool_call(self):
        for text in (
            "抽卡怎么用？",
            "先别抽卡",
            "只解释一下，别调用子 Agent",
            "do not draw yet",
        ):
            with database(self.store) as db:
                self.ask(db, text)
            self.assertIn("未发起抽卡", self.invoke("解释", "--wait", "0", fail=True))
        with database(self.store) as db:
            self.ask(db, "再盲抽两个，不带刚才那张图")
        self.assertIn("盲抽", self.invoke("解释", "--view", self.view, fail=True))
        self.worker.assert_not_called()

    def test_a_summary_without_an_idea_is_not_counted_as_a_card(self):
        result = self.invoke("解释", "-n", "1", "--wait", "0")
        with database(self.store, write=False) as db:
            job = find(db, "tasks", result["cards"][0]["task"])
        runner.finish(self.store, job, 0, "没有思路", answer={"summary": "没有思路"})
        result = self.invoke("解释", "-n", "1", "--wait", "0")
        self.assertEqual(result["cards"][0]["state"], "failed")
        self.assertNotIn("idea", result["cards"][0])

    def test_native_terminal_uses_current_model_and_reuses_key(self):
        with database(self.store) as db:
            self.channel = service.project_chat(
                self.store,
                db,
                Start(
                    goal="project",
                    providers=["agy"],
                    models={"agy": "neon"},
                    efforts={"agy": "high"},
                    limits=Budget(parallel=1, runs=0),
                ),
            )
        args = ("盲抽一个方向", "-n", "1", "--key", "one", "--wait", "0")
        result = self.invoke(*args, terminal=True)
        self.assertEqual(self.invoke(*args, terminal=True)["sample"], result["sample"])
        card = result["cards"][0]
        self.assertEqual(
            [card[k] for k in ("provider", "model", "effort")], ["agy", "neon", "high"]
        )
        with database(self.store, write=False) as db:
            self.assertEqual(len(tasks(db, self.channel)), 1)
            self.assertEqual(mission(db, self.channel)[0]["state"], "discussion")
