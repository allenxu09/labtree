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

from labtree.store import LabTreeStore

from . import agents, resources, ssh, workspace
from .evidence import attach, evaluator_version, output_dir, score
from .schema import Artifact, Dispatch, Score, parse_command
from .service import apply, pending_blockers, scoped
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


def handle_turn(store, db, job, answer):
    mid, ident = job["mission"], job["id"]
    m, spec = mission(db, mid)
    actions = answer.get("actions", [])
    if not isinstance(actions, list):
        raise TypeError("Expected an action array")
    progress = False
    rejected = False
    for i, raw in enumerate(actions):
        try:
            cmd = parse_command.validate_python(raw)
            apply(store, db, mid, cmd, ident, f"{ident}-{i}")
            if cmd.op in ("idea", "dispatch", "fork", "decision", "verdict", "reply", "score"):
                progress = True
        except (ValueError, KeyError, TypeError) as exc:
            rejected = True
            record(db, mid, "rejected", {"action": i, "reason": str(exc)[:800]}, ident)
    if job["kind"] != "lead" or m["state"] != "active":
        return
    idle = 0 if progress else m["idle"] + 1
    db.execute("UPDATE missions SET idle=? WHERE id=?", (idle, mid))
    if any(not x["node"] for x in pending_blockers(db, mid)):
        return
    if rejected and idle < 3:
        return
    if answer.get("next") == "finish":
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
            set_state(db, mid, "paused", "Lead failed. Check its run log before resuming.")
        elif (
            task["kind"] != "lead"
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
            if time.time() >= min(task["deadline"], m["created"] + spec.limits.seconds):
                return "timeout"
        return ""

    with database(store, write=False) as db:
        _, spec = mission(db, mid)
        base = workspace.predecessor(db, task)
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
    if poll() and not reconnect:
        finish(store, task, -1, "Stopped before execution")
        return
    if task["kind"] != "run":
        provider = task["provider"]
        if provider not in spec.providers or provider not in access.providers:
            raise ValueError("Provider no longer authorized")
        session = base["session"] if req.resume else None
        prompt_id = hashlib.sha256(text.encode()).hexdigest()
        # Only retry a clear quota refusal from a read-only, fresh process.
        # Never replay edits or transfer a native conversation to another runtime.
        alternatives = [
            p
            for p in dict.fromkeys(spec.providers)
            if p != provider and p in access.providers and shutil.which(p) and not (req.resume or req.edit)
        ]
        while True:
            model = req.model if req.provider == provider and req.model else spec.models.get(provider, "")
            argv = agents.argv(provider, req, text, model, session)
            with database(store) as db:
                record(
                    db,
                    mid,
                    "provider",
                    {"task": ident, "provider": provider, "model": model, "prompt_sha256": prompt_id},
                )
            code, reason = process(argv, cwd, folder, env, poll, "" if provider == "agy" else text)
            if not reason and code == 0:
                break
            error = (folder / "stderr").read_text(errors="replace").lower()[-4000:]
            quota = any(
                hint in error
                for hint in (
                    "rate limit",
                    "rate_limit",
                    "quota exceeded",
                    "usage limit",
                    "resource_exhausted",
                    "http 429",
                )
            )
            if reason or not alternatives or not quota or poll():
                finish(store, task, code or -1, reason or f"{provider} exited with {code}. See stderr")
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
                    {"task": ident, "from": previous, "to": provider, "reason": "provider quota"},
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
    with database(store, write=False) as db:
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
        if p.is_file() and not p.is_symlink() and p.stat().st_size <= 128 * 1024**2:
            files.append(str(p.relative_to(out)))
    summary = ("Measured " + encode(scores[0].values) if scores else "Completed") + f", {len(files)} outputs"
    finish(store, task, 0, summary, final=revision, scores=scores, files=files)


if __name__ == "__main__":
    execute(LabTreeStore(Path(sys.argv[1])), sys.argv[2], sys.argv[3], "--reconnect" in sys.argv)
