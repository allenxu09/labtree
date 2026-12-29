"""FastAPI backend serving .labtree state, GPU radar, multi-project switching, SSE live reload, and the SPA."""

from __future__ import annotations

import asyncio
import json
import os
import re
import shlex
import sys
import time
from datetime import datetime
from pathlib import Path
from threading import Lock
from typing import Any, Literal
from zoneinfo import ZoneInfo

import yaml
from fastapi import APIRouter, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from labtree.autonomy.api import router as autonomy_router
from labtree.autonomy.progress import curve_summary
from labtree.autonomy.storage import home as autonomy_home
from labtree.autonomy.storage import atomic, operator
from labtree.brief import TargetAudience, compile_brief, compile_scoped_brief
from labtree.experiment_runs import RUN_FILES, run_files
from labtree.legacy import (
    Mode,
    check_agents_file,
    ensure_writable,
    followed_source,
    metadata,
    open_project,
)
from labtree.metrics import (
    comparable_parent,
    compute_parent_deltas,
    effective_node_config,
    load_curves_from_dir,
    resolve_node_metrics,
)
from labtree.models import (
    GpuProbeConfig,
    NodeStatus,
    PaperClaim,
    PaperLink,
    ProjectConfig,
    SignalKind,
)
from labtree.paper import inspect_paper
from labtree.probe import GpuProbeRunner
from labtree.registry import list_projects, register_project
from labtree.sessions import discover_sessions, lookup_session_by_id
from labtree.store import LABTREE_DIR, TZ_BJ, LabTreeStore, git_diff_stat, git_head_meta

STATIC_DIR = Path(__file__).resolve().parent / "static"


class StatusUpdateBody(BaseModel):
    status: NodeStatus
    signal: SignalKind | None = None
    eta: str | None = None
    pass_criteria: str | None = None
    verdict: str | None = None


class LinkSessionBody(BaseModel):
    session_id: str
    source: str = ""
    role: str = "work"
    title: str = ""


class SwitchProjectBody(BaseModel):
    path: str
    mode: Mode | None = None


class CreateProjectBody(BaseModel):
    path: str
    name: str
    subtitle: str = ""
    paper_repo: str | None = None
    with_agents_md: bool = True


class CreateNodeBody(BaseModel):
    id: str
    title: str
    parent: str | None = None
    benchmark: str = ""
    model: str = ""
    bet: str = ""
    pass_criteria: str = ""
    metrics_source: str | None = None


class ConfigUpdateBody(BaseModel):
    raw_yaml: str | None = None
    name: str | None = None
    subtitle: str | None = None
    paper_repo: str | None = None
    figures_dir: str | None = None
    ours_patterns: list[str] | None = None
    paper_ignore: list[str] | None = None
    gpu_probe: dict[str, Any] | None = None


class PaperLinksBody(BaseModel):
    links: list[PaperLink]


class PaperClaimsBody(BaseModel):
    claims: list[PaperClaim]


class MarkPaperSyncedBody(BaseModel):
    node_id: str | None = None


class MarkDeliverableSyncedBody(BaseModel):
    deliverable_id: str
    label: str = ""
    target: str = ""
    file: str = ""
    node_ids: list[str] = []


class TestProbeBody(BaseModel):
    command: str | None = None
    timeout_seconds: int | None = None


class MetricSmoothBody(BaseModel):
    metric_key: str
    smooth: bool
    node_id: str | None = None


def _dir_latest_mtime(path_str: str | None) -> dict[str, Any]:
    if not path_str:
        return {"exists": False}
    p = Path(path_str).expanduser()
    if not p.exists():
        return {"exists": False, "path": str(p)}
    latest = 0.0
    latest_name = ""
    try:
        for f in p.iterdir():
            if f.name.startswith("."):
                continue
            st = f.stat().st_mtime
            if st > latest:
                latest = st
                latest_name = f.name
    except Exception:
        pass
    updated = datetime.fromtimestamp(latest, tz=TZ_BJ).strftime("%m-%d %H:%M") if latest else ""
    return {"exists": True, "path": str(p), "updated_at": updated, "latest_file": latest_name}


class SeriesSelection(BaseModel, extra="forbid"):
    visible: list[str]
    solo: list[str] | None = None


class ChartView(BaseModel, extra="forbid"):
    seriesMode: Literal["grouped", "seeds"] | None = None
    seriesPanelOpen: bool | None = None
    smoothing: float | None = Field(None, ge=0, le=0.9)
    scaleMode: Literal["linear", "log"] | None = None
    collapsedGroups: list[str] | None = None
    orders: dict[str, list[str]] | None = None
    customColors: dict[str, str] | None = None
    selections: dict[str, dict[Literal["grouped", "seeds"], SeriesSelection]] | None = None


