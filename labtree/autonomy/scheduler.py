"""Persistent task selection. Only a locally enabled worker may start processes."""

from __future__ import annotations

import fcntl
import json
import math
import os
import shutil
import subprocess
import sys
import threading
import time

from . import cooperation, dialogues, resources
from .evidence import output_dir, report
from .schema import MAX_PARALLEL, Control, Dispatch
from .service import (
    CHAT_ONLY,
    LIVE,
    OPEN,
    TERMINAL,
    apply,
    control,
    lead_request,
    pending_blockers,
    providers_for,
    queue,
    run_permitted,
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
    chat = state == "discussion"
    if state == "draft" or state in TERMINAL:
        return []
    jobs = tasks(db, mid, private=True)
    for t in jobs:
        if abandoned(store, t, now):
            db.execute("UPDATE tasks SET state='unknown',attempt=NULL WHERE id=?", (t["id"],))
            record(db, mid, "lost", {"task": t["id"], "reason": "Check job and checkpoint before resuming"})
            t["state"] = "unknown"
    current = [t for t in jobs if t["state"] in LIVE]
    queued = [
        t for t in jobs if t["state"] == "queued"
        and (not chat or t["kind"] == "agent" or (t["kind"] == "run" and dialogues.hidden(mid)))
    ]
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
    expires = float("inf") if chat else limits.deadline(m["round_started"])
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
            lead_instruction = (
                "Respond directly to the user's latest message in plain language. "
                "Do NOT run SSH, GPU probes, file reads, or verification scripts unless the user explicitly asked for live status, new data, or an action."
                if m["reason"] == "New human input"
                else "Assess progress and decide the next step."
            )
            lead_id = queue(
                store,
                db,
                mid,
                Dispatch(kind="agent", instruction=lead_instruction),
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
            cooperation.deliver(db, t, "cancelled", "前置任务失败")
            continue
        if any(x != "done" for x in depends):
            continue
        if req.gpus > limits.gpus:
            set_state(db, mid, "paused", "Queued job exceeds current GPU limit")
            break
        if req.gpus > available:
            continue
        task_cap = limits.task_seconds if limits.task_seconds is not None else float("inf")
        # Managed Lead turns retain their default deadline independently of local experiments.
        if limits.task_seconds is None and t["kind"] == "lead" and not access.native_agent:
            task_cap = 900
        timeout = min(task_cap, req.timeout if req.timeout is not None else task_cap, expires - now)
        if req.gpus:
            timeout = min(timeout, seconds_left / req.gpus)
            if timeout < 1:
                if not current:
                    set_state(db, mid, "paused", "GPU time limit reached")
                    break
                continue
        if (t["node"] or req.idea) and db.execute(
            "SELECT 1 FROM tasks WHERE state IN ('starting','running','stopping','killing','unknown') "
            "AND node IS ? AND (node IS NOT NULL OR json_extract(request,'$.idea')=?) "
            "AND (? OR json_extract(request,'$.edit'))",
            (t["node"], req.idea, req.edit),
        ).fetchone():
            continue
        provider, devices = None, []
        if t["kind"] == "run":
            target = access.targets.get(req.target)
            if not run_permitted(store, access, req, ident) or req.gpus > len(target.schedulable):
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
            provider = req.provider
            if (
                provider not in access.providers
                or provider not in providers_for(mid, spec, access, t["kind"])
                or not shutil.which(provider)
            ):
                reason = f"指定的 {provider} 不可用或已取消授权。没有切换工具。"
                db.execute(
                    "UPDATE tasks SET state='failed',ended=?,summary=? WHERE id=?", (now, reason, ident)
                )
                record(db, mid, "result", {"task": ident, "state": "failed", "summary": reason}, ident)
                cooperation.deliver(db, t, "failed", reason)
                if t["kind"] == "lead":
                    set_state(db, mid, "paused", reason)
                    break
                continue
        if question and question["intent"] == "execute" and state == "waiting":
            set_state(db, mid, "active", "Lead instruction")
        attempt = key("attempt")
        pricing = {}
        finite_timeout = math.isfinite(timeout)
        if devices and target.hourly_rate is not None:
            pricing["gpu_hourly_usd"] = target.hourly_rate
            if dollars_left is not None and finite_timeout:
                dollars_left -= target.hourly_rate * len(devices) * timeout / 3600
        db.execute(
            "UPDATE tasks SET state='starting',started=?,deadline=?,attempt=?,provider=?,devices=?,usage=? "
            "WHERE id=?",
            (now, (now + timeout) if finite_timeout else None, attempt, provider, encode(devices), encode(pricing), ident),
        )
        record(db, mid, "claimed", {"task": ident, "provider": provider, "devices": devices, **pricing})
        free -= 1
        available -= req.gpus
        if req.gpus and finite_timeout:
            seconds_left -= req.gpus * timeout
        live.append(t)
        claims.append((ident, attempt))
    return claims


def submit_action(store, mid, command, request_id=None, *, thread=None, channel=None):
    """Start a requested queue only on first submission. Follow-ups stay isolated."""
    if (thread or channel) and (not thread or not channel or command.op not in ("dispatch", "sample")):
        raise ValueError("回执需要明确的对话和当前会话。")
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
        if thread:
            dest = dialogues.get(db, thread)
            if dest["archived"] or dest["channel"] != channel or mid not in dest["goals"]:
                raise ValueError("回执对话发生变化，请重新选择关联对话。")
        event = apply(store, db, mid, command, request_id=request_id, channel=channel)
        invited = (
            command.op == "lead"
            and db.execute(
                "SELECT 1 FROM tasks WHERE origin=? AND kind='agent' AND state='queued'", (event,)
            ).fetchone()
        )
        discussion_task = (
            command.op in ("sample", "dispatch")
            and not event.startswith("decision-")
            and mission(db, mid)[0]["state"] == "discussion"
        )
        start = (
            invited
            or discussion_task
            or (command.op == "assign" and command.route and not event.startswith("decision-"))
        )
        claim = claim_reply(store, db, mid) if command.op == "lead" and not invited else None
    if start:
        ensure_worker(store)
    if claim:
        launch_reply(store, mid, *claim)
    return event


def claim_reply(store, db, mid):
    """Claim the oldest direct message under the same write lock as the queue update."""
    if db.execute(
        "SELECT 1 FROM tasks WHERE mission=? AND kind='lead' AND state IN "
        "('starting','running','stopping','killing','unknown')", (mid,)
    ).fetchone():
        return None
    job = db.execute(
        "SELECT * FROM tasks WHERE mission=? AND kind='lead' AND state='queued' ORDER BY created LIMIT 1", (mid,)
    ).fetchone()
    if not job or not (question := lead_request(db, job)):
        return None
    follow_up = question.get("after_completion")
    access = access_for(store)
    if not (follow_up or question.get("codex_chat") or question.get("chat_provider")
            or question["intent"] == "evaluate"
            or (access.native_agent and question["intent"] in ("discuss", "suggest"))):
        return None
    current, spec = mission(db, mid)
    if current["state"] not in (CHAT_ONLY if follow_up else ("active","waiting")):
        return None
    now = time.time()
    task_cap = spec.limits.task_seconds if spec.limits.task_seconds is not None else float("inf")
    deadline = now + task_cap
    if not follow_up:
        active = db.execute(
            "SELECT count(*) FROM tasks WHERE mission=? AND state IN "
            "('starting','running','stopping','killing','unknown')", (mid,)
        ).fetchone()[0]
        if active >= (spec.limits.parallel or MAX_PARALLEL):
            return None
        deadline = min(deadline, spec.limits.deadline(current["round_started"]))
    stored_deadline = deadline if math.isfinite(deadline) else None
    ident, attempt = job["id"], key("attempt")
    provider = json.loads(job["request"])["provider"]
    if provider not in access.providers or provider not in spec.providers or not shutil.which(provider):
        raise ValueError(f"找不到已授权的 {provider}，请检查本机安装与目标设置。")
    db.execute(
        "UPDATE tasks SET state='starting',started=?,deadline=?,attempt=?,provider=? WHERE id=?",
        (now, stored_deadline, attempt, provider, ident),
    )
    record(db, mid, "claimed", {"task": ident, "provider": provider, "devices": []})
    return ident, attempt


def launch_reply(store, mid, ident, attempt):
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


def launch(store, ident, attempt, reconnect=False):
    folder = output_dir(store, ident).parent
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    argv = [
        sys.executable,
        "-I",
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
                        "SELECT id FROM missions WHERE state NOT IN ('draft','discussion','completed','stopped') "
                        "OR (state='discussion' AND EXISTS (SELECT 1 FROM tasks WHERE mission=missions.id "
                        "AND kind IN ('agent','run') AND state IN ('queued','starting','running','stopping','killing')))"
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
