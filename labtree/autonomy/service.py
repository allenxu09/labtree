"""One command boundary for the local API, CLI and model proposals."""

from __future__ import annotations

import json
import time

from . import (
    batches,
    budget,
    cooperation,
    dialogues,
    evaluation,
    exploration,
    goal_chat,
    live,
    routing,
)
from . import schema as s
from .evidence import allocated_count, attach, evaluator_version, score
from .resources import gpu_budget, price_block, release
from .storage import (
    access_for,
    atomic,
    encode,
    find,
    history,
    home,
    key,
    mission,
    operator,
    record,
    set_state,
    tasks,
)

TERMINAL = ("completed", "stopped")
CHAT_ONLY = ("discussion", "paused", *TERMINAL)
LIVE = ("starting", "running", "stopping", "killing")
OPEN = (*LIVE, "queued", "held", "unknown")


def validate_spec(store, spec):
    access = access_for(store)
    if not set(spec.providers) <= set(access.providers):
        raise ValueError("Provider not in the local allowlist")
    if spec.mode == "autonomous" and not spec.providers:
        raise ValueError("Autonomous mode needs an authorized provider")
    routing.check_rules(spec.subagent.rules, spec.providers, spec.subagent.explore_pool)
    if spec.subagent.provider and spec.subagent.provider not in spec.providers:
        raise ValueError("Select the subagent harness in the mission's permitted providers")
    for provider in spec.providers:
        s.check_effort(provider, spec.efforts.get(provider))
    if spec.providers:
        s.check_effort(spec.subagent.provider or spec.providers[0], spec.subagent.effort)
    if spec.limits.cost_usd is not None and spec.providers:
        raise ValueError(
            "CLI billing cannot be capped reliably. Use external/manual mode for a strict cost limit."
        )


def check_scope(store, db, scope):
    if scope.nodes and not set(scope.nodes) <= {node.id for node in store.load_nodes()}:
        raise ValueError("Select existing nodes from this project")
    for idea in scope.ideas:
        project_idea(db, idea)


def project_chat(store, db, spec=None):
    """A project conversation shares persistence and transport, never a goal's budget."""
    from .progress import project_chat_id

    mid = project_chat_id(store)
    if not db.execute("SELECT 1 FROM missions WHERE id=?", (mid,)).fetchone():
        if not spec:
            providers = access_for(store).providers
            if not providers:
                raise ValueError("请先为项目配置 Lead")
            spec = s.Start(goal=store.load_config().name, providers=providers[:1], limits=s.Budget(runs=0))
        start(store, db, spec, discussion=True, project=True)
    return mid


def start(store, db, spec, *, discussion=False, project=False, dialogue=False):
    if discussion and (spec.draft or spec.mode == "manual" or not spec.providers):
        raise ValueError("创建对话目标需要选择 Lead。")
    from .progress import project_chat_id

    mid = project_chat_id(store) if project else key("mission-chat" if dialogue else "mission")
    now = time.time()
    if spec.budget_text:
        resolved = budget.resolve(spec.budget_text, spec.limits, now=now)
        spec = spec.model_copy(update={"limits": resolved})
    check_scope(store, db, spec.scope)
    if not spec.draft:
        validate_spec(store, spec)
    state = "discussion" if discussion else "draft" if spec.draft else "active"
    db.execute(
        "INSERT INTO missions(id,spec,state,created,changed) VALUES(?,?,?,?,?)",
        (mid, spec.model_dump_json(), state, now, now),
    )
    record(db, mid, state if state != "active" else "start", spec.model_dump())
    return mid


def activate(store, db, mid):
    """One write transaction makes the draft schedulable and starts its budget clock."""
    m, spec = mission(db, mid)
    if m["state"] not in ("draft", "active", "waiting"):
        raise ValueError("Use resume for paused missions. Closed missions cannot be restarted.")
    check_scope(store, db, spec.scope)
    validate_spec(store, spec)
    if m["state"] == "draft":
        spec.draft = False
        db.execute(
            "UPDATE missions SET spec=?,state='active',created=? WHERE id=?",
            (spec.model_dump_json(), time.time(), mid),
        )
        record(db, mid, "start", spec.model_dump())
    return spec.mode != "manual"


def proposed_budget(db, text, mid=None):
    if not mid:
        return budget.preview(text)
    row, spec = mission(db, mid)
    return budget.preview(text, spec.limits, created=None if row["state"] in ("draft","discussion") else row["round_started"])


def scoped(db, mid, ident, kind=None):
    item = find(db, "journal", ident)
    if item["mission"] != mid or (kind and item["kind"] != kind):
        raise ValueError(f"{ident} outside this mission or incorrect type")
    return json.loads(item["body"])


def project_idea(db, ident):
    if find(db, "journal", ident)["kind"] != "idea":
        raise ValueError("Expected an idea from this project")


def local_args_path(store, ident):
    return operator(store) / "commands" / (ident + ".json")


def run_permitted(store, access, req, ident):
    target = access.targets.get(req.target)
    if not target or (req.inplace and (not access.native_agent or req.target != "local" or target.host)):
        return False
    if req.command:
        return req.command in target.commands
    return access.native_agent and req.target == "local" and local_args_path(store, ident).is_file()


def providers_for(mid, spec, access, kind):
    if kind == "agent" and dialogues.hidden(mid):
        return access.providers
    return spec.providers


