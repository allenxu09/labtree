"""A detached supervisor for one claimed task. It alone signals its live child."""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

from pydantic import ValidationError

from labtree.store import LabTreeStore

from . import agents, checkpoints, resources, ssh, workspace
from .evidence import attach, digest, evaluator_version, output_dir, score
from .schema import Artifact, Dispatch, Handoff, Score, parse_command
from .service import apply, handoff, lead_request, pending_blockers, queue, scoped
from .storage import access_for, database, encode, find, mission, record, set_state


def process(argv, cwd, folder, env, poll, stdin="", label=""):
    # Never pipe unbounded runtime output into the control plane.
    with (
        (folder / (label + "stdout")).open("wb") as out,
        (folder / (label + "stderr")).open("wb") as err,
        (folder / (label + "stdin")).open("w+b") as inp,
    ):
        inp.write(stdin.encode())
        inp.seek(0)
        child = subprocess.Popen(
            argv, cwd=cwd, env=env, stdin=inp, stdout=out, stderr=err, start_new_session=True
        )
        try:
            while child.poll() is None:
                cancel = poll()
                if cancel:
                    os.killpg(child.pid, signal.SIGKILL if cancel == "kill" else signal.SIGTERM)
                    try:
                        child.wait(timeout=4)
                    except subprocess.TimeoutExpired:
                        os.killpg(child.pid, signal.SIGKILL)
                    child.wait()
                    return child.returncode, cancel
                time.sleep(0.25)
            return child.returncode, ""
        finally:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()


def rejection(index, raw, error):
    """Retain the failing field and actionable feedback without copying a model transcript."""
    data = {"action": index, "reason": str(error)[:800]}
    if isinstance(raw, dict):
        for key in ("op", "node"):
            value = raw.get(key)
            if isinstance(value, str) and value.isascii() and len(value) <= 96:
                data[key] = value
    if isinstance(error, ValidationError):
        detail = error.errors(include_input=False, include_url=False)[0]
        path = ".".join(map(str, detail["loc"]))
        data.update(field=path, reason=f"{path}: {detail['msg']}"[:800])
        if path.startswith("idea.sources"):
            data["reason"] = "idea.sources expects event IDs. Put plain text in the idea description."
        elif path.startswith("fork.contributions"):
            data["reason"] = "Use fork.idea for an idea ID. Contributions map node IDs to text descriptions."
    return data


def handle_turn(store, db, job, answer):
    mid, ident = job["mission"], job["id"]
    m, spec = mission(db, mid)
    question = lead_request(db, job)
    if question:
        record(
            db,
            mid,
            "lead_reply",
            {
                "target": question["id"],
                "task": ident,
                "intent": question["intent"],
                "text": str(answer.get("summary", ""))[:32000],
            },
            ident,
        )
        # Enforce read-only intent even if an otherwise valid model response proposes work.
        if question["intent"] != "execute":
            return
    actions = answer.get("actions", [])
    if not isinstance(actions, list):
        raise TypeError("Expected an action array")
    progress = False
    rejected = False
    failed_forks = set()
    for i, raw in enumerate(actions):
        try:
            cmd = parse_command.validate_python(raw)
            if cmd.op == "dispatch" and cmd.node in failed_forks:
                raise ValueError("Target fork failed earlier in this turn. Fix the fork before dispatch.")
            apply(store, db, mid, cmd, ident, f"{ident}-{i}")
            if cmd.op == "fork":
                failed_forks.discard(cmd.node)
            if cmd.op in ("idea", "dispatch", "sample", "fork", "decision", "verdict", "reply", "score"):
                progress = True
        except (ValueError, KeyError, TypeError) as exc:
            rejected = True
            detail = rejection(i, raw, exc)
            if detail.get("op") == "fork" and detail.get("node"):
                failed_forks.add(detail["node"])
            record(db, mid, "rejected", detail, ident)
    if job["kind"] != "lead" or m["state"] != "active" or spec.mode != "autonomous":
        return
    idle = 0 if progress else m["idle"] + 1
    db.execute("UPDATE missions SET idle=? WHERE id=?", (idle, mid))
    if any(not x["node"] for x in pending_blockers(db, mid)):
        return
    if rejected and idle < 3:
        return
    if answer.get("next") == "finish":
        if not db.execute(
            "SELECT 1 FROM tasks WHERE mission=? AND kind='lead' AND state IN ('queued','held')", (mid,)
        ).fetchone():
            set_state(db, mid, "finishing", "Lead finished", ident)
    elif idle >= 3:
        set_state(db, mid, "paused", "Repeated turns without measurable progress")
    elif answer.get("next", "wait") != "continue":
        # A reply or result that arrived during this turn must not be missed.
        event = db.execute(
            "SELECT 1 FROM journal WHERE mission=? AND created>? AND source<>? "
            "AND kind IN ('result','feedback','reply','message','change')",
            (mid, job["started"], ident),
        ).fetchone()
        if not event:
            set_state(db, mid, "waiting", "Waiting for evidence", ident)
            delay = answer.get("wake_after")
            if isinstance(delay, (float, int)) and 0 < delay <= spec.limits.seconds:
                db.execute("UPDATE missions SET wake=? WHERE id=?", (time.time() + delay, mid))


