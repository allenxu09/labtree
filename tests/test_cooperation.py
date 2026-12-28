"""All providers in these tests are local scripts on an isolated PATH."""

import json
import os
import sys
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from click.testing import CliRunner

from labtree.autonomy import (
    cooperation,
    dialogues,
    routing,
    runner,
    scheduler,
    service,
    workspace,
)
from labtree.autonomy.schema import Access, Budget, Dispatch, Lead, Sample, Start, Takeover
from labtree.autonomy.storage import authorize, database, find, history, mission, record, tasks
from labtree.cli import main
from tests import test_autonomy as fixtures


class CooperationTest(unittest.TestCase):
    send = fixtures.AutonomyTest.send
    state = fixtures.AutonomyTest.state
    advance = fixtures.AutonomyTest.advance
    start = fixtures.AutonomyTest.start
    project_client = fixtures.AutonomyTest.project_client

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        self.providers = ["codex", "claude", "agy"]
        authorize(self.store, Access(providers=self.providers, native_agent=True))
        self.start(providers=self.providers)
        self.client = self.project_client()
        self.cli = CliRunner()
        for provider in self.providers:
            path = self.bin / provider
            path.write_text("#!" + sys.executable + "\n" + FAKE)
            path.chmod(0o700)

    def invoke(self, *args, fail=False):
        res = self.cli.invoke(main, ["--repo", str(self.store.root), *args])
        if fail:
            self.assertNotEqual(res.exit_code, 0)
            return res.output
        self.assertEqual(res.exit_code, 0, res.output or repr(res.exception))
        return json.loads(res.output)

    def test_prompt_scope_locks_and_dont_grant_from_quoted_or_negated_text(self):
        once, saved = routing.directives("这次审查用 Claude Code 的 sonnet，effort high。以后反驳都用 agy。")
        self.assertEqual(
            (
                once["review"]["provider"],
                once["review"]["model"],
                once["review"]["effort"],
            ),
            ("claude", "sonnet", "high"),
        )
        self.assertEqual(saved["rebut"]["provider"], "agy")
        one, permanent = routing.directives("让 Claude Code 做审查，以后用 agy 负责反驳")
        self.assertEqual(one["review"]["provider"], "claude")
        self.assertEqual(permanent["rebut"]["provider"], "agy")
        for text in (
            "审查用 codex 还是 agy？",
            "不要让审查用 Claude",
            "示例：探索用 codex",
            "审查用 agy 或者 codex",
            "会不会用 agy",
        ):
            self.assertEqual(routing.directives(text), ({}, {}))
        with database(self.store) as db:
            service.ask_lead(
                self.store,
                db,
                self.mid,
                Lead(
                    intent="execute",
                    text="这次审查用 Claude Code 的 sonnet，effort high。以后反驳都用 agy。",
                ),
            )
            parent = tasks(db, self.mid)[0]["id"]
            a = service.apply(
                self.store,
                db,
                self.mid,
                Dispatch(kind="agent", instruction="review", provider="codex"),
                parent,
            )
            b = service.apply(
                self.store,
                db,
                self.mid,
                Dispatch(kind="agent", instruction="rebut"),
                parent,
            )
            self.assertEqual(json.loads(find(db, "tasks", a)["request"])["model"], "sonnet")
            self.assertEqual(json.loads(find(db, "tasks", b)["request"])["provider"], "agy")
            self.assertEqual(set(routing.directions(db, self.mid)), {"rebut"})
            record(
                db,
                self.mid,
                "routing",
                {"review": {"provider": "codex", "model": "explicit", "locked": True}},
            )
            with self.assertRaisesRegex(ValueError, "锁定"):
                service.apply(
                    self.store,
                    db,
                    self.mid,
                    Dispatch(kind="agent", instruction="review", provider="agy"),
                )
        self.assertEqual(len(self.state()["tasks"]), 3)

    def test_missing_role_creates_one_question_answer_requeues_once_and_passes_exact_model(
        self,
    ):
        with database(self.store) as db:
            lead = service.queue(
                self.store,
                db,
                self.mid,
                Dispatch(kind="agent", instruction="plan"),
                "scheduler",
                lead=True,
            )

            def attempt():
                return service.apply(
                    self.store,
                    db,
                    self.mid,
                    Sample(instruction="try", count=2, providers=["agy"]),
                    lead,
                )

            item = attempt()
            self.assertEqual(item, attempt())
            self.assertTrue(item.startswith("decision-"))
            self.assertEqual(len(tasks(db, self.mid)), 1)
        event = self.send(
            "assign",
            decision=item,
            route={"provider": "claude", "model": "sonnet", "effort": "high"},
            remember=True,
        )
        self.assertTrue(event.startswith("sample-"))
        children = self.state()["tasks"][1:]
        self.assertEqual([j["request"]["provider"] for j in children], ["claude"] * 2)
        self.assertRaises(ValueError, self.send, "assign", decision=item, route={"provider": "agy"})
        self.assertNotIn(item, self.state()["pending"])

    def test_cli_dispatch_handoff_concurrent_claim_and_poll(self):
        with database(self.store) as db:
            a, b, c = [
                dialogues.update(
                    self.store,
                    db,
                    None,
                    dialogues.Edit(action="new", goals=[self.mid], title=name),
                )["id"]
                for name in "abc"
            ]
        with patch.object(scheduler, "ensure_worker") as worker:
            args = (
                "delegate",
                "review",
                "--goal",
                self.mid,
                "--thread",
                a,
                "--provider",
                "claude",
                "--key",
                "retry",
            )
            receipt = self.invoke(*args)
            self.assertEqual(receipt, self.invoke(*args))
            worker.assert_called_once()
        ref = receipt["work"]

        def take(thread):
            try:
                with database(self.store) as db:
                    return service.apply(
                        self.store,
                        db,
                        self.mid,
                        Takeover(work=ref, previous=ref, thread=thread),
                    )
            except ValueError:
                return None

        with ThreadPoolExecutor(2) as pool:
            winners = list(pool.map(take, [b, c]))
        self.assertEqual(sum(bool(item) for item in winners), 1)
        dest = b if winners[0] else c
        self.assertEqual(len(self.advance()), 1)
        self.assertEqual(self.invoke("inbox", a)["work"], [])
        result = self.invoke("inbox", dest)
        self.assertEqual(len(result["work"]), 1)
        self.assertEqual(len(result["work"][0]["tasks"]), 1)
        self.assertEqual(result["items"][-1]["body"]["text"], "fixture public reply")
        self.assertFalse(self.invoke("inbox", dest, "--after", str(result["cursor"]))["items"])
        self.assertEqual(len(self.state()["tasks"]), 1)

    def test_invite_uses_worker_only_and_keeps_earlier_delivery_on_clear(self):
        with database(self.store) as db:
            original = dialogues.update(self.store, db, None, dialogues.Edit(action="new", provider="codex"))
            self.mid = original["id"]
            service.ask_lead(
                self.store,
                db,
                self.mid,
                Lead(
                    intent="discuss",
                    text="@Claude Code 审查这个想法",
                    after_completion=True,
                ),
            )
            current = dialogues.update(self.store, db, self.mid, dialogues.Edit(action="clear"))
        self.assertEqual(len(self.advance()), 1)
        view = self.client.get("/api/autonomy/conversations/" + self.mid).json()
        self.assertEqual(view["mission"]["id"], current["channel"])
        self.assertFalse(view["tasks"])
        self.assertEqual(view["earlier"][-1]["kind"], "delivery")
        self.assertEqual(view["earlier"][-1]["body"]["provider"], "claude")
        self.assertEqual(self.state()["tasks"][0]["kind"], "agent")
        self.assertEqual(len(self.state()["tasks"]), 1)

    def test_depth_budget_and_no_unowned_cli_calls(self):
        self.send(
            "change",
            reason="routing",
            subagent={"provider": "claude", "instructions": "反驳用 agy"},
        )
        with database(self.store) as db:
            parent = service.apply(self.store, db, self.mid, Dispatch(kind="agent", instruction="explore"))
            child = service.apply(
                self.store,
                db,
                self.mid,
                Dispatch(kind="agent", instruction="rebut"),
                parent,
            )
            self.assertEqual(cooperation.assignment(db, child)["provider"], "agy")
            self.assertEqual(
                cooperation.assignment(db, parent)["work"],
                cooperation.assignment(db, child)["work"],
            )
            self.assertRaisesRegex(
                ValueError,
                "两层",
                service.apply,
                self.store,
                db,
                self.mid,
                Dispatch(kind="agent", instruction="rebut"),
                child,
            )
            self.assertRaisesRegex(
                ValueError,
                "扩大",
                service.apply,
                self.store,
                db,
                self.mid,
                Dispatch(kind="run", instruction="run"),
                parent,
            )
        with patch.dict(os.environ, LABTREE_TASK=parent, LABTREE_GOAL=self.mid):
            res = self.cli.invoke(
                main,
                [
                    "--repo",
                    str(self.store.root),
                    "action",
                    self.mid,
                    '{"op":"control","action":"stop"}',
                ],
            )
            self.assertNotEqual(res.exit_code, 0)
        self.assertEqual(self.state()["mission"]["state"], "active")

    def test_detached_edits_real_merge_and_conflict_preserve_worktree(self):
        root = self.store.root
        git = workspace.git
        git(root, "init", "-q")
        (root / "left").write_text("original")
        (root / "right").write_text("original")
        git(root, "add", "left", "right")
        git(
            root,
            "-c",
            "user.email=local@labtree.invalid",
            "-c",
            "user.name=fixture",
            "commit",
            "-qm",
            "base",
        )
        head = git(root, "rev-parse", "HEAD")
        fake = self.bin / "claude"
        fake.write_text("#!" + sys.executable + "\n" + EDIT)
        jobs = []
        for node, change in [
            ("base", "left a"),
            ("tip", "right b"),
            ("other", "left c"),
        ]:
            self.send("fork", node=node, title=node)
            jobs.append(
                self.send(
                    "dispatch",
                    kind="agent",
                    instruction=change,
                    provider="claude",
                    edit=True,
                    node=node,
                )
            )
        self.assertEqual(len(self.advance()), 2)
        self.assertEqual(len(self.advance()), 1)
        self.assertEqual([t["state"] for t in self.state()["tasks"]], ["done"] * 3)
        self.send(
            "fork",
            node="combined",
            title="both",
            parent="base",
            contributions={"tip": "right"},
            combine=jobs[:2],
        )
        with database(self.store, write=False) as db:
            revision = workspace.branch_source(db, "combined")["final_revision"]
            self.assertEqual(git(root, "show", revision + ":left"), "a")
            self.assertEqual(git(root, "show", revision + ":right"), "b")
        with self.assertRaisesRegex(ValueError, "冲突"):
            self.send(
                "fork",
                node="conflict",
                title="conflict",
                parent="base",
                contributions={"other": "left"},
                combine=[jobs[0], jobs[2]],
            )
        self.assertIsNone(self.store.get_node("conflict"))
        self.assertEqual(head, git(root, "rev-parse", "HEAD"))
        self.assertFalse(git(root, "diff", "--name-only", "HEAD"))
        self.assertEqual((root / "left").read_text(), "original")

    def test_writer_lock_and_late_edit_cannot_supersede_new_source(self):
        self.send("fork", node="bird", title="Bird")
        first = self.send(
            "dispatch",
            kind="agent",
            provider="claude",
            edit=True,
            node="bird",
            instruction="one",
        )
        old = self.mid
        self.start(providers=self.providers)
        self.send(
            "dispatch",
            kind="agent",
            provider="agy",
            edit=True,
            node="bird",
            instruction="two",
        )
        with database(self.store) as db:
            self.assertEqual(len(scheduler.tick(self.store, db, old, time.time())), 1)
            self.assertEqual(scheduler.tick(self.store, db, self.mid, time.time()), [])
            job = dict(find(db, "tasks", first))
            record(
                db,
                old,
                "edit_base",
                {"task": first, "basis": workspace.edit_basis(self.store, db, job)},
                first,
            )
        (self.store.root / "updated.txt").write_text("new inputs")
        runner.finish(self.store, job, 0, "done", final="files-editor")
        with database(self.store, write=False) as db:
            self.assertEqual(find(db, "tasks", first)["state"], "interrupted")
            self.assertIsNone(workspace.branch_source(db, "bird"))

    def test_bound_turn_routes_into_one_goal_and_publishes_to_original_thread(self):
        with database(self.store) as db:
            dialog = dialogues.update(
                self.store,
                db,
                None,
                dialogues.Edit(action="new", goals=[self.mid], provider="codex"),
            )
            channel = dialog["channel"]
            service.ask_lead(
                self.store,
                db,
                channel,
                Lead(
                    intent="discuss",
                    text="这次审查用 Claude Code 的 sonnet，effort high",
                    after_completion=True,
                ),
            )
            lead = tasks(db, channel)[0]["id"]
            db.execute("UPDATE tasks SET state='running' WHERE id=?", (lead,))
        with (
            patch.dict(os.environ, LABTREE_GOAL=channel, LABTREE_TASK=lead),
            patch.object(scheduler, "ensure_worker"),
        ):
            routed = self.invoke(
                "delegate",
                "review a branch",
                "--role",
                "review",
                "--provider",
                "agy",
                "--key",
                "first",
            )
            self.assertEqual(routed["provider"], "claude")
            pending = self.invoke(
                "delegate",
                "try another approach",
                "--role",
                "explore",
                "--provider",
                "codex",
                "--key",
                "unrouted",
            )
            self.assertEqual(pending["state"], "needs_route")
        view = self.client.get("/api/autonomy/conversations/" + dialog["id"]).json()
        self.assertEqual(view["route_requests"][0]["id"], pending["decision"])
        body = {
            "op": "assign",
            "decision": pending["decision"],
            "route": {"provider": "agy"},
        }
        with patch.object(scheduler, "ensure_worker"):
            picked = self.client.post(f"/api/autonomy/missions/{self.mid}/actions", json=body)
        self.assertEqual(picked.status_code, 200, picked.text)
        self.assertEqual(len(self.advance()), 2)
        messages = self.invoke("inbox", dialog["id"])
        self.assertEqual({e["body"]["provider"] for e in messages["items"]}, {"claude", "agy"})
        self.assertFalse(self.invoke("inbox", self.mid)["items"])
        self.assertFalse(
            self.client.get("/api/autonomy/conversations/" + dialog["id"]).json()["route_requests"]
        )

    def test_delegate_keeps_discussion_and_counts_existing_work(self):
        with database(self.store) as db:
            goal = service.start(
                self.store,
                db,
                Start(
                    goal="review",
                    providers=self.providers,
                    limits=Budget(turns=2, runs=0),
                    subagent={"provider": "claude"},
                ),
                discussion=True,
            )
            service.apply(self.store, db, goal, Dispatch(kind="agent", instruction="prior"))
            dialog = dialogues.update(
                self.store, db, None, dialogues.Edit(action="new", goals=[goal, self.mid])
            )
        with (
            patch.dict(os.environ, LABTREE_GOAL=dialog["channel"]),
            patch.object(scheduler, "ensure_worker") as worker,
        ):
            args = ("delegate", "review", "--role", "review")
            self.assertIn("--goal", self.invoke(*args, fail=True))
            job = self.invoke(*args, "--goal", goal)
            self.assertEqual(job["goal"], goal)
            self.assertIn("budget exhausted", self.invoke(*args, "--goal", goal, fail=True))
            worker.assert_called_once()
        with database(self.store, write=False) as db:
            self.assertEqual(mission(db, goal)[0]["state"], "discussion")
            self.assertFalse(history(db, goal, "round"))
            self.assertEqual(len(tasks(db, goal)), 2)

    def test_unlinked_conversation_delegates_with_operator_routes_only(self):
        with database(self.store) as db:
            dialog = dialogues.update(self.store, db, None, dialogues.Edit(action="new", provider="codex"))
            self.mid = dialog["channel"]
            service.ask_lead(
                self.store,
                db,
                self.mid,
                Lead(
                    intent="discuss",
                    text="这次审查用 Claude Code 的 sonnet。以后反驳都用 agy。",
                    after_completion=True,
                ),
            )
            lead, _ = scheduler.claim_reply(self.store, db, self.mid)
            db.execute("UPDATE tasks SET state='running' WHERE id=?", (lead,))
        with (
            patch.dict(os.environ, LABTREE_GOAL=self.mid),
            patch.object(scheduler, "ensure_worker") as worker,
        ):
            with patch.dict(os.environ, LABTREE_TASK=lead):
                review = self.invoke("delegate", "review", "--role", "review")
            rebut = self.invoke("delegate", "challenge", "--role", "rebut")
            self.assertEqual((review["provider"], rebut["provider"]), ("claude", "agy"))
            pending = self.invoke("delegate", "explore", "--role", "explore", "--provider", "codex")
            self.assertEqual(pending["state"], "needs_route")
            self.assertEqual(worker.call_count, 2)
            payload = Dispatch(kind="agent", instruction="start").model_dump_json()
            self.assertIn("没有实验预算", self.invoke("action", self.mid, payload, "--start", fail=True))
        with database(self.store, write=False) as db:
            job = find(db, "tasks", lead)
            self.assertEqual(json.loads(find(db, "tasks", review["task"])["request"])["model"], "sonnet")
        runner.finish(self.store, job, 0, "done", answer={"summary": "done"})
        self.assertEqual(len(self.advance()), 2)
        self.assertEqual(
            {e["body"]["task"] for e in self.invoke("inbox", self.mid)["items"]},
            {review["task"], rebut["task"]},
        )
        with database(self.store) as db:
            dialogues.update(self.store, db, dialog["id"], dialogues.Edit(action="clear"))
        with patch.dict(os.environ, LABTREE_GOAL=self.mid):
            self.assertIn("切换", self.invoke("delegate", "late", "--role", "rebut", fail=True))
        self.assertIn("负责人", self.invoke("delegate", "unbound", "--goal", self.mid, fail=True))

    def test_sample_receipts_follow_selected_thread_and_reject_stale_selector(self):
        with database(self.store) as db:
            thread = dialogues.update(
                self.store,
                db,
                None,
                dialogues.Edit(action="new", goals=[self.mid], title="One"),
            )
        destination = {
            "return_thread": thread["id"],
            "return_channel": thread["channel"],
        }
        url = f"/api/autonomy/missions/{self.mid}/actions"
        body = {
            "op": "sample",
            "instruction": "Two ideas",
            "providers": ["claude", "agy"],
            "count": 2,
        }
        with patch.object(scheduler, "ensure_worker"):
            submitted = self.client.post(
                url,
                params=destination,
                json=body,
                headers={"Idempotency-Key": "sample-retry"},
            )
            self.assertEqual(submitted.status_code, 200, submitted.text)
            again = self.client.post(
                url,
                params=destination,
                json=body,
                headers={"Idempotency-Key": "sample-retry"},
            )
            self.assertEqual(again.json(), submitted.json())
        self.assertEqual(len(self.advance()), 2)
        snapshot = self.client.get("/api/autonomy/conversations/" + thread["id"]).json()
        self.assertEqual(len(snapshot["work"]), 1)
        self.assertEqual(len(snapshot["work"][0]["tasks"]), 2)
        self.assertEqual(sum(e["kind"] == "sample_card" for e in snapshot["events"]), 1)
        self.assertEqual(sum(e["kind"] == "delivery" for e in snapshot["events"]), 2)
        self.assertTrue(
            next(
                c["empty"]
                for c in self.client.get("/api/autonomy").json()["conversations"]
                if c["id"] == self.mid
            )
        )
        self.invoke("talk", thread["id"], "--send", "/clear")
        self.assertEqual(self.client.post(url, params=destination, json=body).status_code, 409)
        self.assertEqual(len(self.state()["tasks"]), 2)

    def test_agent_cannot_reuse_private_messages_as_worker_inputs(self):
        with database(self.store) as db:
            hidden = record(db, self.mid, "lead", {"text": "private"})
        with self.assertRaisesRegex(ValueError, "公开证据"):
            self.send(
                "dispatch",
                kind="agent",
                provider="claude",
                instruction="read",
                inputs=[hidden],
            )
        self.assertFalse(self.state()["tasks"])

    def test_compaction_moves_in_flight_work_without_resubmission_but_fork_does_not(
        self,
    ):
        agent = self.send("dispatch", kind="agent", provider="claude", instruction="review")
        with database(self.store) as db:
            branch = dialogues.update(self.store, db, self.mid, dialogues.Edit(action="fork"))
            continued = dialogues.update(self.store, db, self.mid, dialogues.Edit(action="compact"))
            self.assertEqual(cooperation.groups(db, branch["channel"]), [])
            self.assertEqual(
                cooperation.groups(db, continued["channel"])[0]["tasks"][0]["task"],
                agent,
            )
        self.assertEqual(len(self.advance()), 1)
        result = self.invoke("inbox", self.mid)
        self.assertEqual(result["items"][-1]["body"]["task"], agent)
        self.assertEqual(len(self.state()["tasks"]), 1)

    def test_unassigned_autonomous_turn_waits_for_real_operator(self):
        self.start(providers=self.providers, mode="autonomous")
        with database(self.store) as db:
            ((lead, _),) = scheduler.tick(self.store, db, self.mid, time.time())
            job = find(db, "tasks", lead)
        runner.finish(
            self.store,
            job,
            0,
            "planning",
            answer={
                "summary": "planning",
                "actions": [
                    {
                        "op": "dispatch",
                        "kind": "agent",
                        "instruction": "review",
                        "provider": "agy",
                    }
                ],
                "next": "finish",
            },
        )
        with database(self.store) as db:
            self.assertEqual(scheduler.tick(self.store, db, self.mid, time.time()), [])
            self.assertEqual(len(tasks(db, self.mid)), 1)
        view = self.state()
        self.assertEqual(view["mission"]["state"], "waiting")
        self.send("assign", decision=view["pending"][0], route={"provider": "claude"})
        self.assertEqual(len(self.advance()), 1)
        self.assertEqual(self.state()["mission"]["state"], "active")

    def test_no_provider_fallback_and_double_finish(self):
        (self.bin / "claude").write_text("#!/bin/sh\necho 'quota exceeded' >&2\nexit 1\n")
        task = self.send("dispatch", kind="agent", provider="claude", instruction="review")
        self.advance()
        with database(self.store, write=False) as db:
            before = dict(find(db, "tasks", task))
        self.assertEqual((before["provider"], before["state"]), ("claude", "failed"))
        runner.finish(self.store, before, 0, "stale")
        self.assertEqual(self.state()["tasks"][0]["state"], "failed")
        self.assertEqual(len([e for e in self.state()["events"] if e["kind"] == "delivery"]), 1)


FAKE = """
import json, pathlib, sys
tool=pathlib.Path(sys.argv[0]).name
answer=json.dumps({"summary":"fixture public reply"})
if tool=="codex":
    print(json.dumps({"type":"item.completed","item":{"type":"agent_message","text":answer}}))
else:
    print(json.dumps({"type":"result","result":answer}))
"""

EDIT = """
import json,sys,pathlib
instruction=json.loads(sys.stdin.read().splitlines()[-1])["task"]
name,value=instruction.split()
pathlib.Path(name).write_text(value)
print(json.dumps({"type":"result","result":json.dumps({"summary":"edited fixture"})}))
"""
