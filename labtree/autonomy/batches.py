"""Expand a reviewed experiment group into ordinary, budgeted run tasks."""

from __future__ import annotations

import hashlib
import itertools
import json
import math
import shutil
import time

from . import workspace
from .evidence import allocated_count, artifact, digest, evaluator_version
from .resources import price_block
from .schema import Dispatch
from .storage import access_for, find, history, mission, record, tasks
from .workspace import MODEL_FILE

MAX_CELLS = 256
RESERVED = {
    "seed",
    "input_version",
    "input_file",
    "benchmark",
    "dataset",
    "dataset_version",
    "split",
}


def fingerprint(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False).encode()
    ).hexdigest()


def validate_params(*sources):
    params = {}
    for values in sources:
        overlap = values.keys() & (params.keys() | RESERVED)
        if overlap:
            raise ValueError("参数重复或占用保留字段：" + "、".join(sorted(overlap)))
        params.update(values)
    return params


def variants(cmd):
    count = (
        len(cmd.checkpoints or cmd.nodes) * max(1, len(cmd.protocols)) * len(cmd.seeds)
    )
    count *= len(cmd.cases) or math.prod(map(len, cmd.axes.values()))
    if count > MAX_CELLS:
        raise ValueError(
            f"计划展开为 {count} 项，单批最多 {MAX_CELLS} 项，请分批提交。"
        )
    cases = cmd.cases or [
        dict(zip(cmd.axes, row, strict=True))
        for row in itertools.product(*cmd.axes.values())
    ]
    return [validate_params(cmd.params, case) for case in cases]


def registered(db, mid, ident, kind):
    row = find(db, "journal", ident)
    if row["mission"] != mid or row["kind"] != kind:
        raise ValueError("请选择当前目标中的输入版本和评测协议。")
    return json.loads(row["body"])


def register(store, db, mid, cmd, source):
    validate_params(cmd.params)
    body = cmd.model_dump()
    if cmd.artifact:
        data = registered(db, mid, cmd.artifact, "artifact")
        if data.get("node") and data["node"] != cmd.node:
            raise ValueError("成果和方案不匹配。")
        artifact(store, db, cmd.artifact)
        body.update(sha256=data["sha256"], size=data["size"], run=data["run"])
    if any(
        e["body"]["node"] == cmd.node and e["body"]["version"] == cmd.version
        for e in history(db, mid, "checkpoint")
    ):
        raise ValueError("方案下已有这个输入版本，请使用新的版本标识。")
    return record(db, mid, "checkpoint", body, source)


def source_tag(store):
    """Read-only. Include tracked changes but do not stage or create Git refs during preview."""
    root = store.root
    if workspace.git_root(root):
        head = workspace.git(root, "rev-parse", "HEAD")
        diff = workspace.git(
            root,
            "diff",
            "--binary",
            "--no-ext-diff",
            "--no-textconv",
            "HEAD",
            "--",
            ".",
            ":(exclude).labtree",
            ":(exclude).env*",
            ":(exclude).venv",
            ":(exclude).preview",
        )
        return fingerprint([head, diff])
    return workspace.files_revision(root)


def command_tag(store, target, command):
    return fingerprint(
        [
            target.host,
            target.datasets,
            evaluator_version(store, target.commands[command]),
        ]
    )


def prior_attempts(db, mid):
    # Automatic recovery continues the same cell. A lost SSH response is never a free slot.
    events = history(db, mid)
    children = {
        e["body"]["previous"]: e["body"]["task"]
        for e in events
        if e["kind"] == "recovery"
    }
    jobs = {task["id"]: task for task in tasks(db, mid)}
    scores, outputs, prior, active = {}, {}, {}, {}
    for event in events:
        b = event["body"]
        if event["kind"] == "score" and b["origin"] == "program":
            scores[b["run"], b["protocol"]] = event["id"]
        elif event["kind"] == "artifact" and event["source"] == b["run"]:
            outputs.setdefault(b["run"], []).append(event["id"])
        elif event["kind"] == "batch":
            for member in b["members"]:
                run = member["task"]
                while True:
                    prior.setdefault(member["key"], []).append(run)
                    if jobs[run]["state"] in (
                        "queued",
                        "held",
                        "starting",
                        "running",
                        "stopping",
                        "killing",
                        "unknown",
                    ):
                        active[member["slot"]] = run
                    if run not in children:
                        break
                    run = children[run]
    return jobs, prior, active, scores, outputs


