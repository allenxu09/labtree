"""A conversation outlives a runtime session. Old journals remain in place, including late answers."""

from __future__ import annotations

import json
import re
import time
from typing import Literal

from pydantic import Field

from . import evidence
from .continuity import excerpt
from .schema import ID, Budget, Effort, Model, Provider, Start, check_effort
from .storage import access_for, encode, find, mission, record, rows

PREFIX = "mission-chat-"
LEGACY = "mission-project-"
PUBLIC = ("lead", "lead_reply", "message", "delivery", "native_result")
MODES = {
    "clear": "已重置上下文",
    "compact": "已压缩上下文",
    "switch": "已更换负责人",
    "fork": "从此处分叉",
    "promote": "从任务开始",
}


class Edit(Model):
    action: Literal["new", "edit", "switch", "clear", "compact", "fork", "promote"]
    channel: ID | None = None
    title: str | None = Field(None, max_length=160)
    tags: list[str] | None = Field(None, max_length=15)
    goals: list[ID] | None = None
    versions: list[ID] | None = None
    pinned: bool | None = None
    archived: bool | None = None
    at: ID | None = None
    task: ID | None = None
    provider: Provider | None = None
    model: str | None = Field(None, max_length=200)
    effort: Effort | None = None
    transfer: Literal["continue", "review", "fresh"] = "continue"
    note: str = Field("", max_length=6000)


def hidden(mid):
    return mid.startswith((PREFIX, LEGACY))


def _latest(db):
    return {
        e["body"]["id"]: e["body"]
        for e in rows(db.execute("SELECT body FROM journal WHERE kind='conversation' ORDER BY seq"))
    }


def _legacy(row):
    mid, spec = row["id"], row["spec"]
    return {
        "id": mid,
        "channel": mid,
        "created": row["created"],
        "title": "" if hidden(mid) else spec["goal"],
        "pinned": False,
        "archived": False,
        "tags": [],
        "goals": [] if hidden(mid) else [mid],
        "versions": [],
        "past": [],
        "mode": "legacy",
    }


def get(db, ident):
    raw = db.execute(
        "SELECT body FROM journal WHERE kind='conversation' AND json_extract(body,'$.id')=? "
        "ORDER BY seq DESC LIMIT 1",
        (ident,),
    ).fetchone()
    if raw:
        return json.loads(raw[0])
    if not ident.startswith(PREFIX):
        row = next(rows(db.execute("SELECT * FROM missions WHERE id=?", (ident,))), None)
        if row and row["state"] != "draft":
            return _legacy(row)
    raise ValueError("未找到这条对话。")


def by_channel(db, mid):
    row = db.execute(
        "SELECT body FROM journal WHERE mission=? AND kind='conversation' ORDER BY seq DESC LIMIT 1",
        (mid,),
    ).fetchone()
    return json.loads(row[0]) if row else None


def _title(text):
    first = next((s.strip(" #*\t") for s in text.splitlines() if s.strip()), "")
    return re.sub(r"^(请|麻烦)?(帮我|给我|你能不能|能否)", "", first).strip()[:48]


