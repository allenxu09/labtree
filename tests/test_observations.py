import json
import unittest

from click.testing import CliRunner

from labtree.autonomy import dialogues, observations
from labtree.autonomy.schema import Access
from labtree.autonomy.storage import authorize, database
from labtree.cli import main
from tests import test_autonomy as fixtures


class ObservationTest(unittest.TestCase):
    start = fixtures.AutonomyTest.start
    project_client = fixtures.AutonomyTest.project_client
    state = fixtures.AutonomyTest.state

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        authorize(self.store, Access(providers=["agy", "codex"], native_agent=True))
        self.store.add_node(node_id="v7", title="Results")
        self.start(providers=["agy"], scope={"nodes": ["v7"]})
        self.base = f"/api/autonomy/missions/{self.mid}/observations"
        self.client = self.project_client()
        self.item = {
            "kind": "chart", "node": "v7", "title": "底座偏移", "summary": "Step 28 峰值",
            "facts": ["Seed 43 的原始值为 0.063844"], "observedAt": "2026-12-28T05:32:44Z",
            "metric": "train/kl", "steps": [28], "series": ["a/43"], "smoothing": 0.5,
        }

    def capture(self):
        res = self.client.post(self.base, json={"thread": self.mid, "item": self.item},
                               headers={"Idempotency-Key": "selection"})
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()["id"]

    def test_freeze_read_and_roundtrip_without_model(self):
        ident = self.capture()
        self.assertEqual(self.capture(), ident)
        expected = dict(self.item, id=ident)
        self.assertEqual(self.client.get(self.base + "/" + ident).json(), expected)
        self.assertEqual(self.state()["tasks"], [])
        for args in ([ident], ["--thread", self.mid]):
            result = CliRunner().invoke(main, ["--repo", str(self.store.root), "inspect", *args])
            self.assertEqual(result.exit_code, 0, result.output)
            self.assertEqual(json.loads(result.output), expected)
        self.item["steps"] = [29]
        self.assertEqual(self.client.post(self.base, json={"thread": self.mid, "item": self.item},
                         headers={"Idempotency-Key": "selection"}).status_code, 409)

    def test_no_observation_leak_after_clear(self):
        ident = self.capture()
        with database(self.store) as db:
            changed = dialogues.update(self.store, db, self.mid, dialogues.Edit(action="clear"))
            self.assertIsNone(observations.current(db, changed["channel"]))
            with self.assertRaises(ValueError):
                observations.resolve(db, changed["channel"], ident)
            with self.assertRaises(ValueError):
                observations.resolve(db, self.mid, ident, "v8")
        self.assertEqual(self.client.post(self.base, json={"thread": self.mid, "item": self.item}).status_code, 409)

    def test_evidence_reaches_native_and_restricted_turns_without_mutating_user_input(self):
        from labtree.autonomy import agents, progress, service
        from labtree.autonomy.schema import Lead
        from labtree.autonomy.storage import find

        selection = self.capture()
        with database(self.store) as db:
            qid = service.ask_lead(self.store, db, self.mid,
                                   Lead(focus="v7", text="怎么回事？", intent="discuss", observation=selection))
            job = db.execute("SELECT * FROM tasks WHERE origin=?", (qid,)).fetchone()
            question = service.lead_request(db, job)
            self.assertEqual(question["text"], "怎么回事？")
            native = progress.turn(self.store, db, self.mid, question["text"], question, job["id"], first=True)
            restricted = agents.prompt(self.store, db, job)
            for prompt in (native, restricted):
                self.assertIn("0.063844", prompt)
                self.assertIn("train/kl", prompt)
                self.assertIn("怎么回事？", prompt)
            self.assertEqual(find(db, "journal", qid)["kind"], "lead")
            with self.assertRaises(ValueError):
                service.ask_lead(self.store, db, self.mid, Lead(text="?", intent="discuss", observation=qid))

    def test_native_share_recall_and_public_navigation_are_scoped(self):
        from labtree.autonomy import evidence, service
        from labtree.autonomy.schema import Memory, Message

        def run(*args, data=None, expect=True):
            result=CliRunner().invoke(main, ["--repo",str(self.store.root),*args],
                                      env={"LABTREE_GOAL":self.mid}, input=data)
            self.assertEqual(result.exit_code==0,expect,result.output)
            return json.loads(result.output) if expect else result.output

        payload=json.dumps(self.item)
        key=run("observe","--key","native",data=payload)["id"]
        self.assertEqual(key,run("observe","--key","native",data=payload)["id"])
        self.assertEqual(run("inspect"),run("evidence",key))
        with database(self.store) as db:
            view=evidence.discussion(db,self.mid)
            self.assertEqual(view["latest_observation"]["item"],self.item)
            self.assertEqual(evidence.discussion(db,self.mid,view["cursor"])["updates"],[])
            memory=service.apply(self.store,db,self.mid,Memory(kind="fact",text="底座偏移来自 train/kl",node="v7",evidence=[key]))
            service.apply(self.store,db,self.mid,Memory(kind="fact",text="底座偏移的全局注记",scope="global"))
            hidden=service.apply(self.store,db,self.mid,Message(text="unrelated note"))
        result=run("recall","底座偏移","--scope","project","--version","v7")
        self.assertEqual([m["id"] for m in result["matches"]],[memory])
        self.assertEqual(run("evidence",memory)["evidence"]["evidence"],[key])
        self.assertNotIn("unrelated note",run("evidence",hidden,expect=False))
        self.assertEqual(self.state()["tasks"],[])

    def test_prior_observation_is_replayable_but_not_carried_on_clear(self):
        from labtree.autonomy.storage import record

        ident=self.capture()
        with database(self.store) as db:
            question=record(db,self.mid,"lead",{"observation":ident,"text":"为什么","intent":"discuss"})
            record(db,self.mid,"lead_reply",{"target":question,"text":"公开回复"})
            first=dialogues.update(self.store,db,self.mid,dialogues.Edit(action="compact"))
            self.assertEqual(first["seed"]["observation"]["id"],ident)
            second=dialogues.update(self.store,db,self.mid,dialogues.Edit(action="clear"))
            self.assertFalse(second["seed"])
            view=dialogues.snapshot(self.store,db,self.mid)
            self.assertEqual(next(e["body"] for e in view["earlier"] if e["id"]==ident),self.item)
            self.assertIsNone(observations.current(db,second["channel"]))

    def test_linked_view_is_transient_scoped_and_saved_only_on_a_question(self):
        from unittest.mock import patch

        from labtree.autonomy import goal_chat

        with patch.object(goal_chat.shutil, "which", return_value="/example/bin/agy"):
            link=goal_chat.configure(self.store,self.mid,"agy",True)
        url=f"/api/autonomy/missions/{self.mid}/visible"
        update={"thread":self.mid,"tab":"view-a","link":link["id"],"item":self.item}
        before=self.state()["events"]
        self.assertEqual(self.client.put(url,json=update).status_code,200)
        self.assertEqual(self.client.put(url,json=update|{"tab":"view-b","item":None}).status_code,200)
        self.assertEqual(self.state()["events"],before)
        self.assertFalse(self.state()["tasks"])
        result=CliRunner().invoke(main,["--repo",str(self.store.root),"inspect","--visible","--thread",self.mid])
        self.assertEqual(json.loads(result.output),self.item)
        for bad in ({"link":"wrong"},{"item":self.item|{"kind":"log"}},{"item":self.item|{"kind":"sample"}}):
            self.assertEqual(self.client.put(url,json=update|bad).status_code,409)
        with database(self.store) as db:
            self.assertIsNone(observations.visible(self.store,db,"other"))
            self.assertIsNone(observations.current(db,self.mid))
            selected=observations.visible(self.store,db,self.mid,save=True)
            self.assertEqual(observations.visible(self.store,db,self.mid,save=True),selected)
            self.assertEqual(selected["steps"],[28])
            with patch("labtree.autonomy.observations.time.time",return_value=9000000000):
                self.assertIsNone(observations.visible(self.store,db,self.mid))
        self.client.put(url,json=update|{"item":None})
        with database(self.store,write=False) as db:
            self.assertIsNone(observations.visible(self.store,db,self.mid))
            self.assertEqual(observations.current(db,self.mid)["id"],selected["id"])
        self.assertEqual(self.client.put(url,json=update).status_code,200)
        goal_chat.configure(self.store,self.mid,"agy",False)
        with database(self.store,write=False) as db:
            self.assertIsNone(observations.visible(self.store,db,self.mid))
