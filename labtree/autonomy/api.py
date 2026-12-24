"""Opt-in, project-bound routes. No web endpoint can grant local execution access."""

from __future__ import annotations

import asyncio
import secrets
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse

from . import agents, evidence, insights, resources, scheduler, service
from .schema import BudgetPreview, Command, Start
from .storage import access_for, database, encode, find, operator, rows


def router(current):
    def authorize(authorization: Annotated[str | None, Header()] = None):
        store = current()
        path = operator(store) / "token"
        if not path.is_file() or not secrets.compare_digest(
            (authorization or "").encode(), ("Bearer " + path.read_text()).encode()
        ):
            raise HTTPException(403, "Provide this project's local autonomy token")
        return store

    auth = Depends(authorize)
    api = APIRouter(prefix="/api/autonomy", tags=["autonomy"])

    def session(store=auth):
        try:
            with database(store, write=False) as conn:
                yield conn
        except (ValueError, KeyError, OSError) as exc:
            raise HTTPException(409, str(exc)) from exc

    read = Depends(session)

    @api.get("")
    def index(store=auth, db=read):
        return {
            "missions": list(rows(db.execute("SELECT * FROM missions ORDER BY created DESC"))),
            "providers": access_for(store).providers,
            "handoff_edits": access_for(store).handoff_edits,
            "leases": resources.resources(),
            "targets": {
                k: {
                    "commands": list(t.commands),
                    "recovery": {k: v.model_dump() for k,v in t.recovery.items()},
                    "evaluators": list(t.evaluators),
                    "devices": t.devices,
                    "remote": bool(t.host),
                }
                for k, t in access_for(store).targets.items()
            },
            "nodes": [n.model_dump() for n in store.load_nodes()],
        }

    @api.post("/budget/preview")
    def preview(spec: BudgetPreview, db=read):
        return service.proposed_budget(db, spec.text, spec.mission)

    @api.post("/missions", status_code=201)
    def create(spec: Start, background: bool = False, store=auth):
        try:
            with database(store) as db:
                mid = service.start(store, db, spec)
            if background:
                scheduler.background(store)
            return {"id": mid}
        except (ValueError, OSError) as exc:
            raise HTTPException(409, str(exc)) from exc

    @api.get("/missions/{mid}")
    def state(mid: str, db=read):
        return evidence.overview(db, mid)

    @api.post("/missions/{mid}/actions")
    def act(
        mid: str,
        command: Command,
        store=auth,
        idempotency_key: Annotated[str | None, Header(max_length=128)] = None,
    ):
        try:
            with database(store) as db:
                ident = service.apply(store, db, mid, command, request_id=idempotency_key)
            return {"id": ident}
        except (ValueError, KeyError, OSError) as exc:
            raise HTTPException(409, str(exc)) from exc

    @api.get("/missions/{mid}/insights")
    def analysis(mid: str, db=read):
        return insights.strategies(evidence.overview(db, mid)) | {
            "preferences": insights.choices(db, lead=True)
        }

    @api.get("/missions/{mid}/report")
    def report(
        mid: str, node: str | None = None, since: float = 0, until: float | None = None, store=auth, db=read
    ):
        return {"markdown": evidence.report(store, db, mid, node, since, until)}

    @api.get("/tasks/{ident}/context")
    def context(ident: str, store=auth, db=read):
        job = find(db, "tasks", ident)
        return {
            "prompt": job["context"] or (agents.prompt(store, db, job) if job["kind"] != "run" else None),
            "sent": bool(job["context"]),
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
    async def events(after: int = 0, store=auth):
        async def stream():
            cursor = after
            while True:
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
        allow_methods=["GET", "POST"],
        allow_headers=["Authorization", "Content-Type", "Idempotency-Key"],
    )
    app.include_router(router(lambda: store))
    return app
