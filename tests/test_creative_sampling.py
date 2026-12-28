"""Creative sampling controls, exercised without a provider or worker."""

import unittest

from labtree.autonomy import agents, service
from labtree.autonomy.schema import Access, Dispatch, Sample
from labtree.autonomy.storage import authorize, database, find
from tests import test_autonomy as fixtures


class SamplingTest(unittest.TestCase):
    start = fixtures.AutonomyTest.start
    send = fixtures.AutonomyTest.send
    state = fixtures.AutonomyTest.state
    project_client = fixtures.AutonomyTest.project_client

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        self.providers = ["claude", "codex"]
        authorize(self.store, Access(providers=self.providers))
        self.start(providers=self.providers)

    def test_changed_prompt_or_model_is_rejected_before_execution(self):
        req = Dispatch(kind="agent", context="fresh", instruction="Test width", provider="claude")
        job = {"kind": "agent", "provider": "claude", "request": req.model_dump_json()}
        text = agents.prompt(None, None, job)
        req.expected_prompt = agents.prompt_signature(req.model_dump(), text)
        job["request"] = req.model_dump_json()
        self.assertEqual(agents.prompt(None, None, job), text)
        for change in [{"model": "different"}, {"constraints": ["Extra condition"]}]:
            job["request"] = req.model_copy(update=change).model_dump_json()
            with self.assertRaisesRegex(ValueError, "重新预览"):
                agents.prompt(None, None, job)

    def test_each_draw_keeps_its_model_and_perspective_even_for_one_provider(self):
        routes = [
            {"provider": "claude", "model": "first", "effort": "high", "perspective": "width"},
            {"provider": "codex", "model": "second", "effort": "minimal", "perspective": "height"},
            {"provider": "claude", "model": "third", "perspective": "direction"},
        ]
        self.send("sample", instruction="Test", count=4, routes=routes)
        batch = next(e["body"] for e in self.state()["events"] if e["kind"] == "sample")
        jobs = {t["id"]: t["request"] for t in self.state()["tasks"]}
        for item, route in zip(batch["members"], routes + routes[:1], strict=True):
            self.assertEqual(item["perspective"], route["perspective"])
            self.assertEqual(jobs[item["task"]]["instruction"], "Test\nPerspective: " + route["perspective"])
            for key in ("provider", "model", "effort"):
                self.assertEqual(jobs[item["task"]][key], route.get(key, ""))

    def test_draws_cannot_bypass_user_routes_or_partially_queue(self):
        self.start(providers=self.providers, subagent={
            "rules": {"explore": {"provider": "claude", "model": "locked", "locked": True}}
        })
        routes = [{"provider": "claude"}, {"provider": "claude", "model": "other"}]
        with self.assertRaisesRegex(ValueError, "锁定"):
            self.send("sample", instruction="Test", count=2, routes=routes)
        with database(self.store) as db, self.assertRaisesRegex(ValueError, "操作者"):
            service.apply(self.store, db, self.mid, Sample(instruction="Test", routes=routes), source="native")
        self.assertFalse(self.state()["tasks"])
        self.send("sample", instruction="Test", count=1, routes=routes[:1])
        self.assertEqual(self.state()["tasks"][0]["request"]["model"], "locked")

    def test_preview_inherited_materials_are_read_only_and_match_queued_prompts(self):
        self.start(providers=self.providers, models={"codex": "default-model"})
        idea = self.send("idea", text="Wider base", mechanism="width")
        spec = {
            "instruction": "Modify this idea",
            "context": "informed",
            "inputs": [idea],
            "count": 2,
            "routes": [
                {"provider": "codex", "perspective": "low compute"},
                {"provider": "claude", "model": "chosen", "effort": "low"},
            ],
        }
        before = self.state()["events"]
        result = self.project_client().post("/api/autonomy/sample/preview?mission_id=" + self.mid, json=spec)
        self.assertEqual(result.status_code, 200, result.text)
        preview = result.json()
        self.assertEqual([p["model"] for p in preview], ["default-model", "chosen"])
        self.assertIn("Wider base", preview[0]["prompt"])
        self.assertNotIn("low compute", preview[1]["prompt"])
        self.assertFalse(self.state()["tasks"])
        self.assertEqual(before, self.state()["events"])
        spec["confirmations"] = [p["signature"] for p in preview]
        self.send("sample", **spec)
        with database(self.store, write=False) as db:
            for task, item in zip(self.state()["tasks"], preview, strict=True):
                job = find(db, "tasks", task["id"])
                self.assertEqual(agents.prompt(self.store, db, job), item["prompt"])
        self.send("memory", kind="constraint", text="New constraint")
        with self.assertRaisesRegex(ValueError, "重新预览"):
            self.send("sample", **spec)
        self.assertEqual(len(self.state()["tasks"]), 2)

    def test_preview_rejects_hidden_or_out_of_scope_inputs(self):
        note = self.send("message", text="Private", targets=["someone"])
        spec = {"instruction": "Test", "inputs": [note], "providers": ["codex"]}
        with database(self.store, write=False) as db:
            with self.assertRaisesRegex(ValueError, "公开证据"):
                service.preview_sample(
                    self.store, db, self.mid, Sample(**spec, context="review")
                )
            with self.assertRaisesRegex(ValueError, "独立采样"):
                service.preview_sample(self.store, db, self.mid, Sample(**spec))
        self.start(providers=self.providers)
        with (
            database(self.store, write=False) as db,
            self.assertRaisesRegex(ValueError, "outside"),
        ):
            service.preview_sample(
                self.store, db, self.mid, Sample(**spec, context="informed")
            )

    def test_ideas_can_cite_an_observation_and_retry_without_losing_their_sources(self):
        from labtree.autonomy.schema import Idea
        from labtree.autonomy.storage import record

        base = self.send("idea", text="Widen base")
        private = self.send("message", text="private", targets=["one-worker"])
        with database(self.store) as db:
            ref = record(db, self.mid, "observation", {"node": "bird", "summary": "tilt changed"})
            cmd = Idea(text="Lower centre", sources=[base, ref])
            first = service.apply(self.store, db, self.mid, cmd, request_id="fusion")
            self.assertEqual(first, service.apply(self.store, db, self.mid, cmd, request_id="fusion"))
        self.assertEqual(len(self.state()["ideas"]), 2)
        with self.assertRaisesRegex(ValueError, "公开证据"):
            self.send("idea", text="Test", sources=[private])
        self.start(providers=self.providers)
        with self.assertRaisesRegex(ValueError, "outside"):
            self.send("idea", text="Test", sources=[ref])

    def test_channel_preview_uses_linked_routing_without_queuing_against_the_workspace(self):
        self.start(providers=self.providers, subagent={
            "rules": {"explore": {"provider": "claude", "model": "fixed", "locked": True}}
        })
        goal = self.mid
        result = self.project_client().post("/api/autonomy/conversations", json={
            "action": "new", "goals": [goal], "provider": "codex",
        })
        self.assertEqual(result.status_code, 200, result.text)
        self.mid = result.json()["channel"]
        idea = self.send("idea", text="Only in this conversation")
        spec = {
            "instruction": "A focused variation", "count": 1, "inputs": [idea],
            "context": "focused", "routes": [{"provider": "claude"}],
        }
        with database(self.store, write=False) as db:
            preview, = service.preview_sample(self.store, db, self.mid, Sample(**spec))
        self.assertEqual(preview["model"], "fixed")
        self.send("sample", **spec, confirmations=[preview["signature"]])
        job = self.state()["tasks"][0]
        with database(self.store, write=False) as db:
            prompt = agents.prompt(self.store, db, find(db, "tasks", job["id"]))
        self.assertEqual(preview["prompt"], prompt)
        self.assertIn("Only in this conversation", prompt)
        self.mid = goal
        self.assertFalse(self.state()["tasks"])

    def test_explicit_observation_copy_is_scoped_and_reaches_only_confirmed_inherited_draws(self):
        self.store.add_node(node_id="v1", title="Bird")
        item = {
            "kind": "chart", "node": "v1", "title": "Tilt", "summary": "Seed 4",
            "facts": ["19.83 degrees"], "observedAt": "2026-12-28T06:00:00Z", "steps": [23],
        }
        client = self.project_client()
        api = "/api/autonomy/missions/"
        original = self.mid
        path = api + original + "/observations"
        source = client.post(path, json={"thread": original, "item": item}).json()["id"]
        reused = client.post(path, json={"goal": original, "source": source, "item": item})
        self.assertEqual(reused.json(), {"id": source})
        self.assertEqual(len([e for e in self.state()["events"] if e["kind"] == "observation"]), 1)
        self.send("message", text="Private unrelated note", targets=["someone"])
        self.start(providers=self.providers)
        path = api + self.mid + "/observations"
        copy = {"source": source, "item": item, "goal": self.mid}
        for invalid in ({"goal": original}, {"source": "observation-unknown"},
                        {"item": item | {"facts": ["modified"]}}, {"thread": self.mid}):
            self.assertEqual(client.post(path, json=copy | invalid).status_code, 409)
        self.assertFalse(any(e["kind"] == "observation" for e in self.state()["events"]))
        saved = client.post(path, json=copy, headers={"Idempotency-Key": "copy"}).json()["id"]
        self.assertNotEqual(saved, source)
        self.assertEqual(client.post(path, json=copy, headers={"Idempotency-Key": "copy"}).json()["id"], saved)
        self.assertEqual(client.get(path + "/" + saved).json()["refs"], [source])
        endpoint = "/api/autonomy/sample/preview?mission_id=" + self.mid
        spec = {"instruction": "Explain", "count": 1, "providers": ["codex"]}
        self.assertNotIn("19.83", client.post(endpoint, json=spec).json()[0]["prompt"])
        with_ref = spec | {"context": "focused", "node": "v1", "inputs": [saved]}
        self.assertEqual(client.post(endpoint, json=with_ref | {"inputs": [source]}).status_code, 409)
        preview, = client.post(endpoint, json=with_ref).json()
        self.assertIn("19.83", preview["prompt"])
        self.assertNotIn("Private unrelated note", preview["prompt"])
        self.assertFalse(self.state()["tasks"])
        self.send("sample", **with_ref, confirmations=[preview["signature"]])
        job, = self.state()["tasks"]
        self.assertEqual(job["request"]["inputs"], [saved])
        with database(self.store, write=False) as db:
            self.assertEqual(agents.prompt(self.store, db, find(db, "tasks", job["id"])), preview["prompt"])

    def test_review_roles_default_to_review_without_overriding_explicit_context(self):
        for role in ("review", "rebut"):
            self.send("dispatch", kind="agent", role=role, provider="claude", instruction="Check")
            self.send("dispatch", kind="agent", role=role, provider="claude", instruction="Check", context="fresh")
        self.send("dispatch", kind="agent", role="explore", provider="claude", instruction="Explore")
        self.assertEqual(
            [t["request"]["context"] for t in self.state()["tasks"]],
            ["review", "fresh", "review", "fresh", "informed"],
        )

    def test_proposal_conditions_survive_as_distinct_fields_in_selected_materials(self):
        conditions = {
            "assumptions": "Rigid base",
            "falsifier": "Lower tilt with a wider base",
            "difference": "Vary width only; keep mass fixed",
        }
        proposal = self.send("idea", text="Widen base", mechanism="geometry", **conditions)
        with database(self.store, write=False) as db:
            preview, = service.preview_sample(self.store, db, self.mid, Sample(
                instruction="Check assumptions", count=1, providers=["codex"], context="review", inputs=[proposal],
            ))
        for field, text in conditions.items():
            self.assertEqual(self.state()["ideas"][0]["body"][field], text)
            self.assertIn(text, preview["prompt"])

    def test_grouping_review_only_proposes_comparisons_and_a_human_can_confirm_or_undo(self):
        from labtree.autonomy import exploration, insights
        from labtree.autonomy.schema import Argument, Idea, Regroup

        a, b, other = [self.send("idea", text=name, mechanism=name) for name in ("width", "base", "mass")]
        refs = [a, b]
        spec = {
            "instruction": "Compare meanings", "grouping_review": True, "inputs": refs,
            "count": 1, "providers": ["claude"],
        }
        with database(self.store, write=False) as db:
            preview, = service.preview_sample(self.store, db, self.mid, Sample(**spec))
        self.assertIn("suggested_mechanism", preview["prompt"])
        self.assertIn(a, preview["prompt"])
        self.assertNotIn(other, preview["prompt"])
        self.assertFalse(self.state()["tasks"])
        with self.assertRaisesRegex(ValueError, "只读评审"):
            self.send("sample", **spec, context="fresh")
        self.send("sample", **spec, confirmations=[preview["signature"]])
        job, = self.state()["tasks"]
        self.assertEqual(job["request"]["context"], "review")
        source = job["id"]
        group = Regroup(ideas=refs, mechanism="surface", reason="Both expand support")
        claim = Argument(kind="claim", text=group.reason, evidence=refs, suggested_mechanism=group.mechanism)
        with database(self.store) as db:
            for command in (
                group, Idea(text="not a grouping"),
                Dispatch(kind="agent", instruction="another call"),
                claim.model_copy(update={"evidence": [a, other]}),
                Argument(kind="challenge", text="not a claim", target=b, evidence=refs),
            ):
                with self.assertRaisesRegex(ValueError, "只能"):
                    service.apply(self.store, db, self.mid, command, source=source)
            proposal = service.apply(self.store, db, self.mid, claim, source=source)
        self.assertEqual(len(self.state()["tasks"]), 1)
        self.assertFalse(exploration.summarize(self.state())["batches"])
        self.assertEqual(len(insights.strategies(self.state())["mechanisms"]), 3)
        with self.assertRaisesRegex(ValueError, "原建议"):
            self.send("regroup", ideas=[a, other], mechanism="surface", reason="test", proposal=proposal)
        change = self.send("regroup", ideas=refs, mechanism=group.mechanism, reason=group.reason, proposal=proposal)
        self.assertEqual(exploration.summarize(self.state())["mechanisms"]["surface"], 2)
        self.send("regroup", undo=change, reason="Different assumptions")
        self.assertEqual(len(exploration.summarize(self.state())["mechanisms"]), 3)

    def test_discussion_draws_scope_each_models_materials_and_confirm_exact_prompts(self):
        from labtree.autonomy.schema import Start

        with database(self.store) as db:
            self.mid = service.start(
                self.store, db, Start(goal="Compare", providers=self.providers), discussion=True,
            )
        a = self.send("message", text="alpha-only-material")
        b = self.send("message", text="beta-only-material")
        data = {
            "context": "informed", "inputs": [a, b], "count": 4, "instruction": "Find explanations",
            "routes": [
                {"provider": "codex", "model": "one", "inputs": [a]},
                {"provider": "claude", "model": "two", "inputs": [b]},
                {"provider": "claude", "model": "three", "inputs": []},
                {"provider": "codex", "model": "four"},
            ],
        }
        result = self.project_client().post("/api/autonomy/sample/preview?mission_id=" + self.mid, json=data)
        self.assertEqual(result.status_code, 200, result.text)
        preview = result.json()
        self.assertEqual([p["inputs"] for p in preview], [[a], [b], [], [a, b]])
        self.assertEqual([p["context"] for p in preview], ["review", "review", "review", "informed"])
        for item in preview:
            for ref, marker in [(a, "alpha-only-material"), (b, "beta-only-material")]:
                self.assertEqual(marker in item["prompt"], ref in item["inputs"])
        data["confirmations"] = [p["signature"] for p in preview]
        swapped = [*data["routes"]]
        swapped[1] = swapped[1] | {"inputs": [a]}
        with self.assertRaisesRegex(ValueError, "重新预览"):
            self.send("sample", **(data | {"routes": swapped}))
        self.assertFalse(self.state()["tasks"])
        self.send("sample", **data)
        with database(self.store, write=False) as db:
            for task, item in zip(self.state()["tasks"], preview, strict=True):
                job = find(db, "tasks", task["id"])
                self.assertEqual(task["request"]["inputs"], item["inputs"])
                self.assertEqual(agents.prompt(self.store, db, job), item["prompt"])

    def test_per_route_references_cannot_expand_the_pool_or_split_blind_or_group_reviews(self):
        a = self.send("idea", text="First")
        b = self.send("idea", text="Second")
        private = self.send("message", targets=["only-one"], text="Hidden")
        route = {"provider": "codex", "inputs": [b]}
        with self.assertRaisesRegex(ValueError, "本批"):
            self.send("sample", context="informed", instruction="Test", inputs=[a], routes=[route])
        with self.assertRaisesRegex(ValueError, "独立抽卡"):
            self.send("sample", instruction="Test", routes=[route | {"inputs": []}])
        with self.assertRaisesRegex(ValueError, "语义归类"):
            self.send("sample", instruction="Test", grouping_review=True, inputs=[a, b], routes=[route])
        with self.assertRaisesRegex(ValueError, "公开证据"):
            self.send("sample", context="review", instruction="Test", inputs=[b, private], routes=[route])
        self.assertFalse(self.state()["tasks"])
