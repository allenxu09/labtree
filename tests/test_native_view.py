"""Exercise the installed agy hook contract with an isolated terminal stand-in."""

import json
import os
import sys
import unittest
from unittest.mock import patch

from labtree.autonomy import agy_view, goal_chat, native_chat, observations
from labtree.autonomy.schema import Access
from labtree.autonomy.storage import authorize, database, mission
from tests import test_autonomy as fixtures


class NativeViewTest(unittest.TestCase):
    start = fixtures.AutonomyTest.start
    state = fixtures.AutonomyTest.state

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        authorize(self.store, Access(providers=["agy"], native_agent=True))
        self.store.add_node(node_id="v7", title="Experiment")
        self.start(providers=["agy"])
        self.file = self.store.root / ".agents" / "hooks.json"
        self.tool = self.bin / "agy"
        self.tool.write_text(
            "#!" + sys.executable + "\nraise AssertionError('unexpected command')"
        )
        self.tool.chmod(0o700)
        self.chat = goal_chat.configure(self.store, self.mid, "agy", True)
        self.ident = self.chat["id"]
        with database(self.store) as db:
            _, spec = mission(db, self.mid)
            _, key = goal_chat.session_settings(self.store, spec, "agy")
            self.view = {
                "kind": "chart",
                "node": "v7",
                "title": "KL",
                "summary": "Spike",
                "facts": ["0.063844"],
                "metric": "train/kl",
                "steps": [28],
                "observedAt": "2026-12-28T06:00:00Z",
            }
            self.ref = observations.capture(
                self.store,
                db,
                self.mid,
                observations.Capture(thread=self.mid, item=self.view),
            )
        goal_chat.remember(
            self.store, self.mid, "agy", self.ident, "test-conversation", key
        )

    def test_run_scope_no_replay_and_public_return(self):
        self.assertTrue(self.chat["auto_view"])
        # The real shell command executes in a child process. No CLI login or model is involved.
        self.tool.write_text(
            "#!"
            + sys.executable
            + "\n"
            + r"""
import json, os, subprocess, sys
from pathlib import Path
assert '--conversation' in sys.argv and '--prompt-interactive' not in sys.argv
root=Path.cwd()
config=json.loads((root/'.agents/hooks.json').read_text())['labtree-view']
def event(name='PreInvocation',other=False,**kw):
    payload={'conversationId':'test-conversation','rootConversationId':'test-conversation',
             'cwd':str(root),'lastUserInput':'为什么','hookEventName':name,'invocationNum':0,**kw}
    env=os.environ.copy()
    if other:env.pop('LABTREE_NATIVE_RUN')
    command=config[name][0]['command']
    return json.loads(subprocess.check_output(['/bin/sh','-c',command],input=json.dumps(payload),env=env,text=True))
assert not event(other=True)
assert not event(conversationId='wrong',rootConversationId='wrong')
assert not event(rootConversationId='parent')
assert not event(cwd='/other')
injected=event()['injectSteps'][0]
assert set(injected)=={'userMessage'} and '0.063844' in injected['userMessage']
assert not event(invocationNum=1)
assert not event('Stop')
assert not event()
(root/'mock-history').write_text(json.dumps([{'question':'为什么'+injected['userMessage'],'answer':'公开结论'}]))
"""
        )
        history = self.store.root / "mock-history"
        with patch.object(
            native_chat,
            "_history",
            side_effect=lambda *_: (
                json.loads(history.read_text()) if history.exists() else []
            ),
        ):
            native_chat.handoff(self.store, self.mid, self.ident, observation=self.ref)
        self.assertFalse(self.file.exists())
        self.assertFalse(self.file.parent.exists())
        state = self.state()
        self.assertFalse(state["tasks"])
        entries = [
            e["body"] for e in state["events"] if e["kind"] in ("lead", "lead_reply")
        ]
        self.assertEqual([e["text"] for e in entries], ["为什么", "公开结论"])
        self.assertEqual(entries[0]["observation"], self.ref)

    def test_existing_hook_link_or_user_edit_is_never_replaced(self):
        self.file.parent.mkdir()
        self.file.write_text("operator")
        with agy_view.during_handoff(
            self.store.root, {}, "run", self.ident, None
        ) as on:
            self.assertFalse(on)
        self.assertEqual(self.file.read_text(), "operator")
        self.file.unlink()
        outside = self.root / "other"
        outside.write_text("unrelated")
        self.file.symlink_to(outside)
        self.assertFalse(agy_view.available(self.store.root))
        self.file.unlink()
        with agy_view.during_handoff(
            self.store.root, {}, "run", self.ident, None
        ) as on:
            self.assertTrue(on)
            self.file.write_text("new operator configuration")
        self.assertEqual(self.file.read_text(), "new operator configuration")
        self.assertEqual(outside.read_text(), "unrelated")

    def test_crashed_native_client_cleans_up_the_temporary_file(self):
        with (
            self.assertRaises(RuntimeError),
            agy_view.during_handoff(self.store.root, {}, "run", self.ident, None),
        ):
            self.assertTrue(self.file.is_file())
            raise RuntimeError("stopped")
        self.assertFalse(self.file.exists())
        self.assertNotIn("LABTREE_NATIVE_RUN", os.environ)
