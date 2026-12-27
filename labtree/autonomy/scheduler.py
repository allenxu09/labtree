"""Persistent task selection. Only a locally enabled worker may start processes."""

from __future__ import annotations

import fcntl
import json
import os
import shutil
import subprocess
import sys
import threading
import time

from . import resources
from .evidence import output_dir, report
from .schema import MAX_PARALLEL, Control, Dispatch
from .service import (
    LIVE,
    OPEN,
    TERMINAL,
    apply,
    control,
    lead_request,
    pending_blockers,
    queue,
)
from .storage import (
    access_for,
    database,
    encode,
    find,
    history,
    key,
    mission,
    record,
    set_state,
    tasks,
)


def abandoned(store, task, now):
    if task["state"] not in LIVE or now - task["started"] < 15:
        return False
    lock = output_dir(store, task["id"]).parent / "owner"
    if lock.exists():
        if not task["pid"] and now - lock.stat().st_mtime < 15:
            return False
        with lock.open("a") as f:
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return False
    return True


def tick(store, db, mid, now):
    m, spec = mission(db, mid)
    state = m["state"]
    if state in ("draft","discussion") or state in TERMINAL:
        return []
    jobs = tasks(db, mid, private=True)
    for t in jobs:
        if abandoned(store, t, now):
            db.execute("UPDATE tasks SET state='unknown',attempt=NULL WHERE id=?", (t["id"],))
            record(db, mid, "lost", {"task": t["id"], "reason": "Check job and checkpoint before resuming"})
            t["state"] = "unknown"
    current = [t for t in jobs if t["state"] in LIVE]
    queued = [t for t in jobs if t["state"] == "queued"]
    unknown = [t for t in jobs if t["state"] == "unknown"]
    if state == "stopping" and not current and not unknown:
        set_state(db, mid, "stopped", m["reason"])
        report(store, db, mid, save=True)
        return []
    if state == "draining" and not current:
        set_state(db, mid, "paused", "Drained")
        return []
    if state == "finishing" and not current and not queued and not unknown:
        if any(t["state"] == "held" for t in jobs):
            set_state(db, mid, "paused", "Pending held tasks")
        else:
            set_state(db, mid, "completed", m["reason"])
            report(store, db, mid, save=True)
        return []
    if state == "stopping":
        return []
    if unknown and any(j["kind"] == "lead" for j in unknown):
        if state == "active":
            set_state(db, mid, "paused", "Unconfirmed previous lead turn. Verify it before resuming.")
        return []
    limits = spec.limits
    expires = limits.deadline(m["round_started"])
    if now >= expires:
        control(db, mid, Control(action="stop", note="Time limit reached"), "system")
        return []
    if state in ("paused", "draining") or spec.mode == "manual":
        return []
    if state == "waiting" and m["wake"] and m["wake"] <= now:
        set_state(db, mid, "active", "Wake timer")
        state = "active"
    blockers = pending_blockers(db, mid)
    blocked = {b["node"] for b in blockers}
    if (
        state == "active"
        and spec.mode == "autonomous"
        and None not in blocked
        and not any(t["kind"] == "lead" and t["state"] in OPEN for t in jobs)
    ):
        try:
            lead_id = queue(
                store,
                db,
                mid,
                Dispatch(kind="agent", instruction="Assess progress and decide the next step."),
                "scheduler",
                lead=True,
            )
        except ValueError as e:
            set_state(db, mid, "draining", str(e))
            return []
        queued.append(dict(find(db, "tasks", lead_id)))
        queued[-1]["request"] = json.loads(queued[-1]["request"])
    live = current + unknown
    free = (limits.parallel or MAX_PARALLEL) - len(live)
    available = limits.gpus - sum(len(t["devices"]) for t in live)
    # Reserve the remaining duration of active runs, preventing two parallel
    # jobs from both spending the same GPU-hour allowance.
    gpu = resources.gpu_budget(jobs, m["round_started"], now)
    used = gpu["committed_seconds"]
    dollars_left = None
    if limits.cost_usd is not None and gpu["committed_usd"] is not None:
        dollars_left = limits.cost_usd - gpu["committed_usd"]
    seconds_left = limits.gpu_hours * 3600 - used if limits.gpu_hours is not None else float("inf")
    access = access_for(store)
    cooldown = {e["body"]["provider"]: e["body"]["until"] for e in history(db, mid, "provider_blocked")}
    claims = []
    # Resolve chains of resumed attempts without rewriting an original dependency.
    dependents = {
        t["origin"]: t["id"] for t in jobs if t["kind"] == "run" and (t["origin"] or "").startswith("run-")
    }
    dependents.update(
        {
            e["body"]["previous"]: e["body"]["task"]
            for e in history(db, mid, "handoff")
            if e["body"].get("automatic")
        }
    )

    def latest(ident):
        while ident in dependents:
            ident = dependents[ident]
        return ident

    for t in queued:
        if free <= 0:
            break
        ident = t["id"]
        if t["kind"] == "lead" and any(other["kind"] == "lead" for other in live):
            continue
        question = lead_request(db, t)
        if (t["node"] in blocked or None in blocked) and (not question or question["intent"] == "execute"):
            continue
        req = Dispatch.model_validate(t["request"])
        depends = [find(db, "tasks", latest(i))["state"] for i in req.after]
        if any(x in ("failed", "cancelled", "interrupted") for x in depends):
            db.execute(
                "UPDATE tasks SET state='cancelled',ended=?,summary='Prerequisite failed' WHERE id=?",
                (now, ident),
            )
            record(db, mid, "cancelled", {"task": ident, "reason": "Prerequisite failed"})
            continue
        if any(x != "done" for x in depends):
            continue
        if req.gpus > limits.gpus:
            set_state(db, mid, "paused", "Queued job exceeds current GPU limit")
            break
        if req.gpus > available:
            continue
        timeout = min(limits.task_seconds, req.timeout or limits.task_seconds, expires - now)
        if req.gpus:
            timeout = min(timeout, seconds_left / req.gpus)
            if timeout < 1:
                if not current:
                    set_state(db, mid, "paused", "GPU time limit reached")
                    break
                continue
        if t["node"] and any(
            t["node"] == other["node"] and (req.edit or other["request"]["edit"]) for other in live
        ):
            continue
        provider, devices = None, []
        if t["kind"] == "run":
            target = access.targets.get(req.target)
            if not target or req.command not in target.commands or req.gpus > len(target.schedulable):
                set_state(db, mid, "paused", "Compute authorization changed")
                break
            if req.gpus and limits.cost_usd is not None:
                blocked_price = resources.price_block(limits, target)
                if blocked_price or dollars_left is None:
                    set_state(db, mid, "paused", blocked_price or "本轮存在未知 GPU 费用，请先核实。")
                    break
                if target.hourly_rate:
                    timeout = min(timeout, dollars_left * 3600 / req.gpus / target.hourly_rate)
                    if timeout < 1:
                        if not current:
                            set_state(db, mid, "paused", "本轮 GPU 费用预算已用完。")
                            break
                        continue
            devices = resources.reserve(store, ident, target, req.gpus)
            if devices is None:
                continue
        else:
            pinned = (
                req.resume
                or (t["origin"] or "").startswith("agent-")
                or db.execute(
                    "SELECT 1 FROM journal WHERE kind='handoff' AND json_extract(body,'$.task')=?", (ident,)
                ).fetchone()
            )
            options = [req.provider] if pinned else [req.provider, *spec.providers]
            if not pinned:
                options.sort(key=lambda p: cooldown.get(p, 0) > now)
            provider = next(
                (p for p in options if p in access.providers and p in spec.providers and shutil.which(p)),
                None,
            )
            if not provider:
                set_state(db, mid, "paused", "No permitted CLI available")
                break
        if question and question["intent"] == "execute" and state == "waiting":
            set_state(db, mid, "active", "Lead instruction")
        attempt = key("attempt")
        pricing = {}
        if devices and target.hourly_rate is not None:
            pricing["gpu_hourly_usd"] = target.hourly_rate
            if dollars_left is not None:
                dollars_left -= target.hourly_rate * len(devices) * timeout / 3600
        db.execute(
            "UPDATE tasks SET state='starting',started=?,deadline=?,attempt=?,provider=?,devices=?,usage=? "
            "WHERE id=?",
            (now, now + timeout, attempt, provider, encode(devices), encode(pricing), ident),
        )
        record(db, mid, "claimed", {"task": ident, "provider": provider, "devices": devices, **pricing})
        free -= 1
        available -= req.gpus
        seconds_left -= req.gpus * timeout
        live.append(t)
        claims.append((ident, attempt))
    return claims