def check_inputs(db, mid, cmd, *, lead=False):
    if cmd.grouping_review and (
        cmd.context != "review" or cmd.role != "review" or not 2 <= len(set(cmd.inputs)) <= 128
        or (isinstance(cmd, s.Dispatch) and (cmd.kind != "agent" or cmd.idea or cmd.resume or cmd.edit))
    ):
        raise ValueError("请在只读评审中选择 2 至 128 个想法进行语义归类。")
    for ref in cmd.inputs:
        body = scoped(db, mid, ref, "idea" if cmd.grouping_review else None)
        if not lead and (
            find(db, "journal", ref)["kind"] in ("conversation", "lead", "lead_reply", "direction", "routing")
            or (body.get("op") == "message" and body.get("targets"))
            or body.get("assignment")
        ):
            raise ValueError("只能向子任务传递公开证据。")


def resolve_agent(mid, spec, access, cmd, *, lead=False):
    kind = "lead" if lead else "agent"
    preferred = spec.subagent.provider
    if lead:
        cmd.provider = cmd.provider or next(iter(spec.providers), None)
    if cmd.provider not in providers_for(mid, spec, access, kind) or cmd.provider not in access.providers:
        raise ValueError(f"{cmd.provider or '所选工具'} 未获本项目或目标授权，请检查子任务分工。")
    default_model = spec.models.get(cmd.provider, "")
    # agy publishes different thought levels for each model. An explicit
    # switch to a different family must not carry over the previous level.
    if not lead and cmd.provider == preferred:
        child_model = spec.subagent.model or default_model
        cmd.model = cmd.model or child_model
        if cmd.provider != "agy" or cmd.model == child_model:
            cmd.effort = cmd.effort or spec.subagent.effort
    cmd.model = cmd.model or default_model
    if cmd.provider != "agy" or cmd.model == default_model:
        cmd.effort = cmd.effort or spec.efforts.get(cmd.provider, "")
    s.check_effort(cmd.provider, cmd.effort)


def queue(
    store, db, mid, cmd, source, *, lead=False, recovery=False, follow_up=False, local_args=None, group=None
):
    m, spec = mission(db, mid)
    access = access_for(store)
    kind = "lead" if lead else cmd.kind
    is_run = kind == "run"
    project_run = (
        m["state"] == "discussion" and is_run and bool(local_args)
        and access.native_agent and cmd.target == "local" and dialogues.hidden(mid)
    )
    allowed = ("active", "waiting") if lead else ("active",)
    if recovery:
        allowed = ("active", "waiting", "finishing", "paused", "draining")
    if follow_up:
        if not lead or cmd.edit or cmd.resume or cmd.kind != "agent":
            raise ValueError("Only a read-only Lead response is available after completion")
        allowed = CHAT_ONLY
    discussion = m["state"] == "discussion" and not lead and group and cmd.kind == "agent" and not cmd.edit
    if discussion or project_run:
        allowed = ("discussion",)
    if m["state"] not in allowed or spec.mode == "manual":
        raise ValueError("Activate assisted or autonomous mode before dispatch")
    if not (follow_up or discussion) and time.time() >= spec.limits.deadline(m["round_started"]):
        raise ValueError("Mission deadline passed")
    if cmd.inplace and not (is_run and access.native_agent and cmd.target == "local"):
        raise ValueError("In-place execution requires a local run with native Agent access")
    if cmd.output_dir:
        if not is_run:
            raise ValueError("Only runs can specify an output directory")
        live.workspace_output(store, cmd.output_dir)
    if spec.ideas_only and (cmd.edit or kind == "run"):
        raise ValueError("Ideas-only mission")
    if cmd.idea:
        project_idea(db, cmd.idea)
    if cmd.node and not store.get_node(cmd.node):
        raise ValueError("Unknown node")
    if kind == "run" and (
        cmd.edit
        or cmd.resume
        or cmd.provider
        or cmd.model
        or cmd.effort
        or cmd.context == "fresh"
    ):
        raise ValueError(
            "A compute run needs its own workspace, without agent settings"
        )
    if cmd.context == "fresh" and (cmd.inputs or cmd.edit or cmd.resume or cmd.idea):
        raise ValueError("Fresh tasks have no inherited context or editing access")
    if cmd.context in ("review", "full") and cmd.edit:
        raise ValueError("Review tasks are read-only")
    check_inputs(db, mid, cmd, lead=lead)
    for ident in cmd.after:
        if find(db, "tasks", ident)["mission"] != mid:
            raise ValueError("Invalid dependency")
    if not cmd.node and (cmd.edit or kind == "run") and not cmd.idea:
        raise ValueError("Execution needs an idea or node")
    if kind == "run":
        cmd.target = cmd.target or access.primary
        target = access.targets.get(cmd.target)
        if cmd.inplace and target and target.host:
            raise ValueError("In-place execution requires a local target")
        if local_args:
            if not access.native_agent or not target or cmd.target != "local" or cmd.command:
                raise ValueError("本机命令需要当前项目的完整 Agent 权限和本地执行目标。")
        elif not target or cmd.command not in target.commands:
            raise ValueError("Choose a command from the selected target's operator allowlist")
        if cmd.gpus > min(spec.limits.gpus, len(target.schedulable)):
            raise ValueError("Insufficient allocated GPUs")
        if cmd.gpus and (blocked_price := price_block(spec.limits, target)):
            raise ValueError(blocked_price)
        if cmd.protocol:
            protocol = scoped(db, mid, cmd.protocol, "protocol")
            if protocol["evaluator"] and protocol["evaluator"] not in target.evaluators:
                raise ValueError("Evaluator not configured")
    else:
        resolve_agent(mid, spec, access, cmd, lead=lead)
        if cmd.gpus or cmd.target or cmd.command:
            raise ValueError("Schedule compute as a separate run")
        if cmd.resume:
            old = find(db, "tasks", cmd.resume)
            if (
                old["mission"] != mid
                or old["kind"] != "agent"
                or cmd.context in ("fresh", "review") or json.loads(old["request"])["edit"] != cmd.edit
                or old["provider"] != cmd.provider
                or not old["session"]
                or old["node"] != cmd.node
                or json.loads(old["request"]).get("model", "") != cmd.model
                or json.loads(old["request"]).get("effort", "") != cmd.effort
                or old["state"] != "done"
                or json.loads(old["request"])["context"] != cmd.context
            ):
                raise ValueError("Can only resume a completed session in the same context")
    allocated = allocated_count(db, mid, is_run)
    cap = spec.limits.runs if is_run else spec.limits.turns
    if not (follow_up or project_run) and cap is not None and allocated >= cap:
        raise ValueError("Run or turn budget exhausted")
    ident = key(kind)
    if is_run and local_args:
        # Arguments come only from the local CLI. Keep them out of the workspace, API and journal.
        atomic(local_args_path(store, ident), encode(local_args))
    db.execute(
        "INSERT INTO tasks(id,mission,kind,state,request,origin,node,created) VALUES(?,?,?,'queued',?,?,?,?)",
        (ident, mid, kind, cmd.model_dump_json(), source, cmd.node, time.time()),
    )
    record(db, mid, "queued", {"task": ident, "node": cmd.node, "kind": kind}, source)
    if not lead:
        cooperation.register(db, mid, ident, cmd, source, group)
    return ident


