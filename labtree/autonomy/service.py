"""One command boundary for the local API, CLI and model proposals."""

from __future__ import annotations

import json
import time

from . import schema as s
from .evidence import attach, evaluator_version, score
from .resources import release
from .storage import (
    access_for,
    atomic,
    encode,
    find,
    history,
    home,
    key,
    mission,
    record,
    set_state,
)

TERMINAL = ("completed", "stopped")
LIVE = ("starting", "running", "stopping", "killing")
OPEN = (*LIVE, "queued", "held", "unknown")


def validate_spec(store, spec):
    access = access_for(store)
    if not set(spec.providers) <= set(access.providers):
        raise ValueError("Provider not in the local allowlist")
    if spec.mode == "autonomous" and not spec.providers:
        raise ValueError("Autonomous mode needs an authorized provider")
    if spec.limits.cost_usd is not None and spec.providers:
        raise ValueError(
            "CLI billing cannot be capped reliably. Use external/manual mode for a strict cost limit."
        )


def start(store, db, spec):
    validate_spec(store, spec)
    mid, now = key("mission"), time.time()
    db.execute(
        "INSERT INTO missions(id,spec,state,created,changed) VALUES(?,?,'active',?,?)",
        (mid, spec.model_dump_json(), now, now),
    )
    record(db, mid, "start", spec.model_dump())
    return mid


def scoped(db, mid, ident, kind=None):
    item = find(db, "journal", ident)
    if item["mission"] != mid or (kind and item["kind"] != kind):
        raise ValueError(f"{ident} outside this mission or incorrect type")
    return json.loads(item["body"])


def project_idea(db, ident):
    if find(db, "journal", ident)["kind"] != "idea":
        raise ValueError("Expected an idea from this project")


def queue(store, db, mid, cmd, source, *, lead=False):
    m, spec = mission(db, mid)
    if m["state"] != "active" or spec.mode == "manual":
        raise ValueError("Activate assisted or autonomous mode before dispatch")
    if time.time() >= m["created"] + spec.limits.seconds:
        raise ValueError("Mission deadline passed")
    access = access_for(store)
    kind = "lead" if lead else cmd.kind
    if spec.ideas_only and (cmd.edit or kind == "run"):
        raise ValueError("Ideas-only mission")
    if cmd.idea:
        project_idea(db, cmd.idea)
    if cmd.node and not store.get_node(cmd.node):
        raise ValueError("Unknown node")
    if kind == "run" and (cmd.edit or cmd.resume or cmd.provider or cmd.context == "fresh"):
        raise ValueError("A compute run needs its own workspace, without agent settings")
    if cmd.context == "fresh" and (cmd.inputs or cmd.edit or cmd.resume):
        raise ValueError("Fresh tasks have no inherited context or editing access")
    if cmd.context == "review" and cmd.edit:
        raise ValueError("Review tasks are read-only")
    for ref in cmd.inputs:
        scoped(db, mid, ref)
    for ident in cmd.after:
        if find(db, "tasks", ident)["mission"] != mid:
            raise ValueError("Invalid dependency")
    if not cmd.node and (cmd.edit or kind == "run") and not cmd.idea:
        raise ValueError("Execution needs an idea or node")
    if kind == "run":
        cmd.target = cmd.target or access.primary
        target = access.targets.get(cmd.target)
        if not target or cmd.command not in target.commands:
            raise ValueError("Choose a command from the selected target's operator allowlist")
        if cmd.gpus > min(spec.limits.gpus, len(set(target.devices))):
            raise ValueError("Insufficient allocated GPUs")
        if cmd.protocol:
            protocol = scoped(db, mid, cmd.protocol, "protocol")
            if protocol["evaluator"] and protocol["evaluator"] not in target.evaluators:
                raise ValueError("Evaluator not configured")
    else:
        cmd.provider = cmd.provider or next(iter(spec.providers), None)
        if cmd.provider not in spec.providers or cmd.provider not in access.providers:
            raise ValueError("Choose an authorized provider")
        if cmd.gpus or cmd.target or cmd.command:
            raise ValueError("Schedule compute as a separate run")
        if cmd.resume:
            old = find(db, "tasks", cmd.resume)
            if (
                old["mission"] != mid
                or old["provider"] != cmd.provider
                or not old["session"]
                or old["node"] != cmd.node
                or old["state"] != "done"
                or json.loads(old["request"])["context"] != cmd.context
            ):
                raise ValueError("Can only resume a completed session in the same context")
    is_run = kind == "run"
    allocated = db.execute(
        "SELECT count(*) FROM tasks WHERE mission=? AND (kind='run')=? "
        "AND (state!='cancelled' OR started IS NOT NULL)",
        (mid, is_run),
    ).fetchone()[0]
    if allocated >= (spec.limits.runs if is_run else spec.limits.turns):
        raise ValueError("Run or turn budget exhausted")
    ident = key(kind)
    db.execute(
        "INSERT INTO tasks(id,mission,kind,state,request,origin,node,created) VALUES(?,?,?,'queued',?,?,?,?)",
        (ident, mid, kind, cmd.model_dump_json(), source, cmd.node, time.time()),
    )
    record(db, mid, "queued", {"task": ident, "node": cmd.node, "kind": kind}, source)
    return ident


