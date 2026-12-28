"""Command line entry points with the same validated actions as the API."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from functools import wraps
from pathlib import Path

import click

from labtree.store import LabTreeStore, find_repo_root

from . import (
    agents,
    batches,
    cooperation,
    dialogues,
    drawing,
    evidence,
    exploration,
    insights,
    intro,
    live,
    observations,
    profiles,
    progress,
    resources,
    routing,
    scheduler,
    service,
)
from .schema import (
    Access,
    Batch,
    BudgetPreview,
    Change,
    Control,
    Dispatch,
    Message,
    ProjectRouting,
    Start,
    parse_command,
)
from .storage import access_for, authorize, database, encode, find, key as new_key, operator, record
from .storage import mission as load_mission


def command(fn):
    @click.pass_context
    @wraps(fn)
    def wrapper(ctx, *args, **kwargs):
        store = LabTreeStore(ctx.obj["repo"] or find_repo_root())
        try:
            value = fn(store, *args, **kwargs)
            if value is not None:
                click.echo(
                    value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, indent=2)
                )
        except (ValueError, KeyError, OSError) as exc:
            raise click.ClickException(str(exc)) from exc

    return wrapper


def read_json(value):
    return json.loads(Path(value[1:]).read_text() if value.startswith("@") else value)


@click.group("autonomy", help="Opt in a project and inspect operator permissions.")
def group():
    pass


@group.command("enable")
@click.option("--policy", type=click.Path(path_type=Path, exists=True, dir_okay=False))
@click.option("--native-agent/--restricted", default=None, help="Trust the configured agents with native shell and file access for this project.")
@command
def enable(store, policy, native_agent):
    """Authorize exactly this project. Default permissions grant no providers or commands."""
    if policy:
        access = Access.model_validate_json(policy.read_text())
    elif (operator(store) / "access.json").exists():
        if native_agent is None:
            return "Already enabled. Supply --policy to replace the allowlist."
        access = access_for(store)
    else:
        access = Access()
    if native_agent is not None:
        access.native_agent = native_agent
    authorize(store, access)
    return f"Enabled {store.root}. No jobs started."


@group.command("login")
@click.argument("provider", type=click.Choice(["codex", "claude", "agy"]))
@click.option("--status", is_flag=True, help="Check sign-in without starting an interactive login.")
@click.option("--profile", type=click.Choice(["local", "isolated"]), help="Use this agy login for this LabTree home after a successful check.")
@command
def login(store, provider, status, profile):
    """Sign in or check the CLI login without opening a model session."""
    if profile and provider != "agy":
        raise ValueError("--profile applies only to agy")
    if provider not in access_for(store).providers:
        raise ValueError("Choose an authorized provider")
    args = {
        "codex": ["codex", "login", "status"] if status else ["codex", "login"],
        "claude": ["claude", "auth", "status" if status else "login"],
        "agy": ["agy", "login", "--status"] if status else ["agy", "login"],
    }
    env = profiles.environment(provider, agy_local=profile == "local" if profile else None)
    result = subprocess.run(args[provider], env=env, check=False)
    if result.returncode:
        raise click.ClickException(f"Check the LabTree login with labtree autonomy login {provider}")
    if profile:
        profiles.set_local_agy(profile == "local")
        return f"LabTree agy profile: {profile}"


@group.command("token")
@command
def token(store):
    """Show the local API bearer token. Keep it out of prompts and source control."""
    access_for(store)
    return (operator(store) / "token").read_text()


@group.command("policy")
@command
def policy(store):
    return access_for(store).model_dump()


@group.command("serve")
@click.option("--port", type=click.IntRange(1, 65535), default=8876, show_default=True)
@command
def serve(store, port):
    """Local API only, no project switching, no implicit worker."""
    import uvicorn

    from .api import isolated_app

    uvicorn.run(isolated_app(store), host="127.0.0.1", port=port, log_level="warning")


@group.command("follow")
@click.argument("source", type=click.Path(exists=True, file_okay=False, path_type=Path))
@click.option("--through", type=click.IntRange(min=0), help="Verified number of source events already imported.")
@command
def follow(store, source, through):
    """Follow a previously imported project's records without updating the source."""
    from labtree.legacy import follow_source

    follow_source(store, source, through)
    return "Following project records read-only."


@click.command("context")
@click.option("--thread", help="Select a stable conversation ID to obtain its current bound CLI.")
@click.option("--visible", is_flag=True, help="Also return the current view under the legacy observation key.")
@command
def project_context(store, thread, visible):
    """Show goals, active work and worker assignments without importing a chat or calling a model."""
    return intro.context(store, thread=thread, visible=visible)


@click.command("view")
@command
def project_view(store):
    """Read the current browser view without saving it or starting a model."""
    if os.getenv("LABTREE_TASK"):
        raise ValueError("任务已有指定的上下文，请使用本轮提供的材料。")
    with database(store, write=False) as db:
        item = observations.shared_view(store, db, os.getenv("LABTREE_GOAL"))
    return {"view": item, "guidance": observations.GUIDANCE} if item else {"view": None}


