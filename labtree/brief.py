"""Deterministic Context Capsule compiler (<= 1.5k tokens, zero hallucination)."""

from __future__ import annotations

from pathlib import Path
from typing import Literal

from labtree.metrics import effective_node_config, resolve_node_metrics
from labtree.paper import inspect_paper
from labtree.store import LabTreeStore, git_diff_stat, git_head_meta

TargetAudience = Literal["agy", "codex", "paper", "raw"]


def _fmt_metric(val: float | None, sem: float | None = None) -> str:
    if val is None:
        return "—"
    return f"{val:.1f}±{sem:.1f}%" if sem is not None else f"{val:.1f}%"


def compile_brief(
    store: LabTreeStore,
    *,
    node_id: str | None = None,
    audience: TargetAudience = "agy",
) -> str:
    cfg = store.load_config()
    node = store.get_node(node_id) if node_id else store.active_node()
    if node is None:
        return f"# {cfg.name}\n\nNo research nodes recorded yet. Run `labtree add` first."

    ancestors = store.ancestors(node.id)
    dead_ancestors = [a for a in ancestors if a.status == "dead"]
    parent = ancestors[-1] if ancestors else None
    metrics = resolve_node_metrics(store.root, node, cfg)
    paper_meta = git_head_meta(cfg.paper_repo)

    lines: list[str] = []
    if audience == "paper":
        header = f"# Paper Writing Context — {cfg.name}"
    elif audience == "codex":
        header = f"# Codex Task Context — {cfg.name}"
    else:
        header = f"# Research Context Capsule — {cfg.name}"
    lines.append(header)
    lines.append("")
    lines.append(f"- **Active Node**: `{node.id}` (`{node.status.upper()}`) — **{node.title}**")
    if node.benchmark or node.model:
        lines.append(f"- **Benchmark & Model**: `{node.benchmark or '—'}` · `{node.model or '—'}`")
    lines.append(f"- **Code Repo**: `{store.root}` (`HEAD` / node commit `{node.code_sha or 'n/a'}`)")
    if cfg.paper_repo:
        paper_sync = ""
        if paper_meta.get("sha") and node.paper_sha and paper_meta["sha"] != node.paper_sha:
            paper_sync = f" (node snapshot `{node.paper_sha}`, repo now `{paper_meta['sha']}`)"
        elif paper_meta.get("sha"):
            paper_sync = f" (`{paper_meta['sha']}`)"
        lines.append(f"- **Paper Repo**: `{cfg.paper_repo}`{paper_sync}")
    if cfg.figures_dir:
        lines.append(f"- **Figures Dir**: `{cfg.figures_dir}`")

    lines.append("")
    lines.append("## 1. Current Bet & Pass Gate")
    lines.append(f"- **Signal**: `{node.signal.upper()}`" + (f" (ETA: {node.eta})" if node.eta else ""))
    lines.append(f"- **Goal**: {node.bet or '(No goal recorded yet.)'}")
    if node.pass_criteria:
        lines.append(f"- **Pass Criteria (Pre-agreed Gate)**: {node.pass_criteria}")
    if node.verdict:
        lines.append(f"- **Current Verdict**: {node.verdict}")

    if dead_ancestors:
        lines.append("")
        lines.append("## 2. Graveyard (DO NOT repeat these dead paths)")
        for dead in dead_ancestors[-5:]:
            why = dead.verdict or dead.bet or "abandoned"
            lines.append(f"- **`{dead.id}` ({dead.title})**: {why}")

    if metrics:
        lines.append("")
        lines.append("## 3. Verified Metrics")
        eff_cfg = effective_node_config(cfg, node)
        table_specs = [s for s in eff_cfg.metrics if s.in_table]
        if table_specs:
            header_cols = ["Regime", "Arm", *[s.label for s in table_specs], "Seeds"]
            lines.append("| " + " | ".join(header_cols) + " |")
            lines.append("|---|---" + "|---:" * (len(table_specs) + 1) + "|")
            for r in metrics[:14]:
                arm_human = cfg.aliases.arms.get(r.arm, r.arm)
                reg_human = cfg.aliases.regimes.get(r.regime, r.regime) if r.regime else "—"
                arm_label = f"**{arm_human}**" if r.is_ours else arm_human
                vals = []
                for sp in table_specs:
                    v = r.values.get(sp.key)
                    sem = r.sems.get(sp.key)
                    if v is None:
                        vals.append("—")
                    else:
                        u = sp.unit
                        vals.append(f"{v:.1f}±{sem:.1f}{u}" if sem is not None else f"{v:.1f}{u}")
                lines.append(f"| {reg_human} | {arm_label} | " + " | ".join(vals) + f" | {r.seeds or '—'} |")
        else:
            all_keys = list(dict.fromkeys(k for r in metrics for k in r.values.keys()))[:5]
            lines.append("| Regime | Arm | " + " | ".join(all_keys) + " | Seeds |")
            lines.append("|---|---" + "|---:" * (len(all_keys) + 1) + "|")
            for r in metrics[:14]:
                arm_human = cfg.aliases.arms.get(r.arm, r.arm)
                reg_human = cfg.aliases.regimes.get(r.regime, r.regime) if r.regime else "—"
                arm_label = f"**{arm_human}**" if r.is_ours else arm_human
                vals = [f"{r.values[k]:.2f}" if r.values.get(k) is not None else "—" for k in all_keys]
                lines.append(f"| {reg_human} | {arm_label} | " + " | ".join(vals) + f" | {r.seeds or '—'} |")

    if node.debates:
        lines.append("")
        lines.append("## 4. Key Prior Decisions (Codex / AGY)")
        for d in node.debates[-4:]:
            sid = f" (`{d.session_id}`)" if d.session_id else ""
            lines.append(f"- **[{d.by}] {d.topic}**{sid}: {d.takeaway}")

    if node.key_files:
        lines.append("")
        lines.append("## 5. Key Files to Inspect First")
        for fpath in node.key_files[:10]:
            lines.append(f"- `{fpath}`")

    if parent and parent.code_sha and node.code_sha:
        diff_stat = git_diff_stat(store.root, parent.code_sha, node.code_sha)
        if diff_stat:
            lines.append("")
            lines.append(f"## 6. Code Diff vs `{parent.id}` (`{parent.code_sha}..{node.code_sha}`)")
            lines.append("```text")
            lines.append(diff_stat)
            lines.append("```")

    if node.session_records:
        lines.append("")
        lines.append("## Recorded Sessions (only query Obelisk if you need deep historical details)")
        for rec in node.session_records[-10:]:
            tag = f"{rec.source} · {rec.role}" if rec.role else rec.source
            title_part = f" — {rec.title}" if rec.title else ""
            lines.append(f"- `[{tag}]` `{rec.id}`{title_part}")

    if audience == "paper" and cfg.aliases.arms:
        lines.append("")
        lines.append("## Locked Naming Freeze (MUST use exact human names in manuscript)")
        for slug, human in list(cfg.aliases.arms.items())[:18]:
            lines.append(f"- `{slug}` → **{human}**")

    if audience == "paper" and cfg.paper_claims:
        lines.append("")
        lines.append("## Core Paper Hypotheses / Claims")
        for cl in cfg.paper_claims:
            npart = f" ← {', '.join(f'`{x}`' for x in cl.node_ids)}" if cl.node_ids else ""
            sec = f" ({cl.section})" if cl.section else ""
            lines.append(f"- **`{cl.id}` [{cl.status}]**{sec}: {cl.title}{npart}")

    if audience == "paper" and cfg.paper_links:
        lines.append("")
        lines.append("## Paper Section / Table ↔ Experiment Node Mapping")
        for lk in cfg.paper_links:
            fpart = f" (`{lk.file}`)" if lk.file else ""
            nids = list(dict.fromkeys(([lk.node_id] if lk.node_id else []) + list(lk.node_ids)))
            npart = f" ← {', '.join(f'`{x}`' for x in nids)}" if nids else ""
            note = f" — {lk.note}" if lk.note else ""
            lines.append(f"- **{lk.target}**{fpart}{npart}{note}")

    if audience == "agy":
        lines.append("")
        lines.append("---")
        lines.append(
            "Instructions: Continue from this clean state. Do not re-propose dead paths in Graveyard. "
            f"At session start, record this conversation via `labtree session {node.id} --current --role work --title \"<short topic>\"`; "
            f"after every Codex review/exec, record its ID via `labtree session {node.id} codex:<id> --role review --title \"<topic>\"`. "
            "When we pivot or finish a wave, update `.labtree/tree.jsonl` via `labtree` CLI."
        )
    elif audience == "codex":
        lines.append("")
        lines.append("---")
        lines.append(
            "Instructions for Codex: Inspect the listed code/paper paths directly before judging. "
            "Respect all dead-path constraints in Graveyard; do not re-introduce abandoned components."
        )
    elif audience == "paper":
        lines.append("")
        lines.append("---")
        lines.append(
            "Instructions for Paper Writing: Use ONLY the verified numbers and locked names above. "
            "Never include abandoned Graveyard components in the main text or ablation tables. "
            f"Record this paper session via `labtree session {node.id} --current --role paper --title \"<paper edit>\"` "
            "and sync claims/tables via `labtree claim set` / `labtree paper link`."
        )

    return "\n".join(lines).strip() + "\n"


