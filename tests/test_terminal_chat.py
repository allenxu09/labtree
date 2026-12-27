"""Linked local discussions. CLI fixtures never contact a model account."""

import subprocess
import sys
import time
import unittest
from unittest.mock import patch

from labtree.autonomy import goal_chat, native_chat, terminal_chat
from labtree.autonomy.agy_acp import ACP
from labtree.autonomy.schema import Access
from labtree.autonomy.storage import authorize, operator
from tests import test_autonomy as existing

CLAUDE = r"""
import json,sys
from pathlib import Path
args=sys.argv
assert args[args.index("--tools")+1]==""
assert "--strict-mcp-config" in args and "--disable-slash-commands" in args
assert "--permission-prompts" in args and "-p" in args
text=sys.stdin.read()
p=Path("native-id")
if "--resume" in args:
    sid=args[args.index("--resume")+1]
    assert p.read_text()==sid and "Try another mechanism" not in text
    answer="continued"
else:
    sid=args[args.index("--session-id")+1]
    p.write_text(sid)
    assert "Try another mechanism" in text
    answer='{"actions":[{"op":"fork","node":"unexpected"}]}'
print(json.dumps({"type":"result","session_id":sid,"result":answer}))
"""

AGY = r"""
import json,sys
from pathlib import Path
assert sys.argv[1]=="acp" and "--stdio" in sys.argv and "--sandbox" in sys.argv
def send(**kwargs):
    print(json.dumps({"jsonrpc":"2.0",**kwargs}),flush=True)
def update(text):
    send(method="session/update",params={"sessionId":"native-1","update":{
        "sessionUpdate":"agent_message_chunk","content":{"type":"text","text":text}}})
loaded=False
for line in sys.stdin:
    data=json.loads(line)
    method,p=data["method"],data["params"]
    result={}
    if method=="initialize":
        result={"protocolVersion":1,"agentCapabilities":{"loadSession":True}}
    elif method in ("session/new","session/load"):
        loaded=method=="session/load"
        if loaded:
            assert p["sessionId"]=="native-1"
            update("stale turn")
        result={"sessionId":"native-1","configOptions":[{"id":"mode","currentValue":"plan"}]}
    elif method=="session/prompt":
        assert p["sessionId"]=="native-1"
        assert ("Try another mechanism" in p["prompt"][0]["text"]) != loaded
        update("continued" if loaded else "new")
        result={"stopReason":"end_turn"}
    else:raise AssertionError(method)
    send(id=data["id"],result=result)
"""