@click.command("progress")
@click.option("--goal", envvar="LABTREE_GOAL")
@click.option("--version")
@command
def project_progress(store, goal, version):
    """Inspect current project, linked versions, measurements and managed activity."""
    with database(store, write=False) as db:
        return progress.overview(store, db, goal, version=version)


@click.command("inspect")
@click.argument("observation", required=False)
@click.option("--thread", help="Read the latest selection in the current segment of this conversation.")
@click.option("--visible", is_flag=True, help="Current view from a linked local workbench. Never substitutes an old observation.")
@command
def inspect_selection(store, observation, thread, visible):
    """Read a frozen workbench selection without starting a model."""
    with database(store, write=False) as db:
        bound = os.getenv("LABTREE_GOAL")
        if visible:
            channel = dialogues.get(db, thread)["channel"] if thread else bound
            if observation or (bound and channel != bound):
                raise ValueError("请指定当前 --thread，查看画面时不要传观察 ID。")
            return observations.shared_view(store, db, channel) or {"observation": None}
        return observations.read(db, observation, thread=thread, bound=bound)


@click.command("observe")
@click.argument("payload", required=False, default="-")
@click.option("--thread", help="Active conversation. Defaults to the bound LabTree channel.")
@click.option("--key", help="Retry key for exactly one snapshot.")
@command
def share_selection(store, payload, thread, key):
    """Post a public observation from JSON, @file or stdin. Does not invoke a model."""
    item = observations.Observation.model_validate(json.load(sys.stdin) if payload == "-" else read_json(payload))
    bound = os.getenv("LABTREE_GOAL")
    with database(store) as db:
        if not thread and bound:
            thread = (dialogues.by_channel(db, bound) or {}).get("id", bound)
        if not thread:
            raise ValueError("请指定 --thread 对话 ID。")
        mid = dialogues.get(db, thread)["channel"]
        if bound and bound != mid:
            raise ValueError("请使用当前绑定的对话。")
        request = observations.Capture(thread=thread, item=item)
        return {"id": observations.capture(store, db, mid, request, key), "channel": mid}


@click.command("evidence")
@click.argument("ident")
@command
def inspect_evidence(store, ident):
    """Read one public evidence entry. Excludes private notes, provider sessions and file contents."""
    from .observations import resolve

    with database(store, write=False) as db:
        row = find(db, "journal", ident)
        bound = os.getenv("LABTREE_GOAL")
        if bound and row["mission"] != bound and row["mission"] not in (dialogues.by_channel(db, bound) or {}).get("goals", []):
            raise ValueError("此证据不属于当前对话或关联目标。")
        if row["kind"] == "observation" and (not bound or bound == row["mission"]):
            return resolve(db, row["mission"], ident)
        if row["kind"] not in ("idea", "argument", "verification", "artifact", "score", "verdict", "memory",
                               "checkpoint", "protocol", "feedback", "result", "decision", "reply", "fork"):
            raise ValueError("请指定一条公开项目证据。")
        item = agents.references(db, {}, [ident])[0]
        return {**item, "source": row["source"], "created": row["created"]}


@click.command("recall")
@click.argument("query")
@click.option("--scope", type=click.Choice(["project","global"]), default="project", show_default=True)
@click.option("--version")
@click.option("--limit", type=click.IntRange(1, 30), default=8)
@command
def recall_memory(store, query, scope, version, limit):
    """Find applicable, non-withdrawn memories and their sources, without a model call."""
    if version and not store.get_node(version):
        raise ValueError("Unknown project version")
    words = insights.terms(query)
    with database(store, write=False) as db:
        matches = []
        for item in agents.memories(store, db):
            if item.get("scope", "project") != scope or (version and item.get("node") not in (None, version)):
                continue
            common = words & insights.terms(item["text"] + " " + item.get("applies", ""))
            if common:
                matches.append((len(common), bool(version and item.get("node") == version), len(matches), item))
        return {"scope": scope, "matches": [m[-1] for m in sorted(matches, reverse=True)[:limit]]}


@click.command("curves")
@click.argument("node")
@click.option("--run", "runs", multiple=True, help="An exact series ID or unambiguous arm. Repeat to compare.")
@click.option("--metric", help="Only include this metric key.")
@click.option("--steps", help="Inclusive step range A:B or one step.")
@click.option("--seed", help="Only individual runs with this seed.")
@click.option("--raw", is_flag=True, help="Use unrounded JSONL values before display scaling.")
@click.option("--last", type=click.IntRange(1, 1000), help="Last N points per metric (default 10 unless --steps).")
@command
def inspect_curves(store, node, runs, metric, steps, seed, raw, last):
    """Read unsmoothed measurements by version, series and step."""
    from .curve_inspection import inspect_curves

    return inspect_curves(store, node, runs, metric, steps, seed, raw, last)


