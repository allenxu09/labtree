"""Read-only orientation for an agent starting outside the LabTree UI."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

from . import dialogues, evidence, observations, progress, routing, service
from .storage import access_for, atomic, database, encode, home, mission


def link_project(store, also_from=None):
    """Remember an explicitly selected local runtime, without editing the research repository."""
    from labtree.legacy import metadata

    access_for(store)
    roots = [store.root]
    if also_from:
        original = also_from.expanduser().resolve()
        snapshot = metadata(store)
        if (
            not snapshot
            or snapshot.mode != "import"
            or Path(snapshot.source).resolve() != original
        ):
            raise ValueError("--also-from 只支持这个工作副本的原始项目。")
        roots.append(original)
    path = Path.home() / ".labtree-autonomy" / "agent-links.json"
    links = json.loads(path.read_text()) if path.is_file() else {}

    def identity(root):
        stat = (root / ".labtree").lstat()
        return [stat.st_dev, stat.st_ino]

    for root in roots:
        previous = links.get(str(root))
        if previous and previous["repo"] != str(store.root):
            raise ValueError(f"{root} 已关联另一工作副本，请先核对 {path}。")
        links[str(root)] = {
            "home": str(home()),
            "python": sys.executable,
            "repo": str(store.root),
            "source_id": identity(root),
            "repo_id": identity(store.root),
        }
    atomic(path, encode(links))
    path.chmod(0o600)


def conversation(db, thread=None):
    """Resolve the stable conversation at the time of use. Never pick the latest chat."""
    bound = os.getenv("LABTREE_GOAL")
    if bound and not thread:
        thread = (dialogues.by_channel(db, bound) or {}).get("id", bound)
    if not thread:
        return None
    selected = dialogues.get(db, thread)
    if selected["archived"] or (bound and selected["channel"] != bound):
        raise ValueError("这条对话已归档或切换，请重新选择。")
    return selected


def context(store, *, thread=None, visible=False):
    if os.getenv("LABTREE_TASK"):
        raise ValueError("任务已有指定的上下文，请使用本轮提供的材料。")
    with database(store, write=False) as db:
        selected = conversation(db, thread)
        channel = selected["channel"] if selected else None
        access = access_for(store)
        node = store.active_node()
        result = {
            "project": store.load_config().name,
            "workspace": str(store.root),
            "version": {"id": node.id, "title": node.title, "status": node.status}
            if node
            else None,
            "cli": progress.command(store, channel),
            "native_agent": access.native_agent,
            "goals": [],
            "view": observations.shared_view(store, db, channel),
            "running": [
                dict(t) for t in db.execute(
                    "SELECT t.id,t.mission AS goal,t.kind,t.state,t.node,"
                    "coalesce(t.provider,json_extract(t.request,'$.provider')) AS provider,"
                    "json_extract(t.request,'$.role') AS role FROM tasks t "
                    "JOIN missions m ON t.mission=m.id WHERE m.state IN ('active','discussion') "
                    "AND t.state IN (?,?,?,?) ORDER BY t.created", service.LIVE,
                ) if not dialogues.hidden(t["goal"]) or t["kind"] == "run"
            ],
            "explore_pool": routing.project(db).get("explore_pool", []),
        }
        if selected:
            result.update(thread=selected["id"], channel=channel, mode=selected.get("mode"))
            result["cursor"] = db.execute(
                "SELECT coalesce(max(seq),0) FROM journal WHERE mission=?", (channel,)
            ).fetchone()[0]
            _, owner = mission(db, channel)
            result["goal_mode"] = owner.mode
            if owner.providers:
                provider = owner.providers[0]
                result["agent"] = {
                    "provider": provider,
                    "model": owner.models.get(provider, ""),
                    "effort": owner.efforts.get(provider, ""),
                }
            result["native_agent"] = access.native_agent and not owner.ideas_only
            goals = selected["goals"] or [channel]
        else:
            # Titles can be inferred from private prompts. Only return public associations.
            result["threads"] = [
                {k: item[k] for k in ("id", "goals", "provider")}
                | (
                    {"shares_view": True}
                    if observations.visible(store, db, item["channel"])
                    else {}
                )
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
                    "mode": spec.mode,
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
                            "SELECT id,kind,state,node,json_extract(request,'$.role') AS role,"
                            "coalesce(provider,json_extract(request,'$.provider')) AS provider,"
                            "json_extract(request,'$.model') AS model "
                            "FROM tasks WHERE mission=? AND kind!='lead' "
                            "AND state NOT IN ('done','failed','interrupted','cancelled') ORDER BY created",
                            (mid,),
                        )
                    ],
                }
            )
        # With multiple goals keep their distinct pools in worker_rules.
        opened = [g for g in result["goals"] if g["state"] in ("active", "discussion")]
        if len(opened) == 1:
            result["explore_pool"] = opened[0]["worker_rules"].get("explore_pool", [])
        if visible:
            result["observation"] = result["view"]
        return result