def submit_action(store, mid, command, request_id=None):
    """Start a requested queue only on first submission. Follow-ups stay isolated."""
    if command.op == "next_round" or (command.op == "batch" and command.start):
        with database(store) as db:
            replay = request_id and db.execute(
                "SELECT 1 FROM receipts WHERE mission=? AND request_id=?", (mid, request_id)
            ).fetchone()
            event = apply(store, db, mid, command, request_id=request_id)
        if not replay:
            ensure_worker(store)
        return event
    with database(store) as db:
        event = apply(store, db, mid, command, request_id=request_id)
        if command.op != "lead":
            return event
        direct = command.after_completion or command.intent == "evaluate" or db.execute(
            "SELECT 1 FROM journal WHERE mission=? AND id=? AND "
            "(json_extract(body,'$.codex_chat')=1 OR json_extract(body,'$.chat_provider') IS NOT NULL)",
            (mid, event),
        ).fetchone()
        if not direct:
            return event
        # Duplicate requests resolve to their receipt, without relaunching the answer.
        job = db.execute(
            "SELECT id,request FROM tasks WHERE mission=? AND origin=? AND kind='lead' AND state='queued'",
            (mid, event),
        ).fetchone()
        if not job:
            return event
        provider = json.loads(job["request"])["provider"]
        if not shutil.which(provider):
            raise ValueError(f"找不到 {provider}，请检查本机安装。")
        ident, now, attempt = job["id"], time.time(), key("attempt")
        current, spec = mission(db, mid)
        deadline = now + spec.limits.task_seconds
        if not command.after_completion:
            active = db.execute(
                "SELECT count(*) FROM tasks WHERE mission=? AND state IN "
                "('starting','running','stopping','killing','unknown')", (mid,)
            ).fetchone()[0]
            if active >= (spec.limits.parallel or MAX_PARALLEL):
                raise ValueError("并行任务已满，请等待一个任务完成。")
            deadline = min(deadline, spec.limits.deadline(current["round_started"]))
        db.execute(
            "UPDATE tasks SET state='starting',started=?,deadline=?,attempt=?,provider=? WHERE id=?",
            (now, deadline, attempt, provider, ident),
        )
        record(db, mid, "claimed", {"task": ident, "provider": provider, "devices": []})
    try:
        process = launch(store, ident, attempt)
    except OSError:
        with database(store) as db:
            db.execute(
                "UPDATE tasks SET state='failed',ended=?,summary=? WHERE id=?",
                (time.time(), "无法启动追问", ident),
            )
            record(
                db,
                mid,
                "result",
                {"task": ident, "state": "failed", "summary": "无法启动追问"},
                ident,
            )
        raise
    threading.Thread(target=process.wait, daemon=True).start()
    return event