@click.command("compare")
@click.argument("run_a")
@click.argument("run_b")
@click.option("--version", help="Required when more than one version contains both runs.")
@click.option("--diff-only", is_flag=True, help="Hide matching conditions and results.")
@command
def compare_runs(store, run_a, run_b, version, diff_only):
    """Compare two recorded runs without launching a job or exposing commands."""
    from .curve_inspection import compare

    return compare(store, run_a, run_b, version, diff_only)


@group.command("reconnect")
@click.argument("task")
@command
def reconnect(store, task):
    """Reattach to an unknown remote job without repeating its launch."""
    return {"pid": scheduler.reconnect(store, task).pid}


@group.command("context")
@click.argument("task")
@command
def context(store, task):
    with database(store, write=False) as db:
        row = find(db, "tasks", task)
        return row["context"] or agents.prompt(store, db, row)


@group.command("chat")
@click.argument("mission")
@click.option("--link", help="Require an existing linked conversation.")
@click.option("--native", is_flag=True, help="Resume in the original terminal UI after the first turn.")
@click.option("--observation", help="An observation in this channel to share with the next prompt.")
@command
def chat(store, mission, link, native, observation):
    """Open the current goal's Claude Code or Antigravity ACP discussion."""
    from . import terminal_chat

    terminal_chat.run(store, mission, link, native=native, observation=observation)


@group.command("attach")
@click.argument("mission")
@click.option("--after", type=click.IntRange(min=0), help="Only return updates after this cursor.")
@click.option("--post", help="Share one discussion note. Use - to read it from stdin.")
@click.option("--key", help="Idempotency key for retrying the same note.")
@command
def attach(store, mission, after, post, key):
    """Read an exploration in your coding agent, or post a note without launching a job."""
    if os.getenv("LABTREE_GOAL") and os.getenv("LABTREE_GOAL") != mission:
        raise ValueError("请使用当前绑定的对话。")
    if (post is None and key is not None) or (post is not None and after is not None):
        raise ValueError("Use --after to read, or --post with an optional --key to write")
    if post == "-":
        post = sys.stdin.read()
    with database(store, write=post is not None) as db:
        if post is None:
            return evidence.discussion(db, mission, after)
        ident = service.apply(
            store, db, mission, Message(text=post), source="coding-agent",
            request_id=f"coding-agent:{key}" if key else None,
        )
        return {"mission": mission, "id": ident, "source": "coding-agent"}


@group.command("budget")
@click.argument("text")
@click.option("--mission")
@command
def budget(store, text, mission):
    """Preview explicit limits without creating or editing a mission."""
    with database(store, write=False) as db:
        return service.proposed_budget(db, text, mission)


@group.command("plan")
@click.argument("mission")
@click.argument("payload")
@command
def plan(store, mission, payload):
    """Preview an experiment group without starting a task."""
    with database(store, write=False) as db:
        return batches.preview(store, db, mission, Batch.model_validate(read_json(payload)))


@group.command("schema")
@command
def schema(store):
    return {
        "observation": observations.Capture.model_json_schema(),
        "visible": observations.Visible.model_json_schema(),
        "active_view": observations.ActiveView.model_json_schema(),
        "start": Start.model_json_schema(),
        "budget_preview": BudgetPreview.model_json_schema(),
        "actions": parse_command.json_schema(),
        "policy": Access.model_json_schema(),
        "conversation": dialogues.Edit.model_json_schema(),
        "routing": ProjectRouting.model_json_schema(),
        "draw": drawing.DrawSpec.model_json_schema(),
    }


@click.command()
@click.argument("goal")
@click.option("--mode", type=click.Choice(["manual", "assisted", "autonomous"]))
@click.option("--provider", multiple=True, type=click.Choice(["codex", "claude", "agy"]))
@click.option("--options", help="Start settings as JSON or @filename.")
@click.option("--budget", "budget_text", help="Explicit limits, e.g. 2h, 4 agents, 12 runs.")
@click.option("--ideas-only", is_flag=True)
@click.option("--draft", is_flag=True, help="Save without scheduling work or starting the budget clock.")
@click.option("--background", is_flag=True, help="Also start the project worker.")
@command
def explore(store, goal, mode, provider, options, ideas_only, background, budget_text, draft):
    """Start a mission and print its ID."""
    data = read_json(options) if options else {}
    if budget_text:
        data["budget_text"] = budget_text
    if provider:
        data["providers"] = list(provider)
    elif "providers" not in data and (mode or data.get("mode", "assisted")) != "manual":
        access = access_for(store)
        if access.native_agent and access.providers:
            data["providers"] = list(access.providers)
    if mode:
        data["mode"] = mode
    if ideas_only:
        data["ideas_only"] = True
    if draft:
        data["draft"] = True
    spec = Start.model_validate(dict(data, goal=goal))
    if spec.draft and background:
        raise ValueError("Drafts cannot start a worker")
    with database(store) as db:
        ident = service.start(store, db, spec)
    click.echo(ident)
    if background and spec.mode != "manual":
        scheduler.background(store)