def preview(store, db, mid, cmd):
    combinations = variants(cmd)
    m, spec = mission(db, mid)
    target = access_for(store).targets.get(cmd.target)
    if not target:
        raise ValueError("未授权该运行目标。")
    nodes = {n.id: n for n in store.load_nodes()}
    sources = [(None, {"node": node}) for node in cmd.nodes]
    for ident in cmd.checkpoints:
        cp = registered(db, mid, ident, "checkpoint")
        if cp.get("artifact"):
            artifact(store, db, cp["artifact"], preview=True)
        sources.append((ident, cp))
    protocols = []
    for ident in cmd.protocols:
        proto = registered(db, mid, ident, "protocol")
        if not proto.get("command") or not proto.get("evaluator"):
            raise ValueError("评测协议没有可执行命令，请登记一个新版本。")
        evaluator = target.evaluators.get(proto["evaluator"])
        if not evaluator or evaluator_version(store, evaluator) != proto[
            "evaluators"
        ].get(cmd.target):
            raise ValueError("评测器未授权或版本已变更，请重新登记协议。")
        protocols.append((ident, proto))
    if not protocols:
        protocols.append((None, {"command": cmd.command}))
    commands = {proto["command"] for _, proto in protocols}
    if not commands <= target.commands.keys():
        raise ValueError("所选机器未授权计划中的命令。")
    tags = {name: command_tag(store, target, name) for name in commands}
    jobs, prior, active, scores, outputs = prior_attempts(db, mid)
    cells, seen = [], set()
    local = None
    for checkpoint, cp in sources:
        node = cp["node"]
        if node not in nodes:
            raise ValueError("方案节点已不存在。")
        base = workspace.branch_source(db, node)
        if not base and not local:
            local = source_tag(store)
        code = base["final_revision"] if base else local
        for (pid, proto), variant, seed in itertools.product(
            protocols, combinations, cmd.seeds
        ):
            params = validate_params(
                cp.get("params", {}), proto.get("params", {}), variant
            )
            params["seed"] = seed
            inputs = []
            if checkpoint:
                params["input_version"] = cp["version"]
                inputs.append(checkpoint)
                if cp.get("artifact"):
                    params["input_file"] = MODEL_FILE
                    inputs.append(cp["artifact"])
            if pid:
                params.update(
                    benchmark=proto["name"],
                    dataset=proto["dataset"],
                    dataset_version=proto["dataset_version"],
                    split=proto["split"],
                )
            command = proto["command"]
            slot = fingerprint([node, checkpoint, pid, command, params])
            key = fingerprint([slot, tags[command], code, cmd.target, cmd.gpus])
            if key in seen:
                raise ValueError("计划包含相同的参数组合，请去重。")
            seen.add(key)
            attempts = prior.get(key, [])
            run = active.get(slot) or (attempts[-1] if attempts else None)
            if run and run not in attempts:
                attempts = [*attempts, run]
            state = jobs[run]["state"] if run else "missing"
            score = None
            # A failed forced rerun does not erase an earlier verified measurement.
            if slot not in active:
                for previous in reversed(attempts):
                    if jobs[previous]["state"] != "done":
                        continue
                    if previous == run:
                        state = "invalid"
                    if pid and (previous, pid) not in scores:
                        continue
                    try:
                        for file_id in outputs.get(previous, []):
                            artifact(store, db, file_id, preview=True)
                    except (ValueError, OSError):
                        continue
                    run, state, score = previous, "done", scores.get((previous, pid))
                    break
            cells.append(
                {
                    "key": key,
                    "slot": slot,
                    "node": node,
                    "checkpoint": checkpoint,
                    "protocol": pid,
                    "command": command,
                    "params": params,
                    "inputs": inputs,
                    "seed": seed,
                    "variant": variant,
                    "code": code,
                    "command_tag": tags[command],
                    "task": run,
                    "attempts": attempts,
                    "state": state,
                    "score": score if state == "done" else None,
                    "eligible": state
                    in ("missing", "invalid", "failed", "cancelled", "interrupted")
                    or (state == "done" and cmd.force),
                }
            )
    selected = set(cmd.only) if cmd.only is not None else seen
    if not selected <= seen:
        raise ValueError("计划输入已有变化，请刷新预览。")
    count = sum(c["key"] in selected and c["eligible"] for c in cells)
    cap = spec.limits.runs
    remaining = None if cap is None else max(0, cap - allocated_count(db, mid, True))
    over_budget = False
    blocked = ""
    if m["state"] != "active" or spec.mode == "manual" or spec.ideas_only:
        blocked = "当前目标未开放执行，请在简报中启动可执行的一轮。"
    elif spec.limits.deadline(m["round_started"]) <= time.time():
        blocked = "本轮已到期。"
    elif cmd.gpus > min(spec.limits.gpus, len(target.schedulable)):
        blocked = "所需 GPU 超过本轮或机器授权。"
    elif cmd.gpus and price_block(spec.limits, target):
        blocked = price_block(spec.limits, target)
    elif remaining is not None and count > remaining:
        over_budget = True
        blocked = f"本轮还可派发 {remaining} 次实验，请减少选择或调整预算。"
    # Selection can be narrowed after preview. A changed task/result/input requires review.
    price = target.hourly_rate if cmd.gpus else 0
    cap = spec.limits.task_seconds
    choices = [x for x in (cap, cmd.timeout) if x is not None]
    duration = min(choices) if choices else None
    full = fingerprint(
        [
            mid,
            m["round_started"],
            cmd.target,
            cmd.gpus,
            cmd.timeout,
            cmd.force,
            price,
            duration,
            cells,
        ]
    )
    plan_id = full if cmd.only is None else fingerprint([full, sorted(selected)])
    return {
        "plan_id": plan_id,
        "cells": cells,
        "count": count,
        "remaining": remaining,
        "hourly_rate": price,
        "gpu_hours_per_run": (cmd.gpus * duration / 3600) if duration is not None else (0 if not cmd.gpus else None),
        "blocked": blocked,
        "over_budget": over_budget,
    }