def index(db):
    """The old project and goal discussions are implicit threads, not copied messages."""
    meta = _latest(db)
    channels = {m["id"]: m for m in rows(db.execute("SELECT * FROM missions WHERE state!='draft'"))}
    prompts = {}
    for row in db.execute(
        "SELECT mission,json_extract(body,'$.text') FROM journal WHERE kind='lead' ORDER BY seq"
    ):
        prompts.setdefault(row[0], row[1])
    explicit = set(meta)
    chatted = {
        row[0]
        for row in db.execute(
            "SELECT DISTINCT mission FROM journal WHERE kind IN ('lead','lead_reply') "
            "OR (kind='message' AND source IN ('human','coding-agent') "
            "AND coalesce(json_array_length(body,'$.targets'),0)=0)"
        )
    }
    for mid, row in channels.items():
        if not mid.startswith(PREFIX) and (row["spec"]["providers"] or mid in prompts):
            meta.setdefault(mid, _legacy(row))
    busy = {
        r[0]
        for r in db.execute(
            "SELECT DISTINCT mission FROM tasks WHERE kind='lead' "
            "AND state IN ('starting','running','queued','unknown')"
        )
    }
    titles = {row["id"]: row["spec"]["goal"] for row in channels.values()}
    result = []
    for item in meta.values():
        mid = item["channel"]
        if mid not in channels:
            continue
        m = channels[mid]
        spec = m["spec"]
        provider = next(iter(spec["providers"]), None)
        title = item["title"] or _title(prompts.get(mid) or "")
        if not title and item["past"]:
            title = _title(prompts.get(item["past"][0]["channel"]) or "")
        if not title and item["goals"]:
            title = titles.get(item["goals"][0], "")
        result.append(
            {k: v for k, v in item.items() if k not in ("past", "seed")}
            | {
                "title": title or "新对话",
                "empty": item["id"] not in explicit and mid not in chatted,
                "changed": m["changed"],
                "provider": provider,
                "model": spec["models"].get(provider, ""),
                "effort": spec["efforts"].get(provider, ""),
                "busy": mid in busy,
            }
        )
    return sorted(result, key=lambda c: (c["pinned"], c["changed"]), reverse=True)


def note_references(store, db, mid, thread_id, cmd):
    if not thread_id or not (cmd.focus or cmd.targets):
        return
    item = get(db, thread_id)
    if item.get("classified"):
        return
    known = {n.id for n in store.load_nodes()}
    refs = [v for v in [cmd.focus, *cmd.targets] if v in known and v not in item["versions"]]
    if refs:
        item.pop("boundary", None)
        item["versions"] = list(dict.fromkeys([*item["versions"], *refs]))
        record(db, mid, "conversation", item)


def transcript(db, segment):
    cap = segment.get("through")
    for event in rows(
        db.execute(
            "SELECT * FROM journal WHERE mission=? AND (? IS NULL OR seq<=?) AND kind IN "
            "('lead','lead_reply','message','delivery','native_result','conversation','observation') ORDER BY seq",
            (segment["channel"], cap, cap),
        )
    ):
        body = event["body"]
        if event["kind"] == "message" and body.get("targets"):
            continue
        if event["kind"] == "observation":
            yield event
            continue
        if event["kind"] == "conversation":
            if body.get("boundary") in MODES:
                yield {
                    **event,
                    "kind": "separator",
                    "body": {"text": MODES[body["boundary"]]},
                }
            continue
        yield {
            **event,
            "body": {
                k: v
                for k, v in body.items()
                if k
                in (
                    "text",
                    "task",
                    "target",
                    "targets",
                    "focus",
                    "observation",
                    "intent",
                    "state",
                    "work",
                    "role",
                    "provider",
                )
            },
        }


def _carry(db, thread, action, selected):
    """Only public, settled exchanges from the current segment can enter a handoff."""
    if action.transfer != "continue" or action.action == "clear":
        return {}
    seed = {}
    if action.note:
        seed["note"] = excerpt(action.note, 1200)
    if action.action == "promote":
        job = find(db, "tasks", action.task)
        if job["state"] not in ("done", "failed", "interrupted", "cancelled"):
            raise ValueError("请先等待任务结束，或直接给任务留言。")
        return {
            **seed,
            "task": job["id"],
            "instruction": excerpt(json.loads(job["request"])["instruction"], 512),
            "result": excerpt(job["summary"], 1200),
        }
    if not thread:
        return seed
    events = [e for e in transcript(db, selected) if e["kind"] in PUBLIC]
    replies = {e["body"].get("target") for e in events if e["kind"] in ("lead_reply", "delivery")}
    settled = [e for e in events if (e["kind"] != "lead" or e["id"] in replies or e["id"] == action.at)]
    if settled:
        seed["recent"] = [
            {
                "id": e["id"],
                "kind": e["kind"],
                "text": excerpt(str(e["body"].get("text", "")), 420),
            }
            for e in settled[-6:]
        ]
        selection = next((e["body"]["observation"] for e in reversed(settled) if e["body"].get("observation")), None)
        if selection:
            from .observations import resolve

            seed["observation"] = resolve(db, selected["channel"], selection)
        original = next((e["body"]["text"] for e in settled if e["kind"] == "lead"), "")
        if original:
            seed["original_request"] = excerpt(original, 512)
    elif selected["channel"] == thread["channel"] and thread.get("seed"):
        seed = thread["seed"] | seed
    return seed


