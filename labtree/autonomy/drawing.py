"""The conversation owner's read-only idea tool. One receipt per batch key."""

from __future__ import annotations

import json
import time

from pydantic import Field

from . import cooperation, dialogues, observations, routing, service
from .schema import ID, DrawCard, DrawRoute, Model, Provider, Sample
from .storage import access_for, database, encode, find, mission, rows


class CardSpec(DrawCard):
    provider: Provider | None = None
    view: ID | None = None


class DrawSpec(Model):
    instruction: str = Field(default="", max_length=32000)
    method: str = Field(default="异构抽卡", max_length=120)
    cards: list[CardSpec] = Field(min_length=1, max_length=64)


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


def choices(db, channel, spec, question, rules, count):
    route = rules.get("explore", {})
    once = question.get("routes", {})
    named = once.get("explore") or once.get("any", {})
    team = routing.draw_team(question.get("text", ""))
    if route.get("locked") and (
        any(p != route["provider"] for p in team)
        or any(
            route.get(k) and named.get(k) and route[k] != named[k]
            for k in ("provider", "model", "effort")
        )
    ):
        raise ValueError("本次点名与已锁定的探索分工冲突，未派发任何任务。")
    if not team and rules.get("explore_pool"):
        return rules["explore_pool"]
    _, current = mission(db, channel)
    providers = team or ([route["provider"]] if route else current.providers[:1])
    if len(providers) > count:
        raise ValueError("抽卡数量不足以覆盖指定的工具。")
    options = []
    for provider in providers:
        settings = route if provider == route.get("provider") else {}
        model, effort = settings.get("model", ""), settings.get("effort", "")
        if current.providers[:1] == [provider] and not model:
            model = current.models.get(provider, "")
            effort = effort or current.efforts.get(provider, "")
            if not model and spec.models.get(provider):
                raise ValueError("目标和当前对话的默认模型不同，请确认本次使用的探索模型。")
        options.append({"provider": provider, "model": model, "effort": effort})
    return options


def submit(store, db, channel, source, goal, question, *, instruction, count, lenses, view, key, recipe=None):
    receipt = "draw:" + key
    request = encode([goal, instruction, count, lenses, view] + ([recipe.model_dump()] if recipe else []))
    prior = db.execute(
        "SELECT command,result FROM receipts WHERE mission=? AND request_id=?",
        (channel, receipt),
    ).fetchone()
    if prior:
        if prior["command"] != request:
            raise ValueError("该 --key 已用于其他抽卡请求。请为新批次使用不同的 --key。")
        return prior["result"], False

    state, spec = mission(db, goal)
    if state["state"] not in ("active", "discussion"):
        raise ValueError("当前目标未开放抽卡，未派发任何任务。")
    if service.pending_blockers(db, goal):
        raise ValueError("该目标有待决定的事项，未派发任何任务。")
    rules = service.dispatch_rules(db, goal, spec, channel, question.get("routes"))
    if recipe:
        cards = recipe.cards
        instruction = recipe.instruction or instruction
    else:
        if len(lenses) > count:
            raise ValueError("抽卡数量不足以覆盖指定的视角。")
        cards = [
            CardSpec(perspective=lenses[i % len(lenses)] if lenses else "")
            for i in range(count)
        ]
    options = choices(db, channel, spec, question, rules, len(cards))
    access = access_for(store)
    permitted = set(service.providers_for(goal, spec, access, "agent")) & set(access.providers)
    routes = []
    copies = {}
    visible = question.get("observation")
    for index, card in enumerate(cards):
        matches = [
            option for option in options
            if all(not getattr(card, k) or getattr(card, k) == option.get(k) for k in ("provider", "model", "effort"))
        ]
        if not matches:
            raise ValueError("所选工具、模型或推理强度不在当前探索分工中，请检查模型池和已锁定的分工。")
        choice = matches[index % len(matches)]
        if choice["provider"] not in permitted:
            raise ValueError("目标未授权当前探索工具，请向用户确认本次用哪个工具。")

        exposure = card.exposure or ("scoped" if card.view or view else "blind")
        if card.view and exposure != "scoped":
            raise ValueError("只有带观察的卡片可以指定 view。")
        ref = (card.view or view) if exposure == "scoped" else None
        if ref == "visible":
            if not visible and source == "human":
                visible = observations.capture_view(store, db, goal)
            if not visible and source == "native":
                current = observations.visible(store, db, channel, save=True)
                visible = current and current["id"]
            if not visible:
                raise ValueError("当前对话没有正在共享的画面，未派发任何任务。")
            ref = visible
        if ref and ref not in copies:
            if question and ref != question.get("observation"):
                raise ValueError("只能附带本次提问共享的观察。")
            item = observations.resolve(db, channel, ref)
            item.pop("id")
            copies[ref] = ref if channel == goal else observations.capture(
                store, db, goal, observations.Capture(goal=goal, source=ref, item=item)
            )
        routes.append(DrawRoute(
            provider=choice["provider"], model=choice.get("model", ""), effort=choice.get("effort", ""),
            perspective=card.perspective, strategy=card.strategy, prompt=card.prompt,
            exposure=exposure, inputs=[copies[ref]] if ref else [],
        ))

    cmd = Sample(
        instruction=instruction or "",
        method=recipe.method if recipe else "对话抽卡",
        count=len(cards),
        routes=routes,
        context="review" if copies else "fresh",
        inputs=list(copies.values()),
    )
    group = cooperation.plan(db, goal, source, channel, batch=True)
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