def compile_scoped_brief(
    store: LabTreeStore,
    *,
    kind: Literal["claim", "deliverable", "node"],
    target_id: str,
) -> tuple[str, str]:
    """Compile a laser-focused Agent handoff packet for a single Hypothesis, Paper Deliverable, or Node."""
    cfg = store.load_config()
    nodes = store.load_nodes()
    active = store.active_node()
    node_map = {n.id: n for n in nodes}
    paper = inspect_paper(cfg, nodes, active, repo_root=store.root)

    if kind == "node":
        md = compile_brief(store, node_id=target_id, audience="agy")
        n = node_map.get(target_id)
        return (n.title if n else target_id), md

    lines: list[str] = []
    title = target_id
    bound_ids: list[str] = []

    if kind == "claim":
        cl = next((c for c in cfg.paper_claims if c.id == target_id), None)
        if not cl:
            return target_id, f"# Claim `{target_id}` not found.\n"
        title = f"{cl.id}: {cl.title}"
        bound_ids = list(cl.node_ids)
        lines.append(f"# Agent Task Packet — Hypothesis `{cl.id}` ({cfg.name})")
        lines.append("")
        lines.append(f"- **Hypothesis**: {cl.title}")
        lines.append(f"- **Status**: `{cl.status}`" + (f" · **Section**: `{cl.section}`" if cl.section else ""))
        if cl.note:
            lines.append(f"- **Notes**: {cl.note}")
        if cfg.paper_repo:
            lines.append(f"- **Paper Repo**: `{cfg.paper_repo}`")
        downstream = [
            d for d in paper.get("deliverables", [])
            if any(nid in d.get("node_ids", []) for nid in bound_ids) or cl.id in d.get("claim_ids", [])
        ]
        if downstream:
            lines.append("")
            lines.append("## Downstream Paper Deliverables")
            for d in downstream:
                lines.append(f"- **{d['target']}** (`{d['file']}` · `{d['staleness']}`): {d['staleness_reason']}")
    else:
        deliv = next(
            (
                d for d in paper.get("deliverables", [])
                if d["id"] == target_id or d["label"] == target_id or d["target"] == target_id
            ),
            None,
        )
        if not deliv:
            return target_id, f"# Deliverable `{target_id}` not found.\n"
        title = deliv["target"]
        bound_ids = list(deliv.get("node_ids", []))
        lines.append(f"# Paper Write-Back Packet — {deliv['target']} ({cfg.name})")
        lines.append("")
        if deliv.get("file"):
            fp = f"{cfg.paper_repo}/{deliv['file']}" if cfg.paper_repo else deliv["file"]
            lines.append(f"- **Target File**: `{fp}`")
        if deliv.get("label"):
            lines.append(f"- **LaTeX Label**: `\\label{{{deliv['label']}}}`")
        lines.append(f"- **Sync Status**: `{deliv['staleness']}` — {deliv['staleness_reason']}")
        if deliv.get("caption"):
            lines.append(f"- **Caption**: {deliv['caption']}")

        up_claims = [
            c for c in cfg.paper_claims
            if any(nid in c.node_ids for nid in bound_ids) or c.id in deliv.get("claim_ids", [])
        ]
        if up_claims:
            lines.append("")
            lines.append("## Supporting Hypotheses")
            for c in up_claims:
                lines.append(f"- **`{c.id}` [{c.status}]**: {c.title}")

    if bound_ids:
        lines.append("")
        lines.append("## Verified Experiment Evidence (Exact Numbers & Hyperparams)")
        for nid in bound_ids:
            n = node_map.get(nid)
            if not n:
                continue
            lines.append(f"### `{n.id}` — {n.title} (`{n.status}` / `{n.signal}`)")
            if n.benchmark or n.model:
                lines.append(f"- **Benchmark & Model**: `{n.benchmark or '—'}` · `{n.model or '—'}`")
            if n.pass_criteria:
                lines.append(f"- **Pass Gate**: {n.pass_criteria}")
            if n.verdict:
                lines.append(f"- **Verdict**: {n.verdict}")
            rows = resolve_node_metrics(store.root, n, cfg)
            eff_cfg = effective_node_config(cfg, n)
            specs = [s for s in eff_cfg.metrics if s.in_table]
            if rows and specs:
                lines.append("| Method | " + " | ".join(s.label for s in specs) + " | Key Hyperparams |")
                lines.append("|---" + "|---:" * len(specs) + "|---|")
                for r in rows[:12]:
                    arm_name = cfg.aliases.arms.get(r.arm, r.arm)
                    if r.is_ours:
                        arm_name = f"**{arm_name}**"
                    vals = []
                    for sp in specs:
                        v = r.values.get(sp.key)
                        sem = r.sems.get(sp.key)
                        if v is None:
                            vals.append("—")
                        else:
                            vals.append(f"{v:.1f}±{sem:.1f}{sp.unit}" if sem is not None else f"{v:.1f}{sp.unit}")
                    hp = ", ".join(f"{k}={v}" for k, v in list((r.hparams or {}).items())[:6]) or "—"
                    lines.append(f"| {arm_name} | " + " | ".join(vals) + f" | `{hp}` |")
            lines.append("")

    if cfg.aliases.arms:
        lines.append("## Locked Naming Freeze (MUST use these exact names)")
        for slug, human in list(cfg.aliases.arms.items())[:16]:
            lines.append(f"- `{slug}` → **{human}**")

    dead = [n for n in nodes if n.status == "dead"]
    if dead:
        lines.append("")
        lines.append("## Graveyard (DO NOT cite or revive)")
        for d in dead[-4:]:
            lines.append(f"- `{d.id}`: {d.verdict or d.bet}")

    lines.append("")
    lines.append("---")
    if kind == "claim":
        lines.append(
            f"Instructions: Verify or extend experiments for `{target_id}` using the exact data above. "
            f"When finished, run `labtree claim set {target_id} --status evidenced` (or `refuted` / `needs_update`)."
        )
    else:
        lines.append(
            "Instructions: Update the target LaTeX table/figure/section using ONLY the verified numbers and locked method names above. "
            "After editing & compiling, confirm sync via `labtree paper status`."
        )

    return title, "\n".join(lines).strip() + "\n"
