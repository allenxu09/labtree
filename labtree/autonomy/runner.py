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
    cooperation,
    evaluation,
    goal_chat,
    live,
    profiles,
    progress,
    resources,
    routing,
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
    local_args_path,
    pending_blockers,
    providers_for,
    queue,
    run_permitted,
    scoped,
)
from .storage import access_for, database, encode, find, mission, record, set_state


def process(argv, cwd, folder, env, poll, stdin="", label="", *, stream=None):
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
                if stream:
                    stream.poll()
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
            if stream:
                stream.poll()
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
            if cmd.op == "idea" and job["kind"] == "agent" and (cooperation.assignment(db, ident) or {}).get("card"):
                # A late result may reach the conversation after the Lead has replied.
                answer["summary"] = cmd.text + (f"\n最小验证 · {cmd.probe}" if cmd.probe else "")
                return
            if cmd.op == "fork":
                failed_forks.discard(cmd.node)
            if cmd.op in (
                "idea",
                "dispatch",
                "sample",
                "fork",
                "decision",
                "verdict",
                "reply",
                "score",
                "argument",
                "verification",
                "regroup",
            ):
                progress = True
        except (ValueError, KeyError, TypeError) as exc:
            rejected = True
            detail = rejection(i, raw, exc)
            if detail.get("op") == "fork" and detail.get("node"):
                failed_forks.add(detail["node"])
            record(db, mid, "rejected", detail, ident)
    if job["kind"] != "lead" or m["state"] != "active" or spec.mode != "autonomous":
        return
    if not progress:
        progress = bool(
            db.execute(
                "SELECT 1 FROM journal WHERE mission=? AND source=? "
                "AND kind IN ('queued','assignment','fork','verdict','score','idea','decision','reply','argument','verification','regroup')",
                (mid, ident),
            ).fetchone()
        )
    has_active_work = bool(
        db.execute(
            "SELECT 1 FROM tasks WHERE mission=? AND kind<>'lead' "
            "AND state IN ('queued','starting','running','stopping','killing')",
            (mid,),
        ).fetchone()
    )
    idle = 0 if (progress or has_active_work) else m["idle"] + 1
    db.execute("UPDATE missions SET idle=? WHERE id=?", (idle, mid))
    if any(not x["node"] for x in pending_blockers(db, mid)):
        return
    if routing.outstanding(db, mid=mid):
        set_state(db, mid, "waiting", "等待指定子任务工具", ident)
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

    # Follow-ups survive a closed browser. Only a distinct, still queued request can run.
    from . import scheduler

    with database(store) as db:
        claim = scheduler.claim_reply(store, db, mid)
    if claim:
        scheduler.launch_reply(store, mid, *claim)


