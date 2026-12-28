"""CLI entry point for labtree."""

from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path

from typing import Any, get_args

import click
import uvicorn

from labtree.autonomy.cli import install as install_autonomy
from labtree.brief import TargetAudience, compile_brief, compile_round, compile_scoped_brief
from labtree.legacy import check_agents_file, check_paths, ensure_writable, managed, metadata, open_project
from labtree.metrics import effective_node_config, resolve_node_metrics
from labtree.models import (
    GpuProbeConfig,
    MetricRow,
    MetricSpec,
    PaperClaim,
    PaperLink,
    ProjectConfig,
    ReviewRole,
    ReviewState,
)
from labtree.paper import inspect_paper
from labtree.probe import GpuProbeRunner
from labtree.registry import register_project
from labtree.server import create_app
from labtree.store import LABTREE_DIR, LabTreeStore, find_repo_root

AGENTS_SNIPPET = """
## LabTree

Use the project's language. Follow the user's goal and explicit constraints. Use the labtree
skill when starting or resuming work here. New native sessions should use its read-only
context script to locate the linked workbench. Bound sessions use the supplied CLI prefix.
Read the assigned goal or node and check outstanding work before dispatching. Use draw for
requested ideas, delegate for a named review, inbox for receipts and debate for decisions.
Never edit .labtree/tree.jsonl or the runtime database by hand.
Look up relevant evidence before repeating previous work. Record changed conditions,
important decisions, results, limitations and next steps. Preserve established method names.
Check allocation, budget and existing jobs before starting compute. A GPU appearing idle
does not grant permission. Only assigned operators may launch or stop owned jobs.
Do not publish, submit externally or overwrite the user's main work without authorization.
""".lstrip()


def _store(repo: Path | None, *, read: bool = False) -> LabTreeStore:
    store = LabTreeStore(repo or find_repo_root())
    try:
        check_paths(store)
        if not read or not managed(store):
            ensure_writable(store)
    except (OSError, ValueError) as exc:
        raise click.ClickException(str(exc)) from exc
    return store


@click.group(help="labtree — Hypothesis evolution tree & context capsule CLI for ML research.")
@click.option("--repo", type=click.Path(path_type=Path), default=None, envvar="LABTREE_REPO", help="Target research repo root.")
@click.pass_context
def main(ctx: click.Context, repo: Path | None) -> None:
    ctx.ensure_object(dict)
    ctx.obj["repo"] = repo
    if repo and os.environ.get("LABTREE_TASK") and ctx.invoked_subcommand in {
        "inspect", "observe", "evidence", "recall", "compare", "draw",
        "progress", "curves", "brief", "status", "metrics", "gpu", "runs", "missions", "action", "run", "agents", "delegate", "inbox",
    }:
        from labtree.autonomy.progress import record_tool

        record_tool(LabTreeStore(repo), ctx.invoked_subcommand)


@main.command("legacy", help="Open an isolated read-only snapshot of an old LabTree project.")
@click.option("--import", "independent", is_flag=True, help="Create a writable independent copy instead.")
@click.pass_context
def cmd_legacy(ctx: click.Context, independent: bool) -> None:
    source = ctx.obj["repo"] or find_repo_root()
    try:
        store = open_project(source, "import" if independent else "readonly")
        cfg = store.load_config()
        register_project(store.root, name=cfg.name, subtitle=cfg.subtitle)
        info = metadata(store)
        click.echo(json.dumps({"path": str(store.root), "legacy": info.model_dump()}, ensure_ascii=False))
    except (OSError, ValueError) as exc:
        raise click.ClickException(str(exc)) from exc


@main.command("init", help="Initialize .labtree/ inside a research repository.")
@click.option("--name", default=None, help="Project display name.")
@click.option("--subtitle", default="", help="Short subtitle (e.g. ICML 2027).")
@click.option("--paper", default=None, help="Path to linked LaTeX paper repository.")
@click.option("--figures", default=None, help="Path to linked figures directory.")
@click.option("--swanlab", default=None, help="SwanLab dashboard URL.")
@click.option("--gpu-cmd", default="", help="Shell command outputting GPU status JSON or text.")
@click.option("--gpu-label", default="Remote GPU", help="Label for GPU radar.")
@click.option("--rsync-cmd", default="", help="Optional shell command to rsync remote results locally.")
@click.option("--with-agents-md", is_flag=True, help="Append labtree protocol snippet to AGENTS.md.")
@click.pass_context
def cmd_init(
    ctx: click.Context,
    name: str | None,
    subtitle: str,
    paper: str | None,
    figures: str | None,
    swanlab: str | None,
    gpu_cmd: str,
    gpu_label: str,
    rsync_cmd: str,
    with_agents_md: bool,
) -> None:
    store = LabTreeStore(ctx.obj["repo"] or find_repo_root())
    cfg = ProjectConfig(
        name=name or store.root.name,
        subtitle=subtitle,
        paper_repo=paper,
        figures_dir=figures,
        swanlab_url=swanlab,
        gpu_probe=GpuProbeConfig(label=gpu_label, command=gpu_cmd, rsync_command=rsync_cmd)
        if gpu_cmd or rsync_cmd
        else None,
    )
    try:
        if with_agents_md:
            check_agents_file(store)
        store.init(cfg)
    except ValueError as exc:
        raise click.ClickException(str(exc)) from exc
    except FileExistsError as exc:
        raise click.ClickException("A .labtree project already exists. Open it without running init.") from exc
    register_project(store.root, name=cfg.name, subtitle=cfg.subtitle)
    click.echo(f"Initialized {store.dir}")

    if with_agents_md:
        agents_path = store.root / "AGENTS.md"
        existing = agents_path.read_text(encoding="utf-8") if agents_path.exists() else ""
        if ".labtree/tree.jsonl" not in existing:
            sep = "\n\n" if existing and not existing.endswith("\n\n") else ""
            agents_path.write_text(existing + sep + AGENTS_SNIPPET, encoding="utf-8")
            click.echo(f"Updated {agents_path}")


