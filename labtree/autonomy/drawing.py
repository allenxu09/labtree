"""The conversation owner's read-only idea tool. One batch per request."""

from __future__ import annotations

import json
import time

from . import cooperation, dialogues, observations, service
from .schema import Sample
from .storage import access_for, database, encode, find, mission, rows


def destination(db, channel, goal):
    thread = dialogues.by_channel(db, channel)
    if thread and thread.get("archived"):
        raise ValueError("这段对话已归档。")
    goals = thread["goals"] if thread and dialogues.hidden(channel) else []
    if goal and goal not in (goals or [channel]):
        raise ValueError("请使用当前对话关联的目标。")
    if not goal and len(goals) > 1:
        raise ValueError("这段对话关联了多个目标，请指定本次抽卡的目标。")
    return goal or next(iter(goals), channel)


def submit(
    store, db, channel, source, goal, question, *, instruction, count, lenses, view, key
):
    """Use the saved exploration route, otherwise stay with the selected conversation model."""
    receipt = "draw:" + key
    request = encode([goal, instruction, count, lenses, view])
    prior = db.execute(
        "SELECT command,result FROM receipts WHERE mission=? AND request_id=?",
        (channel, receipt),
    ).fetchone()
    if prior:
        if prior["command"] != request:
            raise ValueError("本轮已抽过卡。请读取原批次的回执，不要重复抽取。")
        return prior["result"], False

    state, spec = mission(db, goal)
    if state["state"] not in ("active", "discussion"):
        raise ValueError("当前目标未开放抽卡，未派发任何任务。")
    if service.pending_blockers(db, goal):
        raise ValueError("该目标有待决定的事项，未派发任何任务。")
    rules = service.dispatch_rules(db, goal, spec, channel, question.get("routes"))
    route = rules.get("explore")
    if not route:
        _, current = mission(db, channel)
        if not current.providers:
            raise ValueError("请先选择当前对话的模型。")
        provider = current.providers[0]
        if not current.models.get(provider) and spec.models.get(provider):
            raise ValueError("目标和当前对话的默认模型不同，请确认本次使用的探索模型。")
        route = {
            "provider": provider,
            "model": current.models.get(provider, ""),
            "effort": current.efforts.get(provider, ""),
        }
    if route["provider"] not in service.providers_for(
        goal, spec, access_for(store), "agent"
    ):
        raise ValueError("目标未授权当前探索工具，请向用户确认本次用哪个工具。")

    inputs = []
    if view:
        if question and view != question.get("observation"):
            raise ValueError("只能附带本次提问共享的观察。")
        item = observations.resolve(db, channel, view)
        if channel != goal:
            item.pop("id")
            view = observations.capture(
                store, db, goal, observations.Capture(goal=goal, source=view, item=item)
            )
        inputs.append(view)
    cmd = Sample(
        instruction=instruction,
        method="对话抽卡",
        count=count,
        perspectives=list(lenses),
        context="review" if inputs else "fresh",
        inputs=inputs,
        providers=[route["provider"]],
        model=route.get("model", ""),
        effort=route.get("effort", ""),
    )
    group = cooperation.plan(db, goal, source, channel, batch=True)
    group["card"] = 1
    ident = service.sample(store, db, goal, cmd, source, group, rules)
    db.execute(
        "INSERT INTO receipts VALUES(?,?,?,?)", (channel, receipt, request, ident)
    )
    return ident, True


def results(db, channel, ident):
    batch = json.loads(find(db, "journal", ident)["body"])
    work = batch["work"]
    if cooperation.owner(db, work)[1] != channel:
        raise ValueError("该批次已移交，后续结果将返回接手的对话。")
    cards = []
    for number, member in enumerate(batch["members"], 1):
        task = find(db, "tasks", member["task"])
        card = {**member, "number": number, "state": task["state"]}
        if task["summary"]:
            card["summary"] = task["summary"][:1200]
        if task["state"] == "done":
            for idea in rows(
                db.execute(
                    "SELECT id,body FROM journal WHERE kind='idea' AND source=? ORDER BY seq LIMIT 1",
                    (task["id"],),
                )
            ):
                card["idea"] = {"id": idea["id"]} | {
                    k: v[:600]
                    for k, v in idea["body"].items()
                    if k in ("text", "mechanism", "prediction", "probe", "falsifier")
                    and v
                }
        cards.append(card)
    pending = any(card["state"] in (*service.LIVE, "queued") for card in cards)
    return {"sample": ident, "work": work, "pending": pending, "cards": cards}


def collect(store, channel, ident, wait):
    until = time.monotonic() + wait
    while True:
        with database(store, write=False) as db:
            batch = results(db, channel, ident)
        if not batch["pending"] or time.monotonic() >= until:
            return batch
        time.sleep(0.5)
