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
from dataclasses import replace
from pathlib import Path

from pydantic import ValidationError

from labtree.store import LabTreeStore

from . import (
    agents,
    batches,
    checkpoints,
    codex_chat,
    continuity,
    evaluation,
    goal_chat,
    profiles,
    resources,
    ssh,
    workspace,
)
from .evidence import attach, digest, evaluator_version, output_dir, score
from .schema import Artifact, Dispatch, Handoff, Score, parse_command
from .service import (
    apply,
    apply_evaluation,
    handoff,
    lead_request,
    pending_blockers,
    queue,
    scoped,
)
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
        details = {}
        if question["intent"] == "evaluate":
            db.execute("SAVEPOINT measure")
            try:
                summary = apply_evaluation(store, db, mid, ident, question["id"], answer)
                if answer.get("evaluation") or answer.get("protocol"):
                    details["rationale"] = str(answer.get("summary") or "")[:800]
            except (ValueError, KeyError, TypeError, OSError) as exc:
                db.execute("ROLLBACK TO measure")
                failure = rejection(0, {"op": "evaluate"}, exc)
                summary = "评测未执行。" + failure["reason"][:500]
                record(db, mid, "rejected", failure, ident)
            finally:
                db.execute("RELEASE measure")
            answer["summary"] = summary
        record(
            db,
            mid,
            "lead_reply",
            {
                "target": question["id"],
                "task": ident,
                "intent": question["intent"],
                "text": str(answer.get("summary", ""))[:32000],
                **details,
            },
            ident,
        )
        # Only execution turns may dispatch general actions.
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
            if isinstance(delay, (float, int)) and 0 < delay <= spec.limits.deadline(0):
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
                encode(usage) if usage is not None else row["usage"],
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
            if task["kind"] == "run":
                evaluation.evaluate_new_run(store, db, mid, row)
            if answer and m["state"] not in ("stopping", "stopped"):
                handle_turn(store, db, row, answer)
                if answer.get("summary") and str(answer["summary"]) != summary:
                    summary = str(answer["summary"])
                    db.execute("UPDATE tasks SET summary=? WHERE id=?", (summary[:8000], ident))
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
            sibling = db.execute(
                "SELECT 1 FROM tasks WHERE mission=? AND origin=? AND kind!='lead' "
                "AND state IN ('queued','starting','running') LIMIT 1",
                (mid, task["origin"]),
            ).fetchone()
            if sibling and (task["origin"] or "").startswith("lead-") and state == "done":
                # Give a fast batch a single wake-up. Never extend an earlier deadline.
                wake = time.time() + 2
                db.execute("UPDATE missions SET wake=min(coalesce(wake,?),?) WHERE id=?", (wake, wake, mid))
            else:
                set_state(db, mid, "active", "Evidence available")
    if not unknown:
        resources.release(ident)


def linked_discussion(store, task, folder, req, question, spec, poll):
    mid, ident = task["mission"], task["id"]
    text = question["text"]
    if question["intent"] == "suggest":
        text = "请给我建议和取舍。\n" + text
    provider = task["provider"]
    with database(store, write=False) as db:
        if question["targets"]:
            refs = agents.references(db, {n.id: n for n in store.load_nodes()}, question["targets"])
            text += "\n\nLabTree 引用资料\n" + encode(refs)
        if question.get("codex_chat"):
            transport, lane = "desktop", "codex_chat"
        else:
            argv, cwd, env, text, transport = goal_chat.prepare(store, db, mid, spec, question, req, text)
            lane = provider + "_chat"
    tokens = continuity.estimate(text)
    if tokens > continuity.PROMPT_TOKENS:
        raise ValueError("引用内容过多，请减少引用。")
    if poll():
        return finish(store, task, -1, "已取消发送。")
    with database(store) as db:
        db.execute("UPDATE tasks SET context=? WHERE id=?", (text, ident))
        record(db, mid, "provider", {
            "task": ident, "provider": provider, "transport": transport, "lane": lane,
            "model": req.model, "effort": req.effort, "estimated_prompt_tokens": tokens,
        })

    def queued():
        with database(store) as db:
            record(db, mid, "codex_waiting", {"task": ident}, "system")

    if question.get("codex_chat"):
        answer, usage = codex_chat.send(store, mid, spec, question["id"], text, poll, queued)
    else:
        code, reason = process(argv, cwd, folder, env, poll, text)
        failure = agents.failure_reason(folder, code)
        if code or reason or failure:
            name = goal_chat.NAMES[provider]
            why = {"authentication": "请先在本机登录该工具。", "session_missing": "未找到原会话。",
                   "quota": "模型额度不足。"}.get(failure, "请检查本机登录、版本和任务日志。")
            return finish(store, task, code or -1, reason or f"{name} 对话失败。{why}未自动重发。")
        reply, session, usage = agents.read_answer(folder / "stdout", public_text=True)
        if provider == "claude" and "--session-id" in argv and session != argv[argv.index("--session-id") + 1]:
            raise ValueError("Claude Code 没有确认新会话，未自动重试。")
        goal_chat.remember(store, mid, provider, question["chat_id"], session)
        answer = reply["summary"]
    # Discussion text is never an action, even if it happens to contain JSON.
    finish(store, task, 0, answer, answer={"summary": answer}, usage=usage)