def _chart_view(store: LabTreeStore) -> dict[str, Any]:
    path = store.dir / "chart-view.json"
    if path.is_symlink() or not path.is_file():
        return {}
    try:
        return ChartView.model_validate_json(path.read_bytes()).model_dump(exclude_none=True)
    except (OSError, ValueError) as exc:
        raise ValueError("曲线偏好文件无法读取，请检查 chart-view.json。") from exc


def create_app(
    repo_root: Path, *, benchmark: APIRouter | None = None, local_port: int | None = None
) -> FastAPI:
    init_store = LabTreeStore(repo_root)
    if init_store.dir.is_dir():
        init_store = open_project(repo_root)
        try:
            init_cfg = init_store.load_config()
            register_project(init_store.root, name=init_cfg.name, subtitle=init_cfg.subtitle)
        except Exception:
            register_project(init_store.root)

    ctx: dict[str, Any] = {
        "store": init_store,
        "project_id": operator(init_store).name,
        "probe": GpuProbeRunner(init_store.root),
        "project_version": 0,
    }
    session_meta_cache: dict[str, tuple[float, dict[str, Any] | None]] = {}

    def _store() -> LabTreeStore:
        store = ctx["store"]
        if operator(store).name != ctx["project_id"]:
            raise HTTPException(409, "项目目录已更换，请重新打开项目。")
        return store

    def _writable_store(request: Request) -> LabTreeStore:
        store = _store()
        expected = request.headers.get("X-LabTree-Project")
        if expected and expected != operator(store).name:
            raise HTTPException(409, "其他标签页已切换项目，请重新打开当前项目。")
        try:
            ensure_writable(store)
        except ValueError as exc:
            raise HTTPException(403, str(exc)) from exc
        return store

    def _probe(store: LabTreeStore | None = None) -> GpuProbeRunner:
        probe = ctx["probe"]
        if store and store.root != probe.repo_root:
            raise HTTPException(409, "项目已切换，请重试。")
        return probe

    def _switch_to(st: LabTreeStore) -> LabTreeStore:
        cfg = st.load_config()
        register_project(st.root, name=cfg.name, subtitle=cfg.subtitle)
        ctx["store"] = st
        ctx["project_id"] = operator(st).name
        ctx["probe"] = GpuProbeRunner(st.root)
        ctx["project_version"] += 1
        return st

    def _cached_session_lookup(sid: str) -> dict[str, Any] | None:
        now = time.monotonic()
        hit = session_meta_cache.get(sid)
        if hit and (now - hit[0]) < 60.0:
            return hit[1]
        meta = lookup_session_by_id(sid)
        session_meta_cache[sid] = (now, meta)
        return meta

    def _dir_tree_sig(store: LabTreeStore, path_str: str | None) -> tuple[int, int]:
        if not path_str:
            return (0, 0)
        p = Path(path_str).expanduser()
        if not p.is_absolute():
            p = (store.root / p).resolve()
        if not p.exists():
            return (0, 0)
        if p.is_file() and p.name not in RUN_FILES:
            try:
                st = p.stat()
                return (1, st.st_mtime_ns)
            except Exception:
                return (0, 0)
        # A backfilled seed can change without becoming the newest file in the tree.
        files = sorted((path, st.st_mtime_ns, st.st_size) for path, st in run_files(p))
        return (len(files), hash(tuple(files)))

    curve_summaries = {}

    def _summary(st, node, config, read_traces):
        # Archived versions need their final comparisons, not every training point.
        source = node.metrics_source
        sig = _dir_tree_sig(st, source)
        key = (st.root, source, read_traces, tuple(m.model_dump_json() for m in config.metrics))
        cached = curve_summaries.get(key)
        if cached and cached[0] == sig:
            return cached[1]
        try:
            curves = load_curves_from_dir(st.root, source, config, read_traces=read_traces)
            summary = curve_summary(curves)
        except (OSError, ValueError):
            return None
        summary.pop("latest_run", None)
        runs = curves["runs"]
        summary["completed_ids"] = [r["id"] for r in runs if r["completed"]]
        summary["reversals"] = sum(c["kind"] == "reversal" for c in curves.get("comparisons", ()))
        summary["missing"] = sum(r["completed"] and not r["summary_source"] for r in runs) if any(
            m.in_table for m in config.metrics
        ) else 0
        if not read_traces:
            summary["latest_step"] = max((r["final_step"] for r in runs if r["final_step"] is not None), default=None)
        curve_summaries[key] = (sig, summary)
        return summary

    def _state_file_sig() -> tuple[int, ...]:
        st = _store()
        t_mt = st.tree_path.stat().st_mtime_ns if st.tree_path.exists() else 0
        c_mt = st.config_path.stat().st_mtime_ns if st.config_path.exists() else 0
        source_mt = 0
        if link := followed_source(st):
            try:
                source_mt = LabTreeStore(Path(link["source"])).tree_path.stat().st_mtime_ns
            except OSError:
                source_mt = -1
        view = st.dir / "chart-view.json"
        return (ctx["project_version"], t_mt, c_mt, source_mt, view.stat().st_mtime_ns if view.is_file() else 0)

    def file_changes():
        """One watch per connected page, shared by the public and authenticated stream formats."""
        previous, curves, sync, checked = None, {}, None, 0
        while True:
            st = _store()
            stamp = _state_file_sig()
            version = _probe().sync_version
            changed = stamp != previous
            kind = "state" if changed and previous is not None else None
            if changed or checked + 4 <= time.monotonic() or sync != version:
                paths = {n.metrics_source for n in st.load_nodes() if n.metrics_source} if changed else curves.keys()
                current = {path: _dir_tree_sig(st, path) for path in paths}
                if not changed and (current != curves or sync != version):
                    kind = "curves"
                previous, curves, sync, checked = stamp, current, version, time.monotonic()
            yield kind

    app = FastAPI(title="labtree", version="0.2.0")
    local_project = ctx["project_id"] if local_port and (operator(init_store) / "access.json").is_file() else None
    app.include_router(autonomy_router(_store, local_project=local_project, file_changes=file_changes))
    if benchmark is not None:
        app.include_router(benchmark)
    if local_port:
        hosts = {f"127.0.0.1:{local_port}", f"localhost:{local_port}"}

        @app.middleware("http")
        async def local_only(request: Request, call_next):
            host = request.headers.get("host")
            if (
                not request.client
                or request.client.host != "127.0.0.1"
                or host not in hosts
                or request.headers.get("origin") not in (None, f"http://{host}")
                or (
                    request.url.path.startswith("/api/")
                    and request.headers.get("sec-fetch-site") not in (None, "same-origin")
                )
            ):
                return Response(status_code=403)
            response = await call_next(request)
            # Only the workbench can embed paper previews. Project files cannot run scripts.
            response.headers["Content-Security-Policy"] = (
                "frame-ancestors 'self'; script-src 'none'"
                if request.url.path == "/api/paper/file" else "frame-ancestors 'none'"
            )
            return response
    else:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=[
                "http://localhost:5173",
                "http://127.0.0.1:5173",
                "http://localhost:8876",
                "http://127.0.0.1:8876",
            ],
            allow_methods=["*"],
            allow_headers=["*"],
        )

    @app.get("/api/projects")
    def get_projects() -> dict[str, Any]:
        st = _store()
        # Preserve the venv's Python symlink. Never resolve through PATH to a different installation.
        python = Path(sys.executable).absolute()
        entry = python.with_name("labtree")
        cli = [str(python), "-m", "labtree.cli"]
        if sys.prefix != sys.base_prefix and entry.is_file() and os.access(entry, os.X_OK):
            cli = [str(entry)]
        return {
            "current": str(st.root),
            "legacy": metadata(st),
            "projects": list_projects(st.root),
            "onboarding": {"cli": shlex.join(cli), "home": str(autonomy_home().absolute())},
        }

    @app.post("/api/projects/switch")
    def switch_project(body: SwitchProjectBody) -> dict[str, Any]:
        if not body.path.strip():
            raise HTTPException(400, "请填写已有项目目录。")
        target = Path(body.path.strip()).expanduser()
        if not (target / LABTREE_DIR).is_dir():
            raise HTTPException(status_code=400, detail=f"Not a labtree project (missing .labtree/): {target}")
        try:
            st = _switch_to(open_project(target, body.mode))
        except (ValueError, OSError) as exc:
            raise HTTPException(400, str(exc)) from exc
        return {"ok": True, "current": str(st.root), "legacy": metadata(st), "projects": list_projects(st.root)}

    @app.post("/api/projects/create")
    def create_project(body: CreateProjectBody) -> dict[str, Any]:
        raw_path = body.path.strip()
        name = body.name.strip()
        if not raw_path or not name:
            raise HTTPException(status_code=400, detail="Project path and name are required.")
        target = Path(raw_path).expanduser()
        if not target.is_absolute():
            target = (Path.home() / target).resolve()
        else:
            target = target.resolve()
        st = LabTreeStore(target)
        cfg = ProjectConfig(
            name=name,
            subtitle=body.subtitle.strip(),
            paper_repo=body.paper_repo.strip() if body.paper_repo and body.paper_repo.strip() else None,
        )
        try:
            if body.with_agents_md:
                check_agents_file(st)
            st.init(cfg)
        except FileExistsError as exc:
            raise HTTPException(status_code=409, detail="项目已存在，请使用「打开已有项目」。") from exc
        except (ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=f"无法创建项目目录：{exc}") from exc
        if body.with_agents_md:
            from labtree.cli import AGENTS_SNIPPET

            agents_path = target / "AGENTS.md"
            existing = agents_path.read_text(encoding="utf-8") if agents_path.exists() else ""
            if ".labtree/tree.jsonl" not in existing:
                sep = "\n\n" if existing and not existing.endswith("\n\n") else ""
                agents_path.write_text(existing + sep + AGENTS_SNIPPET, encoding="utf-8")
        _switch_to(st)
        return {"ok": True, "current": str(target), "legacy": None, "projects": list_projects(target)}

    @app.get("/api/state")
    def get_state() -> dict[str, Any]:
        store = _store()
        cfg = store.load_config()
        nodes = store.load_nodes()
        by_id = {n.id: n for n in nodes}
        active = store.active_node()

        info = metadata(store)
        code_meta = {"exists": False} if info else git_head_meta(store.root)
        paper_meta = git_head_meta(cfg.paper_repo)
        figures_meta = _dir_latest_mtime(cfg.figures_dir)

        paper_sync = "untracked"
        paper_sync_note = ""
        if paper_meta.get("exists") and paper_meta.get("sha"):
            if active and active.paper_sha:
                if active.paper_sha == paper_meta["sha"]:
                    if active.status == "bet":
                        paper_sync = "pending"
                        paper_sync_note = f"当前实验 {active.id} 尚未回写论文"
                    else:
                        paper_sync = "synced"
                        paper_sync_note = "与当前节点对齐"
                else:
                    paper_sync = "updated"
                    paper_sync_note = f"论文已推进至 {paper_meta['sha']}（节点记录 {active.paper_sha}）"
            else:
                paper_sync = "linked"

        resolved_metrics = {n.id: resolve_node_metrics(store.root, n, cfg) for n in nodes}
        enriched_nodes: list[dict[str, Any]] = []
        for n in nodes:
            parent_node = by_id.get(n.parent) if n.parent else None
            parent_metrics = (
                resolved_metrics[parent_node.id]
                if parent_node and comparable_parent(n, parent_node, cfg)
                else []
            )
            cur_metrics = resolved_metrics[n.id]
            diff_stat = (
                git_diff_stat(store.root, parent_node.code_sha, n.code_sha)
                if not info and parent_node and parent_node.code_sha and n.code_sha
                else ""
            )
            data = n.model_dump()
            eff_cfg = effective_node_config(cfg, n)
            data["metrics"] = compute_parent_deltas(cur_metrics, parent_metrics, eff_cfg)
            data["effective_metrics"] = [s.model_dump() for s in eff_cfg.metrics]
            data["metrics_live"] = bool(n.metrics_source and cur_metrics != n.metrics)
            if n.metrics_source:
                data["curve_summary"] = _summary(store, n, eff_cfg, bool(local_project and n in nodes[-2:]))
            else:
                from labtree.autonomy.live import load_node_run_curves

                auto_curves = load_node_run_curves(store, n.id, eff_cfg)
                if auto_curves and auto_curves.get("runs"):
                    summary = curve_summary(auto_curves)
                    summary.pop("latest_run", None)
                    summary["completed_ids"] = [r["id"] for r in auto_curves["runs"] if r["completed"]]
                    summary["reversals"] = 0
                    summary["missing"] = 0
                    data["curve_summary"] = summary
                    data["metrics_source"] = auto_curves["source"]
            data["diff_stat"] = diff_stat
            recs = []
            for rec in n.session_records:
                rd = rec.model_dump()
                meta = None if info else _cached_session_lookup(rec.id)
                sort_ts = 0.0
                if meta:
                    if not rd.get("title") and meta.get("title"):
                        rd["title"] = meta["title"]
                    if meta.get("source") and rd.get("source") in ("", "other"):
                        rd["source"] = meta["source"]
                    if meta.get("updated_at"):
                        rd["created_at"] = meta["updated_at"]
                    if meta.get("run_state"):
                        rd["run_state"] = meta["run_state"]
                    if meta.get("archived"):
                        rd["archived"] = True
                    sort_ts = float(meta.get("updated_ts") or 0.0)
                if sort_ts <= 0.0 and rd.get("created_at"):
                    try:
                        raw_ts = rd["created_at"].replace(" UTC+8", "")
                        dt = datetime.strptime(raw_ts, "%Y-%m-%d %H:%M:%S").replace(
                            tzinfo=ZoneInfo("Asia/Shanghai")
                        )
                        sort_ts = dt.timestamp()
                    except Exception:
                        pass
                rd["_sort_ts"] = sort_ts
                recs.append(rd)
            recs.sort(key=lambda r: r.get("_sort_ts") or 0.0, reverse=True)
            for rd in recs:
                rd.pop("_sort_ts", None)
            data["session_records"] = recs
            enriched_nodes.append(data)

        try:
            chart_view = _chart_view(store)
        except ValueError:
            chart_view = {}
        return {
            "config": cfg.model_dump(),
            "chart_view": chart_view,
            "repo_root": str(store.root),
            "project_id": operator(store).name,
            **({"benchmark_preview": True} if benchmark and store.root == init_store.root else {}),
            **({"local_connect": True} if local_project and local_project == operator(store).name else {}),
            "legacy": info,
            "source_warning": getattr(store,"follow_error",None),
            "code": code_meta,
            "paper": {**paper_meta, "sync": paper_sync, "sync_note": paper_sync_note},
            "figures": figures_meta,
            "active_node_id": active.id if active else None,
            "nodes": enriched_nodes,
        }

    chart_lock = Lock()

    @app.patch("/api/chart-view")
    def patch_chart_view(request: Request, body: ChartView) -> dict[str, bool]:
        with chart_lock:
            store = _writable_store(request)
            if not request.headers.get("X-LabTree-Project"):
                raise HTTPException(409, "请先打开项目。")
            path = store.dir / "chart-view.json"
            if path.is_symlink():
                raise HTTPException(403, "曲线偏好不能写入符号链接。")
            try:
                view = _chart_view(store)
            except ValueError as exc:
                raise HTTPException(409, str(exc)) from exc
            update = body.model_dump(exclude_none=True)
            for node_id, modes in update.pop("selections", {}).items():
                if not store.get_node(node_id):
                    raise HTTPException(404, "版本不存在。")
                # Replace a whole mode so clearing solo retains the ordinary selection.
                view.setdefault("selections", {}).setdefault(node_id, {}).update(modes)
            view.update(update)
            atomic(path, json.dumps(view, ensure_ascii=False, indent=2) + "\n")
        return {"ok": True}

    @app.post("/api/nodes")
    def create_node(request: Request, body: CreateNodeBody) -> dict[str, Any]:
        store = _writable_store(request)
        slug = re.sub(r"[^a-zA-Z0-9._-]+", "-", body.id.strip()).strip("-")
        if not slug or not body.title.strip():
            raise HTTPException(status_code=400, detail="Node ID and title are required.")
        if store.get_node(slug):
            raise HTTPException(status_code=400, detail=f"Node ID already exists: {slug}")
        node = store.add_node(
            node_id=slug,
            title=body.title.strip(),
            parent=body.parent if body.parent else None,
            benchmark=body.benchmark.strip(),
            model=body.model.strip(),
            bet=body.bet.strip(),
            pass_criteria=body.pass_criteria.strip(),
            metrics_source=body.metrics_source.strip() if body.metrics_source and body.metrics_source.strip() else None,
        )
        return node.model_dump()

    @app.get("/api/events")
    async def sse_events(request: Request) -> StreamingResponse:
        async def event_stream():
            files = file_changes()
            await asyncio.to_thread(next, files)
            ticks = 0
            yield f"data: {json.dumps({'kind': 'connected'})}\n\n"
            while not await request.is_disconnected():
                await asyncio.sleep(1.0)
                ticks += 1
                if kind := await asyncio.to_thread(next, files):
                    yield f"data: {json.dumps({'kind': kind})}\n\n"
                if ticks % 20 == 0:
                    yield ": ping\n\n"

        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    @app.get("/api/config")
    def get_config() -> dict[str, Any]:
        store = _store()
        cfg = store.load_config()
        raw_yaml = store.config_path.read_text(encoding="utf-8") if store.config_path.exists() else ""
        return {"config": cfg.model_dump(), "raw_yaml": raw_yaml, "path": str(store.config_path)}

    @app.post("/api/config")
    def save_config(request: Request, body: ConfigUpdateBody) -> dict[str, Any]:
        store = _writable_store(request)
        if body.raw_yaml is not None:
            try:
                raw_obj = yaml.safe_load(body.raw_yaml) or {}
                cfg = ProjectConfig.model_validate(raw_obj)
            except Exception as exc:
                raise HTTPException(status_code=400, detail=f"Invalid config.yaml: {exc}") from exc
            store.config_path.write_text(body.raw_yaml, encoding="utf-8")
            register_project(store.root, name=cfg.name, subtitle=cfg.subtitle)
            return {"ok": True, "config": cfg.model_dump()}

        cfg = store.load_config()
        updates: dict[str, Any] = {}
        if body.name is not None:
            updates["name"] = body.name.strip() or cfg.name
        if body.subtitle is not None:
            updates["subtitle"] = body.subtitle.strip()
        if body.paper_repo is not None:
            updates["paper_repo"] = body.paper_repo.strip() or None
        if body.figures_dir is not None:
            updates["figures_dir"] = body.figures_dir.strip() or None
        if body.ours_patterns is not None:
            updates["ours_patterns"] = [p.strip() for p in body.ours_patterns if p.strip()]
        if body.paper_ignore is not None:
            updates["paper_ignore"] = [p.strip() for p in body.paper_ignore if p.strip()]
        if body.gpu_probe is not None:
            cmd = str(body.gpu_probe.get("command") or "").strip()
            rcmd = str(body.gpu_probe.get("rsync_command") or "").strip()
            if cmd or rcmd:
                mode = str(body.gpu_probe.get("auto_sync_mode") or "event_and_periodic")
                if mode not in ("off", "event", "event_and_periodic"):
                    mode = "event_and_periodic"
                auto_sync_flag = mode != "off"
                updates["gpu_probe"] = GpuProbeConfig(
                    label=str(body.gpu_probe.get("label") or "Remote GPU").strip(),
                    command=cmd,
                    rsync_command=rcmd,
                    interval_seconds=max(5, int(body.gpu_probe.get("interval_seconds") or 10)),
                    timeout_seconds=max(3, int(body.gpu_probe.get("timeout_seconds") or 12)),
                    auto_sync=auto_sync_flag,
                    auto_sync_mode=mode,  # type: ignore[arg-type]
                    auto_sync_interval_seconds=max(30, int(body.gpu_probe.get("auto_sync_interval_seconds") or 120)),
                    auto_sync_cooldown_seconds=max(15, int(body.gpu_probe.get("auto_sync_cooldown_seconds") or 45)),
                )
            else:
                updates["gpu_probe"] = None
        new_cfg = cfg.model_copy(update=updates)
        store.save_config(new_cfg)
        register_project(store.root, name=new_cfg.name, subtitle=new_cfg.subtitle)
        return {"ok": True, "config": new_cfg.model_dump()}

    @app.get("/api/brief/scoped")
    def get_scoped_brief(
        kind: str = Query(..., pattern="^(claim|deliverable|node)$"),
        id: str = Query(..., min_length=1),
    ) -> dict[str, Any]:
        title, md = compile_scoped_brief(_store(), kind=kind, target_id=id)  # type: ignore[arg-type]
        return {
            "kind": kind,
            "id": id,
            "title": title,
            "markdown": md,
            "chars": len(md),
            "est_tokens": max(1, len(md) // 4),
        }

    @app.get("/api/paper")
    def get_paper() -> dict[str, Any]:
        store = _store()
        cfg = store.load_config()
        nodes = store.load_nodes()
        active = store.active_node()
        return inspect_paper(cfg, nodes, active, repo_root=store.root)

    @app.post("/api/paper/deliverable-synced")
    def mark_deliverable_synced(request: Request, body: MarkDeliverableSyncedBody) -> dict[str, Any]:
        store = _writable_store(request)
        cfg = store.load_config()
        now_ts = time.time()
        links = list(cfg.paper_links)
        matched = False
        for i, lk in enumerate(links):
            if (body.label and lk.label == body.label) or (body.target and lk.target == body.target):
                links[i] = lk.model_copy(update={"synced_at": now_ts})
                matched = True
                break
        if not matched and body.target:
            links.append(
                PaperLink(
                    target=body.target,
                    label=body.label,
                    file=body.file,
                    node_id=body.node_ids[0] if body.node_ids else "",
                    node_ids=body.node_ids,
                    synced_at=now_ts,
                )
            )
        store.save_config(cfg.model_copy(update={"paper_links": links}))
        return {"ok": True, "synced_at": now_ts}

    @app.post("/api/paper/links")
    def save_paper_links(request: Request, body: PaperLinksBody) -> dict[str, Any]:
        store = _writable_store(request)
        cfg = store.load_config()
        new_cfg = cfg.model_copy(update={"paper_links": body.links})
        store.save_config(new_cfg)
        return {"ok": True, "links": [lk.model_dump() for lk in new_cfg.paper_links]}

    @app.post("/api/paper/claims")
    def save_paper_claims(request: Request, body: PaperClaimsBody) -> dict[str, Any]:
        store = _writable_store(request)
        cfg = store.load_config()
        new_cfg = cfg.model_copy(update={"paper_claims": body.claims})
        store.save_config(new_cfg)
        return {"ok": True, "claims": [cl.model_dump() for cl in new_cfg.paper_claims]}

    @app.get("/api/paper/file")
    def get_paper_file(path: str = Query(..., min_length=1)) -> FileResponse:
        cfg = _store().load_config()
        allowed_roots: list[Path] = []
        if cfg.paper_repo:
            p = Path(cfg.paper_repo).expanduser()
            if p.exists():
                allowed_roots.append(p.resolve())
        if cfg.figures_dir:
            p = Path(cfg.figures_dir).expanduser()
            if p.exists():
                allowed_roots.append(p.resolve())
        if not allowed_roots:
            raise HTTPException(status_code=404, detail="No paper repository configured.")
        target = Path(path).expanduser().resolve()
        if not any(target == root or root in target.parents for root in allowed_roots):
            raise HTTPException(status_code=403, detail="Access outside paper directory is forbidden.")
        if not target.is_file():
            raise HTTPException(status_code=404, detail="File not found.")
        return FileResponse(target)

    @app.post("/api/paper/mark-synced")
    def mark_paper_synced(request: Request, body: MarkPaperSyncedBody) -> dict[str, Any]:
        store = _writable_store(request)
        cfg = store.load_config()
        head = git_head_meta(cfg.paper_repo) if cfg.paper_repo else {"exists": False}
        sha = head.get("sha")
        if not sha:
            raise HTTPException(status_code=400, detail="Paper repository has no git commit SHA.")
        target = store.get_node(body.node_id) if body.node_id else store.active_node()
        if not target:
            raise HTTPException(status_code=404, detail="No active node found.")
        updated = store.update_node(target.id, paper_sha=sha)
        return {"ok": True, "node_id": updated.id, "paper_sha": sha}

    @app.post("/api/metrics/smooth")
    def set_metric_smooth(request: Request, body: MetricSmoothBody) -> dict[str, Any]:
        store = _writable_store(request)
        cfg = store.load_config()
        updated_cfg = False
        new_metrics = []
        for sp in cfg.metrics:
            if sp.key == body.metric_key:
                new_metrics.append(sp.model_copy(update={"smooth": body.smooth}))
                updated_cfg = True
            else:
                new_metrics.append(sp)
        overrides = dict(cfg.metric_smooth_overrides)
        overrides[body.metric_key] = bool(body.smooth)
        store.save_config(
            cfg.model_copy(
                update={
                    "metrics": new_metrics if updated_cfg else cfg.metrics,
                    "metric_smooth_overrides": overrides,
                }
            )
        )

        updated_node = False
        target_node = store.get_node(body.node_id) if body.node_id else store.active_node()
        if target_node and target_node.metric_specs:
            next_specs = []
            for sp in target_node.metric_specs:
                if sp.key == body.metric_key:
                    next_specs.append(sp.model_copy(update={"smooth": body.smooth}))
                    updated_node = True
                else:
                    next_specs.append(sp)
            if updated_node:
                store.update_node(target_node.id, metric_specs=next_specs)

        return {
            "ok": True,
            "metric_key": body.metric_key,
            "smooth": body.smooth,
            "updated_config": True,
            "updated_node": updated_node,
        }

    @app.get("/api/gpu")
    def get_gpu(force: bool = Query(default=False)) -> dict[str, Any]:
        store = _store()
        return _probe(store).poll(store.load_config().gpu_probe, force=force)

    @app.post("/api/gpu/rsync")
    def trigger_rsync(request: Request) -> dict[str, Any]:
        store = _writable_store(request)
        return _probe(store).run_rsync(store.load_config().gpu_probe)

    @app.post("/api/gpu/test")
    def test_gpu_probe(request: Request, body: TestProbeBody) -> dict[str, Any]:
        store = _writable_store(request)
        return _probe(store).test_probe(
            store.load_config().gpu_probe,
            command_override=body.command,
            timeout_override=body.timeout_seconds,
        )

    @app.get("/api/doctor")
    def get_doctor() -> dict[str, Any]:
        store = _store()
        cfg = store.load_config()
        nodes = store.load_nodes()
        active = store.active_node()
        checks: list[dict[str, Any]] = []

        checks.append({"label": "config.yaml", "ok": True, "detail": f"{cfg.name} · {len(nodes)} 个版本节点"})
        if cfg.swanlab_url:
            checks.append({"label": "残留配置", "ok": False, "detail": f"检测到旧 swanlab_url: {cfg.swanlab_url}"})

        if active:
            has_meta = bool(active.benchmark and active.model)
            checks.append(
                {
                    "label": f"活跃节点 ({active.id})",
                    "ok": has_meta,
                    "detail": f"{active.benchmark or '缺 benchmark'} · {active.model or '缺 model'}",
                }
            )
            if not active.metrics_source:
                checks.append({"label": "实验数据源 (metrics_source)", "ok": False, "detail": "未配置，图表页将无曲线"})
            else:
                ms = (store.root / active.metrics_source).resolve()
                if ms.exists():
                    mc = len(list(ms.rglob("metrics.jsonl")))
                    checks.append({"label": "实验数据源 (metrics_source)", "ok": True, "detail": f"{active.metrics_source} ({mc} 个 metrics.jsonl)"})
                else:
                    checks.append({"label": "实验数据源 (metrics_source)", "ok": False, "detail": f"本地目录不存在: {active.metrics_source}"})
            checks.append(
                {
                    "label": "节点会话登记",
                    "ok": len(active.session_records) > 0,
                    "detail": f"已登记 {len(active.session_records)} 条会话" if active.session_records else "暂未登记，建议执行 labtree session --current",
                }
            )
        else:
            checks.append({"label": "活跃节点", "ok": False, "detail": "还没有创建版本节点"})

        if cfg.paper_repo:
            pp = Path(cfg.paper_repo).expanduser()
            checks.append(
                {
                    "label": "论文仓库 (paper_repo)",
                    "ok": pp.exists(),
                    "detail": str(pp) if pp.exists() else f"路径不存在: {cfg.paper_repo}",
                }
            )
        else:
            checks.append({"label": "论文仓库 (paper_repo)", "ok": True, "detail": "未配置（可选）"})

        if cfg.gpu_probe and cfg.gpu_probe.command:
            mode = "关闭" if not cfg.gpu_probe.auto_sync else cfg.gpu_probe.auto_sync_mode
            checks.append(
                {
                    "label": "GPU 探针与同步",
                    "ok": True,
                    "detail": f"{cfg.gpu_probe.label} · 轮询 {cfg.gpu_probe.interval_seconds}s · 自动同步 {mode}",
                }
            )
        else:
            checks.append({"label": "GPU 探针", "ok": True, "detail": "未配置（可选）"})

        return {"ok": all(c["ok"] for c in checks), "checks": checks}

    @app.get("/api/brief/{node_id}")
    def get_brief(
        node_id: str,
        audience: TargetAudience = Query(default="work"),
    ) -> dict[str, Any]:
        store = _store()
        if not store.get_node(node_id):
            raise HTTPException(status_code=404, detail=f"Node not found: {node_id}")
        md = compile_brief(store, node_id=node_id, audience=audience)
        return {
            "node_id": node_id,
            "audience": audience,
            "markdown": md,
            "chars": len(md),
            "est_tokens": max(1, len(md) // 3),
        }

    @app.get("/api/nodes/{node_id}/curves")
    def get_node_curves(node_id: str) -> dict[str, Any]:
        store = _store()
        node = store.get_node(node_id)
        if not node:
            raise HTTPException(status_code=404, detail=f"Node not found: {node_id}")
        eff_cfg = effective_node_config(store.load_config(), node)
        result = load_curves_from_dir(store.root, node.metrics_source, eff_cfg)
        if not result.get("series"):
            from labtree.autonomy.live import load_node_run_curves

            auto_curves = load_node_run_curves(store, node.id, eff_cfg)
            if auto_curves:
                return auto_curves
        return result

    @app.post("/api/nodes/{node_id}/status")
    def set_node_status(request: Request, node_id: str, body: StatusUpdateBody) -> dict[str, Any]:
        store = _writable_store(request)
        try:
            node = store.update_node(
                node_id,
                status=body.status,
                signal=body.signal,
                eta=body.eta,
                pass_criteria=body.pass_criteria,
                verdict=body.verdict if body.verdict is not None else None,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        return node.model_dump()

    @app.get("/api/sessions")
    def get_sessions(scope: str = Query(default="project")) -> dict[str, Any]:
        store = _store()
        if metadata(store):
            return {"scope": "project", "total_project": 0, "total_all": 0, "sessions": []}
        cfg = store.load_config()
        nodes = store.load_nodes()
        return discover_sessions(store.root, cfg, nodes, scope="all" if scope == "all" else "project")

    @app.post("/api/nodes/{node_id}/sessions")
    def link_node_session(request: Request, node_id: str, body: LinkSessionBody) -> dict[str, Any]:
        store = _writable_store(request)
        try:
            title = body.title.strip()
            source = body.source.strip()
            created_at = ""
            if not title and not metadata(store):
                meta = lookup_session_by_id(body.session_id)
                if meta:
                    title = meta.get("title") or ""
                    if not source and meta.get("source"):
                        source = meta["source"]
                    created_at = meta.get("updated_at") or ""
            node = store.link_session(
                node_id,
                body.session_id,
                source=source,
                role=body.role or "work",
                title=title,
                created_at=created_at,
            )
        except (KeyError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return node.model_dump()

    @app.post("/api/nodes/{node_id}/sessions/remove")
    def unlink_node_session(request: Request, node_id: str, body: LinkSessionBody) -> dict[str, Any]:
        store = _writable_store(request)
        try:
            node = store.unlink_session(node_id, body.session_id)
        except (KeyError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return node.model_dump()

    assets_dir = STATIC_DIR / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str) -> Any:
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API route not found")
        index = STATIC_DIR / "index.html"
        if index.exists():
            candidate = STATIC_DIR / full_path
            if full_path and candidate.is_file() and STATIC_DIR in candidate.resolve().parents:
                return FileResponse(str(candidate))
            return FileResponse(str(index), headers={"Cache-Control": "no-cache"})
        return HTMLResponse(
            "<h1>labtree UI not built yet</h1><p>Run <code>cd web && pnpm build</code> inside labtree repo.</p>",
            status_code=503,
        )

    return app


def create_app_from_env() -> FastAPI:
    repo = Path(os.environ.get("LABTREE_REPO") or Path.cwd()).resolve()
    return create_app(repo, local_port=int(os.environ.get("LABTREE_LOCAL_UI_PORT", "0")) or None)
