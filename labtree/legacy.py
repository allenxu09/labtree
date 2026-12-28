"""Open old trees only through a local, inert snapshot unless explicitly authorized."""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import tempfile
from pathlib import Path
from typing import Literal

import yaml
from pydantic import BaseModel

from labtree.autonomy.storage import atomic, home, operator
from labtree.models import MetricRow, ProjectConfig, ResearchNode, TreeEvent
from labtree.store import LabTreeStore, now_bj_iso

Mode = Literal["readonly", "import"]


class Snapshot(BaseModel):
    mode: Mode
    source: str
    revision: str
    created_at: str


def mark_managed(store: LabTreeStore) -> None:
    # Ownership stays with the local operator, never with a file supplied by a project.
    directory = operator(store)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    (directory / "managed").touch()


def managed(store: LabTreeStore) -> bool:
    directory = operator(store)
    return (directory / "managed").is_file() or (directory / "access.json").is_file()


def metadata(store: LabTreeStore) -> Snapshot | None:
    path = store.dir / "legacy.json"
    if path.is_symlink():
        raise ValueError("快照信息不能是符号链接。")
    if path.is_file():
        return Snapshot.model_validate_json(path.read_bytes())
    return None


def check_paths(store: LabTreeStore) -> None:
    for path in (store.dir, store.config_path, store.tree_path):
        if path.is_symlink():
            raise ValueError(f"不能通过符号链接接入项目：{path.name}")


def ensure_writable(store: LabTreeStore, *, enabling: bool = False) -> None:
    check_paths(store)
    if not enabling and not managed(store):
        raise ValueError(
            "旧项目尚未接入。请先使用 labtree --repo PATH legacy 查看只读快照。"
        )
    info = metadata(store)
    if info and info.mode == "readonly":
        raise ValueError("当前项目是只读快照。请先独立导入，再修改或启用执行。")


def check_new_root(store: LabTreeStore) -> None:
    # A nested init must not let a client write into a protected project.
    for parent in store.root.parents:
        ancestor = LabTreeStore(parent)
        if ancestor.config_path.is_file():
            ensure_writable(ancestor)


def check_agents_file(store: LabTreeStore) -> None:
    agents = store.root / "AGENTS.md"
    if agents.is_symlink() or (agents.is_file() and agents.stat().st_nlink != 1):
        raise ValueError("请使用项目内独立的 AGENTS.md 文件。")


def _safe_event(line: str) -> str:
    event = TreeEvent.model_validate_json(line)
    payload = event.payload
    for field in ("metrics_source", "key_files", "replace_key_files"):
        payload.pop(field, None)
    for field in ("code_sha", "paper_sha"):
        if not re.fullmatch("[0-9a-fA-F]{4,64}", str(payload.get(field))):
            payload.pop(field, None)
    if payload.get("metrics") is not None:
        payload["metrics"] = [
            MetricRow.model_validate(row).model_dump(
                exclude_none=True, exclude={"command"}
            )
            for row in payload["metrics"]
        ]
    return event.model_dump_json() + "\n"


def follow_source(store, source_root: Path, source_count: int | None = None):
    """Operator opt-in only. The import itself cannot activate a live filesystem link."""
    ensure_writable(store)
    info = metadata(store)
    if not info or info.mode != "import" or source_root.resolve() != Path(info.source):
        raise ValueError("请选择这个副本的原项目目录。")
    source = LabTreeStore(source_root)
    check_paths(source)
    raw = source.tree_path.read_bytes()
    if source_count is None:
        baseline = hashlib.sha256(source.config_path.read_bytes() + b"\0" + raw).hexdigest()
        if baseline != info.revision:
            raise ValueError("源项目已更新，请先核对导入时的记录行数。")
        source_count = len(raw.splitlines())
    lines = raw.splitlines(keepends=True)
    if not 0 <= source_count <= len(lines):
        raise ValueError("源项目起点无效。")
    prefix = b"".join(lines[:source_count])
    binding = {
        "source": str(source.root), "offset": len(prefix), "digest": hashlib.sha256(prefix).hexdigest(),
        "local": len(store.tree_path.read_text().splitlines()),
    }
    path = operator(store) / "follow.json"
    if path.exists():
        raise ValueError("已在跟踪原项目。")
    atomic(path, json.dumps(binding))


def followed_source(store):
    path = operator(store) / "follow.json"
    if not path.is_file() or path.is_symlink():
        return None
    return json.loads(path.read_text())