@group.command("start")
@click.argument("mission")
@command
def start(store, mission):
    """Start a draft or ensure a worker is present for an active mission."""
    with database(store) as db:
        needs_worker = service.activate(store, db, mission)
    status = scheduler.ensure_worker(store) if needs_worker else scheduler.worker_status(store)
    return {"id": mission, "worker": status}


def _start_assignment(store, db, goal, cmd, *, local_run=False):
    if not access_for(store).native_agent:
        raise ValueError("此项目未启用本机 Agent 完整权限。")
    if dialogues.hidden(goal):
        if local_run and cmd.kind == "run":
            return
        raise ValueError("请指定目标，项目对话没有实验预算。")
    row, spec = load_mission(db, goal)
    if row["state"] == "discussion" and spec.mode == "assisted":
        # The CLI invocation is itself the dispatch. No second Lead is needed.
        service.validate_spec(store, spec)
        service.check_scope(store, db, spec.scope)
        db.execute("UPDATE missions SET state='active' WHERE id=?", (goal,))
        record(db, goal, "round", {"instruction": cmd.instruction, "limits": spec.limits.model_dump()})


def caller(db, goal):
    task = os.getenv("LABTREE_TASK")
    bound = os.getenv("LABTREE_GOAL")
    if not task and not bound:
        return "human", None
    if not task:
        load_mission(db, bound)
        linked = dialogues.by_channel(db, bound)
        if goal != bound and (
            not dialogues.hidden(bound) or (linked and linked["goals"] and goal not in linked["goals"])
        ):
            raise ValueError("只能在当前对话关联的目标中派发。")
        return "native", bound
    origin = find(db, "tasks", task)
    channel = origin["mission"]
    if bound != channel or origin["state"] != "running":
        raise ValueError("任务已结束或不属于这个项目。")
    if channel != goal:
        linked = dialogues.by_channel(db, channel)
        if (
            not dialogues.hidden(channel)
            or origin["kind"] != "lead"
            or (linked and linked["goals"] and goal not in linked["goals"])
        ):
            raise ValueError("只能在当前对话关联的目标中派发。")
    return task, channel


def submit_work(store, db, goal, cmd, key, *, thread=None, start=False):
    source, channel = caller(db, goal)
    if thread:
        target = dialogues.get(db, thread)
        if target["archived"] or (channel and channel != target["channel"]):
            raise ValueError("这条对话已归档或切换，请重新选择。")
        channel = target["channel"]
    replay = (
        key
        and db.execute("SELECT 1 FROM receipts WHERE mission=? AND request_id=?", (goal, key)).fetchone()
    )
    if start and not replay:
        _start_assignment(store, db, goal, cmd)
    ident = service.apply(store, db, goal, cmd, source, request_id=key, channel=channel)
    return ident, not replay and not ident.startswith("decision-")


@click.command()
@click.argument("mission")
@click.argument("payload")
@click.option("--key", help="Idempotency key for retrying a write.")
@click.option("--start", is_flag=True, help="Dispatch or sample directly on a trusted goal, and ensure its worker is running.")
@command
def action(store, mission, payload, key, start):
    """Apply one validated action, supplied as JSON or @filename."""
    cmd = parse_command.validate_python(read_json(payload))
    if start and cmd.op not in ("dispatch", "sample"):
        raise ValueError("--start 只适用于 dispatch 和 sample。")
    if start or os.getenv("LABTREE_TASK") or os.getenv("LABTREE_GOAL"):
        with database(store) as db:
            ident, queued = submit_work(store, db, mission, cmd, key, start=start)
        if start and queued:
            scheduler.ensure_worker(store)
        return ident
    return scheduler.submit_action(store, mission, cmd, key)


@click.command()
@click.argument("instruction")
@click.option("--goal", envvar="LABTREE_GOAL", required=True)
@click.option("--thread", help="Conversation to receive results, defaults to the caller.")
@click.option("--role", type=click.Choice(list(routing.NAMES)), default="any")
@click.option("--provider", type=click.Choice(["codex", "claude", "agy"]))
@click.option("--model", default="")
@click.option("--effort", default="")
@click.option("--context", type=click.Choice(["fresh", "focused", "informed", "review"]),
              help="Default review for reviewers and rebuttals, informed otherwise.")