def recover_edit(store, db, job):
    access = access_for(store)
    if not access.handoff_edits:
        return None
    _, spec = mission(db, job["mission"])
    route = spec.subagent.rules.get("recover")
    selected = route.model_dump() if route else routing.project(db).get("recover")
    if not selected:
        return None
    provider = selected["provider"]
    if (
        provider == job["provider"]
        or provider not in access.providers
        or provider not in spec.providers
        or not shutil.which(provider)
        or db.execute(
            "SELECT 1 FROM journal WHERE kind='handoff' AND json_extract(body,'$.task')=?", (job["id"],)
        ).fetchone()
    ):
        return None
    cmd = Handoff(
        task=job["id"],
        provider=provider,
        model=selected.get("model", ""),
        effort=selected.get("effort", ""),
        instruction=Dispatch.model_validate_json(job["request"]).instruction,
    )
    return handoff(store, db, job["mission"], cmd, automatic=True)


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
        if row["attempt"] != task["attempt"] or row["state"] in (
            "done",
            "failed",
            "cancelled",
            "interrupted",
        ):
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
        if state == "done" and final and json.loads(row["request"])["edit"]:
            before = db.execute(
                "SELECT json_extract(body,'$.basis') FROM journal WHERE kind='edit_base' AND source=?",
                (ident,),
            ).fetchone()
            if before and before[0] != workspace.edit_basis(store, db, row):
                state = "interrupted"
                summary = "编辑期间来源版本已变化。已保留独立快照，未更新当前版本。"
                record(db, mid, "conflict", {"task": ident, "basis": before[0], "revision": final}, ident)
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
            # A stopped experiment can still have a user-initiated, discussion-only follow-up.
            followup = lead_request(db, row) if m["state"] == "stopped" else None
            if answer and (m["state"] not in ("stopping", "stopped") or (
                followup and followup.get("after_completion") and followup["intent"] in ("discuss", "suggest")
            )):
                handle_turn(store, db, row, answer)
                if answer.get("summary") and str(answer["summary"]) != summary:
                    summary = str(answer["summary"])
                    db.execute("UPDATE tasks SET summary=? WHERE id=?", (summary[:8000], ident))
            if (
                task["kind"] == "agent" and (cooperation.assignment(db, ident) or {}).get("card")
                and not db.execute("SELECT 1 FROM journal WHERE kind='idea' AND source=?", (ident,)).fetchone()
            ):
                state = "failed"
                summary = "未收到可登记的想法。" + summary[:600]
                db.execute("UPDATE tasks SET state=?,summary=? WHERE id=?", (state, summary, ident))
        record(
            db,
            mid,
            "result",
            {"task": ident, "node": task["node"], "state": state, "summary": summary[:1200]},
            ident,
        )
        cooperation.deliver(db, row, state, summary)
        if task["kind"] == "lead" and state == "failed" and m["state"] == "active":
            if not lead_request(db, row):
                set_state(db, mid, "paused", "Lead failed. Check its run log before resuming.")
        elif (
            task["kind"] != "lead"
            and not recovered
            and m["state"] == "waiting"
            and not routing.outstanding(db, mid=mid)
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
        native = access_for(store).native_agent and not spec.ideas_only
        if question.get("observation") and not native:
            from . import observations

            item = observations.resolve(db, mid, question["observation"], question.get("focus"))
            text += "\n\n" + observations.GUIDANCE + "\n" + encode(item)
        if question["targets"] and not native:
            refs = agents.references(db, {n.id: n for n in store.load_nodes()}, question["targets"])
            text += "\n\nLabTree 引用资料\n" + encode(refs)
        if question.get("codex_chat"):
            if provider != "codex" or req.model != spec.models.get(provider, "") or req.effort != spec.efforts.get(provider, ""):
                raise ValueError("排队期间 Codex 设置已更换，请重新提问。")
            transport, lane = "desktop", "codex_chat"
            if native:
                text = progress.turn(store, db, mid, text, question, ident)
        else:
            argv, cwd, env, text, transport, key, previous = goal_chat.prepare(
                store, db, mid, spec, question, req, text, ident)
            lane = provider + "_chat"
        prior = db.execute(
            "SELECT t.id, json_extract(j.body,'$.root') FROM tasks t JOIN journal j "
            "ON t.id=json_extract(j.body,'$.task') WHERE j.mission=? AND j.kind='provider' "
            "AND json_extract(j.body,'$.lane')=? AND t.state='done' ORDER BY j.seq DESC LIMIT 1",
            (mid, lane),
        ).fetchone()
        if not prior and not question.get("codex_chat") and previous:
            link = goal_chat._read(goal_chat._file(store, mid, provider))
            if link.get("adopted"):
                prior = (link["adopted"], link["root"])
        resumed = prior and (question.get("codex_chat") or previous)
    tokens = continuity.estimate(text)
    if tokens > continuity.PROMPT_TOKENS:
        raise ValueError("引用内容过多，请减少引用。")
    if poll():
        return finish(store, task, -1, "已取消发送。")
    with database(store) as db:
        db.execute("UPDATE tasks SET context=?,workspace=? WHERE id=?",
                   (text, str(store.root) if native else None, ident))
        record(db, mid, "provider", {
            "task": ident, "provider": provider, "transport": transport, "lane": lane,
            "model": req.model, "effort": req.effort, "estimated_prompt_tokens": tokens,
            "workspace_access": native, "continued_from": prior[0] if resumed else None,
            "root": (prior[1] or prior[0]) if resumed else ident,
        })

    def queued():
        with database(store) as db:
            record(db, mid, "codex_waiting", {"task": ident}, "system")

    stream = live.Turn(folder, task["started"])
    if question.get("codex_chat"):
        answer, usage = codex_chat.send(store, mid, spec, question["id"], text, poll, queued, publish=stream.desktop)
    else:
        stream.enable(argv, provider, transport)
        code, reason = process(argv, cwd, folder, env, poll, text, stream=stream)
        failure = agents.failure_reason(folder, code)
        if code or reason or failure:
            name = goal_chat.NAMES[provider]
            why = {"authentication": "请先在本机登录该工具。", "session_missing": "未找到原会话。",
                   "quota": "模型额度不足。"}.get(failure, "请检查本机登录、版本和任务日志。")
            return finish(store, task, code or -1, reason or f"{name} 对话失败。{why}未自动重发。")
        reply, session, usage = agents.read_answer(folder / "stdout", public_text=True)
        if provider == "claude" and "--session-id" in argv and session != argv[argv.index("--session-id") + 1]:
            raise ValueError("Claude Code 没有确认新会话，未自动重试。")
        goal_chat.remember(store, mid, provider, question["chat_id"], session, key, usage)
        answer = reply["summary"]
    usage.update(stream.times)
    # Discussion text is never an action, even if it happens to contain JSON.
    finish(store, task, 0, answer, answer={"summary": answer}, usage=usage)


def agent_work(store, task, folder, req, base, question, spec, poll):
    ident, mid = task["id"], task["mission"]
    provider = task["provider"]
    trusted = access_for(store).native_agent and not spec.ideas_only
    interactive = bool(trusted and question and question["intent"] in ("discuss", "suggest"))
    native_tools = trusted and (req.edit or (task["kind"] == "lead" and
                                           (not question or question["intent"] != "evaluate")))
    tool_free = question and question["intent"] != "execute" and not interactive
    invocation = req.model_copy(update={"context": "fresh"}) if tool_free else req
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
            if req.provider == provider and (req.effort or (provider == "agy" and req.model))
            else spec.efforts.get(provider, "")
        )
        env = profiles.environment(provider)
        env.update(CUDA_VISIBLE_DEVICES="", LABTREE_OUTPUT=str(folder / "output"))
        for name in ("LABTREE_RESUME_FROM", "LABTREE_CHECKPOINT"):
            env.pop(name, None)
        if native_tools:
            env = progress.environment(store, mid, env, ident)
        transport = agents.transport(provider, invocation, task["kind"] == "lead", env)
        with database(store, write=False) as db:
            access = access_for(store)
            _, current = mission(db, mid)
            if (
                provider not in providers_for(mid, current, access, task["kind"])
                or provider not in access.providers
            ):
                raise ValueError("Provider no longer authorized")
            if native_tools and (not access.native_agent or current.ideas_only):
                raise ValueError("本机 Agent 的授权已更改。")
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
                if interactive:
                    text = progress.turn(store, db, mid, question["text"], question, ident, first=not plan.native_id)
                    if continuity.estimate(text) > continuity.PROMPT_TOKENS:
                        raise ValueError("引用内容过多，请减少引用。")
                else:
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
            if native_tools and task["kind"] == "lead":
                cwd, revision = store.root, None
            else:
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
            native=native_tools,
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
                    "workspace_access": native_tools,
                    "prompt_sha256": hashlib.sha256(text.encode()).hexdigest(),
                    "estimated_prompt_tokens": continuity.estimate(text),
                    **plan.event(),
                },
            )
        stream = live.Turn(folder, task["started"], capture_text=interactive)
        stream.enable(argv, provider, transport)
        code, reason = process(
            argv, cwd, folder, env, poll, "" if provider == "agy" and transport == "cli" else text, stream=stream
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
        if reason or not rebuild or poll():
            final = (
                workspace.snapshot(cwd, folder, created=True) if req.edit else revision
            )
            if not reason and failure == "authentication":
                if provider == "agy" and profiles.local_agy():
                    reason = "本机 agy 未通过身份验证，请用 agy login --status 检查当前登录。"
                elif provider == "agy":
                    reason = "LabTree 的独立 agy 环境未通过身份验证。请在目标设置中查看后台登录方式。"
                else:
                    reason = f"{provider} 未通过身份验证，请在项目目录运行 labtree autonomy login {provider}"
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
        reset = "session_missing"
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
    answer, native, usage = agents.read_answer(folder / "stdout", public_text=interactive)
    usage.update(stream.times)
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
            limit = task["deadline"] if task["deadline"] is not None else float("inf")
            if m["state"] == "discussion" or (question and question.get("after_completion")):
                return "timeout" if time.time() >= limit else ""
            task_cap = (
                task["started"] + spec.limits.task_seconds
                if spec.limits.task_seconds is not None
                else float("inf")
            )
            if time.time() >= min(
                limit,
                spec.limits.deadline(m["round_started"]),
                task_cap,
            ):
                return "timeout"
        return ""

    with database(store, write=False) as db:
        _, spec = mission(db, mid)
        question = lead_request(db, task)
        base = checkpoints.source(db, task) or workspace.predecessor(db, task)
        basis = workspace.edit_basis(store, db, task) if req.edit else None
    if basis:
        with database(store) as db:
            record(db, mid, "edit_base", {"task": ident, "basis": basis}, ident)
    if question and (question.get("codex_chat") or question.get("chat_provider")):
        return linked_discussion(store, task, folder, req, question, spec, poll)
    if task["kind"] != "run":
        return agent_work(store, task, folder, req, base, question, spec, poll)
    text = None
    if req.inplace and access.native_agent and req.target == "local":
        cwd, revision = store.root, None
    elif reconnect:
        cwd, revision = Path(task["workspace"]), task["revision"]
    else:
        cwd, revision = workspace.prepare(store, task, base, folder)
    with database(store) as db:
        db.execute(
            "UPDATE tasks SET workspace=?,revision=?,context=? WHERE id=?", (str(cwd), revision, text, ident)
        )
    env = dict(os.environ, CUDA_VISIBLE_DEVICES="", LABTREE_OUTPUT=str(out))
    for name in ("LABTREE_RESUME_FROM", "LABTREE_CHECKPOINT", "LABTREE_RUN_OUT"):
        env.pop(name, None)
    if poll() and not reconnect:
        finish(store, task, -1, "Stopped before execution")
        return
    access = access_for(store)
    if not run_permitted(store, access, req, ident):
        raise ValueError("任务的执行授权已更改。")
    if req.output_dir:
        run_out = live.workspace_output(store, req.output_dir)
        run_out.mkdir(parents=True, exist_ok=True)
        env["LABTREE_RUN_OUT"] = str(run_out)
    if not req.command:
        env.setdefault("PYTHONUNBUFFERED", "1")
    target = access.targets[req.target]
    devices = json.loads(task["devices"])
    job = {
        "argv": target.commands[req.command] if req.command else json.loads(local_args_path(store, ident).read_text()),
        "devices": devices,
        "params": req.params,
        "datasets": target.datasets,
        "timeout": max(1, int(task["deadline"] - time.time())) if task["deadline"] is not None else None,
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