def observed_events(store, local):
    """Read through an append-only source. Local changes always win over imported changes."""
    binding = followed_source(store)
    if not binding:
        return local
    source = LabTreeStore(Path(binding["source"]))
    try:
        check_paths(source)
        if source.root.resolve() != source.root or source.tree_path.stat().st_nlink != 1:
            raise ValueError("源项目路径已变化")
        raw = source.tree_path.read_bytes()
        offset = binding["offset"]
        if hashlib.sha256(raw[:offset]).hexdigest() != binding["digest"]:
            raise ValueError("源项目历史已改写，待核对")
        updates = []
        existing = {ev.node_id for ev in local if ev.op == "add_node"}
        for line in raw[offset:].splitlines():
            if not line.strip():
                continue
            event = TreeEvent.model_validate_json(_safe_event(line.decode()))
            if event.op == "add_node":
                if event.node_id in existing:
                    raise ValueError("有同名版本，待核对")
                existing.add(event.node_id)
            updates.append(event)
        # Keep the original version records inert. Only expose approved project-local metric files.
        paths = {}
        for line in raw.splitlines():
            if not line.strip():
                continue
            ev = json.loads(line)
            if "metrics_source" in ev["payload"]:
                paths[ev["node_id"]] = ev["payload"]["metrics_source"]
        baseline = local[:binding["local"]]
        paths_seen = {ev.node_id for ev in baseline if ev.payload.get("metrics_source")}
        for ev in [*baseline, *updates]:
            rel = paths.get(ev.node_id)
            if ev.op != "add_node" or ev.node_id in paths_seen or not rel:
                continue
            path = (source.root / rel).resolve()
            if path.is_relative_to(source.root) and path != source.root and path.relative_to(source.root).parts[0].startswith("runs"):
                ev.payload["metrics_source"] = str(path)
        store.follow_error = None
        return [*baseline, *updates, *local[binding["local"]:]]
    except (ValueError, TypeError, KeyError, OSError):
        store.follow_error = "原项目不可用或记录冲突，当前显示副本。"
        return local


def _snapshot(source: LabTreeStore, mode: Mode) -> LabTreeStore:
    if not source.config_path.is_file() or not source.tree_path.is_file():
        raise ValueError("请指定包含 .labtree/config.yaml 和 tree.jsonl 的项目目录。")
    destination = home() / ("views" if mode == "readonly" else "imports")
    outputs = (destination, home() / "access", home() / "projects.json")
    if any(
        path.is_symlink() or path.resolve().is_relative_to(source.root)
        for path in outputs
    ):
        raise ValueError("LABTREE_HOME 必须独立于原项目，且副本目录不能是符号链接。")

    if any(
        path.stat().st_nlink != 1 for path in (source.config_path, source.tree_path)
    ):
        raise ValueError("不能通过硬链接读取项目配置或实验记录。")
    raw = source.config_path.read_bytes()
    tree = source.tree_path.read_bytes()
    cfg = ProjectConfig.model_validate(yaml.safe_load(raw))
    cfg = cfg.model_copy(
        update={
            "gpu_probe": None,
            "paper_repo": None,
            "figures_dir": None,
            "swanlab_url": None,
            "assets": [],
            "paper_links": [
                link.model_copy(update={"file": ""}) for link in cfg.paper_links
            ],
        }
    )
    events = "".join(
        _safe_event(line) for line in tree.decode().splitlines() if line.strip()
    )
    prior = metadata(source) if managed(source) else None
    info = Snapshot(
        mode=mode,
        source=str(source.root),
        revision=hashlib.sha256(raw + b"\0" + tree).hexdigest(),
        created_at=now_bj_iso(),
    )
    if prior and prior.mode == "readonly":
        info.source, info.revision = prior.source, prior.revision

    destination.mkdir(mode=0o700, parents=True, exist_ok=True)
    copy = LabTreeStore(Path(tempfile.mkdtemp(dir=destination)))
    try:
        copy.init(cfg)
        copy.tree_path.write_text(events, encoding="utf-8")
        # In-place historical updates may bypass model validation.
        for node in copy.load_nodes():
            ResearchNode.model_validate(vars(node))
        (copy.dir / "legacy.json").write_text(
            info.model_dump_json(indent=2), encoding="utf-8"
        )
        return copy
    except Exception:
        (operator(copy) / "managed").unlink(missing_ok=True)
        shutil.rmtree(copy.root)
        raise


def open_project(root: Path, mode: Mode | None = None) -> LabTreeStore:
    if root.is_symlink():
        raise ValueError("请直接指定原项目目录，不能使用符号链接。")
    store = LabTreeStore(root)
    check_paths(store)
    if mode or not managed(store):
        try:
            return _snapshot(store, mode or "readonly")
        except (yaml.YAMLError, ValueError, KeyError, TypeError, AttributeError) as exc:
            raise ValueError(f"无法读取旧项目：{exc}") from exc
    return store