def update(store, db, ident, action: Edit, request_id=None):
    from .service import start

    request = encode(action.model_dump(exclude_unset=True))
    namespace = "dialogue/" + (ident or "new")
    if request_id:
        saved = db.execute(
            "SELECT command,result FROM receipts WHERE mission=? AND request_id=?",
            (namespace, request_id),
        ).fetchone()
        if saved:
            if saved["command"] != request:
                raise ValueError("同一请求标识不能用于不同操作。")
            return get(db, saved["result"])
    if (not ident) != (action.action in ("new", "promote")):
        raise ValueError("请指定正确的对话操作。")
    previous = get(db, ident) if ident else None
    if previous and action.channel and previous["channel"] != action.channel:
        raise ValueError("对话已更新，请重新选择。")
    if action.action == "edit" and any(s is not None for s in (action.provider, action.model, action.effort)):
        raise ValueError("用切换负责人更改工具或模型。")
    if action.action == "promote" and not action.task:
        raise ValueError("请选择一个任务。")
    item = dict(
        previous
        or {
            "created": time.time(),
            "title": "",
            "archived": False,
            "pinned": False,
            "goals": [],
            "versions": [],
            "tags": [],
            "past": [],
        }
    )
    item.pop("boundary", None)
    if action.action == "edit" and (action.versions is not None or action.goals is not None):
        item["classified"] = True
    if (
        action.archived
        and previous
        and db.execute(
            "SELECT 1 FROM tasks WHERE mission=? AND kind='lead' AND state IN ('queued','starting','running','unknown')",
            (previous["channel"],),
        ).fetchone()
    ):
        raise ValueError("负责人正在处理消息，请结束后再归档。")
    if previous and not item["title"] and action.action != "edit":
        item["title"] = next(
            (c["title"] for c in index(db) if c["id"] == ident and c["title"] != "新对话"),
            "",
        )
    if action.action == "fork":
        item.update(
            created=time.time(),
            pinned=False,
            archived=False,
            title=(item["title"] or "对话") + " · 分支",
        )
    if action.action == "promote":
        job = find(db, "tasks", action.task)
        if job["kind"] != "agent":
            raise ValueError("请选择一项子任务。")
        item.update(
            goals=[] if hidden(job["mission"]) else [job["mission"]],
            versions=[job["node"]] if job["node"] else [],
            origin=job["id"],
            title=_title(json.loads(job["request"])["instruction"]),
        )
    for name in ("title", "pinned", "archived", "goals", "versions", "tags"):
        if (v := getattr(action, name)) is not None:
            item[name] = list(dict.fromkeys(x.strip() for x in v if x.strip())) if isinstance(v, list) else v
    if any(len(tag) > 40 for tag in item["tags"]):
        raise ValueError("分类名称请控制在 40 字内。")
    for gid in item["goals"]:
        if hidden(gid) or not db.execute("SELECT 1 FROM missions WHERE id=?", (gid,)).fetchone():
            raise ValueError("请选择本项目内的目标。")
    if action.versions is not None and not set(item["versions"]) <= {n.id for n in store.load_nodes()}:
        raise ValueError("请选择本项目内的版本。")
    if action.action != "edit":
        selected = None
        old = {}
        if previous:
            old = mission(db, previous["channel"])[1].model_dump()
            selected = {"channel": previous["channel"]}
            if action.action == "fork" and action.at:
                target = find(db, "journal", action.at)
                parts = [*previous["past"], selected]
                part = next(
                    (
                        i
                        for i, p in enumerate(parts)
                        if p["channel"] == target["mission"]
                        and target["seq"] <= p.get("through", target["seq"])
                    ),
                    None,
                )
                if (
                    part is None
                    or target["kind"] not in PUBLIC
                    or (target["kind"] == "message" and json.loads(target["body"]).get("targets"))
                ):
                    raise ValueError("请选择这条对话中的公开消息。")
                item["past"] = parts[:part]
                selected = {"channel": target["mission"], "through": target["seq"]}
            if (
                action.action == "switch"
                and db.execute(
                    "SELECT 1 FROM tasks WHERE mission=? AND kind='lead' AND state IN ('queued','running','starting','unknown','held','stopping','killing')",
                    (previous["channel"],),
                ).fetchone()
            ):
                raise ValueError("处理中的消息仍由原负责人完成。可以先分叉或等它结束。")
        if not old and item["goals"]:
            old = mission(db, item["goals"][0])[1].model_dump()
        allowed = access_for(store).providers
        provider = action.provider or next(iter(old.get("providers", []) or allowed), None)
        if provider not in allowed:
            raise ValueError("请选择项目已授权的模型工具。")
        model = action.model if action.model is not None else old.get("models", {}).get(provider, "")
        effort = action.effort if action.effort is not None else old.get("efforts", {}).get(provider, "")
        check_effort(provider, effort)
        seed = _carry(db, previous, action, selected)
        spec = Start(
            goal="对话",
            providers=[provider],
            models={provider: model},
            efforts={provider: effort},
            limits=Budget(runs=0),
            ideas_only=old.get("ideas_only", False),
        )
        channel = start(store, db, spec, discussion=True, dialogue=True)
        if action.action in ("switch", "compact") and action.transfer == "continue":
            from .routing import directions

            if prefs := directions(db, previous["channel"]):
                record(db, channel, "direction", prefs)
        if selected:
            item["past"] = [*item["past"], selected]
        item.update(
            id=channel if not previous or action.action == "fork" else ident,
            channel=channel,
            mode=action.transfer,
            boundary=action.action,
            seed=seed,
        )
    record(db, item["channel"], "conversation", item)
    if action.action in ("compact", "switch") and action.transfer == "continue":
        from . import cooperation
        from .schema import Takeover

        for work in cooperation.groups(db, previous["channel"]):
            if any(t["state"] not in ("done", "failed", "cancelled", "interrupted") for t in work["tasks"]):
                cooperation.takeover(
                    db,
                    work["goal"],
                    Takeover(work=work["id"], previous=work["revision"], thread=item["id"]),
                )
    if request_id:
        db.execute(
            "INSERT INTO receipts VALUES(?,?,?,?)",
            (namespace, request_id, request, item["id"]),
        )
    return item


def snapshot(store, db, ident):
    from . import cooperation, exploration, goal_chat, routing

    item = get(db, ident)
    mid = item["channel"]
    result = evidence.overview(db, mid)
    exploration.annotate(store, db, result)
    spec = mission(db, mid)[1]
    if chat := goal_chat.status(store, mid, spec, db=db):
        result["agent_chat"] = chat
    backlog = [e for past in item["past"] for e in transcript(db, past)]
    result["earlier"] = backlog
    result["work"] = cooperation.groups(db, mid)
    result["directions"] = routing.directions(db, mid)
    result["route_requests"] = routing.outstanding(db, channel=mid)
    result["events"] = [e for e in result["events"] if e["kind"] != "conversation"]
    boundary = next((e for e in transcript(db, {"channel": mid}) if e["kind"] == "separator"), None)
    if boundary:
        result["events"].insert(0, boundary)
    result["thread"] = {k: v for k, v in item.items() if k not in ("seed", "past")}
    result["thread"]["title"] = next((t["title"] for t in index(db) if t["id"] == ident), item["title"])
    return result
