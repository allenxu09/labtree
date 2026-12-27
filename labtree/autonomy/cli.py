"""Command line entry points with the same validated actions as the API."""

from __future__ import annotations

import json
import subprocess
import sys
from functools import wraps
from pathlib import Path

import click

from labtree.store import LabTreeStore, find_repo_root

from . import (
    agents,
    batches,
    evidence,
    insights,
    profiles,
    resources,
    scheduler,
    service,
)
from .schema import Access, Batch, BudgetPreview, Control, Message, Start, parse_command
from .storage import access_for, authorize, database, find, operator, rows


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
@command
def enable(store, policy):
    """Authorize exactly this project. Default permissions grant no providers or commands."""
    if not policy and (operator(store) / "access.json").exists():
        return "Already enabled. Supply --policy to replace the allowlist."
    access = Access.model_validate_json(policy.read_text()) if policy else Access()
    authorize(store, access)
    return f"Enabled {store.root}. No jobs started."


@group.command("login")
@click.argument("provider", type=click.Choice(["codex", "claude", "agy"]))
@click.option("--status", is_flag=True, help="Only check the isolated login.")
@command
def login(store, provider, status):
    """Sign into the LabTree CLI profile without opening a model session."""
    if provider not in access_for(store).providers:
        raise ValueError("Choose an authorized provider")
    args = {
        "codex": ["codex", "login", "status"] if status else ["codex", "login"],
        "claude": ["claude", "auth", "status" if status else "login"],
        "agy": ["agy", "login", "--status"] if status else ["agy", "login"],
    }
    result = subprocess.run(args[provider], env=profiles.environment(provider), check=False)
    if result.returncode:
        raise click.ClickException(f"Check the LabTree login with labtree autonomy login {provider}")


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
@command
def chat(store, mission, link, native):
    """Open the current goal's Claude Code or Antigravity ACP discussion."""
    from . import terminal_chat

    terminal_chat.run(store, mission, link, native=native)


@group.command("attach")
@click.argument("mission")
@click.option("--after", type=click.IntRange(min=0), help="Only return updates after this cursor.")
@click.option("--post", help="Share one discussion note. Use - to read it from stdin.")
@click.option("--key", help="Idempotency key for retrying the same note.")
@command
def attach(store, mission, after, post, key):
    """Read an exploration in your coding agent, or post a note without launching a job."""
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
        "start": Start.model_json_schema(),
        "budget_preview": BudgetPreview.model_json_schema(),
        "actions": parse_command.json_schema(),
        "policy": Access.model_json_schema(),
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


@click.command()
@click.argument("mission")
@click.argument("payload")
@click.option("--key", help="Idempotency key for retrying a write.")
@command
def action(store, mission, payload, key):
    """Apply one validated action, supplied as JSON or @filename."""
    cmd = parse_command.validate_python(read_json(payload))
    ident = scheduler.submit_action(store, mission, cmd, key)
    return ident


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
            return evidence.overview(db, mission)
        return list(rows(db.execute("SELECT * FROM missions ORDER BY created DESC")))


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


def install(main):
    for cmd in (group, action, explore, worker, missions, report):
        main.add_command(cmd)
    for name in ("agents", "runs", "ideas", "memory", "resources", "insights"):
        main.add_command(show(name))
    for name in ("pause", "resume", "stop", "drain", "emergency", "finish"):
        main.add_command(toggle(name))