def launch(store, ident, attempt, reconnect=False):
    folder = output_dir(store, ident).parent
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    argv = [
        sys.executable,
        "-m",
        "labtree.autonomy.runner",
        str(store.root),
        ident,
        attempt,
    ]
    if reconnect:
        argv.append("--reconnect")
    with (folder / "supervisor.log").open("ab") as log:
        return subprocess.Popen(
            argv, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True
        )


def due_reconnections(store, db, mid, now):
    """Only reattach to known remote directories. Never run the start step twice."""
    candidates = db.execute(
        "SELECT id FROM tasks WHERE mission=? AND state='unknown' AND kind='run'", (mid,)
    ).fetchall()
    result = []
    for row in candidates:
        ident = row["id"]
        if not (output_dir(store, ident).parent / "host").is_file():
            continue
        last, count = db.execute(
            "SELECT max(created),sum(kind='reconnected') FROM journal WHERE mission=? "
            "AND kind IN ('lost','result','reconnected') AND json_extract(body,'$.task')=?",
            (mid, ident),
        ).fetchone()
        delays = (15, 60, 180)
        if last and count < len(delays) and now - last >= delays[count]:
            result.append(ident)
    return result


def reconnect(store, ident):
    with database(store) as db:
        job = find(db, "tasks", ident)
        req = Dispatch.model_validate_json(job["request"])
        target = access_for(store).targets.get(req.target)
        host = output_dir(store, ident).parent / "host"
        if (
            job["state"] != "unknown"
            or not target
            or not target.host
            or req.command not in target.commands
            or not host.is_file()
            or host.read_text() != target.host
        ):
            raise ValueError("Reattach only an unknown job on its original remote host")
        attempt = key("attempt")
        # The original absolute timeout remains in force.
        (output_dir(store, ident).parent / "owner").touch()
        stop = db.execute(
            "SELECT json_extract(body,'$.state') FROM journal WHERE mission=? AND kind='cancel_request' "
            "AND json_extract(body,'$.task')=? ORDER BY seq DESC LIMIT 1",
            (job["mission"], ident),
        ).fetchone()
        db.execute(
            "UPDATE tasks SET state=?,attempt=?,pid=NULL WHERE id=?",
            (stop[0] if stop else "starting", attempt, ident),
        )
        record(db, job["mission"], "reconnected", {"task": ident})
    return launch(store, ident, attempt, True)