def draws(cmd, rules=None):
    if not cmd.providers:
        raise ValueError("请选择采样工具。")
    if max(len(cmd.routes), len(cmd.perspectives), len(set(cmd.providers))) > cmd.count:
        raise ValueError("采样数量不足，无法覆盖所选视角和工具。")
    if (cmd.model or cmd.effort) and len(set(cmd.providers)) > 1:
        raise ValueError("请选择单个工具或逐项指定模型和推理强度。")
    for i in range(cmd.count):
        route = cmd.routes[i % len(cmd.routes)] if cmd.routes else s.DrawRoute(
            provider=cmd.providers[i % len(cmd.providers)], model=cmd.model, effort=cmd.effort,
            perspective=cmd.perspectives[i % len(cmd.perspectives)] if cmd.perspectives else "",
        )
        prompt = route.prompt or cmd.instruction
        if route.perspective:
            prompt += "\nPerspective: " + route.perspective
        constraints = cmd.constraints
        if cmd.grouping_review:
            constraints = [*constraints, (
                "仅比较引用想法的因果机制，不直接调整归类。只允许 argument，kind=claim。"
                "evidence 填写至少两个所选想法 ID，text 解释相同点、关键差异和归类理由。"
                "建议合并时加 suggested_mechanism 名称。证据不足或机制不同时省略该字段，保留分歧。"
            )]
        inputs = cmd.inputs if route.inputs is None else route.inputs
        context = "review" if route.inputs is not None else cmd.context
        if route.exposure:
            context = {"blind": "fresh", "scoped": "review", "context": "full"}[route.exposure]
            if context == "fresh":
                inputs = []
        req = s.Dispatch(
            kind="agent",
            instruction=prompt,
            role=cmd.role,
            grouping_review=cmd.grouping_review,
            constraints=constraints,
            node=cmd.node,
            context=context,
            provider=route.provider,
            model=route.model,
            effort=route.effort,
            inputs=inputs,
            expected_prompt=cmd.confirmations[i] if cmd.confirmations else "",
        )
        if cmd.routes and rules:
            routing.resolve(req, rules, operator=True)
        s.check_effort(req.provider, req.effort)
        yield route, req


def dispatch_rules(db, mid, spec, channel, once=None):
    if dialogues.hidden(mid):
        thread = dialogues.by_channel(db, mid)
        if thread and len(thread["goals"]) == 1:
            spec = mission(db, thread["goals"][0])[1]
    return routing.policy(db, spec, channel, once)


def ask(store, db, mid, cmd, source, channel):
    """A native one-shot request must resolve immediately, without a pending assignment."""
    state, spec = mission(db, mid)
    if state["state"] not in ("active", "discussion"):
        raise ValueError("当前目标未开放派发。")
    if pending_blockers(db, mid):
        raise ValueError("该目标有待决定的事项，未派发任何任务。")
    rules = dispatch_rules(db, mid, spec, channel or mid)
    rule = rules.get(routing.purpose(cmd))
    if rule and cmd.provider == rule["provider"]:
        # Naming the configured provider still inherits its model and effort.
        cmd.provider = None
    if not routing.resolve(cmd, rules, operator=True):
        raise ValueError("请用 --to 指定工具，或先配置该角色的分工。")
    group = cooperation.plan(db, mid, source, channel)
    return queue(store, db, mid, cmd, source, group=group)


def preview_sample(store, db, mid, cmd):
    """Render through the worker's prompt builder without creating or starting tasks."""
    from . import agents

    access = access_for(store)
    rules = {}
    if cmd.context == "fresh" and cmd.inputs and (not cmd.routes or any(not r.exposure for r in cmd.routes)):
        raise ValueError("独立采样不能引用历史材料。")
    if mid:
        _, spec = mission(db, mid)
        if cmd.node and not store.get_node(cmd.node):
            raise ValueError("Unknown node")
        check_inputs(db, mid, cmd)
        rules = dispatch_rules(db, mid, spec, mid)
        if not routing.resolve(cmd, rules, operator=True):
            raise ValueError("请选择采样工具。")
    elif cmd.context != "fresh" or cmd.node or not set(cmd.providers) <= set(access.providers):
        raise ValueError("请指定目标或使用已授权工具独立采样。")
    result = []
    for route, req in draws(cmd, rules):
        if not mid and req.context != "fresh":
            raise ValueError("请指定目标或使用已授权工具独立采样。")
        if mid:
            if req.inputs and not cmd.inputs:
                check_inputs(db, mid, req)
            resolve_agent(mid, spec, access, req)
        job = {
            "mission": mid, "kind": "agent", "id": "preview", "node": req.node,
            "card": bool(route.exposure),
            "origin": "human", "provider": req.provider, "request": req.model_dump_json(),
        }
        text = agents.prompt(store, db, job)
        result.append({
            "provider": req.provider, "model": req.model, "effort": req.effort,
            "context": req.context, "inputs": req.inputs,
            "perspective": route.perspective, "prompt": text, "signature": agents.prompt_signature(req.model_dump(), text),
        })
    return result


