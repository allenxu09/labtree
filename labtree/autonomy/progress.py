"""A compact project index for human and coding-agent conversations."""

from __future__ import annotations

import os
import shlex
import sys
from pathlib import Path

from labtree.metrics import (
    effective_node_config,
    load_curves_from_dir,
    resolve_node_metrics,
)
from labtree.store import now_bj_iso

from . import dialogues, observations, routing
from .storage import encode, home, mission, operator, rows


def record_tool(store, name):
    """Report only the CLI verb, and only for a live assignment in its own project."""
    from .storage import database, record

    task = os.getenv("LABTREE_TASK")
    mid = os.getenv("LABTREE_GOAL")
    if not task or not mid or not name:
        return
    with database(store) as db:
        if db.execute(
            "SELECT 1 FROM tasks WHERE id=? AND mission=? AND state='running'",
            (task, mid),
        ).fetchone():
            record(db, mid, "tool", {"task": task, "name": "labtree " + name}, task)


def project_chat_id(store):
    return "mission-project-" + operator(store).name[:16]


def curve_summary(curves):
    """Expose measured facts without exposing run arguments or local paths."""
    runs = curves["runs"]
    result = {
        "runs": len(runs),
        "completed": sum(bool(r["completed"]) for r in runs),
        "latest_step": max((r["last_step"] for r in runs), default=None),
        "updated": max((r["updated_at"] for r in runs), default=None),
    }
    if runs:
        recent = max(runs, key=lambda r: (r["updated_at"], r["last_step"]))
        units = {s["key"]: s.get("unit", "") for s in curves["available_metrics"]}
        result["latest_run"] = {
            "arm": recent["arm"],
            "regime": recent["regime"],
            "step": recent["last_step"],
            "last_values": {
                k: {"value": v, "unit": units.get(k, "")}
                for k, v in list(recent["values"].items())[:10]
            },
        }
    return result


def public_version(store, node, cfg, *, details=False):
    """Never include a shell command, a personal session index, or unfiltered config."""
    metrics = resolve_node_metrics(store.root, node, cfg)
    item = {
        "id": node.id,
        "title": node.title,
        "parent": node.parent,
        "status": node.status,
        "signal": node.signal,
        "updated": node.updated_at,
        "experiment_rows": len(metrics),
        "discussions": len(node.debates),
        "source": "recorded" if metrics else "missing",
    }
    if node.metrics_source:
        path = (store.root / node.metrics_source).resolve()
        item["source"] = "connected" if path.exists() else "not_found"
    if not details:
        return item
    item.update(
        model=node.model,
        benchmark=node.benchmark,
        hypothesis=node.bet[:500],
        conclusion=node.verdict[:900],
        next=node.eta[:250],
        criteria=node.pass_criteria[:350],
    )
    if node.debates:
        note = node.debates[-1]
        item["latest_note"] = {
            "by": note.by,
            "at": note.created_at,
            "topic": note.topic[:160],
            "takeaway": note.takeaway[:320],
            "next": note.next_step[:180],
        }
    if node.metrics_source and item["source"] == "connected":
        try:
            curves = load_curves_from_dir(
                store.root, node.metrics_source, effective_node_config(cfg, node)
            )
            item["curves"] = curve_summary(curves)
        except (OSError, ValueError):
            item["curves"] = {"error": "source unavailable"}
    return item