class TerminalChatTest(unittest.TestCase):
    start = existing.AutonomyTest.start
    state = existing.AutonomyTest.state
    project_client = existing.AutonomyTest.project_client

    def setUp(self):
        existing.AutonomyTest.setUp(self)
        authorize(self.store, Access(providers=["claude", "agy"]))
        for name, script in [("claude", CLAUDE), ("agy", AGY)]:
            executable = self.bin / name
            executable.write_text("#!" + sys.executable + "\n" + script)
            executable.chmod(0o700)
        self.client = self.project_client()

    @property
    def url(self):
        return "/api/autonomy/missions/" + self.mid

    def bind(self, provider):
        self.start(providers=[provider])
        url = self.url + "/chat/" + provider + "?enabled=true"
        first = self.client.post(url)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(first.json(), self.client.post(url).json())
        self.assertFalse(self.state()["tasks"])
        return first.json()["id"]

    def submit(self, ident, text, receipt="once"):
        return self.client.post(
            self.url + "/actions",
            headers={"Idempotency-Key": receipt},
            json={"op": "lead", "intent": "discuss", "chat_id": ident, "text": text},
        )

    def ask(self, ident, text):
        sent = self.submit(ident, text, text)
        self.assertEqual(sent.status_code, 200, sent.text)
        self.assertEqual(self.submit(ident, text, text).json(), sent.json())
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            task = self.state()["tasks"][-1]
            if task["state"] in ("done", "failed"):
                self.assertEqual(task["state"], "done", task["summary"])
                return task
            time.sleep(0.05)
        self.fail("CLI fixture did not finish")

    def test_web_and_terminal_continue_one_conversation_per_goal(self):
        for provider in ("claude", "agy"):
            with self.subTest(provider=provider):
                ident = self.bind(provider)
                first = self.ask(ident, "first")
                _, _, _, turns = terminal_chat.updates(self.store, self.mid, ident, 0)
                self.assertEqual([m["text"] for m in turns], ["first", first["summary"]])
                self.assertEqual(self.ask(ident, "second")["summary"], "continued")
                _, _, _, later = terminal_chat.updates(self.store, self.mid, ident, turns[-1]["seq"])
                self.assertEqual([m["text"] for m in later], ["second", "continued"])
                self.assertFalse(self.store.load_nodes())
                self.assertEqual([t["kind"] for t in self.state()["tasks"]], ["lead", "lead"])
                self.assertNotIn("native-1", self.client.get(self.url).text)
                if provider == "claude":
                    self.assertIn("actions", first["summary"])

    def test_pause_wrong_goals_and_replaced_provider_fail_closed(self):
        first = self.bind("agy")
        second = self.bind("claude")
        self.assertNotEqual(first, second)
        self.assertEqual(self.submit(first, "wrong goal").status_code, 409)
        self.assertEqual(self.client.post(self.url + "/chat/agy?enabled=true").status_code, 409)
        self.client.post(self.url + "/chat/claude?enabled=false")
        self.assertEqual(self.submit(second, "paused").status_code, 409)
        with self.assertRaises(ValueError):
            terminal_chat.updates(self.store, self.mid, second, 0)
        self.assertFalse(self.state()["tasks"])
        self.client.headers.pop("Authorization")
        self.assertEqual(self.client.post(self.url + "/chat/claude?enabled=true").status_code, 403)

    def test_native_claude_allows_one_writer_and_only_the_bound_public_hooks(self):
        ident = self.bind("claude")
        goal_chat.remember(self.store, self.mid, "claude", ident, "valid-session")
        path = goal_chat._file(self.store, self.mid, "claude")

        def invoke(argv, **_):
            self.assertIn("--resume", argv)
            self.assertEqual(self.submit(ident, "competing").status_code, 409)
            run = path.with_suffix(".lock").read_text()

            def hook(**kw):
                native_chat.claude_hook(
                    self.store, self.mid, ident, run, {"session_id": "valid-session", **kw}
                )

            hook(hook_event_name="UserPromptSubmit", prompt="wrong", session_id="another")
            hook(hook_event_name="UserPromptSubmit", prompt="question")
            hook(hook_event_name="Stop", agent_id="child", last_assistant_message="private")
            for _ in range(2):
                hook(hook_event_name="Stop", last_assistant_message="reply")
            return subprocess.CompletedProcess(argv, 0)

        with patch.object(native_chat.subprocess, "run", side_effect=invoke):
            native_chat.handoff(self.store, self.mid, ident)
        self.assertFalse(self.client.get(self.url).json()["agent_chat"]["native"])
        _, _, _, events = terminal_chat.updates(self.store, self.mid, ident, 0)
        self.assertEqual([e["text"] for e in events], ["question", "reply"])

    def test_agy_replay_is_filtered_and_only_new_turns_return_to_the_workbench(self):
        ident = self.bind("agy")
        client = ACP(None, replay=True)

        def chunk(kind, text):
            client.replay({"sessionUpdate": kind, "content": {"type": "text", "text": text}})

        chunk("user_message_chunk", "previous")
        chunk("agent_message_chunk", "old")
        before = client.history.copy()
        chunk("user_message_chunk", "/plan")
        chunk("user_message_chunk", " new")
        chunk("agent_thought_chunk", "hidden")
        chunk("agent_message_chunk", "work in progress")
        chunk("tool_call", "tool output")
        chunk("agent_message_chunk", "final")
        native_chat._agy_import(self.store, self.mid, ident, "handoff", before, client.history)
        _, _, _, rows = terminal_chat.updates(self.store, self.mid, ident, 0)
        self.assertEqual([r["text"] for r in rows], ["new", "final"])
        with self.assertRaises(ValueError):
            native_chat._agy_import(self.store, self.mid, ident, "mismatch", before, client.history[1:])

    def test_mac_launcher_contains_no_token_or_user_text(self):
        ident = self.bind("claude")
        chat = self.client.get(self.url).json()["agent_chat"]
        with (
            patch.object(terminal_chat.sys, "platform", "darwin"),
            patch.object(terminal_chat.subprocess, "run") as launch,
        ):
            launch.return_value.returncode = 0
            self.assertTrue(terminal_chat.launch(self.store, self.mid, chat))
        command = goal_chat._file(self.store, self.mid, "claude").parent / "LabTree.command"
        body = command.read_text()
        self.assertIn("autonomy chat " + self.mid + " --link " + ident, body)
        self.assertNotIn((operator(self.store) / "token").read_text(), body)
        self.assertNotIn("Try another mechanism", body)
        self.assertEqual(command.stat().st_mode & 0o777, 0o700)
