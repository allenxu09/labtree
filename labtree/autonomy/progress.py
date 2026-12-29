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
from .storage import home, mission, operator, rows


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
        "mode": focus["spec"]["mode"] if focus else "assisted",
        "goals": [
            {
                "id": g["id"],
                "goal": g["spec"]["goal"],
                "state": g["state"],
                "mode": g["spec"]["mode"],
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
    if not versions and not data["linked_goals"]:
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
        "mode": data["mode"],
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
            and (not data["linked_goals"] or t["mission"] in data["linked_goals"])
            and (not focus or t["node"] == focus)
        ],
        **({"warning": data["warning"]} if data.get("warning") else {}),
    }


def handover(store, db, mid, thread, *, focus=None, selected=False):
    """Same public boundary for a first native turn, a linked terminal or a desktop seed."""
    mode = (thread or {}).get("mode", "continue")
    if not selected and mode not in ("review", "fresh"):
        frame = context(store, db, mid, focus=focus)
    else:
        frame = {"viewed": focus}
        goals = thread["goals"] if thread else ([] if dialogues.hidden(mid) else [mid])
        if mode != "fresh":
            frame["project"] = store.load_config().name
        if len(goals) == 1:
            _, goal = mission(db, goals[0])
            frame.update(goal_id=goals[0], mode=goal.mode, limits=goal.limits.model_dump())
            if mode != "fresh":
                frame["goal"] = goal.goal
    return frame


def discussion_seed(store, db, mid, spec, thread, *, question=None, selected=False):
    from .evidence import chat_seed, discussion

    question = question or {}
    state = discussion(db, mid)
    mode = (thread or {}).get("mode", "continue")
    if mode in ("review", "fresh"):
        state = {"pending": [], "evidence": [], "conversation": []}
    elif thread:
        state["handover"] = thread.get("seed", {})
    if thread:
        state["project"] = handover(store, db, mid, thread, focus=question.get("focus"), selected=selected)
    state["conversation"] = [e for e in state["conversation"] if e["id"] != question.get("id")]
    return chat_seed(spec, state)


def turn_facts(store, db, mid, text, question, *, first=False):
    from .agents import memories, references
    from .evidence import discussion
    from .insights import recall

    thread = dialogues.by_channel(db, mid)
    mode = (thread or {}).get("mode", "continue")
    limited = mode in ("review", "fresh")
    selection = question.get("observation")
    focus = question.get("focus")
    frame = handover(store, db, mid, thread, focus=focus, selected=bool(selection))
    frame["channel"] = mid
    chunks = []
    if selection:
        frame["observation"] = observations.resolve(db, mid, selection, focus)
        chunks.append(observations.GUIDANCE)
    config = mission(db, frame.get("goal_id") or mid)[1]
    frame["mode"] = config.mode
    frame["worker_rules"] = routing.policy(db, config, mid, question.get("routes"))
    if config.strategy and config.strategy != "auto":
        frame["sampling_preference"] = config.strategy
    entries = list(memories(store, db))
    frame["constraints"] = [e["text"] for e in entries if e["kind"]=="constraint" and
                            (not e.get("node") or e["node"] == focus)]
    if limited:
        chunks.append("Use supplied facts only. Do not fetch previous judgements, history, or code unless requested.")
    else:
        query = " ".join([text, frame.get("observation",{}).get("title",""), frame.get("observation",{}).get("metric","")])
        frame["memory"] = [{**m, "text": m["text"][:600]} for m in recall(
            [e for e in entries if e["kind"] != "constraint"], query, focus, limit=5, relevant=True
        )]
        if first:
            state = discussion(db, mid)
            if thread and thread.get("seed"):
                frame["handover"] = thread["seed"]
            history = state["conversation"]
            cursor = next((e["seq"] for e in history if e["id"] == question["id"]), None)
            frame["recent"] = [
                {"kind": e["kind"], "text": str(e.get("text", ""))[:650]}
                for e in history if cursor and e["seq"] < cursor and e["kind"] in ("lead", "lead_reply", "message")
            ][-6:]
            frame["pending"] = [e["id"] for e in state["pending"][:6]]
        # The runtime already has prior replies. Add only new public work or notes returned since the last ask.
        frame["deliveries"] = [
            {k: e["body"][k] for k in ("work", "task", "card", "state", "provider", "evidence", "text") if k in e["body"]}
            for e in reversed(list(rows(db.execute(
                "SELECT body FROM journal WHERE mission=? AND (kind='delivery' OR (kind='message' "
                "AND NOT coalesce(json_array_length(body,'$.targets'),0))) "
                "AND seq>coalesce((SELECT max(seq) FROM journal WHERE mission=? AND kind='lead' AND seq<"
                "(SELECT seq FROM journal WHERE id=?)),0) ORDER BY seq DESC LIMIT 4", (mid, mid, question["id"])
            ))))
        ]
    if question.get("targets"):
        frame["references"] = references(db, {n.id: n for n in store.load_nodes()}, question["targets"])
        if limited:
            for ref in frame["references"]:
                ref.pop("result", None)
    return chunks, frame