@main.command("add", help="Add a new hypothesis / pivot node.")
@click.argument("node_id")
@click.option("--title", required=True, help="Short plain-language title.")
@click.option("--parent", default=None, help="Parent node ID (defaults to current active node if omitted).")
@click.option("--root-node", is_flag=True, help="Explicitly create a root node with no parent.")
@click.option("--status", type=click.Choice(["bet", "kept", "dead", "parked"]), default="bet")
@click.option("--signal", type=click.Choice(["waiting", "good", "bad", "mixed"]), default="waiting")
@click.option("--eta", default="", help="Estimated completion time (e.g. 21:30 UTC+8 · 约45m).")
@click.option("--benchmark", default="", help="Concrete benchmark/dataset name (e.g. MATH-500, SWE-bench).")
@click.option("--model", default="", help="Backbone model name (e.g. Qwen3-8B).")
@click.option("--pass-criteria", default="", help="Pre-agreed 1-sentence pass/fail gate.")
@click.option("--metric-specs", default=None, help="Optional JSON list of node-specific MetricSpec overrides.")
@click.option("--bet", default="", help="What this node is testing (1 sentence).")
@click.option("--verdict", default="", help="Outcome or tombstone reason.")
@click.option("--code-sha", default=None, help="Override experiment repo git SHA.")
@click.option("--paper-sha", default=None, help="Override paper repo git SHA.")
@click.option("--file", "key_files", multiple=True, help="Key file path(s) for this node.")
@click.option("--metrics-source", default=None, help="Path to summary.json / pilot report JSON or runs dir.")
@click.option("--session", "sessions", multiple=True, help="Obelisk session ID(s) to soft-link.")
@click.option("--tag", "tags", multiple=True, help="Optional tags.")
@click.pass_context
def cmd_add(
    ctx: click.Context,
    node_id: str,
    title: str,
    parent: str | None,
    root_node: bool,
    status: str,
    signal: str,
    eta: str,
    benchmark: str,
    model: str,
    pass_criteria: str,
    metric_specs: str | None,
    bet: str,
    verdict: str,
    code_sha: str | None,
    paper_sha: str | None,
    key_files: tuple[str, ...],
    metrics_source: str | None,
    sessions: tuple[str, ...],
    tags: tuple[str, ...],
) -> None:
    store = _store(ctx.obj["repo"])
    resolved_parent = None if root_node else (parent or (store.active_node().id if store.active_node() else None))
    parsed_specs = [MetricSpec.model_validate(s) for s in json.loads(metric_specs)] if metric_specs else None
    node = store.add_node(
        node_id=node_id,
        title=title,
        parent=resolved_parent,
        status=status,  # type: ignore[arg-type]
        signal=signal,  # type: ignore[arg-type]
        eta=eta,
        benchmark=benchmark,
        model=model,
        pass_criteria=pass_criteria,
        bet=bet,
        verdict=verdict,
        code_sha=code_sha,
        paper_sha=paper_sha,
        key_files=list(key_files),
        metrics_source=metrics_source,
        metric_specs=parsed_specs,
        sessions=list(sessions),
        tags=list(tags),
    )
    click.echo(f"Added node {node.id} ({node.status}) parent={node.parent or 'root'}")


@main.command("kill", help="Mark a node dead with a tombstone reason.")
@click.argument("node_id")
@click.option("--why", required=True, help="Plain-language reason why this path died.")
@click.pass_context
def cmd_kill(ctx: click.Context, node_id: str, why: str) -> None:
    store = _store(ctx.obj["repo"])
    node = store.update_node(node_id, status="dead", signal="bad", verdict=why)
    click.echo(f"Marked {node.id} as DEAD: {node.verdict}")


@main.command("signal", help="Set explicit traffic-light signal (good | bad | waiting | mixed) on a node.")
@click.argument("node_id")
@click.argument("signal_val", type=click.Choice(["waiting", "good", "bad", "mixed"]))
@click.option("--why", default=None, help="1-sentence plain verdict explaining this signal.")
@click.option("--eta", default=None, help="Optional ETA string (pass '' to clear).")
@click.pass_context
def cmd_signal(ctx: click.Context, node_id: str, signal_val: str, why: str | None, eta: str | None) -> None:
    store = _store(ctx.obj["repo"])
    node = store.update_node(node_id, signal=signal_val, verdict=why, eta=eta)  # type: ignore[arg-type]
    click.echo(f"Updated signal on {node.id}: {node.signal.upper()}")