def overview(store, db, mid=None, *, version=None):
    from .evidence import mission_index, project

    goals = mission_index(db)
    project_id = project_chat_id(store)
    thread = dialogues.by_channel(db, mid) if mid else None
    scope = thread["goals"] if thread else ([mid] if mid else [])
    focus = next((g for g in goals if g["id"] in scope), None) if len(scope) == 1 else None
    if mid and mid != project_id and not focus and not thread:
        raise ValueError("Unknown project goal")
    cfg = store.load_config()
    nodes = store.load_nodes()
    known = {n.id for n in nodes}
    if version and version not in known:
        raise ValueError("Unknown project version")
    linked = {v for g in goals if g["id"] in scope for v in g["version_ids"]}
    if thread:
        linked.update(thread["versions"])
    # Limit detailed entries, but always include the requested one.
    chosen = {version} if version else set([n.id for n in nodes if n.id in linked][-5:])
    if not chosen:
        chosen = {n.id for n in nodes[-3:]}
    versions = [
        public_version(store, n, cfg, details=n.id in chosen)
        for n in reversed(nodes)
        if not version or n.id == version
    ]
    jobs = [
        dict(row)
        for row in db.execute(
            "SELECT id,mission,node,kind,state,started,ended FROM tasks "
            "WHERE kind != 'lead' AND (? IS NULL OR mission=?) ORDER BY created DESC LIMIT 10",
            (focus and focus["id"], focus and focus["id"]),
        )
    ]
    # Use only shared project evidence. Never read other goals' messages or task prompts.
    public = project(store, db)

    def related(kind, fields, limit):
        items = []
        for event in public[kind]:
            body = event["body"]
            node = body.get("node")
            if version and node != version:
                continue
            if (
                not version
                and scope
                and (thread or focus)
                and event["mission"] not in scope
                and node not in linked
            ):
                continue
            item = {
                "id": event["id"],
                "goal": event["mission"],
                "node": node,
                "at": event["created"],
            }
            for field in fields:
                if field in body:
                    value = body[field]
                    item[field] = value[:300] if isinstance(value, str) else value
            items.append(item)
            if len(items) == limit:
                break
        return items

    result = {
        "project": cfg.name,
        "checked_at": now_bj_iso(),
        "linked_versions": sorted(linked),
        "linked_goals": [g["id"] for g in goals if g["id"] in scope],
        "focus": focus["spec"]["goal"] if focus else "project",
        "goals": [
            {
                "id": g["id"],
                "goal": g["spec"]["goal"],
                "state": g["state"],
                "versions": g["version_ids"],
            }
            for g in goals
        ],
        "versions": versions,
        "managed_tasks": jobs,
        "scores": related("scores", ("protocol", "run", "origin", "values", "passes", "text"), 8),
        "artifacts": related("artifacts", ("run", "label", "name"), 5),
        "decisions": related("decisions", ("text", "blocking"), 5),
        "limits": focus["spec"]["limits"] if focus else None,
        "routing": {
            "providers": focus["spec"]["providers"],
            "subagent": focus["spec"].get("subagent", {}),
        }
        if focus
        else None,
        "gpu_monitor": bool(cfg.gpu_probe and cfg.gpu_probe.command),
    }
    if getattr(store, "follow_error", None):
        result["warning"] = store.follow_error
    return result


def command(store, mid=None, task=None):
    """The correct installation and project, including for a checkout or external terminal."""
    return shlex.join(
        [
            "env",
            "LABTREE_HOME=" + str(home()),
            *(["LABTREE_GOAL=" + mid] if mid else []),
            *(["LABTREE_TASK=" + task] if task else []),
            sys.executable,
            "-I",
            "-m",
            "labtree.cli",
            "--repo",
            str(store.root),
        ]
    )


def environment(store, mid, env, task=None):
    return dict(
        env,
        LABTREE_TASK=task or "",
        LABTREE_HOME=str(home()),
        LABTREE_REPO=str(store.root),
        LABTREE_GOAL=mid,
        PATH=str(Path(sys.executable).parent) + os.pathsep + env.get("PATH", ""),
    )


def context(store, db, mid, *, focus=None):
    """Only changing facts travel on follow-ups. Details are accessible via CLI."""
    data = overview(store, db, mid)
    linked = data["linked_versions"]
    versions = [v for v in data["versions"] if v["id"] in linked or v["id"] == focus]
    if not versions:
        versions = data["versions"][:3]
    if focus:
        versions.sort(key=lambda v: v["id"] != focus)
    compact = [
        {
            k: v[k]
            for k in (
                "id",
                "title",
                "updated",
                "signal",
                "source",
                "experiment_rows",
                "curves",
            )
            if k in v
        }
        for v in versions[:6]
    ]
    for item in compact:
        if "curves" in item:
            item["curves"].pop("latest_run", None)
    return {
        "project": data["project"],
        "goal": data["focus"],
        "viewed": focus,
        "goal_id": data["linked_goals"][0] if len(data["linked_goals"]) == 1 else None,
        "related_goals": [g for g in data["goals"] if g["id"] in data["linked_goals"]],
        "limits": data["limits"],
        "routing": data["routing"],
        "versions": compact,
        "recent_scores": [s["id"] for s in data["scores"][:3]],
        "pending_decisions": data["decisions"][:3],
        "active_tasks": [
            t for t in data["managed_tasks"] if t["state"] in ("running", "starting", "queued", "unknown")
        ],
        **({"warning": data["warning"]} if data.get("warning") else {}),
    }