def submit(store, db, mid, cmd, source, enqueue):
    plan = preview(store, db, mid, cmd.model_copy(update={"only": None}))
    full = plan["plan_id"]
    chosen = set(cmd.only) if cmd.only is not None else None
    reviewed = {full}
    if chosen is not None:
        if not chosen <= {c["key"] for c in plan["cells"]}:
            raise ValueError("选中的运行已变更，请重新预览。")
        reviewed.add(fingerprint([full, sorted(chosen)]))
    if cmd.plan_id not in reviewed:
        raise ValueError("计划或运行状态已变更，请重新预览后确认。")
    count = sum(
        c["eligible"] and (chosen is None or c["key"] in chosen) for c in plan["cells"]
    )
    if plan["blocked"] and not (plan["over_budget"] and count <= plan["remaining"]):
        raise ValueError(plan["blocked"])
    if not count:
        raise ValueError("没有可派发的运行。已完成和在途任务不会重复启动。")
    members = []
    for cell in plan["cells"]:
        if not cell["eligible"] or (chosen is not None and cell["key"] not in chosen):
            continue
        request = Dispatch(
            kind="run",
            node=cell["node"],
            command=cell["command"],
            protocol=cell["protocol"],
            instruction=f"{cmd.name} · {cell['command']} · seed {cell['seed']}",
            target=cmd.target,
            gpus=cmd.gpus,
            timeout=cmd.timeout,
            inputs=cell["inputs"],
            params=cell["params"],
        )
        task = enqueue(store, db, mid, request, source)
        members.append(
            {
                k: cell[k]
                for k in (
                    "key",
                    "slot",
                    "checkpoint",
                    "protocol",
                    "seed",
                    "variant",
                    "node",
                    "code",
                    "command_tag",
                )
            }
            | {"task": task}
        )
    return record(
        db,
        mid,
        "batch",
        cmd.model_dump(exclude={"only"}) | {"members": members},
        source,
    )


def check_inputs(store, db, task, req, target, cwd, base):
    """Bind the code, command and model bytes actually used to the confirmed plan."""
    if task["kind"] != "run":
        return
    original = task
    while (original["origin"] or "").startswith("run-"):
        previous = find(db, "tasks", original["origin"])
        if previous["mission"] != task["mission"] or previous["state"] != "interrupted":
            raise ValueError("Invalid recovery source")
        original = previous
    member = db.execute(
        "SELECT item.value FROM journal j, json_each(j.body, '$.members') item "
        "WHERE j.kind='batch' AND j.mission=? AND json_extract(item.value,'$.task')=? LIMIT 1",
        (task["mission"], original["id"]),
    ).fetchone()
    if member:
        expected = json.loads(member[0])
        # A recovery reopens the exact, previously checked checkout via workspace.prepare.
        if original["id"] == task["id"]:
            code = base["final_revision"] if base else source_tag(store)
            if expected["code"] != code:
                raise ValueError("执行前代码发生变化，请重新预览。")
        if expected["command_tag"] != command_tag(store, target, req.command):
            raise ValueError("执行前代码或命令发生变化，请重新预览。")
    if req.params.get("input_file") == MODEL_FILE and len(req.inputs) == 2:
        cp = registered(db, task["mission"], req.inputs[0], "checkpoint")
        if cp.get("artifact") != req.inputs[1] or cp["node"] != req.node:
            raise ValueError("检查点与方案不匹配。")
        src = artifact(store, db, req.inputs[1])
        dest = cwd / MODEL_FILE
        if dest.exists() or dest.is_symlink():
            raise ValueError("模型输入路径已占用。")
        with src.open("rb") as inp, dest.open("xb") as out:
            shutil.copyfileobj(inp, out)
        if digest(dest) != cp["sha256"]:
            raise ValueError("模型输入版本已变化。")
