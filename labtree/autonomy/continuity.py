"""Project-local continuity. Only a finished turn can advance its input cursor."""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from functools import lru_cache

import tiktoken

from . import profiles
from .storage import encode, find

# This is a budget for the envelope we send, not the native model's context window.
PROMPT_TOKENS = 16_000


@lru_cache(maxsize=1)
def _encoder():
    return tiktoken.get_encoding("o200k_base")


def estimate(text):
    """Local approximation (including for other providers). Never count it as billed usage."""
    return len(_encoder().encode_ordinary(text))


def excerpt(text, limit):
    """Keep both ends of a public note within an estimated prompt token allocation."""
    tokenizer = _encoder()
    ids = tokenizer.encode_ordinary(text)
    if len(ids) <= limit:
        return text
    front = limit * 2 // 3
    return (
        tokenizer.decode(ids[:front], errors="ignore")
        + " … "
        + tokenizer.decode(ids[front - limit + 4 :], errors="ignore")
    )


@dataclass(frozen=True)
class Session:
    lane: str
    signature: str
    cursor: int
    root: str
    previous: str | None = None
    native_id: str | None = None
    after: int | None = None
    reason: str = ""

    def event(self):
        return {
            "lane": self.lane,
            "signature": self.signature,
            "cursor": self.cursor,
            "root": self.root,
            "continued_from": self.previous,
            "reset": self.reason,
        }


def select(
    db, task, req, question, spec, access, provider, model, effort, base, transport
):
    mid, ident = task["mission"], task["id"]
    cursor = db.execute(
        "SELECT coalesce(max(seq),0) FROM journal WHERE mission=?", (mid,)
    ).fetchone()[0]
    lane = ""
    if task["kind"] == "lead":
        lane = "lead"
        if question and question["intent"] != "execute":
            lane = "evaluation" if question["intent"] == "evaluate" else "discussion"
    elif req.edit and req.node and req.context not in ("review", "fresh"):
        lane = "edit:" + req.node
    # A tool/model, role, command grant or context-policy change is a clean boundary.
    signature = hashlib.sha256(
        encode(
            [
                provider,
                "local-agy"
                if provider == "agy" and profiles.local_agy()
                else str(profiles.directory(provider)),
                model,
                effort,
                transport,
                req.context,
                req.edit,
                spec.mode,
                spec.goal,
                spec.strategy,
                spec.ideas_only,
                spec.scope.model_dump(),
                spec.subagent.model_dump(exclude=None if spec.subagent.rules else {"rules"}),
                spec.providers,
                spec.models,
                spec.efforts,
                access.model_dump(),
            ]
        ).encode()
    ).hexdigest()

    def new(reason=""):
        return Session(lane, signature, cursor, ident, reason=reason)

    if req.resume and not lane:
        previous = find(db, "tasks", req.resume)
        meta = db.execute(
            "SELECT json_extract(body,'$.signature') FROM journal WHERE mission=? AND kind='provider' "
            "AND json_extract(body,'$.task')=? ORDER BY seq DESC LIMIT 1",
            (mid, req.resume),
        ).fetchone()
        if not meta or meta[0] != signature:
            return new("configuration")
        return Session("", signature, cursor, ident, req.resume, previous["session"])
    if not lane:
        return new()
    old = db.execute(
        "SELECT t.id,t.state,t.session,t.usage,j.body FROM journal j JOIN tasks t "
        "ON t.id=json_extract(j.body,'$.task') AND t.mission=j.mission "
        "WHERE j.mission=? AND j.kind='provider' AND json_extract(j.body,'$.lane')=? "
        "AND t.id<>? ORDER BY j.seq DESC LIMIT 1",
        (mid, lane, ident),
    ).fetchone()
    if req.resume and (not old or old["id"] != req.resume):
        raise ValueError(
            "Only the latest compatible implementation session may be resumed"
        )
    if (task["origin"] or "").startswith(("lead-", "agent-")) and db.execute(
        "SELECT 1 FROM journal WHERE kind='handoff' AND mission=? AND json_extract(body,'$.task')=?",
        (mid, ident),
    ).fetchone():
        return new("handoff")
    if not old:
        return new()
    meta = json.loads(old["body"])
    usage = json.loads(old["usage"])
    if not re.fullmatch(r"(?:lead|agent)-[a-zA-Z0-9_-]+", meta["root"]):
        return new("invalid_id")
    if old["state"] != "done" or not old["session"]:
        return new("incomplete")
    if meta["signature"] != signature:
        return new("configuration")
    if req.edit and (not base or base["id"] != old["id"]):
        return new("revision")
    if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.:-]{0,255}", old["session"]):
        return new("invalid_id")
    # Use latest context, never a turn's cumulative input (it can span many requests).
    window, used = usage.get("model_context_window"), usage.get("context_tokens")
    if (
        window
        and used
        and used + max(window // 10, usage.get("last_output_tokens", 0)) >= window
    ):
        return new("window")
    return Session(
        lane, signature, cursor, meta["root"], old["id"], old["session"], meta["cursor"]
    )


def incremental(data, view, session):
    """Append public changes after the previous *input* snapshot, including events during inference."""
    changes = []
    for event in view["events"]:
        if event["seq"] <= session.after or event["kind"] not in (
            "round",
            "fork",
            "queued",
            "result",
            "score",
            "artifact",
            "idea",
            "argument",
            "verification",
            "regroup",
            "delivery",
            "native_result",
            "memory",
            "verdict",
            "feedback",
            "decision",
            "reply",
            "message",
            "change",
            "protocol",
            "rejected",
            "handoff",
            "recovery",
            "cancelled",
            "lost",
            "reconciled",
            "lead",
            "lead_reply",
        ):
            continue
        body = event["body"]
        if data.get("context") == "focused":
            target = data.get("focus")
            directed = any(e["id"] == event["id"] for e in data.get("directed", []))
            if not directed and (not target or (body.get("node") != target and target not in body.get("targets", []))):
                continue
        if (
            event["kind"] == "message"
            and body.get("targets")
            and not any(e["id"] == event["id"] for e in data.get("directed", []))
        ):
            continue
        if event["kind"] in ("lead", "lead_reply", "delivery") and "mission" not in data:
            continue
        if event["id"] == data.get("request", {}).get("id"):
            continue
        if event["source"] == session.previous and event["kind"] in (
            "lead",
            "lead_reply",
            "result",
        ):
            continue
        if event["kind"] == "queued" and body["kind"] == "lead":
            continue
        if event["kind"] == "artifact":
            body = {k: body.get(k) for k in ("run", "node", "name", "label", "size")}
        changes.append(
            {
                "id": event["id"],
                "kind": event["kind"],
                "source": event["source"],
                "body": body,
            }
        )
    frame = {
        k: data[k]
        for k in (
            "task",
            "context",
            "focus",
            "round",
            "request",
            "observation",
            "references",
            "inputs",
            "constraints",
            "idea",
            "limits_remaining",
            "pending",
            "approved",
            "protocols",
        )
        if data.get(k)
    }
    frame["state"] = view["mission"]["state"]
    frame["after"] = session.after
    frame["through"] = session.cursor
    frame["events"] = changes
    return frame