def control(db, mid, cmd, source):
    m, _ = mission(db, mid)
    if m["state"] in TERMINAL or (
        m["state"] == "stopping" and cmd.action not in ("reconcile", "emergency", "stop")
    ):
        raise ValueError("Cannot restart a terminated mission")
    scoped_control = cmd.node or cmd.task
    if cmd.node and cmd.task:
        raise ValueError("Choose either a task or a node")
    if cmd.action == "reconcile":
        if not cmd.task or not cmd.note:
            raise ValueError("Confirm the original job ended and give evidence")
        result = db.execute(
            "UPDATE tasks SET state='interrupted',ended=?,summary=? "
            "WHERE mission=? AND id=? AND state='unknown'",
            (time.time(), cmd.note, mid, cmd.task),
        )
        if not result.rowcount:
            raise ValueError("Only unknown jobs can be reconciled")
        release(cmd.task)
        return record(db, mid, "reconciled", cmd.model_dump(), source)
    if scoped_control and cmd.action in ("drain", "finish"):
        raise ValueError("Drain and finish apply to a mission")
    where, args = "mission=?", [mid]
    if cmd.task or cmd.node:
        where += " AND " + ("id=?" if cmd.task else "node=?")
        args.append(scoped_control)
        if not db.execute("SELECT 1 FROM tasks WHERE " + where, args).fetchone():
            raise ValueError("Unknown scope")
    if cmd.action in ("stop", "emergency"):
        db.execute(
            "UPDATE tasks SET state='cancelled',ended=? WHERE " + where + " AND state IN ('queued','held')",
            [time.time(), *args],
        )
        mode = "killing" if cmd.action == "emergency" else "stopping"
        db.execute(
            "UPDATE tasks SET state=? WHERE " + where + " AND state IN ('running','starting','stopping')",
            [mode, *args],
        )
    if scoped_control:
        if cmd.action in ("pause", "resume"):
            old, new = ("queued", "held") if cmd.action == "pause" else ("held", "queued")
            db.execute("UPDATE tasks SET state=? WHERE " + where + " AND state=?", [new, *args, old])
        return record(db, mid, "control", cmd.model_dump(), source)
    state = {
        "pause": "paused",
        "resume": "active",
        "drain": "draining",
        "stop": "stopping",
        "emergency": "stopping",
        "finish": "finishing",
    }[cmd.action]
    if state == "active":
        db.execute("UPDATE missions SET idle=0 WHERE id=?", (mid,))
    return set_state(db, mid, state, cmd.note or cmd.action, source)


