"""Opt-in, project-bound routes. No web endpoint can grant local execution access."""

from __future__ import annotations

import asyncio
import json
import secrets
import threading
import time
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import (
    APIRouter,
    Depends,
    FastAPI,
    Header,
    HTTPException,
    Request,
    Response,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse

from . import (
    agents,
    batches,
    codex_chat,
    continuity,
    cooperation,
    dialogues,
    evidence,
    exploration,
    goal_chat,
    insights,
    live,
    observations,
    profiles,
    progress,
    resources,
    routing,
    scheduler,
    service,
    terminal_chat,
)
from .schema import Batch, BudgetPreview, Command, ProjectRouting, Provider, Sample, Start
from .storage import access_for, database, encode, find, mission, operator, rows


def router(current, *, local_project: str | None = None, file_changes=None):
    # A reload keeps only a tab identifier in JS. The matching secret stays in an
    # HttpOnly cookie. Grants are local to this server and invalidated by token rotation.
    sessions = {}
    lifetime = 12 * 3600
    prefix = "/api/autonomy"

    def authorize(
        request: Request, authorization: Annotated[str | None, Header()] = None
    ):
        store = current()
        directory = operator(store)
        # The UI server checks the listener and Origin. This grant belongs to
        # one project identity, even when another tab switches the server.
        if (
            local_project
            and directory.name == local_project
            and authorization == "Local " + local_project
            and local_ui(request)
            and (directory / "access.json").is_file()
        ):
            return store
        path = directory / "token"
        if path.is_file() and authorization:
            token = path.read_text()
            if secrets.compare_digest(
                authorization.encode(), ("Bearer " + token).encode()
            ):
                return store
            if (
                authorization.startswith("Session ")
                and request.headers.get("sec-fetch-site") == "same-origin"
            ):
                tab = authorization[8:]
                grant = sessions.get(tab)
                if grant and grant[0] > time.monotonic() and grant[1] == store.root:
                    cookie = request.cookies.get("lt_" + tab, "")
                    if secrets.compare_digest(
                        grant[2], token
                    ) and secrets.compare_digest(grant[3].encode(), cookie.encode()):
                        return store
        raise HTTPException(403, "Provide this project's local autonomy token")

    @asynccontextmanager
    async def lifespan(_app):
        stop = threading.Event()
        watcher = threading.Thread(target=codex_chat.watch, args=(current, stop), daemon=True)
        watcher.start()
        try:
            yield
        finally:
            stop.set()
            await asyncio.to_thread(watcher.join, 3)

    auth = Depends(authorize)
    api = APIRouter(prefix=prefix, tags=["autonomy"], lifespan=lifespan)

    @api.post("/session")
    async def remember(request: Request, response: Response, store=auth):
        if (
            not request.headers["authorization"].startswith("Bearer ")
            or request.headers.get("sec-fetch-site") != "same-origin"
        ):
            raise HTTPException(403, "Connect from the local workbench")
        now = time.monotonic()
        for tab, grant in list(sessions.items()):
            if grant[0] <= now:
                sessions.pop(tab, None)
        tab, secret = secrets.token_hex(16), secrets.token_urlsafe(32)
        sessions[tab] = (
            now + lifetime,
            store.root,
            request.headers["authorization"][7:],
            secret,
        )
        response.set_cookie(
            "lt_" + tab, secret, path=prefix, httponly=True, samesite="strict"
        )
        response.headers["Cache-Control"] = "no-store"
        return {"tab": tab}

    @api.delete("/session", status_code=204)
    async def disconnect(request: Request, response: Response, store=auth):
        if request.headers["authorization"].startswith("Session "):
            tab = request.headers["authorization"][8:]
            sessions.pop(tab, None)
            response.delete_cookie("lt_" + tab, path=prefix)

    def session(store=auth):
        try:
            with database(store, write=False) as conn:
                yield conn
        except (ValueError, KeyError, OSError) as exc:
            raise HTTPException(409, str(exc)) from exc

    read = Depends(session)

    @api.get("")
    def index(store=auth, db=read):
        chat = next(rows(db.execute("SELECT * FROM missions WHERE id=?", (progress.project_chat_id(store),))), None)
        return {
            "project_chat": chat,
            "conversations": dialogues.index(db),
            "routing": routing.project(db),
            "native_agent": access_for(store).native_agent,
            "worker": scheduler.worker_status(store),
            "project": evidence.project(store, db),
            "missions": evidence.mission_index(db),
            "agy_local": profiles.local_agy(),
            "providers": access_for(store).providers,
            "handoff_edits": access_for(store).handoff_edits,
            "leases": resources.resources(),
            "targets": {
                k: {
                    "commands": list(t.commands),
                    "recovery": {k: v.model_dump() for k, v in t.recovery.items()},
                    "evaluators": list(t.evaluators),
                    "devices": t.devices,
                    "reserved": t.reserved,
                    "host": t.host or "local",
                    "hourly_rate": t.hourly_rate,
                    "remote": bool(t.host),
                }
                for k, t in access_for(store).targets.items()
            },
            "nodes": [n.model_dump() for n in store.load_nodes()],
        }

    # Keep successful picker lookups across reloads, scoped to the authorized project.
    agy_cache = None
    agy_lock = threading.Lock()

    @api.get("/models/{provider}")
    def models(provider: Provider, request: Request, details: bool = False, store=auth):
        if provider not in access_for(store).providers:
            raise HTTPException(403, "Choose an authorized provider")
        if provider == "agy" and details:
            nonlocal agy_cache
            if not local_ui(request):
                return agents.agy_catalog()
            project = (operator(store), profiles.local_agy())
            with agy_lock:
                if agy_cache and agy_cache[0] == project and time.monotonic() < agy_cache[1]:
                    return agy_cache[2]
                catalog = agents.agy_catalog(local=True)
                if catalog["names"]:
                    agy_cache = (project, time.monotonic() + 300, catalog)
                return catalog
        return agents.model_options(provider)

    @api.post("/sample/preview")
    def sample_preview(spec: Sample, mission_id: str | None = None, store=auth, db=read):
        try:
            return service.preview_sample(store, db, mission_id, spec)
        except (ValueError, KeyError) as exc:
            raise HTTPException(409, str(exc)) from exc

    @api.put("/visible")
    def share_active(update: observations.ActiveView, store=auth):
        try:
            observations.publish_active(store, update)
            return {"ok": True}
        except (ValueError, OSError) as exc:
            raise HTTPException(409, str(exc)) from exc

    @api.put("/missions/{mid}/visible")
    def share_visible(mid: str, update: observations.Visible, store=auth, db=read):
        observations.publish_visible(store, db, mid, update)
        return {"ok": True}

    @api.post("/missions/{mid}/observations")
    def save_observation(
        mid: str, capture: observations.Capture, store=auth,
        idempotency_key: Annotated[str | None, Header(max_length=128)] = None,
    ):
        try:
            with database(store) as db:
                return {"id": observations.capture(store, db, mid, capture, idempotency_key)}
        except (ValueError, KeyError, OSError) as exc:
            raise HTTPException(409, str(exc)) from exc

    @api.get("/missions/{mid}/observations/{ident}")
    def get_observation(mid: str, ident: str, db=read):
        return observations.resolve(db, mid, ident)

    @api.post("/budget/preview")
    def preview(spec: BudgetPreview, db=read):
        return service.proposed_budget(db, spec.text, spec.mission)

    @api.get("/conversations/{ident}")
    def conversation(ident: str, store=auth, db=read):
        return dialogues.snapshot(store, db, ident)

    @api.post("/conversations")
    def change_conversation(
        change: dialogues.Edit,
        thread: str | None = None,
        store=auth,
        idempotency_key: Annotated[str | None, Header(max_length=128)] = None,
    ):
        try:
            with database(store) as db:
                result = dialogues.update(store, db, thread, change, idempotency_key)
                return {"id": result["id"], "channel": result["channel"]}
        except (ValueError, KeyError, OSError) as exc:
            raise HTTPException(409, str(exc)) from exc

    @api.put("/routing")
    def set_routes(rules: ProjectRouting, store=auth):
        from .storage import record

        try:
            roles = {k: v for k, v in rules if k in routing.NAMES and v}
            routing.check_rules(roles, access_for(store).providers, rules.explore_pool)
            with database(store) as db:
                channel = service.project_chat(store, db)
                return {"id": record(db, channel, "routing", rules.model_dump(exclude_none=True))}
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc

    @api.post("/project/chat")
    def open_project_chat(store=auth):
        try:
            with database(store) as db:
                return {"id": service.project_chat(store, db)}
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc

    @api.post("/missions", status_code=201)
    def create(spec: Start, background: bool = False, discussion: bool = False, store=auth):
        try:
            if (spec.draft or discussion) and background:
                raise ValueError("Drafts cannot start a worker")
            with database(store) as db:
                mid = service.start(store, db, spec, discussion=discussion)
            if background and spec.mode != "manual":
                scheduler.ensure_worker(store)
            return {"id": mid}
        except (ValueError, OSError) as exc:
            raise HTTPException(409, str(exc)) from exc

    @api.post("/missions/{mid}/start")
    def start(mid: str, store=auth):
        try:
            with database(store) as db:
                needs_worker = service.activate(store, db, mid)
            status = scheduler.ensure_worker(store) if needs_worker else scheduler.worker_status(store)
            return {"id": mid, "worker": status}
        except (ValueError, OSError) as exc:
            raise HTTPException(409, str(exc)) from exc

    @api.get("/missions/{mid}")
    def state(mid: str, store=auth, db=read):
        view = evidence.overview(db, mid)
        view["work"] = cooperation.groups(db, mid, goal=True)
        exploration.annotate(store, db, view)
        _, spec = mission(db, mid)
        if chat := goal_chat.status(store, mid, spec, db=db):
            view["agent_chat"] = chat
            if chat["provider"] == "codex":
                view["codex_chat"] = {k: v for k, v in chat.items() if k != "provider"}
        return view

    def local_ui(request):
        return (request.client and request.client.host in ("127.0.0.1", "::1")
                and request.headers.get("sec-fetch-site") == "same-origin")

    @api.post("/missions/{mid}/chat/{provider}")
    def configure_chat(mid: str, provider: Provider, enabled: bool, request: Request,
                       open_app: bool = False, native: bool = False, observation: str | None = None, store=auth):
        try:
            if observation:
                with database(store, write=False) as db:
                    observations.resolve(db, mid, observation)
            chat = goal_chat.configure(store, mid, provider, enabled, native=native)
            if open_app and enabled and local_ui(request):
                chat["opened"] = terminal_chat.launch(store, mid, chat, native=native, observation=observation)
            return chat
        except (KeyError, ValueError, OSError) as exc:
            raise HTTPException(409, str(exc)) from exc

    @api.post("/missions/{mid}/codex")
    def configure_codex(mid: str, enabled: bool, request: Request, open_app: bool = False,
                        observation: str | None = None, store=auth):
        try:
            chat = codex_chat.configure(store, mid, enabled, observation=observation)
            if open_app and enabled and local_ui(request):
                chat["opened"] = codex_chat.open_desktop(chat["id"])
            return chat
        except FileNotFoundError as exc:
            raise HTTPException(409, "找不到 Codex CLI，请在本机安装 Codex。") from exc
        except (KeyError, ValueError, OSError, RuntimeError) as exc:
            raise HTTPException(409, "未能连接本机 Codex。" + str(exc)[:300]) from exc

    @api.post("/missions/{mid}/plan")
    def plan(mid: str, command: Batch, store=auth, db=read):
        try:
            return batches.preview(store, db, mid, command)
        except (ValueError, KeyError, OSError) as exc:
            raise HTTPException(409, str(exc)) from exc

    @api.post("/missions/{mid}/actions")
    def act(
        mid: str,
        command: Command,
        store=auth,
        return_thread: str | None = None,
        return_channel: str | None = None,
        idempotency_key: Annotated[str | None, Header(max_length=128)] = None,
    ):
        try:
            ident = scheduler.submit_action(
                store, mid, command, idempotency_key, thread=return_thread, channel=return_channel
            )
            return {"id": ident}
        except (ValueError, KeyError, OSError) as exc:
            raise HTTPException(409, str(exc)) from exc

    @api.get("/missions/{mid}/insights")
    def analysis(mid: str, store=auth, db=read):
        view = evidence.overview(db, mid)
        exploration.annotate(store, db, view)
        return insights.strategies(view) | {"preferences": insights.choices(db, lead=True)}

    @api.get("/missions/{mid}/report")
    def report(
        mid: str, node: str | None = None, since: float = 0, until: float | None = None, store=auth, db=read
    ):
        return {"markdown": evidence.report(store, db, mid, node, since, until)}

    @api.get("/missions/{mid}/tasks/{ident}/live")
    def public_text(mid: str, ident: str, store=auth, db=read):
        job = find(db, "tasks", ident)
        if job["mission"] != mid or job["kind"] != "lead":
            raise HTTPException(404, "这条对话中没有此回复。")
        if job["state"] != "running":
            return None
        question = service.lead_request(db, job)
        data = None
        if question and question["intent"] in ("discuss", "suggest"):
            data = live.read(store, job)
        if active := live.active_runs_summary(store, db, mid):
            return {**(data or {"text": "", "tools": 0}), "active_runs": active}
        return data

    def run_job(db, mid, ident):
        job = find(db, "tasks", ident)
        if job["mission"] != mid or job["kind"] != "run":
            raise HTTPException(404, "当前目标中没有这条运行记录。")
        return job

    @api.get("/missions/{mid}/runs/{ident}/live")
    def run_live(mid: str, ident: str, store=auth, db=read):
        return live.read_run(store, run_job(db, mid, ident))

    @api.get("/missions/{mid}/runs/{ident}/file")
    def run_file(mid: str, ident: str, path: str, store=auth, db=read):
        job = run_job(db, mid, ident)
        try:
            file = live.resolve_run_file(store, job, path)
        except ValueError as exc:
            raise HTTPException(404, str(exc)) from exc
        media = live.IMAGES.get(file.suffix.lower(), "application/octet-stream")
        if live.file_kind(file) in ("text", "json") and file.stat().st_size <= 1024 * 1024:
            media = "text/plain; charset=utf-8"
        return FileResponse(
            file, media_type=media,
            headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store"},
        )

    @api.get("/workspace-file")
    def workspace_file(path: str, store=auth):
        try:
            file = live.resolve_workspace_file(store, path)
        except ValueError as exc:
            raise HTTPException(404, str(exc)) from exc
        media = live.IMAGES.get(file.suffix.lower(), "application/octet-stream")
        if media == "application/octet-stream" and file.stat().st_size <= 1024 * 1024 and (
            live.file_kind(file) in ("text", "json")
            or file.suffix.lower() in (".py", ".js", ".ts", ".tsx", ".yaml", ".yml", ".toml", ".sh", ".css", ".html")
        ):
            media = "text/plain; charset=utf-8"
        return FileResponse(
            file, media_type=media,
            headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store"},
        )

    @api.get("/tasks/{ident}/context")
    def context(ident: str, store=auth, db=read):
        job = find(db, "tasks", ident)
        prompt = job["context"]
        preview = not prompt and job["kind"] != "run" and job["state"] in ("queued", "held", "starting")
        if preview and not service.lead_request(db, job):
            prompt = agents.prompt(store, db, job)
        # Constructing a command is not confirmation that a provider accepted its input.
        usage = json.loads(job["usage"] or "{}")
        timings = live.read(store, job) or {}
        sent = bool(job["context"]) and (
            job["state"] == "done" or "input_tokens" in usage or "submitted_seconds" in timings
            or "first_text_seconds" in timings
        )
        return {
            "prompt": prompt,
            "estimated_prompt_tokens": continuity.estimate(prompt) if prompt else None,
            "sent": sent,
            "recorded": bool(job["context"]),
            "revision": job["revision"],
        }

    @api.get("/memory")
    def memory(q: str | None = None, node: str | None = None, store=auth, db=read):
        entries = list(agents.memories(store, db))
        return entries if q is None and node is None else insights.recall(entries, q or "", node)

    @api.get("/artifacts/{ident}")
    def download(ident: str, store=auth, db=read):
        path = evidence.artifact(store, db, ident)
        return FileResponse(
            path,
            filename=path.name,
            media_type="application/octet-stream",
            headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store"},
        )

    @api.get("/events")
    async def events(after: int = 0, files: bool = False, store=auth):
        async def stream():
            cursor = after
            changes = file_changes() if files and file_changes else None
            while True:
                if changes is not None and (change := await asyncio.to_thread(next, changes)):
                    yield f"data: {encode({'files': change})}\n\n"
                with database(store, write=False) as db:
                    batch = list(
                        rows(
                            db.execute(
                                "SELECT seq,id,mission,kind FROM journal WHERE seq>? ORDER BY seq LIMIT 200",
                                (cursor,),
                            )
                        )
                    )
                for item in batch:
                    cursor = item["seq"]
                    yield f"id: {cursor}\ndata: {encode(item)}\n\n"
                if len(batch) < 200:
                    if not batch:
                        yield ": alive\n\n"
                    await asyncio.sleep(2)

        return StreamingResponse(
            stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    return api


def isolated_app(store):
    access_for(store)
    app = FastAPI(title="LabTree autonomous exploration")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
        allow_methods=["GET", "POST", "PUT"],
        allow_headers=["Authorization", "Content-Type", "Idempotency-Key"],
    )
    app.include_router(router(lambda: store))
    return app
