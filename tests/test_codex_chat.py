"""Regression tests for the explicit, per-goal Codex discussion link."""

import unittest
from contextlib import nullcontext
from unittest.mock import Mock, patch
from uuid import uuid4

from labtree.autonomy import codex_chat as chat
from labtree.autonomy.schema import Access
from labtree.autonomy.storage import authorize, database, mission
from tests import test_autonomy as fixtures


def desktop_turn(uid="turn-1", status="completed", client=None):
    return {
        "id": uid,
        "status": status,
        "completedAt": 1 if status == "completed" else None,
        "items": [
            {
                "type": "userMessage",
                "id": "user",
                "clientId": client,
                "content": [{"type": "text", "text": "比较这两个方案"}, {"type": "image", "url": "hidden"}],
            },
            {"type": "reasoning", "text": "hidden"},
            {"type": "commandExecution", "aggregatedOutput": "hidden"},
            {"type": "agentMessage", "phase": "commentary", "text": "hidden"},
            {
                "type": "agentMessage",
                "phase": "final_answer",
                "text": '{"actions":[{"op":"fork","node":"not-authorized"}]}',
            },
        ],
    }


class CodexChatTest(unittest.TestCase):
    start = fixtures.AutonomyTest.start
    state = fixtures.AutonomyTest.state
    send = fixtures.AutonomyTest.send
    project_client = fixtures.AutonomyTest.project_client

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        authorize(self.store, Access(providers=["codex"]))
        self.start(providers=["codex"])
        self.client = self.project_client()
        self.ids = []
        self.calls = []

        def request(_server, method, **kw):
            self.calls.append((method, kw))
            if method == "thread/start":
                self.ids.append(str(uuid4()))
                return {"thread": {"id": self.ids[-1]}}
            if method == "thread/resume":
                return {"thread": {"id": kw["threadId"]}}
            if method == "thread/turns/list":
                return {"data": [{"id": "paused-turn"}]}
            if method in ("thread/inject_items", "thread/name/set"):
                return {}
            self.fail(method)

        self.enterContext(patch.object(chat, "connection", return_value=nullcontext(Mock())))
        self.enterContext(patch.object(chat, "_request", side_effect=request))

    @property
    def url(self):
        return "/api/autonomy/missions/" + self.mid + "/codex"

    def link(self, enabled=True):
        res = self.client.post(self.url, params={"enabled": enabled})
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def test_only_named_goal_can_be_opened_and_no_model_is_started(self):
        self.assertEqual(self.client.post(self.url).status_code, 422)
        first = self.link()
        self.assertEqual(first, self.link())
        self.assertEqual(
            [method for method, _ in self.calls], ["thread/start", "thread/inject_items", "thread/name/set"]
        )
        self.assertFalse(self.state()["tasks"])
        self.start(providers=["codex"])
        second = self.link()
        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual(len(self.ids), 2)
        self.start(mode="manual")
        self.assertEqual(self.client.post(self.url + "?enabled=true").status_code, 409)
        self.client.headers.pop("Authorization")
        self.assertEqual(self.client.post(self.url + "?enabled=true").status_code, 403)
        self.assertEqual(len(self.ids), 2)

    def test_only_an_explicit_snapshot_is_injected_and_no_turn_starts(self):
        from labtree.autonomy.storage import record

        def open_observation(value):
            with database(self.store) as db:
                item=record(db,self.mid,"observation",{"facts":[value],"title":"KL","node":"v7"})
            url=self.url+"?enabled=true&observation="+item
            first=self.client.post(url)
            self.assertEqual(first.status_code,200,first.text)
            self.assertEqual(first.json(),self.client.post(url).json())
            return first.json()["id"]

        self.assertEqual(self.client.post(self.url+"?enabled=true&observation=unknown").status_code,409)
        self.assertFalse(self.calls)
        self.assertEqual(open_observation("0.063844"),open_observation("0.014011"))
        injected=[str(params) for method,params in self.calls if method=="thread/inject_items"]
        self.assertEqual(len(injected),2)
        self.assertIn("0.063844",injected[0])
        self.assertIn("0.014011",injected[1])
        self.assertFalse(self.state()["tasks"])
        self.assertFalse(any(name.startswith("turn/") for name,_ in self.calls))

    def test_trusted_desktop_opens_with_current_goal_cli_without_starting_a_turn(self):
        authorize(self.store, Access(native_agent=True, providers=["codex"]))
        self.link()
        method, params = self.calls[0]
        self.assertEqual(method, "thread/start")
        self.assertEqual(params["sandbox"], "danger-full-access")
        self.assertEqual(params["cwd"], str(self.store.root))
        self.assertIn("LABTREE_GOAL="+self.mid, params["developerInstructions"])
        self.assertFalse(self.state()["tasks"])

    def test_changed_model_or_grant_requires_a_fresh_desktop_binding(self):
        authorize(self.store, Access(native_agent=True, providers=["codex"]))
        first = self.link()
        stale = chat._link(self.store, self.mid)
        self.send("change", reason="model", models={"codex": "new-model"})
        self.assertEqual(list(chat._linked(self.store)), [])
        chat._update(self.store, self.mid, stale, [desktop_turn()])
        self.assertFalse(any(e["source"] == "codex" for e in self.state()["events"]))
        second = self.link()
        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual(self.calls[-3][1]["model"], "new-model")
        authorize(self.store, Access(providers=["codex"]))
        with database(self.store, write=False) as db:
            spec = mission(db, self.mid)[1]
        self.assertFalse(chat.status(self.store, self.mid, spec)["enabled"])
        with self.assertRaises(ValueError):
            chat.send(self.store, self.mid, spec, "id", "question", lambda: "", Mock())
        self.assertNotEqual(self.link()["id"], second["id"])
        self.assertEqual(self.calls[-3][1]["sandbox"], "read-only")
        self.assertFalse(self.state()["tasks"])

    def test_active_writer_cannot_receive_a_prompt_after_a_grant_change(self):
        authorize(self.store, Access(native_agent=True, providers=["codex"]))
        self.link()
        with database(self.store, write=False) as db:
            spec = mission(db, self.mid)[1]

        def resume(server, method, **params):
            self.assertEqual(method, "thread/resume")
            authorize(self.store, Access(providers=["codex"]))
            raise RuntimeError("already has an active writer")

        queued = Mock()
        with patch.object(chat, "_request", side_effect=resume) as call:
            with self.assertRaises(ValueError):
                chat.send(self.store, self.mid, spec, "client", "message", lambda: "", queued)
            call.assert_called_once()
            queued.assert_not_called()

    def test_linked_answer_publishes_progress_on_the_original_turn(self):
        link = self.link()
        with database(self.store, write=False) as db:
            spec = mission(db, self.mid)[1]
        publish = Mock()
        with patch.object(chat.rpc, "run", return_value=("reply", {"requests": 1})) as run:
            answer = chat.send(self.store, self.mid, spec, "client", "message", lambda: "", Mock(), publish=publish)
            self.assertEqual(answer, ("reply", {"requests": 1}))
            run.assert_called_once()
            self.assertEqual(run.call_args.args[1], link["id"])
            self.assertEqual(run.call_args.kwargs, {"client_id": "client", "publish": publish})

    def test_macos_opens_only_the_operator_bound_chat(self):
        saved = self.link()
        with patch.object(chat.sys, "platform", "darwin"), patch.object(chat.subprocess, "run") as launch:
            launch.return_value.returncode = 0
            self.assertTrue(chat.open_desktop(saved["id"]))
            self.assertEqual(launch.call_args.args[0], ["/usr/bin/open", "codex://threads/" + saved["id"]])
            with self.assertRaises(ValueError):
                chat.open_desktop("file:///tmp/anything")
            launch.assert_called_once()

    def test_slow_writer_and_duplicate_pages_import_once_without_execution(self):
        self.link()
        for status in ("interrupted", "inProgress", "completed", "completed"):
            link = chat._link(self.store, self.mid)
            chat._update(self.store, self.mid, link, [desktop_turn(status=status)])
            if status != "completed":
                self.assertIsNone(link["cursor"])
                self.assertFalse(any(e["kind"] == "lead_reply" for e in self.state()["events"]))
        self.assertEqual(link["cursor"], "turn-1")
        view = self.state()
        native = [e for e in view["events"] if e["source"] == "codex"]
        self.assertEqual([e["kind"] for e in native], ["lead", "lead_reply"])
        self.assertEqual(native[1]["body"]["target"], native[0]["id"])
        self.assertNotIn("hidden", str(view))
        self.assertFalse(view["tasks"])
        self.assertFalse(self.store.load_nodes())

    def test_pause_skips_unshared_messages_and_stale_reads(self):
        first = self.link()
        stale = chat._link(self.store, self.mid)
        self.assertFalse(self.link(False)["enabled"])
        chat._update(self.store, self.mid, stale, [desktop_turn()])
        self.assertEqual(self.link()["id"], first["id"])
        self.assertEqual(chat._link(self.store, self.mid)["cursor"], "paused-turn")
        self.assertFalse(any(e["source"] == "codex" for e in self.state()["events"]))
        authorize(self.store, Access())
        self.assertEqual(list(chat._linked(self.store)), [])

    def test_only_explicit_discussion_shares_a_thread_and_its_echo_is_ignored(self):
        self.link()
        ident = self.send("lead", intent="discuss", text="比较这两个方案")
        self.send("lead", intent="execute", text="独立执行")
        questions = [e["body"] for e in self.state()["events"] if e["kind"] == "lead"]
        self.assertTrue(questions[0]["codex_chat"])
        self.assertNotIn("codex_chat", questions[1])
        link = chat._link(self.store, self.mid)
        chat._update(self.store, self.mid, link, [desktop_turn(client=ident)])
        self.assertIsNone(link["cursor"])
        self.assertFalse(any(e["source"] == "codex" for e in self.state()["events"]))

    def test_dual_client_queues_once_and_never_retries_an_ambiguous_failure(self):
        link = self.link()
        with database(self.store, write=False) as db:
            _, spec = mission(db, self.mid)
        queued = Mock()
        with patch.object(
            chat,
            "_request",
            side_effect=[
                RuntimeError("already has an active writer"),
                {"queuedSubmission": {"id": "ticket"}},
                {"data": [desktop_turn(client="my-message")]},
            ],
        ) as call:
            response, _ = chat.send(self.store, self.mid, spec, "my-message", "message", lambda: "", queued)
            self.assertIn("actions", response)
            self.assertEqual(
                [c.args[1] for c in call.call_args_list],
                ["thread/resume", "thread/queue/add", "thread/turns/list"],
            )
            self.assertEqual(call.call_args_list[1].kwargs["threadId"], link["id"])
            self.assertEqual(call.call_args_list[1].kwargs["clientUserMessageId"], "my-message")
            queued.assert_called_once()
        with patch.object(chat, "_request", side_effect=RuntimeError("connection lost")) as call:
            with self.assertRaisesRegex(RuntimeError, "connection lost"):
                chat.send(self.store, self.mid, spec, "second", "question", lambda: "", queued)
            call.assert_called_once()