@main.command("keep", help="Mark a node kept (verified milestone).")
@click.argument("node_id")
@click.option("--why", default=None, help="Summary of why this node succeeded.")
@click.pass_context
def cmd_keep(ctx: click.Context, node_id: str, why: str | None) -> None:
    store = _store(ctx.obj["repo"])
    node = store.update_node(node_id, status="kept", verdict=why)
    click.echo(f"Marked {node.id} as KEPT")


@main.command("update", help="Update fields on an existing node.")
@click.argument("node_id")
@click.option("--title", default=None)
@click.option("--status", type=click.Choice(["bet", "kept", "dead", "parked"]), default=None)
@click.option("--signal", type=click.Choice(["waiting", "good", "bad", "mixed"]), default=None)
@click.option("--eta", default=None, help="Estimated completion time (e.g. 21:30 · 约45m).")
@click.option("--benchmark", default=None)
@click.option("--model", default=None)
@click.option("--pass-criteria", default=None)
@click.option("--metric-specs", default=None, help="Optional JSON list of node-specific MetricSpec overrides.")
@click.option("--bet", default=None)
@click.option("--verdict", default=None)
@click.option("--code-sha", default=None)
@click.option("--paper-sha", default=None)
@click.option("--metrics-source", default=None)
@click.option("--file", "key_files", multiple=True)
@click.option("--session", "sessions", multiple=True)
@click.option("--tag", "tags", multiple=True)
@click.pass_context
def cmd_update(
    ctx: click.Context,
    node_id: str,
    title: str | None,
    status: str | None,
    signal: str | None,
    eta: str | None,
    benchmark: str | None,
    model: str | None,
    pass_criteria: str | None,
    metric_specs: str | None,
    bet: str | None,
    verdict: str | None,
    code_sha: str | None,
    paper_sha: str | None,
    metrics_source: str | None,
    key_files: tuple[str, ...],
    sessions: tuple[str, ...],
    tags: tuple[str, ...],
) -> None:
    store = _store(ctx.obj["repo"])
    parsed_specs = [MetricSpec.model_validate(s) for s in json.loads(metric_specs)] if metric_specs else None
    node = store.update_node(
        node_id,
        title=title,
        status=status,  # type: ignore[arg-type]
        signal=signal,  # type: ignore[arg-type]
        eta=eta,
        benchmark=benchmark,
        model=model,
        pass_criteria=pass_criteria,
        bet=bet,
        verdict=verdict,
        code_sha=code_sha,
        paper_sha=paper_sha,
        metrics_source=metrics_source,
        metric_specs=parsed_specs,
        key_files=list(key_files) if key_files else None,
        sessions=list(sessions) if sessions else None,
        tags=list(tags) if tags else None,
    )
    click.echo(f"Updated {node.id} ({node.status})")


@main.command("debate", help="Record a decision or update one role in a research round.")
@click.argument("node_id")
@click.option("--topic", default="", help="Question. Required for the first entry in a round.")
@click.option("--takeaway", required=True, help="Assignment, finding or decision in one or two sentences.")
@click.option("--by", default="agent", help="Contributor or assignee.")
@click.option("--session", "session_id", default=None, help="Optional linked session ID.")
@click.option("--round", "round_id", default="", help="Stable question ID within this node.")
@click.option("--role", type=click.Choice(get_args(ReviewRole)))
@click.option("--state", type=click.Choice(get_args(ReviewState)), default="done")
@click.option("--evidence", default="", help="File and line, paper URL and section, or run ID.")
@click.option("--dissent", default="", help="Unresolved counterevidence.")
@click.option("--next", "next_step", default="", help="Next discriminating check and owner.")
@click.pass_context
def cmd_debate(ctx: click.Context, node_id: str, **fields: Any) -> None:
    store = _store(ctx.obj["repo"])
    try:
        node = store.add_debate(node_id, **fields)
    except (KeyError, ValueError) as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo(f"Recorded decision on {node_id}: {node.debates[-1].topic}")


@main.command("set-metrics", help="Attach metric snapshot rows (JSON array) to a node.")
@click.argument("node_id")
@click.option("--json-str", required=True, help="JSON list of MetricRow objects.")
@click.option("--source", default=None, help="Optional live metrics source path.")
@click.pass_context
def cmd_set_metrics(ctx: click.Context, node_id: str, json_str: str, source: str | None) -> None:
    store = _store(ctx.obj["repo"])
    raw = json.loads(json_str)
    rows = [MetricRow.model_validate(r) for r in raw]
    store.set_metrics(node_id, metrics=rows, metrics_source=source)
    click.echo(f"Saved {len(rows)} metric rows on {node_id}")


@main.command("brief", help="Compile a deterministic, low-token context capsule.")
@click.argument("node_id", required=False, default=None)
@click.option("--for", "audience", type=click.Choice(get_args(TargetAudience)), default="work",
              metavar="[work|review|paper|raw]")
