"""Read-only orientation for an agent starting outside the LabTree UI."""

from __future__ import annotations

import os

from . import dialogues, evidence, observations, progress, routing
from .storage import access_for, database, mission


def context(store, *, thread=None, visible=False):
    """Resolve the stable conversation at the time of use. Never pick the latest chat."""
    if os.getenv("LABTREE_TASK"):
        raise ValueError("任务已有指定的上下文，请使用本轮提供的材料。")
    bound = os.getenv("LABTREE_GOAL")
    with database(store, write=False) as db:
        if bound:
            active = dialogues.by_channel(db, bound)
            thread = thread or (active or {}).get("id", bound)
        selected = dialogues.get(db, thread) if thread else None
        if selected and (
            selected["archived"] or (bound and selected["channel"] != bound)
        ):
            raise ValueError("这条对话已归档或切换，请重新选择。")
        channel = selected["channel"] if selected else None
        access = access_for(store)
        node = store.active_node()
        result = {
            "project": store.load_config().name,
            "version": {"id": node.id, "title": node.title, "status": node.status}
            if node
            else None,
            "cli": progress.command(store, channel),
            "native_agent": access.native_agent,
            "goals": [],
        }
        if selected:
            result.update(thread=thread, channel=channel, mode=selected.get("mode"))
            goals = selected["goals"] or [channel]
        else:
            # Titles can be inferred from private prompts. Only return public associations.
            result["threads"] = [
                {k: item[k] for k in ("id", "goals", "provider")}
                for item in dialogues.index(db)
                if not item["archived"]
            ]
            goals = [
                g["id"] for g in evidence.mission_index(db) if g["state"] != "draft"
            ]
        for mid in goals:
            row, spec = mission(db, mid)
            left = spec.limits.turns
            if left is not None:
                left = max(0, left - evidence.allocated_count(db, mid, False))
            rules = routing.policy(db, spec, channel or mid)
            result["goals"].append(
                {
                    "id": mid,
                    "goal": spec.goal[:300],
                    "state": row["state"],
                    "remaining_turns": left,
                    "parallel": spec.limits.parallel,
                    "worker_rules": {
                        k: v
                        for k, v in rules.items()
                        if k == "any" or v != rules.get("any")
                    },
                    "open_tasks": [
                        dict(t)
                        for t in db.execute(
                            "SELECT id,kind,state,node FROM tasks WHERE mission=? AND kind!='lead' "
                            "AND state NOT IN ('done','failed','interrupted','cancelled') ORDER BY created",
                            (mid,),
                        )
                    ],
                }
            )
        if visible:
            if not channel:
                raise ValueError("请用 --thread 指定已连接的对话。")
            result["observation"] = observations.visible(store, db, channel)
        return result
