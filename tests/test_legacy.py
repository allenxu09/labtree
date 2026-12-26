"""Isolation checks using synthetic, pre-alpha project files only."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from click.testing import CliRunner
from fastapi.testclient import TestClient

from labtree.autonomy.schema import Access
from labtree.autonomy.storage import authorize, operator
from labtree.cli import main
from labtree.models import ProjectConfig
from labtree.server import create_app
from labtree.store import LabTreeStore


def files(root):
    return {
        p.relative_to(root): (
            p.stat().st_mtime_ns,
            p.read_bytes() if p.is_file() else None,
        )
        for p in root.rglob("*")
    }


class LegacyTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.home = self.root / "operator"
        for module in ("labtree.registry", "labtree.autonomy.storage"):
            self.enterContext(
                patch(module + ".REGISTRY_PATH", self.home / "projects.json")
            )
        self.enterContext(patch.dict("os.environ", LABTREE_HOME=str(self.home)))
        self.old = LabTreeStore(self.root / "old")
        self.old.dir.mkdir(parents=True)
        self.old.config_path.write_text(
            "name: old\npaper_repo: ../other\nfigures_dir: /outside\n"
            "gpu_probe: {command: disabled, rsync_command: disabled}\n"
            "assets: [{label: external, path: ../secret}]\n"
        )
        self.old.tree_path.write_text(
            '{"op":"add_node","node_id":"v1","ts":"1","payload":{"title":"First",'
            '"code_sha":"abcde12","sessions":["codex:mock"],"key_files":["../secret"]}}\n'
            '{"op":"update_node","node_id":"v1","ts":"2","payload":{"metrics_source":"../data"}}\n'
            '{"op":"set_metrics","node_id":"v1","ts":"3","payload":{"metrics_source":"/outside",'
            '"metrics":[{"arm":"model","values":{"score":0.8},"command":"disabled"}]}}\n'
        )
        (self.old.dir / "runtime.db").write_text("must never be opened")
        (self.old.root / "private").write_text("not copied")
        self.before = files(self.old.root)

    def cli(self, store, *args):
        return CliRunner().invoke(main, ["--repo", str(store.root), *args])

    def test_default_open_is_inert_and_read_only_across_switch_and_reopen(self):
        current = LabTreeStore(self.root / "alpha")
        current.init(ProjectConfig(name="Alpha"))
        client = TestClient(create_app(current.root))
        switched = client.post(
            "/api/projects/switch", json={"path": str(self.old.root)}
        ).json()
        view = LabTreeStore(Path(switched["current"]))
        self.assertEqual(view.root.parent, self.home / "views")
        self.assertEqual(switched["legacy"]["mode"], "readonly")
        self.assertEqual(switched["legacy"]["source"], str(self.old.root))
        self.assertNotIn(str(self.old.root), [p["path"] for p in switched["projects"]])
        self.assertEqual(set(view.root.iterdir()), {view.dir})
        self.assertEqual(
            {p.name for p in view.dir.iterdir()},
            {"config.yaml", "tree.jsonl", "legacy.json"},
        )
        original = files(view.root)
        with (
            patch("labtree.server.lookup_session_by_id", side_effect=AssertionError),
            patch("labtree.server.discover_sessions", side_effect=AssertionError),
            patch("labtree.probe.subprocess.run", side_effect=AssertionError),
        ):
            state = client.get("/api/state").json()
            self.assertEqual(state["legacy"], switched["legacy"])
            self.assertIsNone(state["config"]["gpu_probe"])
            self.assertIsNone(state["config"]["paper_repo"])
            node = state["nodes"][0]
            self.assertEqual(node["metrics"][0]["values"]["score"], 0.8)
            self.assertEqual(node["metrics"][0]["command"], "")
            self.assertEqual(node["key_files"], [])
            self.assertIsNone(node["metrics_source"])
            self.assertEqual(node["code_sha"], "abcde12")
            self.assertEqual(
                client.get("/api/sessions?scope=all").json()["sessions"], []
            )
            self.assertFalse(client.get("/api/gpu?force=true").json()["configured"])
            self.assertEqual(client.get("/api/brief/v1").status_code, 200)
        for path, body in (
            ("nodes", {"id": "bad", "title": "bad"}),
            ("nodes/v1/status", {"status": "dead"}),
            ("config", {"raw_yaml": "name: changed"}),
            ("gpu/test", {"command": "disabled"}),
            ("gpu/rsync", {}),
            ("paper/claims", {"claims": []}),
            ("metrics/smooth", {"metric_key": "score", "smooth": True}),
            ("autonomy/missions", {"goal": "bad"}),
        ):
            self.assertEqual(
                client.post("/api/" + path, json=body).status_code, 403, path
            )
        for target in (current, view):
            result = client.post(
                "/api/projects/switch", json={"path": str(target.root)}
            )
            self.assertEqual(result.json()["current"], str(target.root))
        reopened = TestClient(create_app(view.root))
        self.assertEqual(
            reopened.get("/api/projects").json()["legacy"], switched["legacy"]
        )
        self.assertEqual(
            reopened.post("/api/config", json={"name": "no"}).status_code, 403
        )
        self.assertEqual(files(view.root), original)
        self.assertEqual(files(self.old.root), self.before)

    def test_import_from_exact_cached_revision_and_write_only_to_copy(self):
        client = TestClient(create_app(self.old.root))
        state = client.get("/api/state").json()
        self.assertEqual(files(self.old.root), self.before)
        self.old.root.rename(self.root / "offline")
        response = client.post(
            "/api/projects/switch", json={"path": state["repo_root"], "mode": "import"}
        )
        copy = LabTreeStore(Path(response.json()["current"]))
        self.assertEqual(copy.root.parent, self.home / "imports")
        self.assertEqual(
            response.json()["legacy"]["revision"], state["legacy"]["revision"]
        )
        self.assertEqual(response.json()["legacy"]["source"], str(self.old.root))
        self.assertFalse((operator(copy) / "access.json").exists())
        self.assertFalse((copy.dir / "runtime.db").exists())
        self.assertEqual(
            client.post("/api/nodes/v1/status", json={"status": "kept"}).status_code,
            200,
        )
        self.assertEqual(self.cli(copy, "add", "v2", "--title", "Second").exit_code, 0)
        self.assertEqual(self.cli(copy, "autonomy", "enable").exit_code, 0)
        self.assertTrue((copy.dir / "runtime.db").exists())
        reopened = TestClient(create_app(copy.root)).get("/api/state").json()
        self.assertEqual(reopened["legacy"], response.json()["legacy"])
        self.assertEqual([n["id"] for n in reopened["nodes"]], ["v1", "v2"])
        self.assertEqual(reopened["nodes"][0]["status"], "kept")
        self.assertEqual(files(self.root / "offline"), self.before)

    def test_cli_requires_explicit_import_and_rejects_view_authorization(self):
        view = LabTreeStore(
            Path(json.loads(self.cli(self.old, "legacy").output)["path"])
        )
        self.assertIn("First", self.cli(view, "status").output)
        original = files(view.root)
        for store in (self.old, view):
            for args in (
                ("add", "x", "--title", "Bad"),
                ("gpu",),
                ("sync",),
                ("ui", "--daemon"),
            ):
                self.assertNotEqual(self.cli(store, *args).exit_code, 0)
        self.assertNotEqual(self.cli(view, "autonomy", "enable").exit_code, 0)
        with self.assertRaises(ValueError):
            authorize(view, Access())
        with self.assertRaises(ValueError):
            view.update_node("v1", title="bad")
        self.assertFalse((operator(view) / "token").exists())
        imported = json.loads(self.cli(self.old, "legacy", "--import").output)
        self.assertEqual(imported["legacy"]["mode"], "import")
        self.assertEqual(files(view.root), original)
        self.assertEqual(files(self.old.root), self.before)

    def test_new_project_cannot_bypass_isolation_and_ownership_is_local(self):
        client = TestClient(create_app(self.old.root))
        root = Path(client.get("/api/projects").json()["current"])
        for protected in (root, self.old.root):
            response = client.post(
                "/api/projects/create",
                json={"path": str(protected / "child"), "name": "nested"},
            )
            self.assertEqual(response.status_code, 400)
            self.assertFalse((protected / "child").exists())
        self.assertEqual(files(self.old.root), self.before)
        self.assertFalse((operator(self.old) / "managed").exists())
        original = LabTreeStore(self.root / "manual")
        original.dir.mkdir(parents=True)
        original.config_path.write_text("name: manual")
        original.tree_path.touch()
        self.assertNotEqual(
            self.cli(original, "add", "x", "--title", "Bad").exit_code, 0
        )
        self.assertEqual(self.cli(original, "autonomy", "enable").exit_code, 0)
        self.assertEqual(self.cli(original, "add", "x", "--title", "Ok").exit_code, 0)
        self.assertIsNone(
            TestClient(create_app(original.root)).get("/api/state").json()["legacy"]
        )

    def test_reject_links_bad_events_and_nested_destination_without_switching(self):
        current = LabTreeStore(self.root / "alpha")
        current.init(ProjectConfig(name="Alpha"))
        client = TestClient(create_app(current.root))
        request = {"path": str(self.old.root), "mode": "import"}
        self.home.mkdir(exist_ok=True)
        (self.home / "imports").symlink_to(self.old.root)
        self.assertEqual(
            client.post("/api/projects/switch", json=request).status_code, 400
        )
        (self.home / "imports").unlink()
        self.assertEqual(files(self.old.root), self.before)
        self.old.tree_path.rename(self.root / "other")
        self.old.tree_path.symlink_to(self.root / "other")
        self.assertEqual(
            client.post("/api/projects/switch", json=request).status_code, 400
        )
        self.old.tree_path.unlink()
        self.old.tree_path.write_text("not json")
        self.assertEqual(
            client.post("/api/projects/switch", json=request).status_code, 400
        )
        self.assertEqual(
            client.get("/api/projects").json()["current"], str(current.root)
        )
        self.assertFalse((self.home / "imports").exists())

    def test_replacing_a_directory_does_not_transfer_its_authorization(self):
        first = LabTreeStore(self.root / "reused")
        first.init(ProjectConfig(name="First"))
        authorize(first, Access())
        client = TestClient(create_app(first.root))
        original = operator(first)
        first.root.rename(self.root / "original")
        self.old.root.rename(first.root)
        self.assertNotEqual(operator(first), original)
        self.assertEqual(client.get("/api/gpu").status_code, 409)
        reopened = TestClient(create_app(first.root))
        self.assertEqual(
            reopened.get("/api/state").json()["legacy"]["mode"], "readonly"
        )
        self.assertEqual(
            reopened.post("/api/nodes/v1/status", json={"status": "dead"}).status_code,
            403,
        )
        self.assertEqual(files(first.root), self.before)

    def test_invalid_database_never_grants_write_access(self):
        result = self.cli(self.old, "autonomy", "enable")
        self.assertNotEqual(result.exit_code, 0)
        self.assertIn("运行数据库", result.output)
        self.assertFalse((operator(self.old) / "access.json").exists())
        self.assertFalse((operator(self.old) / "token").exists())
        self.assertNotEqual(self.cli(self.old, "kill", "v1").exit_code, 0)
        self.assertEqual(files(self.old.root), self.before)

    def test_tab_cannot_write_to_another_copy(self):
        client = TestClient(create_app(self.old.root))
        first = client.get("/api/state").json()
        client.post(
            "/api/projects/switch", json={"path": first["repo_root"], "mode": "import"}
        )
        second = client.get("/api/state").json()
        self.assertNotEqual(first["project_id"], second["project_id"])
        response = client.post(
            "/api/nodes/v1/status",
            json={"status": "dead"},
            headers={"X-LabTree-Project": first["project_id"]},
        )
        self.assertEqual(response.status_code, 409)
        self.assertEqual(client.get("/api/state").json()["nodes"][0]["status"], "bet")
        response = client.post(
            "/api/nodes/v1/status",
            json={"status": "kept"},
            headers={"X-LabTree-Project": second["project_id"]},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(files(self.old.root), self.before)

    def test_invalid_update_never_replaces_the_active_project(self):
        current = LabTreeStore(self.root / "alpha")
        current.init(ProjectConfig(name="Alpha"))
        client = TestClient(create_app(current.root))
        with self.old.tree_path.open("a") as stream:
            stream.write(
                '{"op":"update_node","node_id":"v1","ts":"4","payload":{"status":"obsolete"}}'
            )
        result = client.post("/api/projects/switch", json={"path": str(self.old.root)})
        self.assertEqual(result.status_code, 400)
        self.assertEqual(
            client.get("/api/state").json()["repo_root"], str(current.root)
        )