@click.option("--node")
@click.option("--input", "inputs", multiple=True, help="Public evidence ID, repeatable.")
@click.option("--key", help="Use the same key to retry an assignment without repeating it.")
@click.option(
    "--wait", type=click.IntRange(1, 3600), help="Wait up to N seconds. A timeout leaves work running."
)
@command
def delegate(
    store, instruction, goal, thread, role, provider, model, effort, context, node, inputs, key, wait
):
    """Delegate a named role with a durable return address, without starting another Lead."""
    cmd = Dispatch(
        kind="agent",
        role=role,
        instruction=instruction,
        node=node,
        inputs=list(inputs),
        **({"context": context} if context else {}),
        provider=provider,
        model=model,
        effort=effort,
    )
    if not access_for(store).native_agent:
        raise ValueError("此项目未启用本机 Agent 完整权限。")
    bound = os.getenv("LABTREE_GOAL")
    task = os.getenv("LABTREE_TASK")
    with database(store) as db:
        if bound:
            linked = dialogues.by_channel(db, bound)
            thread = thread or (linked["id"] if linked else bound)
            if dialogues.hidden(bound) and bound == goal and linked and linked["goals"]:
                if len(linked["goals"]) > 1:
                    raise ValueError("请用 --goal 指定一个目标。")
                goal = linked["goals"][0]
        if dialogues.hidden(goal) and (goal != bound or (task and find(db, "tasks", task)["kind"] != "lead")):
            raise ValueError("请在当前对话中由负责人委派。")
        if wait and task:
            _, spec = load_mission(db, goal)
            if (spec.limits.parallel or 64) <= db.execute(
                "SELECT count(*) FROM tasks WHERE mission=? AND state IN ('starting','running','unknown')",
                (goal,),
            ).fetchone()[0]:
                raise ValueError("没有空余并行名额，请异步委派并用 inbox 查看回执。")
        ident, queued = submit_work(store, db, goal, cmd, key, thread=thread)
    if queued:
        scheduler.ensure_worker(store)
    deadline = time.monotonic() + (wait or 0)
    while True:
        with database(store, write=False) as db:
            if ident.startswith("decision-"):
                return {
                    "decision": ident,
                    "state": "needs_route",
                    "question": service.scoped(db, goal, ident)["text"],
                }
            meta = cooperation.assignment(db, ident)
            row = find(db, "tasks", ident)
            result = {
                "task": ident,
                "work": meta["work"],
                "goal": goal,
                "state": row["state"],
                "provider": meta["provider"],
            }
            if row["state"] not in ("starting", "running", "queued"):
                return result | {"summary": row["summary"]}
        if time.monotonic() >= deadline:
            return result
        time.sleep(0.25)


def _open_goals(db):
    return [
        mid for (mid,) in db.execute("SELECT id FROM missions WHERE state IN ('active','discussion')")
        if not dialogues.hidden(mid)
    ]


def ask_goal(db, goal, thread):
    if goal:
        if dialogues.hidden(goal):
            raise ValueError("请用 --goal 指定一个目标。")
        return goal
    if thread and (not dialogues.hidden(thread["channel"]) or not thread["goals"]):
        return thread["channel"]
    opened = [mid for mid in _open_goals(db) if not thread or mid in thread["goals"]]
    if not opened:
        raise ValueError("没有开放的目标，请先创建或启动一个目标。")
    if len(opened) > 1:
        raise ValueError("有多个开放的目标，请用 --goal 指定一个。")
    return opened[0]


@click.command()
@click.argument("instruction")
@click.option("--to", "provider", type=click.Choice(["codex", "claude", "agy"]))
@click.option("--role", type=click.Choice(["review", "rebut", "explore", "verify", "implement", "any"]),
              default="review", show_default=True)