@click.option("--round", "round_id", help="Show only the latest evidence per role for the specified node and round.")
@click.pass_context
def cmd_brief(ctx: click.Context, node_id: str | None, audience: TargetAudience, round_id: str | None) -> None:
    store = _store(ctx.obj["repo"], read=True)
    if round_id:
        node = store.get_node(node_id) if node_id else None
        if not node or round_id not in node.rounds():
            raise click.ClickException("Specify an existing node and round.")
        click.echo(compile_round(node, round_id))
        return
    if node_id and not store.get_node(node_id):
        raise click.ClickException(f"Node not found: {node_id}")
    click.echo(compile_brief(store, node_id=node_id, audience=audience), nl=False)


@main.command("search", help="Find nodes, or retrieve short original excerpts across branches.")
@click.argument("query")
@click.option("--history", is_flag=True, help="Search past decisions, evidence, session titles and changed verdicts.")
@click.option("--limit", type=click.IntRange(1, 20), default=5, help="Maximum history excerpts (default 5).")
@click.pass_context
def cmd_search(ctx: click.Context, query: str, history: bool, limit: int) -> None:
    store = _store(ctx.obj["repo"], read=True)
    if history:
        excerpts = store.search_history(query, limit)
        click.echo("\n".join(excerpts) if excerpts else "No matching records.")
        return
    hits = store.search(query)
    if not hits:
        click.echo("No matching nodes.")
        return
    for n in hits:
        detail = n.verdict or n.bet
        click.echo(f"[{n.status.upper():<6}] {n.id:<22} {n.title} — {detail}")


@main.command("session", help="Link or remove a session on a node.")
@click.argument("node_id")
@click.argument("session_id", required=False, default="")
@click.option("--current", is_flag=True, help="Use the current session ID when the host exposes one.")
@click.option("--source", default="", help="Session source, inferred from the ID when omitted.")
@click.option("--role", default="work", help="Session role: work | review | paper | chat | exec.")
@click.option("--title", default="", help="Short plain-language description of what this session did.")
@click.option("--at", "created_at", default="", help="Real session timestamp (auto-resolved from local ID if omitted).")
@click.option("--remove", is_flag=True, help="Unlink/remove this session_id from the node.")
@click.pass_context
def cmd_session(
    ctx: click.Context,
    node_id: str,
    session_id: str,
    current: bool,
    source: str,
    role: str,
    title: str,
    created_at: str,
    remove: bool,
) -> None:
    store = _store(ctx.obj["repo"])
    sid = session_id.strip()
    if current or not sid:
        ids = [f"{prefix}:{value}" for prefix, key in (
            ("antigravity", "ANTIGRAVITY_CONVERSATION_ID"), ("codex", "CODEX_THREAD_ID"),
        ) if (value := os.environ.get(key, "").strip())]
        if len(ids) == 1:
            sid = ids[0]
    if not sid:
        raise click.ClickException("No unambiguous session ID. Supply the actual session_id explicitly.")
    if remove:
        node = store.unlink_session(node_id, sid)
        click.echo(f"Removed session {sid} from {node.id} (remaining {len(node.session_records)})")
        return
    resolved_title = title.strip()
    resolved_source = source.strip()
    resolved_at = created_at.strip()
    if not resolved_title or not resolved_at:
        from labtree.sessions import lookup_session_by_id

        meta = lookup_session_by_id(sid)
        if meta:
            if not resolved_title:
                resolved_title = meta.get("title") or ""
            if not resolved_source and meta.get("source"):
                resolved_source = meta["source"]
            if not resolved_at and meta.get("updated_at"):
                resolved_at = meta["updated_at"]
    node = store.link_session(
        node_id,
        sid,
        source=resolved_source,
        role=role,
        title=resolved_title,
        created_at=resolved_at,
    )
    click.echo(f"Recorded session {sid} -> {node.id} (total {len(node.session_records)} sessions)")


@main.command("sessions", help="List explicitly recorded sessions for a node (or all nodes).")
@click.argument("node_id", required=False, default="")
@click.pass_context
def cmd_sessions(ctx: click.Context, node_id: str) -> None:
    store = _store(ctx.obj["repo"], read=True)
    nodes = [store.get_node(node_id)] if node_id else store.load_nodes()
    nodes = [n for n in nodes if n is not None]
    if not nodes:
        raise click.ClickException(f"Node not found: {node_id}")
    for n in nodes:
        click.echo(f"{n.id} ({n.title}) — {len(n.session_records)} sessions")
        for r in n.session_records:
            ts = f" [{r.created_at}]" if r.created_at else ""
            click.echo(f"  - [{r.source}·{r.role}]{ts} {r.id}  {r.title}")


@main.command("sync", help="Run gpu_probe.rsync_command to pull latest remote metrics and summaries.")
@click.pass_context
def cmd_sync(ctx: click.Context) -> None:
    store = _store(ctx.obj["repo"])
    cfg = store.load_config()
    probe = GpuProbeRunner(store.root)
    res = probe.run_rsync(cfg.gpu_probe)
    if res.get("output"):
        click.echo(res["output"])
    if not res.get("ok"):
        raise click.ClickException(res.get("error") or "Sync failed.")
    click.echo(f"Synced cleanly at {res.get('checked_at')}")


