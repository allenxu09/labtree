"""Evidence should cross a role boundary only when selected."""

import json
from pathlib import Path
import unittest

from labtree.autonomy import agents, continuity, dialogues, progress, service, workspace
from labtree.autonomy.schema import Access, Dispatch, Sample
from labtree.autonomy.storage import authorize, database, find, record
from tests import test_autonomy as fixtures


class EvidenceScopes(unittest.TestCase):
    start = fixtures.AutonomyTest.start
    send = fixtures.AutonomyTest.send

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        self.tools = ["agy", "claude", "codex"]
        authorize(self.store, Access(providers=self.tools,native_agent=True))
        self.store.add_node(node_id="v7", title="Version Seven", verdict="provisional ranking")
        self.store.add_node(node_id="v8", title="Not the viewed version", verdict="other verdict")
        self.start(providers=self.tools,scope={"nodes":["v8"]})
        self.send("memory", kind="constraint",text="do not run another experiment")
        self.send("memory", kind="hypothesis",text="unconfirmed ranking",node="v7")
        self.send("idea",text="old consensus",mechanism="existing theory")
        with database(self.store) as db:
            self.obs = record(db,self.mid,"observation",{
                "node":"v7","title":"底座偏移","summary":"Step 28","kind":"chart","metric":"train/kl",
                "facts":["0.063844 与 0.006877"],"observedAt":"2026-12-28T05:32:44Z",
            })
            record(db,self.mid,"message",{"text":"note only for another agent","targets":["other"]})

    def test_review_gets_the_measurement_but_has_no_source_checkout_history_or_tools(self):
        (self.store.root/"README.md").write_text("previous winner")
        request=Dispatch(kind="agent",role="review",instruction="Check this comparison",inputs=[self.obs],
                         node="v7",provider="claude")
        with database(self.store) as db:
            ident=service.apply(self.store,db,self.mid,request)
            job=find(db,"tasks",ident)
            text=agents.prompt(self.store,db,job)
            self.assertIn("0.063844",text)
            self.assertIn("do not run another experiment",text)
            for hidden in ("unconfirmed ranking","other verdict","provisional ranking","old consensus","note only"):
                self.assertNotIn(hidden,text)
            folder,revision=workspace.prepare(self.store,job,None,Path(self.root))
            self.assertIsNone(revision)
            self.assertFalse(list(folder.iterdir()))
        for tool in self.tools:
            self.assertEqual(agents.transport(tool,request,False,{}),"cli")
            argv=agents.argv(tool,request,text,"")
            if tool=="claude":
                self.assertEqual(argv[argv.index("--tools")+1],"")
            elif tool=="codex":
                self.assertIn("features.shell_tool=false",argv)
            else:
                self.assertIn("command(*)",argv[argv.index("--settings")+1])

    def test_same_observation_has_different_roles_and_no_implicit_creative_history(self):
        with database(self.store,write=False) as db:
            direct=progress.turn(self.store,db,self.mid,"为什么？",
                {"id":"q","observation":self.obs,"focus":"v7"},"lead-test",first=True)
            review=service.preview_sample(self.store,db,self.mid,Sample(instruction="Read evidence",
                providers=["claude"],context="review",inputs=[self.obs],role="review"))[0]["prompt"]
            blind=service.preview_sample(self.store,db,self.mid,Sample(instruction="Assess distribution shift",
                providers=["claude"],context="fresh"))[0]["prompt"]
        self.assertIn("0.063844",direct)
        self.assertIn("0.063844",review)
        self.assertNotIn("0.063844",blind)
        self.assertNotIn("Try another mechanism",blind)
        self.assertNotIn("old consensus",review)