def turn(store, db, mid, text, question, task, *, first=False):
    from .agents import SKILLS, bounded_prompt

    instructions, frame = turn_facts(store, db, mid, text, question, first=first)
    autonomous = frame.get("mode") == "autonomous"
    chunks = []
    if first:
        chunks.append("Use your native tools for authorized project work. Keep experiments visible in LabTree.")
        chunks.append((SKILLS / "references" / "conversation.md").read_text().strip())
    if question.get("intent") == "discuss":
        draw_gate = (
            "Use draw --spec JSON --key UNIQUE when exploring new directions."
            if autonomous
            else "Only draw ideas (抽卡) on request. If count or scope is unclear, multiple models are involved "
            "or cost is significant, propose the count, exposure split and authorized models in 2–3 lines "
            "and wait for approval. No unrequested experiments or follow-up draws without authorization."
        )
        chunks.append(
            draw_gate + " Honor locks and worker_rules.explore_pool. Use the bound prefix with "
            "draw --spec JSON --key UNIQUE. Each entry in cards has its own prompt, strategy and exposure: "
            "blind (strip methods and history), scoped (view = current observation ID), or context (project history). "
            "Reuse the key on retry. Write in plain, concrete engineering language — no LaTeX formulas, "
            "no invented acronyms, no walls of text. Keep the Mechanism Map under one screen (2–3 short "
            "sentences per route: what is broken, what to try, and the cheapest check), include card numbers "
            "and minority ideas, and expand details only when asked. For a separate read-only repo study, "
            "delegate with --role explore --context informed (uses explore_pool and keeps read-only repo "
            "access) instead of --role review."
        )
    autonomy_rule = (
        "This goal is in AUTONOMOUS mode (frame.mode == 'autonomous'). Keep iterating end-to-end without "
        "stopping to ask permission between routine code edits, local labtree run experiments, diagnostics, "
        "or follow-up steps. Only pause and ask the user when genuinely blocked (missing GPU/credentials, "
        "budget exhausted, major strategic fork, or goal criteria met)."
        if autonomous
        else "Current mode is assisted (frame.mode == 'assisted'). Do not start unrequested edits, experiments, "
        "or draws on your own; however, once the user explicitly tells you to keep going autonomously "
        "(e.g. '一直往下做' / '保持 autonomy'), keep iterating continuously without asking permission after "
        "every minor step, and stop only on real blockers or completion. To switch a goal to persistent "
        "autonomous mode, use labtree mode autonomous (or labtree explore '<goal>' --mode autonomous --background)."
    )
    chunks.append(
        "Answer directly in the user's language with strict quantified limits: "
        "lead with 1 headline sentence (<= 35 Chinese chars), then <= 4 numbered points (1. 2. 3., each <= 45 chars), "
        "total <= 220 Chinese chars for routine updates (save full tables to a file and link it; no walls of text, "
        "no LaTeX formulas, no raw snake_case identifiers mashed into Chinese prose). "
        "Strict single-line title limits: goal <= 18 chars, version --title <= 14 chars (keep version code in node ID "
        "like v7-distill, concise name only in title — no '+' chains or long parentheticals), run --label <= 16 chars "
        "(no SSH commands, paths, or PIDs). "
        "When reporting visual results or plots, embed key comparison images inline with ![caption](relative/path.png) "
        "and write structured progress.json / loss-curve JSON / per-case metadata JSON so LabTree renders charts "
        "and side-by-side comparison cards automatically. " + autonomy_rule + " Respect worker_rules and limits. "
        "Launch every authorized local experiment, probe, benchmark, training or rendering script through the "
        "bound CLI so users see live logs and rendered images. "
        'Use labtree run --version <node> --label "<short title>" --out <output_dir> --inplace --wait -- <command...> '
        "instead of running the script directly. Write outputs under $LABTREE_RUN_OUT. Omit --wait only for parallel scripts. "
        "Bound project CLI prefix: " + command(store, mid, task)
    )
    return bounded_prompt([*chunks, *instructions], {**frame, "user_request": text})