@click.option("--model", default="")
@click.option("--effort", default="")
@click.option("--blind", is_flag=True, help="Use only the instruction, without project history.")
@click.option("--view", is_flag=True, help="Freeze the current browser view as review evidence.")
@click.option("--input", "inputs", multiple=True, help="Public evidence ID, repeatable.")
@click.option("--version", "node")
@click.option("--edit", is_flag=True, help="Edit an isolated workspace for --version.")
@click.option("--goal")
@click.option("--key", help="Reuse this key and the same request to collect the original answer.")
@click.option("--wait", type=click.IntRange(0, 3600), default=180, show_default=True)
@command
def ask(store, instruction, provider, role, model, effort, blind, view, inputs, node, edit, goal, key, wait):
    """Ask a permitted worker and return its answer and public evidence."""
    if not access_for(store).native_agent or os.getenv("LABTREE_TASK"):
        raise ValueError("请从已启用本机 Agent 完整权限的原生会话调用 ask。")
    edit = edit or (role == "implement" and bool(node))
    if blind and (view or inputs or edit):
        raise ValueError("--blind 不能与 --view、--input 或编辑任务一起使用。")
    if edit and (not node or view):
        raise ValueError("编辑任务需要 --version，不能与只读的 --view 一起使用。")
    context = "informed" if edit else "fresh" if blind else "review" if view else None
    cmd = Dispatch(
        kind="agent", instruction=instruction, role=role, provider=provider, model=model, effort=effort,
        node=node, edit=edit, inputs=list(inputs),
        **({"context": context} if context else {}),
    )
    receipt = "ask:" + (key or new_key("request"))
    with database(store) as db:
        thread = intro.conversation(db)
        goal = ask_goal(db, goal, thread)
        source, channel = caller(db, goal)
        # Replay the original capture even when the tab has since changed or closed.
        request = encode([channel, cmd.model_dump(), view])
        prior = db.execute(
            "SELECT command,result FROM receipts WHERE mission=? AND request_id=?", (goal, receipt)
        ).fetchone()
        if prior:
            if prior["command"] != request:
                raise ValueError("该 --key 已用于其他请求。")
            ident = prior["result"]
        else:
            if view:
                cmd.inputs.append(observations.capture_view(store, db, goal, thread))
            if edit:
                state, spec = load_mission(db, goal)
                if state["state"] == "discussion" and spec.limits.turns is not None and (
                    evidence.allocated_count(db, goal, False) >= spec.limits.turns
                ):
                    raise ValueError("Run or turn budget exhausted")
                _start_assignment(store, db, goal, cmd)
            ident = service.ask(store, db, goal, cmd, source, channel)
            db.execute("INSERT INTO receipts VALUES(?,?,?,?)", (goal, receipt, request, ident))
    if not prior:
        scheduler.ensure_worker(store)
    deadline = time.monotonic() + wait
    while True:
        with database(store, write=False) as db:
            job = find(db, "tasks", ident)
            pending = job["state"] in service.OPEN
            remaining = deadline - time.monotonic()
            if not pending or remaining <= 0:
                req = json.loads(job["request"])
                return {
                    "task": ident, "goal": goal, "state": job["state"],
                    "provider": job["provider"] or req["provider"], "model": req["model"],
                    "role": req["role"], "summary": job["summary"],
                    "evidence": cooperation.evidence_ids(db, ident), "pending": pending,
                }
        time.sleep(min(0.25, remaining))


@click.command()
@click.argument("instruction", required=False)
@click.option("--spec", help="Card recipe as JSON, a JSON file path, or - for stdin.")
@click.option("--count", "-n", type=click.IntRange(1, 64), help="Number of draws (default 3, or the length of cards).")
@click.option("--lens", "lenses", multiple=True, help="Independent perspective, repeatable.")
@click.option("--view", help="Use this turn's observation ID, or 'visible' from a linked native session. Omit for a blind draw.")
@click.option("--goal", help="Only needed when several goals are linked.")
@click.option("--key", help="Unique batch ID. Defaults to the current managed turn. Reuse on retry.")
@click.option("--wait", type=click.IntRange(0, 3600), default=180, show_default=True)
@command
def draw(store, instruction, spec, count, lenses, view, goal, key, wait):
    """Draw independent proposals and return their public results in dispatch order."""
    recipe = None
    if spec is not None:
        if spec == "-":
            spec = sys.stdin.read()
        elif not spec.lstrip().startswith(("{", "[")):
            spec = Path(spec).read_text(encoding="utf-8")
        recipe = drawing.DrawSpec.model_validate_json(spec)
        if lenses or (count and count != len(recipe.cards)):
            raise ValueError("使用 --spec 时请在 cards 中设置数量和视角。")
        count = len(recipe.cards)
    elif not instruction:
        raise click.UsageError("请提供抽卡题目或 --spec。")
    if not access_for(store).native_agent:
        raise ValueError("请在已启用本机 Agent 的项目中抽卡。")
    with database(store) as db:
        channel = os.getenv("LABTREE_GOAL") or goal
        if not channel:
            goal = ask_goal(db, goal, None)
            channel = goal
        else:
            goal = drawing.destination(db, channel, goal)
        source, _ = caller(db, goal)
        question = {}
        if source not in ("native", "human"):
            task = find(db, "tasks", source)
            question = service.lead_request(db, task)
            if not question or question["intent"] != "discuss":
                raise ValueError("只有当前对话负责人可以发起抽卡。")
            if key is None:
                key = source
            # A waiting Lead must never hold the only slot needed by its own workers.
            if channel == goal and load_mission(db, goal)[1].limits.parallel == 1:
                wait = 0
            if task["deadline"]:
                wait = max(0, min(wait, task["deadline"] - time.time() - 15))
        if not key:
            if source == "human":
                key = new_key("draw")
            else:
                raise ValueError("请为本次抽卡提供一个唯一的 --key。")
        ident, created = drawing.submit(
            store, db, channel, source, goal, question, instruction=instruction, count=count or 3,
            lenses=lenses, view=view, key=key, recipe=recipe,
        )
    if created:
        scheduler.ensure_worker(store)
    return drawing.collect(store, channel, ident, wait)


