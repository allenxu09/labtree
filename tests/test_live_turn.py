"""Local protocol fixtures. No model account, external job, or private transcript is used."""

import io
import json
import sys
import time
import unittest
from types import SimpleNamespace

from labtree.autonomy import codex_rpc, live
from labtree.autonomy.schema import Access
from labtree.autonomy.storage import authorize
from tests import test_autonomy as fixtures
from tests.test_terminal_chat import AGY


class LiveTest(unittest.TestCase):
    project_client = fixtures.AutonomyTest.project_client
    start = fixtures.AutonomyTest.start
    state = fixtures.AutonomyTest.state

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        authorize(self.store, Access(providers=["agy"]))
        self.client = self.project_client()

    def test_public_acp_text_precedes_final_answer_and_cannot_be_read_by_another_channel(self):
        self.start(providers=["agy"])
        base = f"/api/autonomy/missions/{self.mid}"
        fixture = AGY.replace('update("continued" if loaded else "new")', '''
        import time
        send(method="session/update",params={"sessionId":"native-1","update":{
            "sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"private"}}})
        send(method="session/update",params={"sessionId":"native-1","update":{
            "sessionUpdate":"tool_call","rawInput":{"command":"secret"}}})
        update("public ")
        time.sleep(1.0)
        update("answer")''')
        (self.bin / "agy").write_text("#!" + sys.executable + "\n" + fixture)
        (self.bin / "agy").chmod(0o700)
        link = self.client.post(base + "/chat/agy?enabled=true")
        self.assertEqual(link.status_code, 200, link.text)
        ident = link.json()["id"]
        sent = self.client.post(base + "/actions", json={"op":"lead","intent":"discuss","text":"why","chat_id":ident})
        self.assertEqual(sent.status_code, 200, sent.text)
        task = self.state()["tasks"][-1]["id"]
        endpoint = base + "/tasks/" + task + "/live"
        deadline = time.monotonic()+10
        partial = None
        while time.monotonic() < deadline:
            status = self.state()["tasks"][-1]
            if status["state"] in ("done", "failed"):
                break
            progress = self.client.get(endpoint)
            if progress.json() and progress.json()["text"] == "public ":
                partial = progress.json()
                self.assertNotIn("secret", progress.text)
                self.assertNotIn("private", progress.text)
            time.sleep(.05)
        self.assertEqual(status["state"],"done",status["summary"])
        self.assertIsNotNone(partial)
        self.assertEqual(partial["tools"],1)
        self.assertLessEqual(partial["submitted_seconds"],partial["first_text_seconds"])
        self.assertEqual(status["usage"]["first_text_seconds"],partial["first_text_seconds"])
        self.assertEqual(status["summary"],"public answer")
        self.assertIsNone(self.client.get(endpoint).json())
        result=self.client.get("/api/autonomy/tasks/"+task+"/context").json()
        self.assertTrue(result["recorded"] and result["sent"])
        self.assertIn("why",result["prompt"])
        self.assertNotIn("secret",result["prompt"])
        self.assertEqual(self.client.get(endpoint.replace(self.mid,"other")).status_code,404)
        self.client.headers.pop("Authorization")
        self.assertEqual(self.client.get(endpoint).status_code,403)

    def test_claude_drops_thinking_and_nested_tool_events_even_with_partial_lines(self):
        stream = live.Turn(self.root,time.time())
        def event(kind, text, parent=None):
            return json.dumps({"type":"stream_event","parent_tool_use_id":parent,"event":{
                "type":"content_block_delta","delta":{"type":kind,"text":text}}})
        data = "\n".join([event("thinking_delta","private"),event("text_delta","nested","other"),
                          event("text_delta","visible")])
        (self.root/"stdout").write_text(data)
        stream.poll()
        self.assertFalse(stream.text)
        with (self.root/"stdout").open("a") as out:
            out.write("\n")
        stream.poll()
        stream.poll()
        self.assertEqual(stream.text,"visible")

    def test_codex_only_forwards_active_turn_answer_items(self):
        def notify(method, **fields):
            return {"method":method,"params":{"threadId":"own","turnId":"a",**fields}}
        data = [
            {"id":3,"result":{"turn":{"id":"a"}}},
            notify("item/started",item={"type":"agentMessage","id":"m"}),
            notify("item/reasoning/textDelta",itemId="m",delta="private"),
            notify("item/agentMessage/delta",turnId="b",itemId="m",delta="another"),
            notify("item/agentMessage/delta",itemId="m",delta="answer"),
            notify("item/completed",item={"type":"agentMessage","text":"answer"}),
            notify("turn/completed",turn={"id":"a","status":"completed"}),
        ]
        server=SimpleNamespace(stdin=io.StringIO(),stdout=io.StringIO("".join(json.dumps(d)+"\n" for d in data)))
        events=[]
        answer,_=codex_rpc.run(server,"own","why","",publish=lambda *e:events.append(e))
        self.assertEqual(answer,"answer")
        self.assertEqual(events,[("submitted",),("reset",),("text","answer")])