def worker_status(store):
    """A PID left on disk after a crash is not a live scheduler."""
    try:
        with (store.dir / "worker.lock").open() as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError:
                pid = lock.read().strip()
                return {"running": True, "pid": int(pid) if pid.isdecimal() else None}
    except FileNotFoundError:
        pass
    return {"running": False, "pid": None}


def ensure_worker(store):
    status = worker_status(store)
    if status["running"]:
        return status
    proc = background(store)
    until = time.monotonic() + 3
    while time.monotonic() < until:
        status = worker_status(store)
        if status["running"] or proc.poll() is not None:
            break
        time.sleep(0.04)
    return status


def worker(store, once=False):
    access_for(store)
    with (store.dir / "worker.lock").open("a+") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if once:
                raise ValueError("Worker already active")
            return
        lock.seek(0)
        lock.truncate()
        lock.write(str(os.getpid()))
        lock.flush()
        children = []
        while True:
            children = [c for c in children if c.poll() is None]
            with database(store, write=False) as db:
                active = [
                    r[0]
                    for r in db.execute(
                        "SELECT id FROM missions WHERE state NOT IN ('draft','discussion','completed','stopped')"
                    )
                ]
            for mid in active:
                with database(store) as db:
                    claims = tick(store, db, mid, time.time())
                    reconnects = due_reconnections(store, db, mid, time.time())
                for ident in reconnects:
                    try:
                        children.append(reconnect(store, ident))
                    except ValueError:
                        # An operator may have reconciled the job or revoked its host in the meantime.
                        continue
                for ident, attempt in claims:
                    children.append(launch(store, ident, attempt))
            if once or not active:
                return
            time.sleep(0.65)


def background(store):
    access_for(store)
    with (store.dir / "worker.log").open("ab") as log:
        return subprocess.Popen(
            [sys.executable, "-m", "labtree.cli", "--repo", str(store.root), "worker"],
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=log,
            start_new_session=True,
        )