@main.command("gpu", help="Show live remote GPU, worker progress, ETA, and waves.")
@click.option("--json", "as_json", is_flag=True, help="Output raw probe JSON.")
@click.pass_context
def cmd_gpu(ctx: click.Context, as_json: bool) -> None:
    store = _store(ctx.obj["repo"])
    cfg = store.load_config()
    probe = GpuProbeRunner(store.root)
    monitor = cfg.gpu_probe.model_copy(update={"auto_sync": False}) if cfg.gpu_probe else None
    res = probe.poll(monitor, force=True)
    if as_json:
        click.echo(json.dumps(res, ensure_ascii=False, indent=2))
        return
    if not res.get("configured"):
        raise click.ClickException("No gpu_probe configured in .labtree/config.yaml.")
    if not res.get("ok"):
        raise click.ClickException(res.get("error") or "GPU probe failed.")
    d = res.get("data") or {}
    mem_u = round(d["mem_used_mib"] / 1024, 1) if d.get("mem_used_mib") is not None else "?"
    mem_t = round(d["mem_total_mib"] / 1024, 0) if d.get("mem_total_mib") is not None else "?"
    click.echo(
        f"{d.get('gpu_name') or res.get('label')} | Util {d.get('gpu_util', '?')}% | VRAM {mem_u}/{mem_t}G | {d.get('temp_c', '?')}°C | {res.get('checked_at')}"
    )
    for w in d.get("workers") or []:
        eta_s = f" | ETA {w['eta']}" if w.get("eta") else ""
        ev_s = f" | eval@{w['eval_step']}: {w.get('eval_clean')}% / {w.get('eval_hack')}%" if w.get("eval_step") is not None else ""
        click.echo(f"  ● {w.get('name')}  step {w.get('step', '?')}/{w.get('total_steps')}{eta_s}{ev_s}")
    waves = d.get("waves") or []
    if waves:
        done_n = sum(1 for wv in waves if wv.get("done", 0) >= wv.get("total", 1))
        click.echo(f"  Waves ({done_n}/{len(waves)} done):")
        for wv in waves:
            mark = "✓" if wv.get("done", 0) >= wv.get("total", 1) else "·"
            c_s = f"{wv['clean_mean']:.1f}%" if wv.get("clean_mean") is not None else "—"
            h_s = f"{wv['hack_mean']:.1f}%" if wv.get("hack_mean") is not None else "—"
            click.echo(f"    {mark} {wv.get('wave'):<4} {wv.get('arm'):<28} {wv.get('done')}/{wv.get('total')}  {c_s:>6}  {h_s:>6}")


@main.command("metrics", help="Print the verified metrics table for the active or specified node.")
@click.argument("node_id", required=False, default="")
@click.pass_context
def cmd_metrics(ctx: click.Context, node_id: str) -> None:
    store = _store(ctx.obj["repo"], read=True)
    cfg = store.load_config()
    node = store.get_node(node_id) if node_id else store.active_node()
    if node is None:
        raise click.ClickException(f"Node not found: {node_id or '(active)'}")
    eff = effective_node_config(cfg, node)
    rows = resolve_node_metrics(store.root, node, cfg)
    click.echo(f"{node.id} — {node.title} ({node.benchmark or '—'} · {node.model or '—'})")
    if not rows:
        click.echo("  (No verified metrics yet)")
        return
    cols = [s for s in eff.metrics if s.in_table]
    header = ["Arm", *[c.label for c in cols], "Seeds"]
    click.echo("  " + " | ".join(header))
    for r in rows:
        arm_name = cfg.aliases.arms.get(r.arm, r.arm)
        vals = []
        for c in cols:
            v = r.values.get(c.key)
            if v is None:
                vals.append("—")
            elif c.unit == "":
                vals.append(f"{v:.2f}")
            else:
                vals.append(f"{v:.1f}{c.unit}")
        click.echo(f"  {arm_name:<28} | " + " | ".join(f"{x:>10}" for x in vals) + f" | {r.seeds or '—'}")