def sample(store, db, mid, cmd, source, group, rules):
    _, spec = mission(db, mid)
    providers = cmd.providers
    if not providers or not set(providers) <= set(providers_for(mid, spec, access_for(store), "agent")):
        raise ValueError("Select permitted sampling providers")
    if spec.limits.turns is not None and allocated_count(db, mid, False) + cmd.count > spec.limits.turns:
        raise ValueError("Not enough remaining agent turns for this batch")
    if any(route.inputs is not None for route in cmd.routes):
        check_inputs(db, mid, cmd)
    # A lead may submit multiple actions. Never leave half a batch on validation failure.
    members = []
    db.execute("SAVEPOINT samples")
    try:
        for route, req in draws(cmd, rules):
            if route.exposure:
                group["card"] = len(members) + 1
            else:
                group.pop("card", None)
            task = queue(store, db, mid, req, source, group=group)
            if req.expected_prompt:
                from . import agents

                agents.prompt(store, db, find(db, "tasks", task))
            members.append({
                "task": task, "perspective": route.perspective, "provider": req.provider,
                "model": req.model, "effort": req.effort,
                "exposure": {"fresh": "blind", "review": "scoped"}.get(req.context, "context"),
                "strategy": route.strategy,
            })
    except ValueError:
        db.execute("ROLLBACK TO samples")
        raise
    finally:
        db.execute("RELEASE samples")
    meta = {"work": group["work"], "batch": group["batch"]}
    ident = record(db, mid, "sample", cmd.model_dump() | {"members": members, **meta}, source)
    if group["channel"] != mid:
        record(
            db,
            group["channel"],
            "sample_card",
            {**meta, "goal": mid, "sample": ident, "instruction": cmd.instruction, "members": members},
            source,
        )
    return ident


def dispatch(store, db, mid, cmd, source, *, channel=None, operator=False):
    _, spec = mission(db, mid)
    group = cooperation.plan(db, mid, source, channel, batch=cmd.op == "sample")
    if isinstance(cmd, s.Dispatch) and cmd.resume:
        prior = cooperation.assignment(db, cmd.resume)
        if prior:
            if cooperation.owner(db, prior["work"])[1] != group["channel"]:
                raise ValueError("任务已移交，请从接手的对话发起追问。")
            group.update(work=prior["work"], depth=prior["depth"], parent=cmd.resume)
    if cmd.grouping_review and source != "human":
        raise ValueError("只有操作者可以发起语义归类。")
    if cmd.op == "sample" and cmd.routes and source != "human":
        raise ValueError("只有操作者可以逐项分配采样模型。")
    if cmd.op == "sample" or cmd.kind == "agent":
        once = routing.request(db, group["turn"])
        rules = dispatch_rules(db, mid, spec, group["channel"], once)
        if not routing.resolve(cmd, rules, operator=source == "human" or operator):
            return routing.pending(db, mid, cmd, source, group["channel"])
    if cmd.op == "sample":
        return sample(store, db, mid, cmd, source, group, rules)
    return queue(store, db, mid, cmd, source, group=group)


def assign(store, db, mid, cmd):
    body = scoped(db, mid, cmd.decision, "decision")
    if (
        not body.get("assignment")
        or db.execute(
            "SELECT 1 FROM journal WHERE kind='reply' AND json_extract(body,'$.target')=?", (cmd.decision,)
        ).fetchone()
    ):
        raise ValueError("这项分工已经处理或不存在。")
    task = None
    state = mission(db, mid)[0]
    if state["state"] == "waiting" and state["reason"] == "等待指定子任务工具":
        set_state(db, mid, "active", "已处理分工")
    if cmd.route:
        req = s.parse_command.validate_python(body["assignment"])
        if req.op == "sample":
            req.providers = [cmd.route.provider]
        else:
            req.provider = cmd.route.provider
        req.model = cmd.route.model
        req.effort = cmd.route.effort
        parent = find(db, "journal", cmd.decision)["source"]
        task = dispatch(store, db, mid, req, parent, channel=body["channel"], operator=True)
        if cmd.remember:
            record(db, body["channel"], "direction", {body["role"]: cmd.route.model_dump(exclude={"locked"})})
    reply = record(
        db,
        mid,
        "reply",
        s.Reply(
            target=cmd.decision,
            state="accepted" if task else "deferred",
            text="已指派" if task else "暂不派发",
            results=[task] if task else [],
        ).model_dump(),
    )
    if (
        state["state"] == "waiting"
        and state["reason"] == "等待指定子任务工具"
        and (task or routing.outstanding(db, mid=mid))
    ):
        set_state(
            db, mid, "waiting", "等待指定子任务工具" if routing.outstanding(db, mid=mid) else "等待任务完成"
        )
    return task or reply


