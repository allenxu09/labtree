"""A managed task belongs to one durable work item, even when its conversation moves."""

from __future__ import annotations

import json

from . import dialogues
from .storage import find, key, record, rows


def assignment(db, task):
    row = db.execute(
        "SELECT id,body FROM journal WHERE kind='assignment' AND json_extract(body,'$.task')=?",
        (task,),
    ).fetchone()
    if row:
        data = json.loads(row["body"])
        data["work"] = data["work"] or row["id"]
        return data
    return None


def owner(db, work):
    row = db.execute(
        "SELECT id,body FROM journal WHERE kind='takeover' AND json_extract(body,'$.work')=? "
        "ORDER BY seq DESC LIMIT 1",
        (work,),
    ).fetchone()
    if not row:
        row = find(db, "journal", work)
        if row["kind"] != "assignment":
            raise ValueError("请选择一项已登记的工作。")
    return row["id"], json.loads(row["body"])["channel"]


def plan(db, mid, source, channel=None, *, batch=False, recovery=False):
    """Child calls share the original budget, operator instructions and return address."""
    parent = db.execute("SELECT * FROM tasks WHERE id=?", (source,)).fetchone()
    prior = assignment(db, source) if parent else None
    turn = None
    depth = 1
    root = None
    if prior:
        if mid != parent["mission"]:
            raise ValueError("子任务不能切换目标或预算。")
        root = prior["work"]
        channel = owner(db, root)[1]
        depth = prior["depth"] + (0 if recovery else 1)
        turn = prior.get("turn")
    elif parent:
        channel = parent["mission"]
        turn = parent["id"]
    if depth > 2:
        raise ValueError("本项工作的两层委派已用完，请由负责人接手。")
    return {
        "work": root,
        "turn": turn,
        "parent": source if parent else None,
        "channel": channel or mid,
        "depth": depth,
        "batch": key("draw") if batch else None,
    }


def register(db, mid, task, cmd, source, group):
    meta = group if group is not None else plan(db, mid, source, recovery=True)
    event = record(
        db,
        mid,
        "assignment",
        {
            **meta,
            "task": task,
            "role": cmd.role if cmd.kind == "agent" else "run",
            "provider": cmd.provider,
            "model": cmd.model,
            "effort": cmd.effort,
            "context": cmd.context,
            "mode": "managed",
        },
        source,
    )
    if not meta["work"]:
        meta["work"] = event
        # Work identity is the first assignment ID. The journal itself stays append-only.
    return event


def takeover(db, mid, cmd):
    first = find(db, "journal", cmd.work)
    if first["mission"] != mid or first["kind"] != "assignment" or json.loads(first["body"]).get("work"):
        raise ValueError("请选择该目标下的工作。")
    revision, old = owner(db, cmd.work)
    if revision != cmd.previous:
        raise ValueError("这项工作已经交接，请刷新后核对。")
    target = dialogues.get(db, cmd.thread)
    if target["archived"]:
        raise ValueError("请先恢复接手的对话。")
    channel = target["channel"]
    if channel == old:
        raise ValueError("这项工作已由当前对话负责。")
    result = record(db, mid, "takeover", {**cmd.model_dump(), "channel": channel, "from": old})
    for dest, text in (
        (old, "工作已移交，后续结果将发往接手的对话。"),
        (channel, "已接手工作，原任务继续运行。"),
    ):
        record(
            db,
            dest,
            "delivery",
            {"work": cmd.work, "text": text, "goal": mid, "transfer": result},
            "system",
        )
    return result


def evidence_ids(db, task):
    return [
        r[0]
        for r in db.execute(
            "SELECT id FROM journal WHERE source=? AND kind IN "
            "('idea','argument','verification','score','artifact','memory','verdict','fork') ORDER BY seq",
            (task,),
        )
    ]


def deliver(db, job, state, summary):
    if state == "unknown" or job["kind"] == "lead":
        return
    task = job["id"]
    meta = assignment(db, task)
    if not meta:
        return
    if db.execute(
        "SELECT 1 FROM journal WHERE kind='delivery' AND source=? AND json_extract(body,'$.task')=?",
        (task, task),
    ).fetchone():
        return
    _, channel = owner(db, meta["work"])
    record(
        db,
        channel,
        "delivery",
        {
            "work": meta["work"],
            "task": task,
            "goal": job["mission"],
            "role": meta["role"],
            "state": state,
            "provider": job["provider"] or meta.get("provider"),
            "text": summary[:2400] or "任务已结束。",
            "evidence": evidence_ids(db, task),
            "parent": meta.get("parent"),
            "batch": meta.get("batch"),
            **({"card": meta["card"]} if meta.get("card") else {}),
            "target": job["origin"],
        },
        task,
    )


def inbox(db, channel, after=0):
    return list(
        rows(
            db.execute(
                "SELECT * FROM journal WHERE mission=? AND kind='delivery' AND seq>? ORDER BY seq LIMIT 200",
                (channel, after),
            )
        )
    )


def groups(db, channel, *, goal=False):
    """Summaries, evidence and usage only. Never send a native session or transcript to a peer."""
    found = {}
    moves = {
        e["body"]["work"]: e
        for e in rows(db.execute("SELECT * FROM journal WHERE kind='takeover' ORDER BY seq"))
    }
    for item in rows(
        db.execute(
            "SELECT j.id,j.body,t.mission,t.id AS task,t.state,t.node,t.provider,t.started,t.ended,t.usage,"
            "t.request,t.summary,t.final_revision,(t.session IS NOT NULL) AS resumable FROM journal j "
            "JOIN tasks t ON t.id=json_extract(j.body,'$.task') "
            "WHERE j.kind='assignment' AND ((? AND j.mission=?) OR json_extract(j.body,'$.channel')=? "
            "OR coalesce(json_extract(j.body,'$.work'),j.id) IN "
            "(SELECT json_extract(body,'$.work') FROM journal WHERE kind='takeover' "
            "AND json_extract(body,'$.channel')=?)) ORDER BY j.seq",
            (goal, channel, channel, channel),
        )
    ):
        data = item.pop("body")
        ref = item.pop("id")
        work = data["work"] or ref
        move = moves.get(work)
        owner_id = move["body"]["channel"] if move else data["channel"]
        if owner_id != channel and not (goal and item["mission"] == channel):
            continue
        entry = found.setdefault(
            work,
            {
                "id": work,
                "owner": owner_id,
                "revision": move["id"] if move else work,
                "goal": item["mission"],
                "tasks": [],
            },
        )
        req = item.pop("request")
        usage = item.pop("usage")
        entry["tasks"].append(
            {
                **data,
                **item,
                "work": work,
                "provider": item["provider"] or data["provider"],
                "instruction": req["instruction"],
                "model": req["model"],
                "effort": req["effort"],
                "resumable": bool(item["resumable"] and not req["edit"] and req["context"] != "fresh"),
                "usage": {
                    k: v
                    for k, v in usage.items()
                    if k
                    in (
                        "input_tokens",
                        "cached_input_tokens",
                        "output_tokens",
                        "context_tokens",
                        "cost_usd",
                        "model_context_window",
                    )
                },
            }
        )
    return list(reversed(found.values()))
