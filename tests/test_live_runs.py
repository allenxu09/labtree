import json
import sys
import time
import unittest
from unittest.mock import patch

from click.testing import CliRunner

from labtree.autonomy import agents, live, runner, scheduler, service
from labtree.autonomy.schema import Access, Budget, Dispatch, Lead, Start
from labtree.autonomy.storage import authorize, database, find, history, record, tasks
from labtree.cli import main
from tests import test_autonomy as fixtures


class LiveRunsTest(unittest.TestCase):
    project_client = fixtures.AutonomyTest.project_client

    def setUp(self):
        fixtures.AutonomyTest.setUp(self)
        self.store.add_node(node_id="v1", title="Baseline")
        authorize(self.store, Access(providers=["agy"], native_agent=True))

    def test_wait_in_workspace_from_project_chat_and_sole_goal(self):
        script = self.store.root / "render.py"
        script.write_text("""
import base64, os, pathlib, sys
out = pathlib.Path(os.environ["LABTREE_RUN_OUT"])
assert out == pathlib.Path.cwd() / "runs/exp1"
print("rendering")
(out / "foo.png").write_bytes(base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="))
print("finished")
print("diagnostic", file=sys.stderr)
""")

        def work_once(store):
            with patch.object(scheduler, "launch", side_effect=runner.execute) as launch:
                scheduler.worker(store, once=True)
                launch.assert_called_once()

        for project in (True, False):
            with self.subTest(project=project), patch.object(scheduler, "ensure_worker", work_once):
                if not project:
                    with database(self.store) as db:
                        goal = service.start(self.store, db, Start(
                            goal="Try v1", providers=["agy"], limits=Budget(runs=1),
                        ), discussion=True)
                result = CliRunner().invoke(main, [
                    "--repo", str(self.store.root), "run", "--node" if project else "--version", "v1",
                    "--inplace", "--out", "runs/exp1", "--wait", "--", sys.executable, script.name,
                ], env={"LABTREE_GOAL": None, "LABTREE_TASK": None})
                self.assertEqual(result.exit_code, 0, result.output or str(result.exception))
                data = json.loads(result.output)
                self.assertEqual((data["state"], data["exit_code"]), ("done", 0), data)
                self.assertEqual(data["tail"], ["rendering", "finished"])
                with database(self.store) as db:
                    mid = service.project_chat(self.store, db) if project else goal
                    job = find(db, "tasks", data["task"])
                    self.assertEqual(job["mission"], mid)
                    self.assertIsNone(job["revision"])
                    self.assertEqual(find(db, "missions", mid)["state"], "discussion" if project else "active")
                    self.assertEqual(len(history(db, mid, "round")), 0 if project else 1)
                client = self.project_client()
                base = f"/api/autonomy/missions/{mid}/runs/{data['task']}"
                info = client.get(base + "/live").json()
                self.assertEqual(info["stdout"], "rendering\nfinished\n")
                self.assertEqual(info["stderr"], "diagnostic\n")
                self.assertEqual(info["lines"], data["tail"])
                self.assertEqual(info["image_count"], 1)
                self.assertEqual(info["files"][0]["path"], "out:foo.png")
                image = client.get(base + "/file", params={"path": "out:foo.png"})
                self.assertEqual(image.headers["content-type"], "image/png")
                self.assertEqual(image.headers["x-content-type-options"], "nosniff")
                self.assertEqual(image.headers["cache-control"], "private, no-store")
                self.assertTrue(image.content.startswith(b"\x89PNG"))
                (self.store.root / "runs/exp1/foo.png").unlink()
                self.assertEqual(client.get(base.replace(mid, "other") + "/live").status_code, 404)
                self.assertEqual(client.get(base + "/file", params={"path": "out:../../render.py"}).status_code, 404)

    def test_lead_live_before_public_text_and_output_scope(self):
        with database(self.store) as db:
            mid = service.project_chat(self.store, db)
            service.ask_lead(self.store, db, mid, Lead(text="Render", intent="discuss", after_completion=True))
            lead = tasks(db, mid)[0]["id"]
            run = service.queue(self.store, db, mid, Dispatch(
                kind="run", node="v1", target="local", instruction="Render",
            ), lead, local_args=["render"])
            db.execute("UPDATE tasks SET state='running', started=?", (time.time(),))
        folder = self.store.dir / "runs" / run
        output = folder / "output"
        output.mkdir(parents=True)
        (folder / "stderr").write_bytes(b"x" * 20000 + b"\n1\n 2 \n\n3\n\x1b[32m4\x1b[0m\n")
        (output / "render.jpg").write_bytes(b"jpg")
        (output / ".hidden").write_text("private")
        (output / "leak").symlink_to(folder / "stderr")
        client = self.project_client()
        base = f"/api/autonomy/missions/{mid}"
        response = client.get(f"{base}/tasks/{lead}/live").json()
        self.assertEqual((response["text"], response["tools"]), ("", 0))
        active = response["active_runs"][0]
        self.assertEqual((active["id"], active["label"], active["image_count"]), (run, "Render", 1))
        self.assertEqual(active["lines"], ["2", "3", "4"])
        info = client.get(f"{base}/runs/{run}/live").json()
        self.assertLessEqual(len(info["stderr"]), 16384)
        self.assertEqual([f["path"] for f in info["files"]], ["output:render.jpg"])
        for path in ("output:leak", "output:.hidden", "output:../stderr", "out:render.jpg", f"output:{folder}/stderr"):
            self.assertEqual(client.get(f"{base}/runs/{run}/file", params={"path": path}).status_code, 404)
        self.assertEqual(client.get(f"{base}/runs/{lead}/live").status_code, 404)

    def test_workspace_output_cannot_escape(self):
        (self.store.root / "link").symlink_to(self.root, target_is_directory=True)
        with database(self.store) as db:
            mid = service.project_chat(self.store, db)
            for name in ("../outside", str(self.root), "link/out"):
                with self.subTest(name=name), self.assertRaises(ValueError):
                    cmd = Dispatch(kind="run", node="v1", instruction="Render", target="local", output_dir=name)
                    service.queue(self.store, db, mid, cmd, "local", local_args=["render"])

    def test_interleaved_tool_labels(self):
        turn = live.Turn(self.root, time.time())
        for label in ("read", "search", "read", "search", "render", "read"):
            turn.accept("tool", label)
        self.assertEqual(turn.tools, 6)
        self.assertEqual([s["label"] for s in turn.steps], ["read", "search", "render", "read"])

    def test_codex_cli_steps_preserve_final_answer(self):
        answer = {"summary": "Ready", "actions": [{"op": "idea", "text": "Try v2"}]}
        events = [
            {"type": "thread.started", "thread_id": "session"},
            {"type": "item.started", "item": {"type": "command_execution", "command": "pwd"}},
            {"type": "item.completed", "item": {"type": "file_change", "changes": [{"path": "a.py"}, {"path": "b.py"}]}},
            {"type": "item.started", "item": {"type": "mcp_tool_call", "tool": "lookup"}},
            {"type": "item.completed", "item": {"type": "file_change", "changes": []}},
            {"type": "item.completed", "item": {"type": "mcp_tool_call", "name": "fetch"}},
            {"type": "item.completed", "item": {"type": "agent_message", "text": json.dumps(answer)}},
            {"type": "turn.completed", "usage": {"input_tokens": 12}},
        ]
        stdout = self.root / "stdout"
        stdout.write_text("".join(json.dumps(event) + "\n" for event in events))
        turn = live.Turn(self.root, time.time(), capture_text=False)
        turn.poll()
        self.assertEqual([s["label"] for s in turn.steps], ["Run pwd", "Edit a.py", "Tool lookup", "Edit files", "Tool fetch"])
        self.assertEqual(agents.read_answer(stdout), (answer, "session", {"input_tokens": 12}))

    def test_running_agent_live_and_waiting_goal(self):
        with database(self.store) as db:
            mid = service.start(self.store, db, Start(goal="Explore", mode="autonomous", providers=["agy"]))
            agent = service.queue(self.store, db, mid, Dispatch(kind="agent", provider="agy", instruction="Check v1"), "human")
            run = service.queue(self.store, db, mid, Dispatch(
                kind="run", node="v1", target="local", instruction="Render",
            ), "human", local_args=["render"])
            db.execute("UPDATE tasks SET state='running', started=100 WHERE mission=?", (mid,))
            starting = service.queue(self.store, db, mid, Dispatch(kind="agent", provider="agy", instruction="Check v2"), "human")
            db.execute("UPDATE tasks SET state='starting', started=101 WHERE id=?", (starting,))
            db.execute("UPDATE missions SET state='waiting' WHERE id=?", (mid,))
        client = self.project_client()
        endpoint = f"/api/autonomy/missions/{mid}/tasks/{agent}/live"
        self.assertEqual(client.get(endpoint.replace(agent, run)).status_code, 404)
        self.assertEqual(client.get(endpoint.replace(mid, "other")).status_code, 404)
        self.assertEqual(client.get("/api/autonomy").json()["autonomous_live"][0]["activity"], "子 Agent · Check v1")
        with database(self.store) as db:
            record(db, mid, "tool", {"task": agent, "name": "Journal step"})
        self.assertEqual(client.get(endpoint).json()["activity"], "Journal step")

        folder = self.store.dir / "runs" / agent
        folder.mkdir(parents=True)
        turn = live.Turn(folder, 100, capture_text=False)
        turn.accept("tool", "Read v1", at=105)
        turn.accept("text", '{"actions":', at=106)
        turn.flush()
        self.assertEqual(client.get(endpoint).json(), {
            "text": "", "tools": 1, "activity": "Read v1", "steps": [{"label": "Read v1", "elapsed": 5}],
        })
        item = client.get("/api/autonomy").json()["autonomous_live"][0]
        self.assertEqual((item["state"], item["running_agents"], item["lead_task"]), ("waiting", 2, None))
        self.assertEqual((item["active_task"], item["activity"], item["started"]), (agent, "Read v1", 100))
        with database(self.store) as db:
            db.execute("UPDATE tasks SET state='done' WHERE id=?", (agent,))
        self.assertIsNone(client.get(endpoint).json())

    def test_background_turn_previews_steps_without_action_text(self):
        answer = {"summary": "measured", "actions": [{"op": "idea", "text": "Try v2"}]}
        events = [
            {"type": "labtree.public", "event": "submitted", "at": 101},
            {"type": "labtree.public", "event": "tool", "text": "Read", "at": 102},
            {"type": "labtree.public", "event": "status", "text": "Checking v1", "at": 103},
            {"type": "labtree.public", "event": "text", "text": '{"actions":', "at": 104},
            {"type": "result", "session_id": "session", "result": json.dumps(answer)},
        ]
        stdout = self.root / "stdout"
        stdout.write_text("".join(json.dumps(event) + "\n" for event in events))
        live.Turn(self.root, 100, capture_text=False).poll()
        self.assertEqual(json.loads((self.root / "public.json").read_text()), {
            "text": "", "tools": 1, "submitted_seconds": 1, "activity": "Checking v1",
            "steps": [{"label": "Read", "elapsed": 2}, {"label": "Checking v1", "elapsed": 3}],
        })
        self.assertEqual(agents.read_answer(stdout, public_text=False), (answer, "session", {}))

    def test_autonomous_lead_live_prefers_public_preview_over_journal(self):
        with database(self.store) as db:
            mid = service.start(self.store, db, Start(goal="Explore", mode="autonomous", providers=["agy"]))
            lead = service.queue(self.store, db, mid, Dispatch(kind="agent", instruction="Assess"), "scheduler", lead=True)
            run = service.queue(self.store, db, mid, Dispatch(
                kind="run", node="v1", target="local", instruction="Render",
            ), lead, local_args=["render"])
            db.execute("UPDATE tasks SET state='running', started=100 WHERE mission=?", (mid,))
            for i in range(13):
                with patch("time.time", return_value=100 + i):
                    record(db, mid, "tool", {"task": lead, "name": f"step {i}"})
            record(db, mid, "tool", {"task": run, "name": "unrelated"})
        client = self.project_client()
        endpoint = f"/api/autonomy/missions/{mid}/tasks/{lead}/live"
        data = client.get(endpoint).json()
        self.assertEqual((data["text"], data["tools"], data["activity"]), ("", 13, "step 12"))
        self.assertEqual(data["steps"], [{"label": f"step {i}", "elapsed": i} for i in range(1, 13)])
        self.assertEqual(data["active_runs"][0]["id"], run)
        self.assertEqual(client.get("/api/autonomy").json()["autonomous_live"], [{
            "id": mid, "goal": "Explore", "state": "active", "round": 1, "lead_task": lead,
            "active_task": lead, "running_agents": 0,
            "started": 100, "activity": "step 12", "running_runs": 1,
        }])

        folder = self.store.dir / "runs" / lead
        folder.mkdir(parents=True)
        turn = live.Turn(folder, 100, capture_text=False)
        turn.accept("tool", "Read", at=115)
        turn.flush()
        self.assertEqual(client.get(endpoint).json()["activity"], "Read")
        with database(self.store) as db:
            db.execute("UPDATE tasks SET state='done' WHERE id=?", (lead,))
        self.assertIsNone(client.get(endpoint).json())
        item = client.get("/api/autonomy").json()["autonomous_live"][0]
        self.assertIsNone(item["lead_task"])
        self.assertEqual(item["activity"], "Render")

    def test_autonomous_index_only_lists_four_recent_open_goals(self):
        with database(self.store) as db:
            for i, state in enumerate(["active"] * 4 + ["waiting", "paused", "active"]):
                mode = "assisted" if i == 6 else "autonomous"
                mid = service.start(self.store, db, Start(goal=f"Goal {i}", mode=mode, providers=["agy"]))
                db.execute("UPDATE missions SET state=?, changed=? WHERE id=?", (state, i, mid))
        items = self.project_client().get("/api/autonomy").json()["autonomous_live"]
        self.assertEqual([item["goal"] for item in items], ["Goal 4", "Goal 3", "Goal 2", "Goal 1"])

    def test_workspace_file_preview_and_boundaries(self):
        img = self.store.root / "runs" / "renders" / "grid.png"
        img.parent.mkdir(parents=True)
        img.write_bytes(b"\x89PNG\r\n\x1a\n")
        note = self.store.root / "README.md"
        note.write_text("# Summary\n", encoding="utf-8")
        client = self.project_client()
        res_rel = client.get("/api/autonomy/workspace-file", params={"path": "runs/renders/grid.png"})
        self.assertEqual(res_rel.status_code, 200)
        self.assertEqual(res_rel.headers["content-type"], "image/png")
        res_file = client.get("/api/autonomy/workspace-file", params={"path": f"file://{img}"})
        self.assertEqual(res_file.status_code, 200)
        self.assertEqual(res_file.content, b"\x89PNG\r\n\x1a\n")
        res_anchor = client.get("/api/autonomy/workspace-file", params={"path": f"file://{note}#L1-L5"})
        self.assertEqual(res_anchor.status_code, 200)
        self.assertIn("# Summary", res_anchor.text)
        for bad in (".labtree/runtime.db", "../outside.txt", f"file://{self.root}/outside.txt"):
            self.assertEqual(client.get("/api/autonomy/workspace-file", params={"path": bad}).status_code, 404)

    def test_mode_propagation_context_prompts_and_cli_switch(self):
        from labtree.autonomy import intro, progress

        with database(self.store) as db:
            mid = service.start(self.store, db, Start(goal="Auto goal", providers=["agy"], mode="assisted"), discussion=True)
            project = service.project_chat(self.store, db)
            run_id = service.queue(self.store, db, project, Dispatch(
                kind="run", node="v1", target="local", instruction="Probe",
            ), "local", local_args=["probe"])
            db.execute("UPDATE tasks SET state='running', started=? WHERE id=?", (time.time(), run_id))

        ctx = intro.context(self.store)
        goal_item = next(g for g in ctx["goals"] if g["id"] == mid)
        self.assertEqual(goal_item["mode"], "assisted")
        self.assertIn(run_id, [r["id"] for r in ctx["running"]])

        with database(self.store, write=False) as db:
            assisted_prompt = progress.turn(self.store, db, mid, "看看现状", {"id": "q1", "intent": "discuss"}, "lead-1")
            self.assertIn('"mode":"assisted"', assisted_prompt)
            self.assertIn("Current mode is assisted", assisted_prompt)

        with patch.object(scheduler, "ensure_worker", return_value={"running": True}):
            res = CliRunner().invoke(main, ["--repo", str(self.store.root), "mode", "autonomous"])
            self.assertEqual(res.exit_code, 0, res.output)
            payload = json.loads(res.output)
            self.assertEqual((payload["goal"], payload["mode"], payload["state"]), (mid, "autonomous", "active"))

        ctx2 = intro.context(self.store)
        self.assertEqual(next(g for g in ctx2["goals"] if g["id"] == mid)["mode"], "autonomous")

        with database(self.store, write=False) as db:
            auto_prompt = progress.turn(self.store, db, mid, "继续", {"id": "q2", "intent": "discuss"}, "lead-2")
            self.assertIn('"mode":"autonomous"', auto_prompt)
            self.assertIn("AUTONOMOUS mode", auto_prompt)
            self.assertNotIn("No unrequested experiments", auto_prompt)

            job = {"id": "lead-auto", "mission": mid, "kind": "lead", "node": None, "provider": "agy",
                   "origin": None, "request": Dispatch(kind="agent", instruction="iterate").model_dump_json()}
            lead_prompt = agents.prompt(self.store, db, job)
            self.assertIn('"mode":"autonomous"', lead_prompt)

    def test_read_run_extracts_progress_curves_image_meta_and_preserves_images(self):
        with database(self.store) as db:
            mid = service.project_chat(self.store, db)
            run = service.queue(self.store, db, mid, Dispatch(
                kind="run", node="v1", target="local", instruction="Eval", output_dir="runs/v7",
            ), "local", local_args=["eval"])
            db.execute("UPDATE tasks SET state='running', started=? WHERE id=?", (time.time(), run))
        out = self.store.root / "runs/v7"
        (out / "renders").mkdir(parents=True)
        (out / "cases").mkdir(parents=True)
        (out / "forks").mkdir(parents=True)
        # Older render PNG should not be evicted by 75 newer non-image files
        png = out / "renders" / "CMP28-01_v7_stage1.png"
        png.write_bytes(b"\x89PNG\r\n\x1a\n")
        (out / "cases" / "CMP28-01_v7_stage1.json").write_text(json.dumps({
            "case": {"id": "CMP28-01", "family": "helicopter", "split": "unseen", "prompt": "A rescue helicopter"},
            "row": {"parts": 42, "stop_reason": "eos"},
        }))
        (out / "progress.json").write_text(json.dumps({
            "status": "running", "eta": "120s",
            "waves": [{"name": "stage1", "status": "done"}, {"name": "eval", "status": "running"}],
            "workers": [{"name": "gpu0", "eval_step": 10, "total": 20, "detail": "CMP28-01"}],
        }))
        (out / "stage1-lora.json").write_text(json.dumps([
            {"step": 1, "loss": 0.5, "peak_bytes": 1000},
            {"step": 2, "loss": 0.4, "peak_bytes": 1000},
            {"step": 3, "loss": 0.3, "peak_bytes": 1000},
        ]))
        for i in range(75):
            (out / "forks" / f"{i:03d}.json").write_text("{}")

        info = self.project_client().get(f"/api/autonomy/missions/{mid}/runs/{run}/live").json()
        self.assertEqual(info["image_count"], 1)
        self.assertTrue(any(f["path"] == "out:renders/CMP28-01_v7_stage1.png" for f in info["files"]))
        self.assertEqual(info["progress"]["status"], "running")
        self.assertEqual(len(info["progress"]["waves"]), 2)
        self.assertEqual(len(info["curves"]), 1)
        self.assertEqual(info["curves"][0]["name"], "stage1-lora")
        self.assertEqual(info["curves"][0]["metrics"], ["loss"])
        meta = info["image_meta"]["out:renders/CMP28-01_v7_stage1.png"]
        self.assertEqual(meta["case_id"], "CMP28-01")
        self.assertEqual(meta["family"], "helicopter")
        self.assertEqual(meta["split"], "unseen")
        self.assertIn("rescue helicopter", meta["prompt"])
        self.assertIn("parts: 42", meta["badges"])

        # Auto-discovered autonomous run curves also populate /api/nodes/{id}/curves when metrics_source is unset
        from labtree.metrics import effective_node_config
        curves = live.load_node_run_curves(self.store, "v1", effective_node_config(self.store.load_config(), self.store.get_node("v1")))
        self.assertIsNotNone(curves)
        self.assertEqual(curves["source"], "runs/v7")
        self.assertEqual([s["arm"] for s in curves["series"]], ["stage1-lora"])
        self.assertEqual(len(curves["series"][0]["metrics"]["loss"]), 3)