@main.command("doctor", help="Audit .labtree configuration, active node, metrics source, GPU probe, and UI health.")
@click.pass_context
def cmd_doctor(ctx: click.Context) -> None:
    store = _store(ctx.obj["repo"], read=True)
    issues: list[str] = []
    click.echo(f"labtree doctor — {store.root}")
    cfg = store.load_config()
    nodes = store.load_nodes()
    active = store.active_node()
    click.echo(f"  [OK] config.yaml: {cfg.name} ({len(nodes)} nodes)")
    if cfg.swanlab_url:
        issues.append(f"Stale swanlab_url set in config.yaml: {cfg.swanlab_url}")
    if active:
        click.echo(f"  [OK] Active node: {active.id} ({active.status}/{active.signal})")
        if not active.benchmark or not active.model:
            issues.append(f"Active node {active.id} missing --benchmark or --model")
        if not active.metrics_source:
            issues.append(f"Active node {active.id} has no --metrics-source (Charts will be empty)")
        else:
            ms = (store.root / active.metrics_source).resolve()
            if not ms.exists():
                issues.append(f"metrics_source does not exist locally yet: {active.metrics_source} (run `labtree sync`)")
            else:
                m_cnt = len(list(ms.rglob("metrics.jsonl")))
                click.echo(f"  [OK] metrics_source: {active.metrics_source} ({m_cnt} metrics.jsonl)")
        if active.status != "bet" and active.eta:
            issues.append(f"Non-active node {active.id} still has stale ETA: {active.eta}")
        if not active.session_records:
            issues.append(f"Active node {active.id} has 0 recorded sessions (run `labtree session {active.id} --current`)")
    else:
        issues.append("No research nodes yet (run `labtree add`).")
    if cfg.gpu_probe and cfg.gpu_probe.command:
        click.echo(f"  [OK] gpu_probe: {cfg.gpu_probe.label} ({'rsync ready' if cfg.gpu_probe.rsync_command else 'no rsync_command'})")
    else:
        click.echo("  [--] gpu_probe: not configured")
    pid_file = store.root / LABTREE_DIR / "autonomy-ui.pid"
    if pid_file.exists():
        try:
            pid = int(pid_file.read_text().strip())
            os.kill(pid, 0)
            click.echo(f"  [OK] UI daemon running (pid {pid})")
        except Exception:
            click.echo("  [--] UI daemon pid file stale")
    if issues:
        click.echo("\nWarnings:")
        for item in issues:
            click.echo(f"  ! {item}")
    else:
        click.echo("\nAll checks passed cleanly.")


@main.command("install-skill", help="Install the bundled labtree SKILL.md for your agents.")
@click.option(
    "--target",
    type=click.Choice(["agents", "codex", "claude", "agy", "all"]),
    default="agents",
    help="Skill directory target (~/.agents/skills, ~/.codex/skills, ~/.claude/skills, agy, or all).",
)
@click.option("--link-project", is_flag=True, help="Remember this enabled project's runtime for fresh local sessions.")
@click.option("--also-from", type=click.Path(path_type=Path, exists=True, file_okay=False),
              help="Recognize the original repository of this imported working copy.")
@click.pass_context
def cmd_install_skill(ctx, target: str, link_project: bool, also_from: Path | None) -> None:
    package = Path(__file__).resolve().parent
    src = package / "skill"
    if not src.is_dir():
        src = package.parent / "skills" / "labtree"
    if not (src / "SKILL.md").is_file():
        raise click.ClickException(f"Bundled SKILL.md not found in {src}")
    if also_from and not link_project:
        raise click.UsageError("--also-from requires --link-project")
    if link_project:
        from labtree.autonomy.intro import link_project as link

        store = LabTreeStore(ctx.obj["repo"] or find_repo_root())
        try:
            link(store, also_from)
        except (ValueError, OSError) as exc:
            raise click.ClickException(str(exc)) from exc
        click.echo(f"Linked local workbench -> {store.root}")
    for name in ("agents", "codex", "claude", "agy") if target == "all" else (target,):
        base = ".gemini/config" if name == "agy" else f".{name}"
        dest = Path.home() / base / "skills" / "labtree"
        shutil.copytree(src, dest, dirs_exist_ok=True)
        click.echo(f"Installed skill -> {dest}")


@main.group("claim", help="Manage paper hypotheses / claims linked to experiment nodes.")
def grp_claim() -> None:
    pass


@grp_claim.command("ls", help="List all recorded paper hypotheses / claims.")
@click.pass_context
def cmd_claim_ls(ctx: click.Context) -> None:
    store = _store(ctx.obj["repo"], read=True)
    cfg = store.load_config()
    if not cfg.paper_claims:
        click.echo("No claims recorded yet. Add one with `labtree claim add H1 --title \"...\"`.")
        return
    for c in cfg.paper_claims:
        nids = ", ".join(c.node_ids) if c.node_ids else "unbound"
        sec = f" [{c.section}]" if c.section else ""
        click.echo(f"  {c.id:<8} [{c.status:<12}]{sec} {c.title}  <- {nids}")


@grp_claim.command("add", help="Add a core hypothesis / claim to .labtree/config.yaml.")
@click.argument("claim_id")
@click.option("--title", required=True, help="Scientific hypothesis or claim statement.")
@click.option("--section", default="", help="Target paper section (e.g. Section 4.1).")
@click.option("--nodes", "node_csv", default="", help="Comma-separated bound experiment node IDs.")
@click.option(
    "--status",
    type=click.Choice(["draft", "testing", "evidenced", "refuted", "needs_update"]),
    default="testing",
)
@click.option("--note", default="")
@click.pass_context
def cmd_claim_add(
    ctx: click.Context,
    claim_id: str,
    title: str,
    section: str,
    node_csv: str,
    status: str,
    note: str,
) -> None:
    store = _store(ctx.obj["repo"])
    cfg = store.load_config()
    node_ids = [x.strip() for x in node_csv.split(",") if x.strip()]
    claims = [c for c in cfg.paper_claims if c.id != claim_id]
    claims.append(
        PaperClaim(
            id=claim_id,
            title=title.strip(),
            section=section.strip(),
            node_ids=node_ids,
            status=status,  # type: ignore[arg-type]
            note=note.strip(),
        )
    )
    store.save_config(cfg.model_copy(update={"paper_claims": claims}))
    click.echo(f"Saved claim {claim_id} [{status}] -> {node_ids or ['unbound']}")