@click.command()
@click.argument("thread", required=False)
@click.option("--after", type=click.IntRange(0), default=0)
@click.option("--work", help="Filter by registered work ID.")
@command
def inbox(store, thread, after, work):
    """Read public receipts in sequence. Keep the returned cursor to poll incrementally."""
    with database(store, write=False) as db:
        channel = dialogues.get(db, thread)["channel"] if thread else os.getenv("LABTREE_GOAL")
        if not channel:
            raise ValueError("请指定对话。")
        if os.getenv("LABTREE_TASK"):
            _, origin = caller(db, channel)
            if channel != origin:
                raise ValueError("只能读取当前对话的回执。")
        items = cooperation.inbox(db, channel, after)
        return {
            "cursor": items[-1]["seq"] if items else after,
            "items": [e for e in items if not work or e["body"]["work"] == work],
            "work": [g for g in cooperation.groups(db, channel) if not work or g["id"] == work],
        }


@click.command("run")
@click.option("--goal", envvar="LABTREE_GOAL", default=None, help="Defaults to the sole open goal or project chat.")
@click.option("--version", "--node", "version", required=True, help="Version/node ID to associate with this run.")
@click.option("--label", help="Public task description.")
@click.option("--out", "output_dir", default="", help="Workspace-relative output directory to expose live images/files.")
@click.option("--inplace/--isolated", default=False,
              help="Run directly in the project workspace instead of an isolated checkout (requires native_agent).")
@click.option("--wait", is_flag=True, default=False, help="Wait for the run to finish and return exit status and output tail.")
@click.option("--timeout", type=click.IntRange(min=1))
@click.option("--gpus", default=0, type=click.IntRange(min=0))
@click.argument("argv", nargs=-1, type=click.UNPROCESSED, required=True)
@command
def run_local(store, goal, version, label, output_dir, inplace, wait, timeout, gpus, argv):
    """Queue a supervised local job. Pass the exact command after -- without shell expansion."""
    cmd = Dispatch(kind="run", node=version, target="local", instruction=label or Path(argv[0]).name,
                   timeout=timeout, gpus=gpus, output_dir=output_dir, inplace=inplace)
    with database(store) as db:
        if not goal:
            opened = _open_goals(db)
            goal = opened[0] if len(opened) == 1 else service.project_chat(store, db)
        source, channel = caller(db, goal)
        if channel and source != "native" and find(db, "tasks", source)["kind"] != "lead":
            raise ValueError("只有负责人可以发起本机命令。")
        _start_assignment(store, db, goal, cmd, local_run=True)
        ident = service.queue(
            store,
            db,
            goal,
            cmd,
            source if channel else "local",
            local_args=argv,
            group=cooperation.plan(db, goal, source, channel),
        )
    status = scheduler.ensure_worker(store)
    if wait:
        while True:
            with database(store, write=False) as db:
                row = find(db, "tasks", ident)
            if row["state"] in ("done", "failed", "cancelled", "interrupted", "unknown"):
                return {
                    "task": ident, "state": row["state"], "exit_code": row["exit_code"],
                    "summary": row["summary"], "tail": live.read_run(store, row)["lines"],
                }
            time.sleep(0.5)
    return {"task": ident, "worker": status}


@click.command("mode")
@click.argument("target_mode", type=click.Choice(["manual", "assisted", "autonomous"]))
@click.option("--goal", envvar="LABTREE_GOAL", default=None, help="Goal ID to switch (auto-selects sole open goal).")
@click.option("--reason", default="User switched execution mode", help="Short reason recorded in the mission journal.")
@command
def set_mode(store, target_mode, goal, reason):
    """Switch a goal between manual, assisted, and autonomous mode."""
    with database(store) as db:
        mid = goal
        if not mid or dialogues.hidden(mid):
            opened = [
                g["id"]
                for g in evidence.mission_index(db)
                if g["state"] in ("active", "waiting", "discussion", "paused", "draft")
            ]
            if len(opened) == 1:
                mid = opened[0]
            elif not opened:
                raise ValueError(
                    "当前只有项目对话，尚无独立目标。请先用 "
                    f'labtree explore "<目标>" --mode {target_mode} --background 创建目标。'
                )
            else:
                raise ValueError("存在多个进行中的目标，请用 --goal 指定。")
        row, _ = load_mission(db, mid)
        service.apply(store, db, mid, Change(mode=target_mode, reason=reason))
        if target_mode == "autonomous":
            if row["state"] == "draft":
                service.activate(store, db, mid)
            elif row["state"] == "discussion":
                _, updated_spec = load_mission(db, mid)
                db.execute("UPDATE missions SET state='active' WHERE id=?", (mid,))
                record(db, mid, "round", {"instruction": reason, "limits": updated_spec.limits.model_dump()})
            elif row["state"] == "paused":
                service.apply(store, db, mid, Control(action="resume"))
        updated, spec = load_mission(db, mid)
    worker = scheduler.ensure_worker(store) if target_mode == "autonomous" else scheduler.worker_status(store)
    return {"goal": mid, "mode": spec.mode, "state": updated["state"], "worker": worker}


