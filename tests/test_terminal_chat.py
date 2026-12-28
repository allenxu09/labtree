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

    def test_native_project_chat_reads_live_versions_and_reuses_the_right_session(self):
        authorize(self.store, Access(providers=["agy"], native_agent=True))
        self.mid = self.client.post("/api/autonomy/project/chat").json()["id"]
        self.assertEqual(self.client.post("/api/autonomy/project/chat").json()["id"], self.mid)
        self.assertEqual(self.client.get("/api/autonomy").json()["missions"], [])
        ident = self.client.post(self.url + "/chat/agy?enabled=true").json()["id"]
        fixture = AGY.replace('"--sandbox" in sys.argv', '"--sandbox" not in sys.argv and "--dangerously-skip-permissions" in sys.argv')
        fixture = fixture.replace('"currentValue":"plan"', '"currentValue":"accept-edits"')
        fixture = fixture.replace('assert ("Try another mechanism" in p["prompt"][0]["text"]) != loaded', """
        import subprocess, os
        assert Path.cwd() == Path(os.environ['LABTREE_REPO'])
        assert ('Use your native tools' in p["prompt"][0]["text"]) != loaded
        version = "v2" if loaded else "v1"
        assert version in p["prompt"][0]["text"]
        overview = json.loads(subprocess.check_output(['labtree', 'progress']))
        assert overview['versions'][0]['id'] == version and overview['focus'] == 'project'
        send(method="session/update",params={"sessionId":"native-1","update":{
            "sessionUpdate":"usage_update","used":123,"size":1000}})
        """)
        (self.bin / "agy").write_text("#!" + sys.executable + "\n" + fixture)
        for version in ("v1", "v2"):
            fork = self.client.post(self.url + "/actions", json={"op":"fork", "node":version, "title":version})
            self.assertEqual(fork.status_code, 200, fork.text)
            response = self.client.post(self.url + "/actions", json={"op":"lead", "intent":"discuss",
                "chat_id":ident, "after_completion":True, "text":"进度"})
            self.assertEqual(response.status_code, 200, response.text)
            until = time.monotonic() + 10
            while time.monotonic() < until:
                job = self.state()["tasks"][-1]
                if job["state"] in ("done","failed"):
                    break
                time.sleep(.05)
            self.assertEqual(job["state"], "done", job["summary"])
            self.assertEqual(job["summary"], "new" if version=="v1" else "continued")
            self.assertEqual(job["usage"]["context_tokens"],123)
        self.assertEqual([e["body"]["name"] for e in self.state()["events"] if e["kind"]=="tool"],
                         ["labtree progress", "labtree progress"])
        self.assertEqual(self.state()["mission"]["state"], "discussion")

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

    def test_unlinked_trusted_lead_uses_cli_in_project_even_after_stop(self):
        from labtree.autonomy.storage import database, set_state

        authorize(self.store, Access(providers=["claude"], native_agent=True))
        self.start(providers=["claude"])
        with database(self.store) as db:
            set_state(db, self.mid, "stopped", "operator")
        fixture = r"""
import json,os,sys,subprocess
from pathlib import Path
assert "--tools" not in sys.argv
assert sys.argv[sys.argv.index("--permission-mode")+1]=="bypassPermissions"
assert Path.cwd()==Path(os.environ["LABTREE_REPO"])
assert "Try another mechanism" in sys.stdin.read()
info=json.loads(subprocess.check_output(["labtree","progress"]))
assert info["focus"]=="Try another mechanism"
print(json.dumps({"type":"result","result":"ready","session_id":"demo"}))
"""
        (self.bin / "claude").write_text("#!" + sys.executable + "\n" + fixture)
        result=self.client.post(self.url + "/actions",
            json={"op":"lead","intent":"discuss","after_completion":True,"text":"进度"})
        self.assertEqual(result.status_code, 200, result.text)
        until=time.monotonic()+10
        while time.monotonic()<until:
            task=self.state()["tasks"][0]
            if task["state"] in ("done","failed"):
                break
            time.sleep(.05)
        self.assertEqual(task["summary"],"ready")
        self.assertEqual(self.state()["mission"]["state"],"stopped")
        self.assertEqual(self.state()["usage"]["round_tasks"],{"turns":0,"runs":0})

        # Opting in adopts the existing, verified discussion without another model turn.
        self.assertTrue(self.client.get(self.url).json()["agent_chat"]["ready"])
        link = self.client.post(self.url+"/chat/claude?enabled=true&native=true")
        self.assertEqual(link.status_code,200,link.text)
        self.assertNotIn('"demo"',link.text)
        provider,_,_,rows=terminal_chat.updates(self.store,self.mid,link.json()["id"],0)
        self.assertEqual(provider,"claude")
        self.assertEqual([r["text"] for r in rows],["进度","ready"])
        self.assertEqual(len(self.state()["tasks"]),1)
        self.assertEqual(goal_chat._read(goal_chat._file(self.store,self.mid,"claude"))["session"],"demo")

    def test_only_compatible_local_acp_discussion_can_switch_directly_to_native(self):
        from labtree.autonomy import profiles
        from labtree.autonomy.storage import database,mission

        profiles.set_local_agy(True)
        authorize(self.store, Access(providers=["agy"], native_agent=True))
        self.start(providers=["agy"])
        fixture = AGY.replace('"--sandbox" in sys.argv', '"--sandbox" not in sys.argv')
        fixture = fixture.replace('"currentValue":"plan"', '"currentValue":"accept-edits"')
        fixture = fixture.replace("assert sys.argv[1]", """
if "--help" in sys.argv:
    print("--stdio --sandbox --include-default-customizations")
    sys.exit(0)
assert sys.argv[1]""")
        fixture = fixture.replace('assert ("Try another mechanism" in p["prompt"][0]["text"]) != loaded',
                                  'assert ("Use your native tools" in p["prompt"][0]["text"]) != loaded')
        (self.bin / "agy").write_text("#!" + sys.executable + "\n" + fixture)
        res=self.client.post(self.url+"/actions",json={"op":"lead","intent":"discuss","text":"first"})
        self.assertEqual(res.status_code,200,res.text)
        until = time.monotonic()+10
        while time.monotonic()<until:
            job=self.state()["tasks"][0]
            if job["state"] in ("done","failed"):
                break
            time.sleep(.05)
        self.assertEqual(job["state"],"done",job["summary"])
        with database(self.store,write=False) as db:
            _,spec=mission(db,self.mid)
            self.assertTrue(goal_chat.status(self.store,self.mid,spec,db=db)["ready"])
            changed=spec.model_copy(update={"models":{"agy":"other"}})
            self.assertFalse(goal_chat.status(self.store,self.mid,changed,db=db)["ready"])
        profiles.set_local_agy(False)
        self.assertEqual(self.client.post(self.url+"/chat/agy?enabled=true&native=true").status_code,409)
        profiles.set_local_agy(True)
        link=self.client.post(self.url+"/chat/agy?enabled=true&native=true").json()
        self.assertTrue(link["ready"])
        self.assertNotIn("native-1",str(link))
        self.assertNotIn("native-1",self.client.get(self.url).text)
        self.assertEqual(self.ask(link["id"],"second")["summary"],"continued")
        turns=[e["body"] for e in self.state()["events"] if e["kind"]=="provider"]
        self.assertEqual(turns[-1]["continued_from"],job["id"])

    def test_in_flight_question_can_queue_and_cancel_without_replaying(self):
        self.mid = self.client.post("/api/autonomy/project/chat").json()["id"]
        ident = self.client.post(self.url + "/chat/claude?enabled=true").json()["id"]
        script = CLAUDE.replace("Try another mechanism", "Preview").replace(
            'p.write_text(sid)', 'p.write_text(sid)\n    import time\n    time.sleep(.35)')
        (self.bin / "claude").write_text("#!" + sys.executable + "\n" + script)
        for text in ("first", "second", "third", "second"):
            result = self.client.post(self.url + "/actions", headers={"Idempotency-Key":text},
                json={"op":"lead", "intent":"discuss", "chat_id":ident, "after_completion":True, "text":text})
            self.assertEqual(result.status_code,200,result.text)
        jobs = self.state()["tasks"]
        self.assertEqual([t["state"] for t in jobs[1:]], ["queued","queued"])
        result = self.client.post(self.url + "/actions",
            json={"op":"control", "action":"stop", "task":jobs[2]["id"]})
        self.assertEqual(result.status_code,200,result.text)
        until = time.monotonic() + 10
        while time.monotonic() < until:
            jobs = self.state()["tasks"]
            if jobs[1]["state"] in ("done","failed"):
                break
            time.sleep(.05)
        self.assertEqual([t["state"] for t in jobs],["done","done","cancelled"])
        self.assertEqual(jobs[1]["summary"], "continued")
        self.assertGreaterEqual(jobs[1]["started"],jobs[0]["ended"])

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

    def test_restricted_model_change_never_resumes_the_previous_session(self):
        ident = self.bind("claude")
        self.ask(ident, "first")
        existing.AutonomyTest.send(self, "change", reason="different model", models={"claude": "other"})
        current = self.client.get(self.url).json()["agent_chat"]
        self.assertFalse(current["ready"])
        self.assertFalse(current["enabled"])
        self.assertEqual(self.submit(ident, "stale").status_code, 409)
        rebound = self.client.post(self.url + "/chat/claude?enabled=true").json()
        self.assertNotEqual(rebound["id"], ident)
        # The restricted stub rejects tool access and returns 'continued' only for --resume.
        self.assertNotEqual(self.ask(rebound["id"], "second")["summary"], "continued")
        self.assertEqual([e["body"]["text"] for e in self.state()["events"] if e["kind"] == "lead"],
                         ["first", "second"])

    def test_prior_native_grant_is_compatible_only_with_the_same_workspace_and_model(self):
        import hashlib
        from labtree.autonomy.storage import atomic, database, encode, mission

        ident = self.bind("agy")
        path = goal_chat._file(self.store, self.mid, "agy")
        old = {"enabled": True, "id": ident, "session": "legacy", "key": ""}
        atomic(path, encode(old))
        self.assertFalse(self.client.get(self.url).json()["agent_chat"]["ready"])
        authorize(self.store, Access(providers=["agy"], native_agent=True))
        with database(self.store, write=False) as db:
            _, spec = mission(db, self.mid)
        original = ["native-v1", str(self.store.root), spec.goal, "agy", ""]
        old["key"] = hashlib.sha256(encode(original).encode()).hexdigest()
        atomic(path, encode(old))
        self.assertTrue(goal_chat.status(self.store, self.mid, spec)["ready"])
        changed = spec.model_copy(update={"models": {"agy": "other"}})
        self.assertFalse(goal_chat.status(self.store, self.mid, changed)["enabled"])
        authorize(self.store, Access(providers=["agy"]))
        with patch.object(native_chat.subprocess, "run") as launch:
            with self.assertRaises(ValueError):
                native_chat.handoff(self.store, self.mid, ident)
            launch.assert_not_called()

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

    def test_explicit_observation_is_carried_once_without_launching_a_turn(self):
        import io
        from labtree.autonomy.storage import database, record

        ident=self.bind("claude")
        goal_chat.remember(self.store,self.mid,"claude",ident,"valid-session")
        with database(self.store) as db:
            ref=record(db,self.mid,"observation",{"node":"v7","title":"KL","summary":"Step 28","facts":["0.063844"]})
        path=goal_chat._file(self.store,self.mid,"claude")

        def invoke(argv, **_):
            self.assertIn(ref,argv[argv.index("--settings")+1])
            self.assertNotIn("0.063844",str(argv))
            run=path.with_suffix(".lock").read_text()
            def hook(question):
                return native_chat.claude_hook(self.store,self.mid,ident,run,
                    {"session_id":"valid-session","hook_event_name":"UserPromptSubmit","prompt":question},ref)
            self.assertIn("0.063844",hook("why")["hookSpecificOutput"]["additionalContext"])
            self.assertIsNone(hook("more"))
            return subprocess.CompletedProcess(argv,0)

        with patch.object(native_chat.subprocess,"run",side_effect=invoke):
            native_chat.handoff(self.store,self.mid,ident,observation=ref)
        questions=[e["body"] for e in self.state()["events"] if e["kind"]=="lead"]
        self.assertEqual([q.get("observation") for q in questions],[ref,None])
        with patch.object(terminal_chat.sys,"stdin",io.StringIO("/context\n/exit\n")), \
            patch.object(terminal_chat.select,"select",return_value=([1],[],[])), \
            patch.object(terminal_chat.click,"echo") as echo:
            terminal_chat.run(self.store,self.mid,ident,observation=ref)
            self.assertIn("0.063844",str(echo.call_args_list))
        self.assertEqual(self.state()["tasks"],[])
        self.assertEqual(self.client.post(self.url+"/chat/claude?enabled=true&observation=invalid").status_code,409)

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