@grp_claim.command("set", help="Update an existing claim's status, bound nodes, or note.")
@click.argument("claim_id")
@click.option(
    "--status",
    type=click.Choice(["draft", "testing", "evidenced", "refuted", "needs_update"]),
    default=None,
)
@click.option("--nodes", "node_csv", default=None, help="Replace bound node IDs (comma-separated).")
@click.option("--note", default=None)
@click.pass_context
def cmd_claim_set(
    ctx: click.Context,
    claim_id: str,
    status: str | None,
    node_csv: str | None,
    note: str | None,
) -> None:
    store = _store(ctx.obj["repo"])
    cfg = store.load_config()
    found = False
    next_claims: list[PaperClaim] = []
    for c in cfg.paper_claims:
        if c.id == claim_id:
            found = True
            upd: dict[str, Any] = {}
            if status is not None:
                upd["status"] = status
            if node_csv is not None:
                upd["node_ids"] = [x.strip() for x in node_csv.split(",") if x.strip()]
            if note is not None:
                upd["note"] = note.strip()
            next_claims.append(c.model_copy(update=upd))
        else:
            next_claims.append(c)
    if not found:
        raise click.ClickException(f"Claim `{claim_id}` not found.")
    store.save_config(cfg.model_copy(update={"paper_claims": next_claims}))
    click.echo(f"Updated claim {claim_id}")


@main.group("paper", help="Inspect paper write-back staleness, link deliverables, and compile scoped briefs.")
def grp_paper() -> None:
    pass


@grp_paper.command("status", help="Show paper sync status, stale tables/figures, and hypothesis coverage.")
@click.pass_context
def cmd_paper_status(ctx: click.Context) -> None:
    store = _store(ctx.obj["repo"], read=True)
    cfg = store.load_config()
    nodes = store.load_nodes()
    active = store.active_node()
    info = inspect_paper(cfg, nodes, active, repo_root=store.root)
    click.echo(f"{cfg.name} Paper: {info['sync']} — {info['sync_note']} (stale: {info['stale_count']})")
    if cfg.paper_claims:
        click.echo("\nHypotheses:")
        for c in cfg.paper_claims:
            click.echo(f"  {c.id:<6} [{c.status:<12}] {c.title} <- {', '.join(c.node_ids) or 'unbound'}")
    if info["deliverables"]:
        click.echo("\nDeliverables (Tables / Figures):")
        for d in info["deliverables"]:
            click.echo(
                f"  [{d['staleness']:<7}] {d['short_name']:<10} {d['file']:<28} <- {', '.join(d['node_ids']) or 'unbound'} | {d['staleness_reason']}"
            )


@grp_paper.command("link", help="Bind a paper Table/Figure/Section to one or more experiment nodes.")
@click.option("--target", required=True, help="Display name (e.g. 'Table 1 · Main Results').")
@click.option("--kind", type=click.Choice(["table", "figure", "section", "claim"]), default="table")
@click.option("--label", default="", help="LaTeX \\label{...} identifier (e.g. tab:main).")
@click.option("--file", "file_path", default="", help="Relative .tex file path.")
@click.option("--nodes", "node_csv", required=True, help="Comma-separated experiment node IDs.")
@click.option("--claims", "claim_csv", default="", help="Optional comma-separated claim IDs.")
@click.option("--note", default="")
@click.pass_context
def cmd_paper_link(
    ctx: click.Context,
    target: str,
    kind: str,
    label: str,
    file_path: str,
    node_csv: str,
    claim_csv: str,
    note: str,
) -> None:
    store = _store(ctx.obj["repo"])
    cfg = store.load_config()
    node_ids = [x.strip() for x in node_csv.split(",") if x.strip()]
    claim_ids = [x.strip() for x in claim_csv.split(",") if x.strip()]
    links = [
        lk for lk in cfg.paper_links
        if not ((label and lk.label == label) or lk.target == target)
    ]
    links.append(
        PaperLink(
            target=target.strip(),
            kind=kind,  # type: ignore[arg-type]
            label=label.strip(),
            file=file_path.strip(),
            node_id=node_ids[0] if node_ids else "",
            node_ids=node_ids,
            claim_ids=claim_ids,
            note=note.strip(),
        )
    )
    store.save_config(cfg.model_copy(update={"paper_links": links}))
    click.echo(f"Linked paper deliverable '{target}' <- {node_ids}")


@grp_paper.command("brief", help="Compile a scoped write-back brief for a specific claim or table/figure.")
@click.option("--kind", type=click.Choice(["claim", "deliverable", "node"]), default="deliverable")
@click.option("--id", "target_id", required=True, help="Claim ID, LaTeX label, or target name.")
@click.pass_context
def cmd_paper_brief(ctx: click.Context, kind: str, target_id: str) -> None:
    store = _store(ctx.obj["repo"], read=True)
    _, md = compile_scoped_brief(store, kind=kind, target_id=target_id)  # type: ignore[arg-type]
    click.echo(md)


