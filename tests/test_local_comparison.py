"""Four local transport controls. Fixed replies measure plumbing, never creativity or cost."""

import json
import os
import sys
import unittest
from unittest.mock import patch

from labtree.autonomy import cooperation, exploration, service
from labtree.autonomy.schema import Access, Budget, Start
from labtree.autonomy.storage import authorize, database, tasks
from tests import test_autonomy as fixtures

BIRD = "用不超过 20 块积木做一只站得稳的小鸟，提出两种可以分别验证的受力结构。"


class LocalComparison(unittest.TestCase):
    send = fixtures.AutonomyTest.send
    advance = fixtures.AutonomyTest.advance
    state = fixtures.AutonomyTest.state

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        # No account file, ambient model key, external shell, command, device or model is needed.
        self.tools = ["codex", "claude", "agy"]
        clean = patch.dict(
            "os.environ",
            {
                "HOME": str(self.root / "home"),
                "LABTREE_HOME": str(self.root / "operator"),
                "PATH": str(self.bin) + ":/usr/bin:/bin",
                "LABTREE_CODEX_TRANSPORT": "exec",
                "LABTREE_AGY_TRANSPORT": "cli",
                **{k: v for k, v in os.environ.items() if k in ("TMPDIR", "TIKTOKEN_CACHE_DIR", "LANG")},
            },
            clear=True,
        )
        clean.start()
        self.addCleanup(clean.stop)
        authorize(self.store, Access(providers=self.tools))
        for tool in self.tools:
            executable = self.bin / tool
            executable.write_text("#!" + sys.executable + "\n" + LOCAL)
            executable.chmod(0o700)

    def case(self, mode, providers):
        with database(self.store) as db:
            self.mid = service.start(
                self.store,
                db,
                Start(
                    goal=BIRD,
                    providers=self.tools,
                    ideas_only=True,
                    strategy=mode,
                    limits=Budget(turns=3, runs=0, gpus=0, parallel=2),
                    subagent={"provider": "codex"} if mode == "native" else {},
                ),
            )
        self.send("lead", intent="execute", text=BIRD)
        self.assertEqual(len(self.advance()), 1)
        if providers:
            self.send(
                "sample",
                instruction=BIRD,
                count=2,
                providers=providers,
                perspectives=["脚距", "重心"],
            )
            self.assertEqual(len(self.advance()), 2)
        with database(self.store, write=False) as db:
            jobs = tasks(db, self.mid, private=True)
            receipts = cooperation.inbox(db, self.mid)
        self.assertTrue(all(j["state"] == "done" for j in jobs), [j["summary"] for j in jobs])
        self.assertEqual(len(jobs), 3 if providers else 1)
        self.assertIn("Use independent samples", jobs[0]["context"])
        if providers:
            self.assertEqual(
                [j["provider"] for j in jobs[1:]],
                [providers[i % len(providers)] for i in range(2)],
            )
            self.assertEqual(len({j["workspace"] for j in jobs[1:]}), 2)
            for job in jobs[1:]:
                self.assertEqual(
                    set(json.loads(job["context"].splitlines()[-1])),
                    {"task", "context", "constraints"},
                )
            self.assertEqual(len({r["body"]["work"] for r in receipts}), 1)
            self.assertTrue(all(r["body"]["evidence"] for r in receipts))
        view = self.state()
        reports = [e for e in view["events"] if e["kind"] == "native_result"]
        self.assertFalse([e for e in view["events"] if e["kind"] == "rejected"])
        self.assertEqual(len(view["ideas"]), 2)
        self.assertEqual(len(reports), 2 if mode == "native" else 0)
        self.assertTrue(all(r["body"]["self_reported"] for r in reports))
        self.assertEqual(len(receipts), 2 if providers else 0)
        self.assertEqual(len(exploration.summarize(view)["mechanisms"]), 2)
        self.assertEqual(view["usage"]["round_tasks"]["runs"], 0)
        self.assertIsNone(view["usage"]["reported_usd"])
        return len(jobs)

    def test_four_isolated_controls(self):
        total = 0
        for name, providers in (
            ("solo", []),
            ("native", []),
            ("managed", ["codex"]),
            ("mixed", ["claude", "agy"]),
        ):
            with self.subTest(name=name):
                total += self.case(name, providers)
        self.assertEqual(total, 8)


LOCAL = """
import json,pathlib,sys
tool=pathlib.Path(sys.argv[0]).name
prompt=sys.argv[-1] if tool=="agy" else sys.stdin.read()
data=json.loads(prompt.splitlines()[-1])
actions=[]
if data.get("context")=="fresh":
    labels=["脚距" if data["task"].endswith("脚距") else "重心"]
elif data["mission"]["strategy"] in ("native","solo"):
    labels=["脚距","重心"]
else:
    labels=[]
for label in labels:
    if data.get("mission",{}).get("strategy")=="native":
        actions.append({"op":"native_result","role":"explore","provider":"codex","text":"原生回执样本 · "+label})
    actions.append({"op":"idea","text":"固定样本 · "+label,"mechanism":label,"probe":"倾斜底板，记录离地角度"})
reply=json.dumps({"summary":"本地回放","actions":actions,"next":"wait"})
if tool=="codex":
    print(json.dumps({"type":"item.completed","item":{"type":"agent_message","text":reply}}))
elif tool=="claude":
    print(json.dumps({"type":"result","result":reply}))
else:
    print(json.dumps({"event":"result","result":{"status":"OK","response":reply}}))
"""