def handoff(store, db, mid, cmd, *, automatic=False):
    previous = find(db, "tasks", cmd.task)
    if (
        previous["mission"] != mid
        or previous["kind"] == "run"
        or previous["state"] not in ("failed", "done", "cancelled", "interrupted")
    ):
        raise ValueError("Hand off a confirmed, inactive agent task in this mission")
    m, spec = mission(db, mid)
    if not automatic and m["state"] not in ("active", "paused"):
        raise ValueError("Activate or pause this mission before handing off")
    req = s.Dispatch.model_validate_json(previous["request"])
    if req.edit and not previous["final_revision"]:
        raise ValueError("No verified edit snapshot. Inspect the checkout before creating another task")
    lead = previous["kind"] == "lead"
    if lead and any(
        row[0] in OPEN
        for row in db.execute("SELECT state FROM tasks WHERE mission=? AND kind='lead'", (mid,))
    ):
        raise ValueError("A lead is already assigned")
    req.resume = None
    req.expected_prompt = ""
    req.provider = cmd.provider
    req.model = cmd.model
    req.effort = cmd.effort
    req.instruction = cmd.instruction
    if not lead:
        routing.resolve(req, routing.policy(db, spec, mid), operator=True)
    if db.execute(
        "SELECT 1 FROM journal WHERE kind='handoff' AND json_extract(body,'$.previous')=?", (cmd.task,)
    ).fetchone():
        raise ValueError("这个任务已移交，请查看接手任务。")
    new_id = queue(store, db, mid, req, previous["id"], lead=lead, recovery=True)
    if lead:
        spec.providers = [cmd.provider] + [p for p in spec.providers if p != cmd.provider]
        if cmd.model:
            if cmd.provider == "agy" and cmd.model != spec.models.get(cmd.provider):
                spec.efforts.pop(cmd.provider, None)
            spec.models[cmd.provider] = cmd.model
        if cmd.effort:
            spec.efforts[cmd.provider] = cmd.effort
        db.execute("UPDATE missions SET spec=?, idle=0 WHERE id=?", (spec.model_dump_json(), mid))
    record(
        db,
        mid,
        "handoff",
        {
            "previous": cmd.task,
            "task": new_id,
            "provider": cmd.provider,
            "revision": previous["final_revision"],
            "lead": lead,
            "automatic": automatic,
        },
        "system" if automatic else "human",
    )
    return new_id