@main.command("status", help="Show a concise overview of the evolution tree.")
@click.pass_context
def cmd_status(ctx: click.Context) -> None:
    store = _store(ctx.obj["repo"], read=True)
    cfg = store.load_config()
    nodes = store.load_nodes()
    click.echo(f"{cfg.name} ({store.root}) — {len(nodes)} nodes")
    for n in nodes:
        marker = {"bet": "●", "kept": "◆", "dead": "✗", "parked": "◌"}[n.status]
        parent = f" ← {n.parent}" if n.parent else ""
        click.echo(f"  {marker} {n.id:<22} [{n.status:<6}] {n.title}{parent}")


@main.command("ui", help="Start or manage the local Web UI (supports --reload, --daemon, --stop, --status).")
@click.option("--host", default="127.0.0.1")
@click.option("--port", default=8876, type=int)
@click.option("--no-open", is_flag=True, help="Do not auto-open the browser.")
@click.option("--local-connect", is_flag=True, help="Auto-connect this enabled project in its local browser UI.")
@click.option("--reload", "use_reload", is_flag=True, help="Auto-reload Python server on code changes.")
@click.option("--daemon", is_flag=True, help="Run in background and record PID in .labtree/autonomy-ui.pid.")
@click.option("--stop", is_flag=True, help="Stop a running background UI daemon.")
@click.option("--status", "show_status", is_flag=True, help="Check if the background UI daemon is running.")
@click.pass_context
def cmd_ui(
    ctx: click.Context,
    host: str,
    port: int,
    no_open: bool,
    local_connect: bool,
    use_reload: bool,
    daemon: bool,
    stop: bool,
    show_status: bool,
) -> None:
    root = ctx.obj["repo"] or find_repo_root()
    store = LabTreeStore(root)
    try:
        if local_connect:
            from labtree.autonomy.storage import access_for

            if host != "127.0.0.1" or not 1 <= port <= 65535:
                raise ValueError("--local-connect requires 127.0.0.1 and a fixed port.")
            access_for(store)
        if daemon or stop or show_status:
            ensure_writable(store)
        if store.dir.is_dir():
            store = open_project(root)
    except (ValueError, OSError) as exc:
        raise click.ClickException(str(exc)) from exc
    pid_file = store.root / LABTREE_DIR / "autonomy-ui.pid"
    log_file = store.root / LABTREE_DIR / "autonomy-ui.log"

    def _read_live_pid() -> int | None:
        if not pid_file.exists():
            return None
        try:
            pid = int(pid_file.read_text().strip())
            os.kill(pid, 0)
            return pid
        except Exception:
            return None

    if show_status:
        pid = _read_live_pid()
        if pid:
            click.echo(f"labtree UI running (pid {pid}) for {store.root}")
        else:
            click.echo("labtree UI daemon is not running.")
        return

    if stop:
        pid = _read_live_pid()
        if not pid:
            pid_file.unlink(missing_ok=True)
            click.echo("labtree UI daemon is not running.")
            return
        os.kill(pid, signal.SIGTERM)
        pid_file.unlink(missing_ok=True)
        click.echo(f"Stopped labtree UI daemon (pid {pid}).")
        return

    if daemon:
        existing = _read_live_pid()
        if existing:
            os.kill(existing, signal.SIGTERM)
            time.sleep(0.3)
        cmd = [sys.executable, "-m", "labtree.cli", "--repo", str(store.root), "ui", "--host", host, "--port", str(port), "--no-open"]
        if local_connect:
            cmd.append("--local-connect")
        if use_reload:
            cmd.append("--reload")
        log_file.parent.mkdir(parents=True, exist_ok=True)
        with open(log_file, "ab") as lf:
            proc = subprocess.Popen(cmd, stdout=lf, stderr=lf, start_new_session=True)
        pid_file.write_text(str(proc.pid), encoding="utf-8")
        click.echo(f"labtree UI daemon started (pid {proc.pid}) at http://{host}:{port} (log: {log_file})")
        return

    url = f"http://{host}:{port}"
    click.echo(f"labtree UI running at {url} (repo: {store.root})")
    if not no_open:
        def _open() -> None:
            time.sleep(0.8)
            webbrowser.open(url)
        threading.Thread(target=_open, daemon=True).start()
    if use_reload:
        os.environ["LABTREE_REPO"] = str(store.root)
        os.environ["LABTREE_LOCAL_UI_PORT"] = str(port if local_connect else 0)
        app = "labtree.server:create_app_from_env"
    else:
        app = create_app(store.root, local_port=port if local_connect else None)
    uvicorn.run(
        app, factory=use_reload, reload=use_reload, host=host, port=port,
        log_level="warning", proxy_headers=not local_connect,
        # A resident UI must be restartable while tabs hold open SSE streams.
        timeout_graceful_shutdown=5 if local_connect else None,
    )


install_autonomy(main)

if __name__ == "__main__":
    main()