def agent_work(store, task, folder, req, base, question, spec, poll):
    ident, mid = task["id"], task["mission"]
    provider = task["provider"]
    tool_free = question and question["intent"] != "execute"
    invocation = req.model_copy(update={"context": "fresh"}) if tool_free else req
    follow_up = bool(question and question.get("after_completion"))
    alternatives = [
        p
        for p in dict.fromkeys(spec.providers)
        if p != provider
        and p in access_for(store).providers
        and shutil.which(p)
        and not (req.resume or req.edit or follow_up)
    ]
    reset = ""
    prepared_root = None
    while True:
        if poll():
            return finish(store, task, -1, "Stopped before execution")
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
        env = profiles.environment(provider)
        env.update(CUDA_VISIBLE_DEVICES="", LABTREE_OUTPUT=str(folder / "output"))
        for name in ("LABTREE_RESUME_FROM", "LABTREE_CHECKPOINT"):
            env.pop(name, None)
        transport = agents.transport(provider, invocation, task["kind"] == "lead", env)
        with database(store, write=False) as db:
            access = access_for(store)
            _, current = mission(db, mid)
            if provider not in current.providers or provider not in access.providers:
                raise ValueError("Provider no longer authorized")
            plan = continuity.select(
                db,
                task,
                req,
                question,
                current,
                access,
                provider,
                model,
                effort,
                base,
                transport,
            )
            if reset:
                plan = replace(
                    plan,
                    root=ident,
                    previous=None,
                    native_id=None,
                    after=None,
                    reason=reset,
                )
            if req.resume and not plan.native_id:
                raise ValueError(
                    "Requested session is incompatible. Submit a new task to rebuild."
                )
            try:
                text = agents.prompt(store, db, task, plan)
            except agents.PromptTooLarge:
                if not plan.native_id or req.resume:
                    raise
                plan = replace(
                    plan,
                    root=ident,
                    previous=None,
                    native_id=None,
                    after=None,
                    reason="large_delta",
                )
                text = agents.prompt(store, db, task)
        if plan.root != prepared_root:
            cwd, revision = workspace.prepare(store, task, base, folder, plan)
            prepared_root = plan.root
        argv = agents.argv(
            provider,
            invocation,
            text,
            model,
            plan.native_id,
            effort=effort,
            transport=transport,
        )
        with database(store) as db:
            db.execute(
                "UPDATE tasks SET workspace=?,revision=?,context=? WHERE id=?",
                (str(cwd), revision, text, ident),
            )
            record(
                db,
                mid,
                "provider",
                {
                    "task": ident,
                    "provider": provider,
                    "model": model,
                    "effort": effort,
                    "transport": transport,
                    "prompt_sha256": hashlib.sha256(text.encode()).hexdigest(),
                    "estimated_prompt_tokens": continuity.estimate(text),
                    **plan.event(),
                },
            )
        code, reason = process(
            argv, cwd, folder, env, poll, "" if provider == "agy" and transport == "cli" else text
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
                        "until": time.time()
                        + (60 if failure == "unavailable" else 300),
                    },
                )
        # Only a confirmed missing session before inference may be rebuilt automatically.
        rebuild = (
            failure == "session_missing"
            and plan.native_id
            and not (req.edit or req.resume or reset)
        )
        if reason or not (rebuild or (retryable and alternatives)) or poll():
            final = (
                workspace.snapshot(cwd, folder, created=True) if req.edit else revision
            )
            if not reason and failure == "authentication":
                reason = f"{provider} 登录失效，请在项目目录运行 labtree autonomy login {provider}"
            return finish(
                store,
                task,
                code or -1,
                reason or f"{provider}: {failure or 'exit'} ({code}). See run log.",
                final=final,
                transfer_edit=bool(
                    retryable
                    and req.edit
                    and not req.resume
                    and not reason
                    and not poll()
                ),
            )
        previous = provider
        if not rebuild:
            provider = alternatives.pop(0)
        reset = "session_missing" if rebuild else "fallback"
        for log in ("stdout", "stderr"):
            (folder / log).rename(folder / f"{previous}-{reset}-{log}")
        with database(store) as db:
            db.execute("UPDATE tasks SET provider=? WHERE id=?", (provider, ident))
            record(
                db,
                mid,
                "fallback",
                {"task": ident, "from": previous, "to": provider, "reason": failure},
            )
    answer, native, usage = agents.read_answer(folder / "stdout")
    if plan.native_id and native != plan.native_id:
        raise ValueError(
            "Provider did not confirm the requested session; actions were not applied"
        )
    final = workspace.snapshot(cwd, folder, created=True) if req.edit else revision
    if req.edit and plan.lane:
        saved = workspace.archive_editor(store, cwd, task)
        with database(store) as db:
            db.execute("UPDATE tasks SET workspace=? WHERE id=?", (str(saved), ident))
    finish(
        store,
        task,
        0,
        str(answer.get("summary", "")),
        answer=answer,
        session=native,
        usage=usage,
        final=final,
    )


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
                spec.limits.deadline(m["round_started"]),
                task["started"] + spec.limits.task_seconds,
            ):
                return "timeout"
        return ""

    with database(store, write=False) as db:
        _, spec = mission(db, mid)
        question = lead_request(db, task)
        base = checkpoints.source(db, task) or workspace.predecessor(db, task)
    if question and (question.get("codex_chat") or question.get("chat_provider")):
        return linked_discussion(store, task, folder, req, question, spec, poll)
    if task["kind"] != "run":
        return agent_work(store, task, folder, req, base, question, spec, poll)
    text = None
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
        if not reconnect:
            batches.check_inputs(store, db, task, req, target, cwd, base)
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