@click.command()
@click.option("--once", is_flag=True)
@click.option("--background", is_flag=True)
@command
def worker(store, once, background):
    """Run the project queue. A lock prevents competing supervisors."""
    if background:
        return {"pid": scheduler.background(store).pid}
    scheduler.worker(store, once)


@click.command()
@click.argument("mission", required=False)
@command
def missions(store, mission):
    with database(store, write=False) as db:
        if mission:
            state = evidence.overview(db, mission)
            exploration.annotate(store, db, state)
            state["work"] = cooperation.groups(db, mission, goal=True)
            return state
        return evidence.mission_index(db)


@click.command()
@click.argument("mission")
@click.option("--node")
@click.option("--since", type=float, default=0.0)
@click.option("--until", type=float)
@command
def report(store, mission, node, since, until):
    with database(store, write=False) as db:
        return evidence.report(store, db, mission, node, since, until)


def show(name):
    @click.command(name)
    @click.argument("mission")
    @command
    def view(store, mission):
        with database(store, write=False) as db:
            state = evidence.overview(db, mission)
            if name in ("runs", "agents"):
                return [i for i in state["tasks"] if (i["kind"] == "run") == (name == "runs")]
            if name == "insights":
                exploration.annotate(store, db, state)
                return insights.strategies(state) | {"preferences": insights.choices(db, lead=True)}
            if name == "resources":
                return {"usage": state["usage"], "leases": resources.resources()}
            if name == "memory":
                return list(agents.memories(store, db))
            return state[name]

    return view


def toggle(name):
    @click.command(name)
    @click.argument("mission", required=False)
    @click.option("--node")
    @click.option("--task")
    @click.option(
        "--all", "project", is_flag=True, help="Pause, drain or stop every active mission in this project."
    )
    @command
    def change(store, mission, node, task, project):
        with database(store) as db:
            if project:
                if mission or node or task or name not in ("pause", "stop", "emergency", "drain"):
                    raise ValueError("Use --all alone with pause, stop, drain or emergency")
                mids = [
                    r[0]
                    for r in db.execute(
                        "SELECT id FROM missions WHERE state NOT IN ('draft','discussion','completed','stopped','stopping')"
                    )
                ]
                return {mid: service.apply(store, db, mid, Control(action=name)) for mid in mids}
            if not mission:
                raise ValueError("Specify a mission ID")
            return service.apply(store, db, mission, Control(action=name, node=node, task=task))

    return change


@click.command("talk")
@click.argument("thread", required=False)
@click.option("--change", help='A conversation operation, e.g. {"action":"new","title":"Review"}.')
@click.option("--send", help="Send a message in the selected conversation.")
@click.option("--key", help="Idempotency key for the change or message.")
@command
def talk(store, thread, change, send, key):
    """List the project's conversations or read one. Messages alone may start a model."""
    if (change or send is not None) and (os.getenv("LABTREE_TASK") or os.getenv("LABTREE_GOAL")):
        raise ValueError("请通过 delegate 提交子任务。对话管理由用户操作。")
    if change and send is not None:
        raise ValueError("一次只提交一个操作。")
    if send and send.strip() in ("/clear", "/compact", "/new"):
        operation = send.strip()[1:]
        if operation == "new":
            thread = None
        change = json.dumps({"action": operation})
    with database(store, write=bool(change)) as db:
        if change:
            result = dialogues.update(
                store, db, thread, dialogues.Edit.model_validate(read_json(change)), key
            )
            return {"id": result["id"], "channel": result["channel"]}
        if not thread:
            if send is not None:
                raise ValueError("请指定对话。")
            return dialogues.index(db)
        view = dialogues.snapshot(store, db, thread)
        if send is None:
            return view["earlier"] + [
                e for e in view["events"] if e["kind"] in (*dialogues.PUBLIC, "separator")
            ]
    from .schema import Lead

    current = view["mission"]
    return scheduler.submit_action(
        store,
        current["id"],
        Lead(
            thread=thread, intent="discuss", text=send, after_completion=current["state"] in service.CHAT_ONLY
        ),
        key,
    )


def install(main):
    for cmd in (
        group,
        talk,
        ask,
        delegate,
        draw,
        inbox,
        action,
        explore,
        set_mode,
        worker,
        missions,
        report,
        project_context,
        project_view,
        project_progress,
        inspect_curves,
        compare_runs,
        inspect_selection,
        share_selection,
        inspect_evidence,
        recall_memory,
        run_local,
    ):
        main.add_command(cmd)
    for name in ("agents", "runs", "ideas", "memory", "resources", "insights"):
        main.add_command(show(name))
    for name in ("pause", "resume", "stop", "drain", "emergency", "finish"):
        main.add_command(toggle(name))