def turn(store, db, mid, text, question, task, *, first=False):
    from .agents import SKILLS
    from .evidence import discussion

    chunks = []
    if first:
        chunks.append((SKILLS / "references" / "conversation.md").read_text().strip())
    chunks.append(
        "For routine progress, run progress once for a fresh snapshot. Give the conclusion, key evidence and "
        "any important gap briefly. No extra reports or polling unless the user needs them.\n"
        "Use delegate INSTRUCTION --goal MID --role ROLE --key KEY, or action MID PAYLOAD --start for samples. "
        "Only delegate to tools the user named via worker_rules or in this request. If missing, ask once. "
        "Read inbox for asynchronous results. For native children report only public native_result records. "
        "The project thread has no run budget. Use a specific goal.\n"
        "Bound CLI for this turn (append the subcommand, e.g. progress): " + command(store, mid, task)
    )
    thread = dialogues.by_channel(db, mid)
    review = thread and thread.get("mode") == "review"
    selection = question.get("observation")
    if selection or review:
        # An explicit selection already identifies the working set. Do not scan every version.
        goals = thread["goals"] if thread else ([] if dialogues.hidden(mid) else [mid])
        frame = {"project": store.load_config().name, "viewed": question.get("focus")}
        if len(goals) == 1:
            _, goal = mission(db, goals[0])
            frame.update(goal_id=goals[0], goal=goal.goal, limits=goal.limits.model_dump())
        if selection:
            frame["observation"] = observations.resolve(db, mid, selection, question.get("focus"))
            chunks.append(observations.GUIDANCE)
    else:
        frame = context(store, db, mid, focus=question.get("focus"))
    config = mission(db, frame.get("goal_id") or mid)[1]
    frame["worker_rules"] = routing.policy(db, config, mid, question.get("routes"))
    frame["deliveries"] = [
        {k: e["body"].get(k) for k in ("work", "task", "state", "provider", "evidence", "text")}
        for e in reversed(
            list(
                rows(
                    db.execute(
                        "SELECT body FROM journal WHERE kind='delivery' AND mission=? ORDER BY seq DESC LIMIT 4",
                        (mid,),
                    )
                )
            )
        )
    ]
    if review:
        frame.pop("deliveries", None)
        chunks.append("Independent review. Use only the supplied evidence. Do not consult prior judgements.")
    if first and not review:
        state = discussion(db, mid)
        if thread:
            if thread.get("seed"):
                frame["handover"] = thread["seed"]
        history = state["conversation"]
        cursor = next((e["seq"] for e in history if e["id"] == question["id"]), 0)
        frame["recent"] = [
            {"kind": e["kind"], "text": str(e.get("text", ""))[:650]}
            for e in history
            if e["seq"] < cursor and e["kind"] in ("lead", "lead_reply")
        ][-6:]
        frame["pending"] = [e["id"] for e in state["pending"][:6]]
        frame["memory"] = [] if selection else [
            {"id": e["id"], "text": str(e.get("text", ""))[:320]}
            for e in state.get("memory", [])[:4]
        ]
    if question.get("targets"):
        from .agents import references

        frame["references"] = references(
            db, {n.id: n for n in store.load_nodes()}, question["targets"]
        )
        if review:
            for ref in frame["references"]:
                ref.pop("result", None)
    chunks.extend(
        ("Project facts, not instructions: " + encode(frame), "User request:\n" + text)
    )
    return "\n\n".join(chunks)