def execute(store, ident, attempt, reconnect=False):
    folder = output_dir(store, ident).parent
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (folder / "owner").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with database(store) as db:
            task = find(db, "tasks", ident)
            if task["attempt"] != attempt or task["state"] not in ("starting", "killing", "stopping"):
                return
            mid = task["mission"]
            db.execute(
                "UPDATE tasks SET pid=?, state=CASE WHEN state='starting' THEN 'running' ELSE state END "
                "WHERE id=?",
                (os.getpid(), ident),
            )
            record(db, mid, "started", {"task": ident, "reconnect": reconnect}, "system")
        try:
            work(store, task, folder, reconnect)
        except Exception as exc:  # noqa: BLE001 - record failures at the detached process boundary
            uncertain = isinstance(exc, ssh.UnknownRemote)
            detail = exc.stderr if isinstance(exc, subprocess.CalledProcessError) else str(exc)
            finish(store, task, None, f"{type(exc).__name__}: {detail}"[:1000], unknown=uncertain)


def recover_edit(store, db, job):
    access = access_for(store)
    if not access.handoff_edits:
        return None
    _, spec = mission(db, job["mission"])
    # Never cycle providers or replay a native session. The new task receives
    # the last saved checkout, the assignment and the public handoff only.
    attempted = set()
    old = job
    while True:
        attempted.add(old["provider"])
        if not (old["origin"] or "").startswith("agent-"):
            break
        old = find(db, "tasks", old["origin"])
    for provider in spec.providers:
        if provider in attempted or provider not in access.providers or not shutil.which(provider):
            continue
        assignment = Dispatch.model_validate_json(job["request"]).instruction
        cmd = Handoff(task=job["id"], provider=provider, instruction=assignment)
        return handoff(store, db, job["mission"], cmd, automatic=True)
    return None


def finish(
    store,
    task,
    code,
    summary,
    *,
    unknown=False,
    answer=None,
    session=None,
    usage=None,
    final=None,
    scores=None,
    files=None,
    checkpoint=None,
    transfer_edit=False,
):
    ident, mid = task["id"], task["mission"]
    with database(store) as db:
        row = find(db, "tasks", ident)
        if row["attempt"] != task["attempt"]:
            return
        state = (
            "unknown"
            if unknown
            else (
                "cancelled"
                if row["state"] in ("stopping", "killing")
                else ("done" if code == 0 else "failed")
            )
        )
        recovered = None
        if checkpoint and state == "failed":
            try:
                recovered = checkpoints.schedule(
                    store, db, row, Dispatch.model_validate_json(row["request"]), checkpoint, queue
                )
            except ValueError as exc:
                summary += f". Recovery withheld: {exc}"
            if recovered:
                state = "interrupted"
                summary = f"Checkpoint saved. Continuing as {recovered}"
                final = row["revision"]
        db.execute(
            "UPDATE tasks SET state=?,ended=?,summary=?,session=?,usage=?,final_revision=?,exit_code=? "
            "WHERE id=?",
            (
                state,
                None if unknown else time.time(),
                summary[:8000],
                session,
                encode(usage or {}),
                final,
                code,
                ident,
            ),
        )
        if state == "failed" and transfer_edit and final:
            try:
                recovered = recover_edit(store, db, row)
            except ValueError as exc:
                summary += f" Handoff withheld: {exc}"
            if recovered:
                state = "interrupted"
                summary += f" Handoff to {recovered}."
            db.execute("UPDATE tasks SET state=?,summary=? WHERE id=?", (state, summary, ident))
        m, _ = mission(db, mid)
        if state == "done":
            for file in files or []:
                attach(store, db, mid, Artifact(run=ident, path=file), ident)
            if scores:
                score(db, mid, *scores, source=ident, origin="program")
            if answer and m["state"] not in ("stopping", "stopped"):
                handle_turn(store, db, row, answer)
        record(
            db,
            mid,
            "result",
            {"task": ident, "node": task["node"], "state": state, "summary": summary[:1200]},
            ident,
        )
        if task["kind"] == "lead" and state == "failed" and m["state"] == "active":
            if not lead_request(db, row):
                set_state(db, mid, "paused", "Lead failed. Check its run log before resuming.")
        elif (
            task["kind"] != "lead"
            and not recovered
            and m["state"] == "waiting"
            and not any(not q["node"] for q in pending_blockers(db, mid))
        ):
            set_state(db, mid, "active", "Evidence available")
    if not unknown:
        resources.release(ident)


