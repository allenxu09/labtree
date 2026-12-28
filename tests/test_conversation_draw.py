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
from labtree.autonomy.schema import Access, Budget, Change, Idea, Lead, Start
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

    def invoke(self, *args, fail=False, terminal=False, stdin=None):
        with patch.dict(
            os.environ,
            LABTREE_GOAL=self.channel,
            LABTREE_TASK="" if terminal else self.lead,
        ):
            result = CliRunner().invoke(
                main, ["--repo", str(self.store.root), "draw", *args], input=stdin
            )
        if fail:
            self.assertNotEqual(result.exit_code, 0)
            return result.output
        self.assertEqual(result.exit_code, 0, result.output or repr(result.exception))
        return json.loads(result.stdout)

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
            "--key", self.invoke("重复提交", fail=True)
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

    def test_mixed_recipe_isolates_prompts_and_copies_visible_observation_once(self):
        pool = [
            {"provider": "codex", "model": "first", "effort": "high"},
            {"provider": "agy", "model": "second", "effort": "low"},
            {"provider": "codex", "model": "third", "effort": "medium"},
        ]
        with database(self.store) as db:
            service.apply(self.store, db, self.mid, Change(reason="set pool", subagent={"explore_pool": pool}))
            service.apply(self.store, db, self.mid, Idea(text="prior solution"))
        cards = [
            {"exposure": "blind", "strategy": "第一性原理", "prompt": "clean slate", "perspective": "cost"},
            {"exposure": "scoped", "strategy": "解释尖峰", "prompt": "explain peak", "view": "visible"},
            {"exposure": "context", "strategy": "反共识", "prompt": "challenge history"},
            {"exposure": "scoped", "strategy": "检查测量", "prompt": "check units", "view": self.view,
             "provider": "codex", "model": "first"},
        ]
        recipe = json.dumps({"method": "异构抽卡", "cards": cards})
        batch = self.invoke("--spec", recipe, "--wait", "0")
        with database(self.store, write=False) as db:
            self.assertEqual(len(history(db, self.mid, "observation")), 1)
            saved = history(db, self.mid, "sample")[0]["body"]
            self.assertEqual(saved["method"], "异构抽卡")
            self.assertEqual(history(db, self.channel, "sample_card")[0]["body"]["members"], saved["members"])
            for card, result, route in zip(cards, batch["cards"], pool + pool[:1], strict=True):
                for k in ("exposure", "strategy"):
                    self.assertEqual(result[k], card[k])
                self.assertEqual({k: result[k] for k in route}, route)
                task = find(db, "tasks", result["task"])
                req = json.loads(task["request"])
                mode = {"blind": "fresh", "scoped": "review", "context": "full"}[card["exposure"]]
                self.assertEqual(req["context"], mode)
                self.assertEqual(req["inputs"], saved["inputs"] if mode == "review" else [])
                text = agents.prompt(self.store, db, task)
                self.assertIn(card["prompt"], text)
                for other in cards:
                    if other != card:
                        self.assertNotIn(other["prompt"], text)
                self.assertEqual("0.063844" in text, mode == "review")
                self.assertEqual("private goal" in text, mode == "full")
                self.assertEqual("prior solution" in text, mode == "full")
                self.assertEqual("Perspective: cost" in text, mode == "fresh")

    def test_project_pool_permissions_locks_and_turn_override(self):
        client = fixtures.AutonomyTest.project_client(self)
        endpoint = "/api/autonomy/routing"
        pool = [{"provider": "agy", "model": "red"}, {"provider": "codex", "model": "blue", "effort": "low"}]
        self.assertEqual(client.put(endpoint, json={"explore_pool": [{"provider": "claude"}]}).status_code, 409)
        response = client.put(endpoint, json={"explore_pool": pool})
        self.assertEqual(response.status_code, 200, response.text)

        def request(**fields):
            return ("--spec", json.dumps({"cards": [{"prompt": "idea", **fields}]}), "--wait", "0")

        self.assertIn("锁定", self.invoke(*request(provider="agy"), fail=True))
        self.assertEqual(self.invoke(*request())["cards"][0]["model"], "chosen")
        with database(self.store) as db:
            service.apply(self.store, db, self.mid, Change(reason="unlock", subagent={}))
        for choice in ({"model": "chosen"}, {"provider": "codex", "effort": "high"}, {"provider": "claude"}):
            self.assertIn("模型池", self.invoke(*request(**choice), "--key", "mix", fail=True))
        cards = self.invoke("draw", "-n", "2", "--key", "mix", "--wait", "0")["cards"]
        self.assertEqual([c["model"] for c in cards], ["red", "blue"])
        with database(self.store) as db:
            self.ask(db, "这次让 agy 抽一张")
        self.assertEqual(self.invoke(*request())["cards"][0]["model"], "neon")
        with database(self.store) as db:
            self.ask(db, "再补一张")
            service.apply(self.store, db, self.mid, Change(reason="restrict", providers=["codex"]))
        self.assertIn("未授权", self.invoke(*request(provider="agy"), fail=True))

    def test_same_turn_distinct_keys_and_exact_retry_across_spec_sources(self):
        spec = json.dumps({"instruction": "shared", "cards": [{"strategy": "gap"}, {"prompt": "different"}]})
        path = self.store.root / "recipe.json"
        path.write_text(spec)
        first = self.invoke("--spec", str(path), "--key", "gap", "--wait", "0")
        retry = self.invoke("--spec", "-", "--key", "gap", "--wait", "0", stdin=spec)
        self.assertEqual(first, retry)
        changed = spec.replace("different", "combine")
        self.assertIn("--key", self.invoke("--spec", changed, "--key", "gap", fail=True))
        second = self.invoke("--spec", changed, "--key", "fusion", "--wait", "0")
        self.assertNotEqual(first["sample"], second["sample"])
        self.assertIn("Not enough", self.invoke("--spec", spec, "--key", "more", fail=True))
        self.assertEqual(self.worker.call_count, 2)
        with database(self.store, write=False) as db:
            self.assertEqual([t["request"]["instruction"] for t in tasks(db, self.mid)],
                             ["shared", "different", "shared", "combine"])

    def test_intent_is_not_inferred_from_a_substring(self):
        with database(self.store) as db:
            self.ask(db, "上轮说过「先别抽卡」。现在请抽两张，一张盲抽，一张带观察。")
        spec = {"instruction": "question", "cards": [{"exposure": "blind"}, {"exposure": "scoped", "view": self.view}]}
        batch = self.invoke("--spec", json.dumps(spec), "--wait", "0")
        self.assertEqual([c["exposure"] for c in batch["cards"]], ["blind", "scoped"])

    def test_invalid_spec_never_dispatches_partial_batch(self):
        for card in ({"exposure": "blind", "view": self.view, "prompt": "bad"},
                     {"exposure": "scoped", "view": "other", "prompt": "bad"}, {}):
            spec = {"cards": [{"prompt": "ok"}, card]}
            self.invoke("--spec", json.dumps(spec), "--wait", "0", fail=True)
        self.worker.assert_not_called()
        with database(self.store, write=False) as db:
            self.assertFalse(tasks(db, self.mid))

    def test_native_visible_is_frozen_once_for_all_scoped_cards_and_retries(self):
        spec = {"instruction": "explain", "cards": [{"exposure": "scoped", "view": "visible"}] * 2}
        args = ("--spec", json.dumps(spec), "--key", "shared", "--wait", "0")
        with patch.object(observations, "visible", return_value={"id": self.view}) as visible:
            first = self.invoke(*args, terminal=True)
            self.assertEqual(first, self.invoke(*args, terminal=True))
            visible.assert_called_once()
        with database(self.store, write=False) as db:
            observation, = history(db, self.mid, "observation")
            for job in tasks(db, self.mid):
                self.assertEqual(job["request"]["inputs"], [observation["id"]])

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