def apply(store, db, mid, cmd, source="human", request_id=None):
    raw = cmd.model_dump()
    original = encode(raw)
    if request_id:
        saved = db.execute(
            "SELECT command,result FROM receipts WHERE mission=? AND request_id=?", (mid, request_id)
        ).fetchone()
        if saved:
            if saved["command"] != original:
                raise ValueError("Request ID already used for a different action")
            return saved["result"]
    m, spec = mission(db, mid)
    if source != "human":
        task = find(db, "tasks", source)
        valid = {"idea", "memory", "message", "decision", "score"}
        if task["kind"] == "lead":
            valid |= {"dispatch", "fork", "reply", "verdict"}
        if spec.ideas_only:
            valid.discard("verdict")
        if cmd.op not in valid or task["mission"] != mid:
            raise ValueError("Out of scope for this agent")
        if isinstance(cmd, s.Memory) and (cmd.scope == "global" or cmd.kind == "constraint" or cmd.replaces):
            raise ValueError("Only the operator can set constraints or revise existing memory")
    node = getattr(cmd, "node", None)
    if node and cmd.op != "fork" and not store.get_node(node):
        raise ValueError("Unknown node")
    if isinstance(cmd, s.Dispatch):
        ident = queue(store, db, mid, cmd, source)
    elif isinstance(cmd, s.Control):
        ident = control(db, mid, cmd, source)
    elif isinstance(cmd, s.Change):
        delta = cmd.model_dump(exclude_none=True, exclude={"reason", "op", "wake_after"})
        updated = s.Start.model_validate(spec.model_dump() | delta)
        validate_spec(store, updated)
        if "providers" in delta or "mode" in delta:
            if db.execute(
                "SELECT 1 FROM tasks WHERE mission=? AND kind='lead' "
                "AND state IN ('running','starting','stopping','killing','unknown')",
                (mid,),
            ).fetchone():
                raise ValueError("Stop the current lead turn before handing off")
            db.execute(
                "UPDATE tasks SET state='cancelled',ended=? WHERE mission=? AND kind='lead' "
                "AND state IN ('queued','held')",
                (time.time(), mid),
            )
        db.execute("UPDATE missions SET spec=?,idle=0 WHERE id=?", (updated.model_dump_json(), mid))
        if cmd.wake_after:
            db.execute(
                "UPDATE missions SET state='waiting',wake=? WHERE id=? AND state IN ('active','waiting')",
                (time.time() + cmd.wake_after, mid),
            )
        ident = record(db, mid, "change", raw, source)
    elif isinstance(cmd, s.Fork):
        if spec.ideas_only:
            raise ValueError("Stay in the idea pool until starting an execution mission")
        if cmd.idea:
            project_idea(db, cmd.idea)
        nodes = {n.id for n in store.load_nodes()}
        if node in nodes or not (set(cmd.contributions) | ({cmd.parent} if cmd.parent else set())) <= nodes:
            raise ValueError("Use a new node and existing parents")
        if cmd.revision:
            base = find(db, "tasks", cmd.revision)
            if base["node"] != cmd.parent or not base["final_revision"]:
                raise ValueError("Expected a saved parent run")
        store.add_node(
            node_id=node,
            title=cmd.title,
            parent=cmd.parent,
            contributions=cmd.contributions,
            bet=cmd.bet,
            pass_criteria=cmd.criteria,
        )
        ident = record(db, mid, "fork", raw, source)
    elif isinstance(cmd, s.Verdict):
        if not cmd.evidence:
            raise ValueError("A verdict must cite evidence")
        for item in cmd.evidence:
            scoped(db, mid, item)
        store.update_node(node, status=cmd.status, verdict=cmd.reason)
        ident = record(db, mid, "verdict", raw, source)
    elif isinstance(cmd, s.Artifact):
        ident = attach(store, db, mid, cmd, source)
    elif isinstance(cmd, s.Score):
        ident = score(db, mid, cmd, source, "human" if source == "human" else "agent")
    else:
        if isinstance(cmd, s.Protocol):
            if cmd.supersedes:
                scoped(db, mid, cmd.supersedes, "protocol")
            raw["evaluators"] = {
                k: evaluator_version(store, t.evaluators[cmd.evaluator])
                for k, t in access_for(store).targets.items()
                if cmd.evaluator in t.evaluators
            }
            if cmd.evaluator and not raw["evaluators"]:
                raise ValueError("Evaluator must be approved locally")
        if isinstance(cmd, s.Reply):
            body = scoped(db, mid, cmd.target)
            if body.get("op") not in ("decision", "feedback", "message"):
                raise ValueError("Invalid reply target")
            if body["op"] == "decision" and source != "human":
                raise ValueError("Agent cannot resolve a human decision")
        if isinstance(cmd, (s.Idea, s.Memory)) and cmd.replaces:
            previous = scoped(db, mid, cmd.replaces, cmd.op)
            if isinstance(cmd, s.Memory) and previous["scope"] != cmd.scope:
                raise ValueError("A replacement must have the same scope")
        ident = record(db, mid, cmd.op, raw, source)
        if isinstance(cmd, s.Memory):
            folder = home() if cmd.scope == "global" else store.dir
            atomic(folder / "memory" / (ident + ".json"), encode(raw | {"id": ident, "source": source}))
        if isinstance(cmd, s.Decision) and cmd.blocking:
            if cmd.node:
                db.execute(
                    "UPDATE tasks SET state='held' WHERE mission=? AND node=? AND state='queued'",
                    (mid, cmd.node),
                )
            elif m["state"] == "active":
                set_state(db, mid, "waiting", ident)
    if (
        cmd.op in ("feedback", "reply", "message", "change")
        and source == "human"
        and not getattr(cmd, "wake_after", None)
    ):
        if m["state"] == "waiting" and not any(not b["node"] for b in pending_blockers(db, mid)):
            set_state(db, mid, "active", "New human input")
        db.execute("UPDATE missions SET idle=0 WHERE id=?", (mid,))
    if request_id:
        db.execute("INSERT INTO receipts VALUES(?,?,?,?)", (mid, request_id, original, ident))
    return ident


def pending_blockers(db, mid):
    resolved = {
        e["body"]["target"]
        for e in history(db, mid, "reply")
        if e["body"]["state"] in ("resolved", "done", "accepted", "deferred")
    }
    return [
        e["body"] for e in history(db, mid, "decision") if e["body"]["blocking"] and e["id"] not in resolved
    ]