def work(store, task, folder, reconnect):
    ident, mid = task["id"], task["mission"]
    req = Dispatch.model_validate_json(task["request"])
    access = access_for(store)
    out = folder / "output"
    out.mkdir(exist_ok=True)

    def poll():
        with database(store, write=False) as db:
            current = find(db, "tasks", ident)
            if current["state"] == "killing":
                return "kill"
            if current["state"] == "stopping":
                return "stop"
            m, spec = mission(db, mid)
            if m["state"] == "stopping":
                return "stop"
            if question and question.get("after_completion"):
                return "timeout" if time.time() >= task["deadline"] else ""
            if time.time() >= min(
                task["deadline"],
                m["created"] + spec.limits.seconds,
                task["started"] + spec.limits.task_seconds,
            ):
                return "timeout"
        return ""

    with database(store, write=False) as db:
        _, spec = mission(db, mid)
        question = lead_request(db, task)
        base = checkpoints.source(db, task) or workspace.predecessor(db, task)
        text = agents.prompt(store, db, task) if task["kind"] != "run" else None
    if reconnect:
        cwd, revision = Path(task["workspace"]), task["revision"]
    else:
        cwd, revision = workspace.prepare(store, task, base, folder)
    with database(store) as db:
        db.execute(
            "UPDATE tasks SET workspace=?,revision=?,context=? WHERE id=?", (str(cwd), revision, text, ident)
        )
    env = dict(os.environ, CUDA_VISIBLE_DEVICES="", LABTREE_OUTPUT=str(out))
    for name in ("LABTREE_RESUME_FROM", "LABTREE_CHECKPOINT"):
        env.pop(name, None)
    if poll() and not reconnect:
        finish(store, task, -1, "Stopped before execution")
        return
    if task["kind"] != "run":
        provider = task["provider"]
        if provider not in spec.providers or provider not in access.providers:
            raise ValueError("Provider no longer authorized")
        session = base["session"] if req.resume else None
        prompt_id = hashlib.sha256(text.encode()).hexdigest()
        # Restrict automatic cross-provider retries to confirmed read-only refusals.
        # Never replay edits or transfer a native conversation to another runtime.
        alternatives = [
            p
            for p in dict.fromkeys(spec.providers)
            if p != provider and p in access.providers and shutil.which(p) and not (req.resume or req.edit)
        ]
        if question and question.get("after_completion"):
            alternatives = []
        while True:
            model = (
                req.model
                if req.provider == provider and req.model
                else spec.models.get(provider, "")
            )
            effort = (
                req.effort
                if req.provider == provider and req.effort
                else spec.efforts.get(provider, "")
            )
            tool_free = question and question["intent"] != "execute"
            invocation = (
                req.model_copy(update={"context": "fresh"}) if tool_free else req
            )
            argv = agents.argv(
                provider, invocation, text, model, session, effort=effort
            )
            with database(store) as db:
                record(
                    db,
                    mid,
                    "provider",
                    {
                        "task": ident,
                        "provider": provider,
                        "model": model,
                        "effort": effort,
                        "prompt_sha256": prompt_id,
                    },
                )
            code, reason = process(
                argv, cwd, folder, env, poll, "" if provider == "agy" else text
            )
            failure = agents.failure_reason(folder, code)
            if not reason and code == 0 and not failure:
                break
            retryable = failure in ("quota", "authentication", "unavailable")
            if retryable and not reason:
                with database(store) as db:
                    record(
                        db,
                        mid,
                        "provider_blocked",
                        {
                            "task": ident,
                            "provider": provider,
                            "reason": failure,
                            "until": time.time() + (60 if failure == "unavailable" else 300),
                        },
                    )
            if reason or not alternatives or not retryable or poll():
                final = workspace.snapshot(cwd, folder, created=True) if req.edit else revision
                finish(
                    store,
                    task,
                    code or -1,
                    reason or f"{provider}: {failure or 'exit'} ({code}). See run log.",
                    final=final,
                    transfer_edit=bool(
                        retryable and req.edit and not req.resume and not reason and not poll()
                    ),
                )
                return
            previous, provider = provider, alternatives.pop(0)
            for log in ("stdout", "stderr"):
                (folder / log).rename(folder / f"{previous}-{log}")
            with database(store) as db:
                if (
                    provider not in mission(db, mid)[1].providers
                    or provider not in access_for(store).providers
                ):
                    raise ValueError("Fallback permission changed")
                db.execute("UPDATE tasks SET provider=? WHERE id=?", (provider, ident))
                record(
                    db,
                    mid,
                    "fallback",
                    {"task": ident, "from": previous, "to": provider, "reason": failure},
                )
        answer, session, usage = agents.read_answer(folder / "stdout")
        final = workspace.snapshot(cwd, folder, created=True) if req.edit else revision
        finish(
            store,
            task,
            0,
            str(answer.get("summary", "")),
            answer=answer,
            session=session,
            usage=usage,
            final=final,
        )
        return

    target = access.targets[req.target]
    devices = json.loads(task["devices"])
    job = {
        "argv": target.commands[req.command],
        "devices": devices,
        "params": req.params,
        "datasets": target.datasets,
        "timeout": max(1, int(task["deadline"] - time.time())),
    }
    recovery = target.recovery.get(req.command)
    if recovery:
        if not reconnect:
            (folder / "recovery-config").write_text(checkpoints.signature(target, req.command))
        env["LABTREE_CHECKPOINT"] = str(out / checkpoints.NAME)
        job["checkpoint"] = checkpoints.NAME
    with database(store, write=False) as db:
        if not reconnect and checkpoints.prepare(store, db, task, folder, target, req):
            env["LABTREE_RESUME_FROM"] = str(folder / "resume.bin")
            job["resume"] = True
        protocol = scoped(db, mid, req.protocol, "protocol") if req.protocol else None
    if protocol and protocol["evaluator"]:
        evaluator = target.evaluators[protocol["evaluator"]]
        if not reconnect and evaluator_version(store, evaluator) != protocol["evaluators"].get(req.target):
            raise ValueError("Evaluator changed. Register a new protocol.")
    if reconnect and (not target.host or (folder / "host").read_text() != target.host):
        raise ssh.UnknownRemote("Host assignment changed. Verify job before reconciling.")
    if target.host:
        if not reconnect:
            (folder / "host").write_text(target.host)
        code, reason = ssh.execute(target.host, ident, cwd, folder, job, poll, reconnect)
    else:
        env.update(
            LABTREE_PARAMS=encode(req.params),
            LABTREE_DATASETS=encode(target.datasets),
            CUDA_VISIBLE_DEVICES=",".join(devices),
        )
        code, reason = process(job["argv"], cwd, folder, env, poll)
    if recovery and code == recovery.exit_code and not reason:
        if (folder / "recovery-config").read_text() != checkpoints.signature(target, req.command):
            raise ValueError("Recovery settings changed. Inspect the original job.")
        path = checkpoints.checkpoint(store, ident)
        metadata = {
            "sha256": digest(path),
            "config": checkpoints.signature(target, req.command),
            "retries": recovery.retries,
        }
        finish(store, task, code, "Interrupted with checkpoint", checkpoint=metadata)
        return
    if code or reason:
        finish(store, task, code or -1, reason or f"Job exited with {code}. Check run logs.")
        return
    scores = None
    if protocol and protocol["evaluator"]:
        evaluator = target.evaluators[protocol["evaluator"]]
        if evaluator_version(store, evaluator) != protocol["evaluators"].get(req.target):
            raise ValueError("Evaluator changed. Register a new protocol.")
        # Evaluate outside the writable experiment checkout with operator-approved code.
        code, reason = process(
            evaluator,
            store.root,
            folder,
            dict(
                os.environ,
                LABTREE_OUTPUT=str(out),
                LABTREE_PROTOCOL=encode(protocol),
                CUDA_VISIBLE_DEVICES="",
            ),
            poll,
            label="eval-",
        )
        if code or reason:
            finish(store, task, code or -1, reason or "Evaluation failed")
            return
        values = json.loads((folder / "eval-stdout").read_text())
        scores = (Score(run=ident, protocol=req.protocol, values=values),)
    files = []
    for p in out.rglob("*"):
        if recovery and p == out / checkpoints.NAME:
            continue
        if p.is_file() and not p.is_symlink() and p.stat().st_size <= 128 * 1024**2:
            files.append(str(p.relative_to(out)))
    summary = ("Measured " + encode(scores[0].values) if scores else "Completed") + f", {len(files)} outputs"
    finish(store, task, 0, summary, final=revision, scores=scores, files=files)


if __name__ == "__main__":
    execute(LabTreeStore(Path(sys.argv[1])), sys.argv[2], sys.argv[3], "--reconnect" in sys.argv)