def control(db, mid, cmd, source):
    m, _ = mission(db, mid)
    if m["state"] == "draft":
        raise ValueError("Drafts cannot be controlled before activation")
    stop_reply = cmd.task and cmd.action in ("stop", "emergency") and m["state"] in TERMINAL
    if (m["state"] in TERMINAL and not stop_reply) or (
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
        for job in db.execute(
            "SELECT * FROM tasks WHERE " + where + " AND state IN ('queued','held')", args
        ).fetchall():
            cooperation.deliver(db, job, "cancelled", "任务已取消")
        db.execute(
            "UPDATE tasks SET state='cancelled',ended=? WHERE " + where + " AND state IN ('queued','held')",
            [time.time(), *args],
        )
        mode = "killing" if cmd.action == "emergency" else "stopping"
        for job in db.execute(
            "SELECT id FROM tasks WHERE "
            + where
            + " AND state IN ('starting','running','stopping','unknown')",
            args,
        ).fetchall():
            record(db, mid, "cancel_request", {"task": job["id"], "state": mode}, source)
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


def ask_lead(store, db, mid, cmd):
    if cmd.focus and not store.get_node(cmd.focus):
        raise ValueError("Unknown project version")
    if cmd.observation:
        from .observations import resolve

        resolve(db, mid, cmd.observation, cmd.focus)
    if cmd.chat_id and cmd.intent not in ("discuss", "suggest"):
        raise ValueError("专属对话只支持讨论和建议。")
    if cmd.intent == "evaluate":
        m, spec = mission(db, mid)
        if m["state"] not in ("active", "waiting", "discussion", "completed") or spec.ideas_only:
            raise ValueError("当前目标暂不能发起评测。")
        if cmd.targets:
            raise ValueError("在评测描述中指定当前目标下的方案即可。")
        if not spec.providers or spec.mode == "manual":
            request = record(db, mid, "lead", cmd.model_dump())
            evaluation.local_request(store, db, mid, request, cmd.text)
            return request
        if db.execute(
            "SELECT 1 FROM tasks WHERE mission=? AND kind='lead' AND state IN "
            "('queued','held','starting','running','stopping','killing','unknown')", (mid,)
        ).fetchone():
            raise ValueError("请等当前 Lead 任务结束再提交评测要求。")
    if cmd.after_completion:
        m, spec = mission(db, mid)
        if m["state"] not in CHAT_ONLY or cmd.intent == "execute" or not spec.providers:
            raise ValueError("已完成的探索仅支持使用原模型工具讨论和征求建议。")
    if cmd.intent == "execute" and any(not item["node"] for item in pending_blockers(db, mid)):
        raise ValueError("Resolve blocking decisions before asking the Lead to execute")
    if cmd.targets:
        known = {node.id for node in store.load_nodes()}
        for target in cmd.targets:
            if (
                target not in known
                and not db.execute(
                    "SELECT 1 FROM journal WHERE id=? UNION ALL SELECT 1 FROM tasks WHERE id=?",
                    (target, target),
                ).fetchone()
            ):
                raise ValueError(f"Unknown project reference: {target}")
    body = cmd.model_dump(exclude_none=True)
    if cmd.intent in ("discuss", "suggest"):
        _, spec = mission(db, mid)
        if db.execute("SELECT 1 FROM tasks WHERE mission=? AND kind='lead' AND state='unknown'", (mid,)).fetchone():
            raise ValueError("上一条消息的执行状态未知，请先核对任务记录。")
        channel = dialogues.by_channel(db, mid)
        if channel and channel["archived"]:
            raise ValueError("先恢复对话再发消息。")
        if cmd.thread:
            thread = dialogues.get(db, cmd.thread)
            if thread["channel"] != mid or thread["archived"]:
                raise ValueError("这段对话已变更，请重新选择后再发送。")
        chat = goal_chat.status(store, mid, spec)
        if cmd.chat_id:
            goal_chat.check(store, mid, spec, cmd.chat_id)
        if chat and chat["enabled"]:
            if chat.get("native"):
                raise ValueError("原生终端正在使用此会话。退出原生界面后可从工作台继续。")
            if chat["provider"] == "codex":
                body["codex_chat"] = True
            else:
                body.update(chat_id=chat["id"], chat_provider=chat["provider"])
    dialogues.note_references(store, db, mid, cmd.thread, cmd)
    invite = routing.INVITE.match(cmd.text) if cmd.intent == "discuss" else None
    if not invite:
        if directions := routing.remember(db, mid, cmd.text):
            body["routes"] = directions
    else:
        body["invite"] = invite[1]
    ident = record(db, mid, "lead", body)
    if invite:
        tool = routing.provider(invite[1])
        req = s.Dispatch(kind="agent", role=routing.role(invite[2]), instruction=invite[2], node=cmd.focus)
        if tool.startswith("agent-"):
            old = find(db, "tasks", tool)
            if old["mission"] != mid or old["kind"] != "agent" or old["state"] != "done":
                raise ValueError("请 @ 当前对话中已完成的子任务。")
            prior = s.Dispatch.model_validate_json(old["request"])
            if prior.edit or prior.context == "fresh":
                raise ValueError("独立采样或编辑任务不能通过 @ 恢复。请新建对话后接手。")
            req = prior.model_copy(
                update={"instruction": invite[2], "resume": tool, "inputs": [], "after": [], "expected_prompt": ""}
            )
        else:
            req.provider = tool
        dispatch(store, db, mid, req, ident, channel=mid, operator=True)
        return ident
    request = s.Dispatch(kind="agent", instruction=cmd.text, inputs=[ident])
    queue(store, db, mid, request, ident, lead=True, follow_up=cmd.after_completion)
    return ident


def lead_request(db, job):
    if job["kind"] != "lead":
        return None
    row = db.execute(
        "SELECT id,body FROM journal WHERE id=? AND mission=? AND kind='lead'",
        (job["origin"], job["mission"]),
    ).fetchone()
    if row:
        return {"id": row["id"], **json.loads(row["body"])}
    return None


def protocol_body(store, db, mid, cmd):
    raw = cmd.model_dump()
    if cmd.command:
        batches.validate_params(cmd.params)
        if not any(cmd.command in t.commands and cmd.evaluator in t.evaluators
                   for t in access_for(store).targets.values()):
            raise ValueError("没有同时授权此命令和评测器的运行目标。")
    if cmd.supersedes:
        scoped(db, mid, cmd.supersedes, "protocol")
    raw["evaluators"] = {
        k: evaluator_version(store, t.evaluators[cmd.evaluator])
        for k, t in access_for(store).targets.items()
        if cmd.evaluator in t.evaluators
    }
    if cmd.evaluator and not raw["evaluators"]:
        raise ValueError("Evaluator must be approved locally")
    return raw


def apply_evaluation(store, db, mid, source, request, answer):
    # This path is available only for a user-requested evaluation turn.
    if answer.get("actions"):
        raise ValueError("评测请求不能派发任务或执行通用操作。")
    plan = answer.get("evaluation")
    registration = answer.get("protocol")
    if plan and registration:
        raise ValueError("每次评测只登记一种实现。")
    if registration:
        cmd = s.Protocol.model_validate(registration)
        if not cmd.command or cmd.supersedes:
            raise ValueError("新评测必须使用已授权的命令和评测器，原版本保持不变。")
        raw = protocol_body(store, db, mid, cmd)
        ident = record(db, mid, "protocol", raw | {"request": request}, source)
        summary = f"已登记“{cmd.name}”，待运行验证。没有启动新任务。"
        record(db, mid, "evaluation", {"request": request, "protocols": [ident], "summary": summary}, source)
        return summary
    if plan:
        spec = evaluation.Evaluation.model_validate(plan)
        return evaluation.evaluate(store, db, mid, request, spec, source)
    return "评测未执行。" + str(answer.get("summary") or "需要补充评测要求。")[:1200]


def apply(store, db, mid, cmd, source="human", request_id=None, *, channel=None):
    raw = cmd.model_dump()
    if isinstance(cmd, (s.Dispatch, s.Sample)):
        for field in ("role", "constraints", "method", "expected_prompt", "routes", "confirmations",
                      "grouping_review", "inplace", "output_dir"):
            if field not in cmd.model_fields_set:
                raw.pop(field, None)
        for route in raw.get("routes", []):
            if route["inputs"] is None:
                route.pop("inputs")
    if channel:
        raw["return_to"] = channel
    if isinstance(cmd, s.Idea):
        for field in ("assumptions", "falsifier", "difference"):
            if field not in cmd.model_fields_set:
                raw.pop(field)
    if isinstance(cmd, s.Argument) and not cmd.suggested_mechanism:
        raw.pop("suggested_mechanism")
    if isinstance(cmd, s.Regroup):
        for field in ("undo", "proposal"):
            if not raw[field]:
                raw.pop(field)
    if isinstance(cmd, s.Fork) and not cmd.combine:
        raw.pop("combine")
    if isinstance(cmd, s.Lead) and not cmd.thread:
        raw.pop("thread")
    if isinstance(cmd, s.Lead) and not cmd.focus:
        raw.pop("focus")
    if isinstance(cmd, s.Lead) and not cmd.observation:
        raw.pop("observation")
    if isinstance(cmd, s.Lead) and not cmd.chat_id:
        raw.pop("chat_id")
    if isinstance(cmd, s.Change):
        if cmd.limits:
            raw["limits"] = cmd.limits.model_dump(exclude_unset=True)
        if cmd.scope is None:
            raw.pop("scope")
        else:
            raw["scope"] = cmd.scope.model_dump(exclude_unset=True)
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
    if dialogues.hidden(mid) and (
        isinstance(cmd, s.NextRound)
        or (
            isinstance(cmd, s.Change)
            and (
                not cmd.model_fields_set <= {"op", "reason", "providers", "models", "efforts"}
                or cmd.providers == []
            )
        )
    ):
        raise ValueError("项目对话只设置 Lead。请在具体目标中设置预算和派发任务。")
    if (
        m["state"] == "discussion"
        and not (isinstance(cmd, s.Control) and cmd.task and cmd.action in ("stop", "emergency"))
        and cmd.op
        not in (
            "change",
            "lead",
            "message",
            "protocol",
            "next_round",
            "assign",
            "takeover",
            "argument",
            "verification",
            "regroup",
            "native_result",
        )
        and not (cmd.op in ("dispatch", "sample", "idea", "decision") and source != "human")
        and not (
            isinstance(cmd, s.Sample)
            or (isinstance(cmd, s.Dispatch) and cmd.kind == "agent" and not cmd.edit)
        )
        and not (source == "human" and cmd.op in ("fork", "checkpoint", "idea", "memory", "feedback"))
    ):
        raise ValueError("请先启动一轮运行。")
    if m["state"] == "draft" and cmd.op != "change":
        raise ValueError("Start the draft before submitting work")
    if source == "native":
        if cmd.op not in (
            "message",
            "idea",
            "argument",
            "verification",
            "native_result",
            "dispatch",
            "sample",
        ):
            raise ValueError("此命令需要操作者直接执行。")
    elif source == "coding-agent":
        if not isinstance(cmd, s.Message):
            raise ValueError("External discussion accepts notes only")
    elif source != "human":
        task = find(db, "tasks", source)
        valid = {
            "idea",
            "memory",
            "message",
            "decision",
            "score",
            "argument",
            "verification",
            "native_result",
        }
        if task["kind"] == "lead":
            valid |= {"dispatch", "sample", "fork", "reply", "verdict"}
        elif task["kind"] == "agent" and (assignment := cooperation.assignment(db, source)):
            req = s.Dispatch.model_validate_json(task["request"])
            if assignment.get("card"):
                if not isinstance(cmd, s.Idea) or cmd.replaces or cmd.status != "open":
                    raise ValueError("本次抽卡只接受一个新想法。")
                if db.execute("SELECT 1 FROM journal WHERE kind='idea' AND source=?", (source,)).fetchone():
                    raise ValueError("这个视角已经提交了想法。")
                cmd.sources = req.inputs
                raw["sources"] = req.inputs
            elif req.grouping_review:
                if not (
                    isinstance(cmd, s.Argument) and cmd.kind == "claim"
                    and not (cmd.node or cmd.protocol or cmd.target)
                    and 2 <= len(cmd.evidence) == len(set(cmd.evidence)) and set(cmd.evidence) <= set(req.inputs)
                ):
                    raise ValueError("语义归类只能针对所选想法提交 claim 建议。")
            elif req.context != "fresh":
                valid |= {"dispatch", "sample"}
            if isinstance(cmd, s.Dispatch) and (cmd.kind == "run" or (cmd.edit and not req.edit)):
                raise ValueError("子任务不能扩大执行权限。")
        if spec.ideas_only:
            valid.discard("verdict")
        linked = (
            channel
            and task["mission"] == channel
            and dialogues.hidden(channel)
            and task["kind"] == "lead"
            and cmd.op in ("dispatch", "sample")
        )
        if cmd.op not in valid or (task["mission"] != mid and not linked):
            raise ValueError("Out of scope for this agent")
        if isinstance(cmd, s.Memory) and (cmd.scope == "global" or cmd.kind == "constraint" or cmd.replaces):
            raise ValueError("Only the operator can set constraints or revise existing memory")
    node = getattr(cmd, "node", None)
    if node and cmd.op != "fork" and not store.get_node(node):
        raise ValueError("Unknown node")
    if isinstance(cmd, s.Message):
        for target in cmd.targets:
            if target.startswith(("agent-", "run-", "lead-")):
                job = db.execute("SELECT mission FROM tasks WHERE id=?", (target,)).fetchone()
                if job and job["mission"] != mid:
                    raise ValueError("不能向其他目标的任务留言。")
    if isinstance(cmd, s.Idea) and cmd.sources:
        for ref in cmd.sources:
            source_row = find(db, "journal", ref)
            if source_row["kind"] in ("observation", "message"):
                public = scoped(db, mid, ref)
                if source_row["kind"] == "message" and public.get("targets"):
                    raise ValueError("想法来源只能引用公开证据。")
                continue
            if source_row["kind"] not in (
                "idea",
                "argument",
                "verification",
                "artifact",
                "score",
                "verdict",
                "memory",
                "feedback",
                "checkpoint",
                "fork",
                "protocol",
            ):
                raise ValueError("想法来源只能引用公开证据。")
    if isinstance(cmd, s.NextRound):
        if (
            m["state"] not in ("completed", "stopped", "discussion")
            or spec.mode == "manual"
        ):
            raise ValueError("只有闲置目标才能开始下一轮。")
        if db.execute(
            "SELECT 1 FROM tasks WHERE mission=? AND state IN ('queued','held','running','starting','stopping','killing','unknown')",
            (mid,),
        ).fetchone():
            raise ValueError("请等在途任务结束，或先核实未知任务。")
        if (
            cmd.limits.gpus > spec.limits.gpus
            or cmd.limits.gpu_hours != spec.limits.gpu_hours
            or cmd.limits.cost_usd != spec.limits.cost_usd
        ):
            raise ValueError("下一轮沿用当前设备和费用授权。")
        spec.limits = cmd.limits
        spec.budget_text = None
        validate_spec(store, spec)
        check_scope(store, db, spec.scope)
        db.execute(
            "UPDATE missions SET state='active',spec=?,reason='',idle=0,wake=NULL WHERE id=?",
            (spec.model_dump_json(), mid),
        )
        ident = record(db, mid, "round", raw)
        if spec.providers:
            ask_lead(store, db, mid, s.Lead(intent="execute", text=cmd.instruction))
    elif isinstance(cmd, s.Lead):
        ident = ask_lead(store, db, mid, cmd)
    elif isinstance(cmd, s.NativeResult):
        for ref in cmd.evidence:
            exploration.entry(
                db, mid, ref, "score", "artifact", "verification", "idea", "argument", "fork", "verdict"
            )
        ident = record(db, mid, cmd.op, raw | {"mode": "native", "self_reported": True}, source)
    elif isinstance(cmd, (s.Argument, s.Verification, s.Regroup)):
        ident = exploration.register(store, db, mid, cmd, source)
    elif isinstance(cmd, s.Checkpoint):
        ident = batches.register(store, db, mid, cmd, source)
    elif isinstance(cmd, s.Batch):
        ident = batches.submit(store, db, mid, cmd, source, queue)
    elif isinstance(cmd, (s.Dispatch, s.Sample)):
        ident = dispatch(store, db, mid, cmd, source, channel=channel)
    elif isinstance(cmd, s.Assign):
        ident = assign(store, db, mid, cmd)
    elif isinstance(cmd, s.Takeover):
        ident = cooperation.takeover(db, mid, cmd)
    elif isinstance(cmd, s.Handoff):
        ident = handoff(store, db, mid, cmd)
    elif isinstance(cmd, s.Control):
        ident = control(db, mid, cmd, source)
    elif isinstance(cmd, s.Change):
        delta = cmd.model_dump(exclude_none=True, exclude={"reason", "op", "wake_after"})
        if cmd.budget_text and cmd.limits:
            raise ValueError("Supply budget_text or limits, not both")
        if cmd.budget_text:
            created = None if spec.draft or m["state"]=="discussion" else m["round_started"]
            delta["limits"] = budget.resolve(cmd.budget_text, spec.limits, created=created).model_dump()
            raw["limits"] = delta["limits"]
        elif cmd.limits:
            # A partial edit must not reset an existing GPU-hour or spending cap.
            delta["limits"] = spec.limits.model_dump() | cmd.limits.model_dump(exclude_unset=True)
            delta["budget_text"] = None
            raw["limits"] = delta["limits"]
        if cmd.scope is not None:
            delta["scope"] = spec.scope.model_dump() | raw["scope"]
        updated = s.Start.model_validate(spec.model_dump() | delta)
        if cmd.scope is not None:
            check_scope(store, db, updated.scope)
        if "limits" in delta:
            for is_run, cap in ((True, updated.limits.runs), (False, updated.limits.turns)):
                used = allocated_count(db, mid, is_run)
                if cap is not None and used > cap:
                    raise ValueError(
                        f"{used} matching tasks already allocated. Cancel waiting work before reducing the cap."
                    )
            jobs = tasks(db, mid)
            reserved = sum(len(t["devices"]) for t in jobs if t["ended"] is None)
            if reserved > updated.limits.gpus:
                raise ValueError("Stop excess GPU jobs before reducing the device count")
            totals = gpu_budget(jobs, m["round_started"], time.time())
            if (updated.limits.gpu_hours is not None and
                    totals["committed_seconds"] > updated.limits.gpu_hours * 3600):
                raise ValueError("GPU-hour limit below spent and reserved time")
            if updated.limits.cost_usd is not None:
                if totals["committed_usd"] is None:
                    raise ValueError("存在未记录单价的 GPU 任务，无法核实本轮费用。")
                if totals["committed_usd"] > updated.limits.cost_usd:
                    raise ValueError("费用上限低于本轮已用与预留的 GPU 费用。")
        if not spec.draft:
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
        if node in nodes:
            raise ValueError("Fork ID already exists. Choose a new node ID.")
        if cmd.parent and cmd.parent not in nodes:
            raise ValueError("Unknown parent node. Choose an existing node ID.")
        if not set(cmd.contributions) <= nodes:
            raise ValueError("Unknown contribution node. Put idea IDs in fork.idea, not in contributions.")
        if cmd.revision:
            base = find(db, "tasks", cmd.revision)
            if base["node"] != cmd.parent or not base["final_revision"]:
                raise ValueError("Expected a saved parent run")
        if cmd.combine:
            from .workspace import combine

            raw["combined_revision"] = combine(store, db, mid, cmd)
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
            raw = protocol_body(store, db, mid, cmd)
        if isinstance(cmd, s.Feedback) and cmd.kind == "correction":
            if not cmd.targets:
                raise ValueError("Reference the feedback being corrected")
            for ref in cmd.targets:
                if find(db, "journal", ref)["kind"] != "feedback":
                    raise ValueError("Expected a feedback ID")
        if isinstance(cmd, s.Memory) and source != "human" and cmd.kind == "preference":
            feedback = [find(db, "journal", ref) for ref in cmd.evidence]
            if not feedback or any(e["kind"] != "feedback" or e["source"] != "human" for e in feedback):
                raise ValueError("A preference must cite real feedback")
            for item in feedback:
                choice = json.loads(item["body"])
                if choice["scope"] == "once" or (
                    choice["scope"] == "branch" and cmd.node not in choice["targets"]
                ):
                    raise ValueError("A preference cannot expand the scope of a user's feedback")
            raw["provisional"] = True
        if isinstance(cmd, s.Reply):
            body = scoped(db, mid, cmd.target)
            if body.get("assignment"):
                raise ValueError("请使用分工选项指派或暂缓这项任务。")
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
