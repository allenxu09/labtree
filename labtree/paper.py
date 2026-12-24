"""Paper repository inspection: narrative sections, auto-parsed tables/figures, PDF/figure previews, and node evidence links."""

from __future__ import annotations

import fnmatch
import re
import subprocess
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote

from labtree.models import DEFAULT_PAPER_IGNORE, ProjectConfig, ResearchNode
from labtree.store import TZ_BJ, git_head_meta

_IMAGE_EXTS = {".png", ".svg", ".jpg", ".jpeg", ".webp"}


def _fmt_mtime(p: Path) -> str:
    try:
        return datetime.fromtimestamp(p.stat().st_mtime, tz=TZ_BJ).strftime("%m-%d %H:%M")
    except Exception:
        return ""


def _is_ignored(name: str, rel: str, patterns: list[str]) -> bool:
    for pat in patterns:
        pat = pat.strip()
        if not pat:
            continue
        if fnmatch.fnmatch(name, pat) or fnmatch.fnmatch(rel, pat):
            return True
    return False


def _clean_latex(raw: str) -> str:
    """Strip common LaTeX inline markup so titles & captions read cleanly."""
    s = raw
    # Remove comments
    s = re.sub(r"(?<!\\)%.*$", "", s, flags=re.MULTILINE)
    # Remove \label{...} and \cite*{...}
    s = re.sub(r"\\label\{[^}]*\}", "", s)
    s = re.sub(r"\\cite[a-z]*\*?(?:\[[^\]]*\])*\{[^}]*\}", "", s)
    # Unwrap common formatting commands iteratively
    for _ in range(4):
        s_next = re.sub(
            r"\\(?:textbf|textit|emph|texttt|textsc|mathrm|mathbf|mathsf|text|underline)\{([^{}]*)\}",
            r"\1",
            s,
        )
        if s_next == s:
            break
        s = s_next
    s = s.replace("~", " ").replace(r"\\", " ").replace(r"\&", "&").replace(r"\%", "%").replace(r"\_", "_")
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _recent_commits(repo_dir: Path, limit: int = 8) -> list[dict[str, str]]:
    try:
        out = subprocess.check_output(
            ["git", "log", f"-n{limit}", "--format=%h|%ct|%s"],
            cwd=str(repo_dir),
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=2,
        )
    except Exception:
        return []
    commits: list[dict[str, str]] = []
    for line in out.splitlines():
        parts = line.split("|", 2)
        if len(parts) != 3:
            continue
        sha, ts_s, subj = parts
        try:
            ts_str = datetime.fromtimestamp(int(ts_s), tz=TZ_BJ).strftime("%m-%d %H:%M")
        except Exception:
            ts_str = ""
        commits.append({"sha": sha, "at": ts_str, "subject": subj})
    return commits


def _dirty_files(repo_dir: Path) -> list[str]:
    try:
        out = subprocess.check_output(
            ["git", "status", "--porcelain"],
            cwd=str(repo_dir),
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=2,
        )
        return [l.strip() for l in out.splitlines() if l.strip()][:20]
    except Exception:
        return []


def _ordered_tex_files(repo_dir: Path, ignore: list[str]) -> list[Path]:
    """Return active .tex files ordered by main.tex \\input order, excluding template boilerplate."""
    root_tex = [
        p for p in sorted(repo_dir.glob("*.tex"))
        if not _is_ignored(p.name, p.name, ignore)
    ]
    sec_dir = repo_dir / "sections"
    sec_tex = [
        p for p in (sorted(sec_dir.glob("*.tex")) if sec_dir.is_dir() else [])
        if not _is_ignored(p.name, str(p.relative_to(repo_dir)), ignore)
    ]

    # Pick primary root tex (prefer main.tex or paper.tex)
    main_tex: Path | None = None
    for pref in ("main.tex", "paper.tex", "manuscript.tex"):
        cand = repo_dir / pref
        if cand in root_tex:
            main_tex = cand
            break
    if not main_tex and root_tex:
        main_tex = max(root_tex, key=lambda p: p.stat().st_size)

    ordered: list[Path] = []
    seen: set[Path] = set()

    def _add(p: Path) -> None:
        rp = p.resolve()
        if rp not in seen and p.is_file():
            seen.add(rp)
            ordered.append(p)

    if main_tex:
        _add(main_tex)
        try:
            text = main_tex.read_text(encoding="utf-8", errors="ignore")
            for m in re.finditer(r"\\(?:input|include)\{([^}]+)\}", text):
                inc = m.group(1).strip()
                if not inc.endswith(".tex"):
                    inc += ".tex"
                cand = repo_dir / inc
                if cand.is_file() and not _is_ignored(cand.name, inc, ignore):
                    _add(cand)
        except Exception:
            pass

    for p in sec_tex + root_tex:
        _add(p)
    return ordered[:30]


def _scan_tex_and_artifacts(repo_dir: Path, ignore: list[str]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    sections: list[dict[str, Any]] = []
    artifacts: list[dict[str, Any]] = []
    sec_re = re.compile(r"\\section\*?\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}")
    env_re = re.compile(r"\\begin\{(table|figure)\*?\}(.*?)\\end\{\1\*?\}", re.DOTALL)
    cap_re = re.compile(r"\\caption(?:\[[^\]]*\])?\{((?:[^{}]|\{[^{}]*\})+)\}", re.DOTALL)
    lbl_re = re.compile(r"\\label\{([^}]+)\}")

    tex_files = _ordered_tex_files(repo_dir, ignore)
    seen_labels: set[str] = set()
    table_idx = 0
    fig_idx = 0

    for tf in tex_files:
        try:
            text = tf.read_text(encoding="utf-8", errors="ignore")
        except Exception:
            continue
        rel = str(tf.relative_to(repo_dir))
        mtime = _fmt_mtime(tf)

        # Strip commented lines for cleaner parsing
        active_text = "\n".join(l for l in text.splitlines() if not l.lstrip().startswith("%"))

        titles = [_clean_latex(m.group(1)) for m in sec_re.finditer(active_text)]
        titles = [t for t in titles if t]
        if titles or tf.parent.name == "sections":
            sections.append({"file": rel, "titles": titles[:8], "updated_at": mtime})

        for m in env_re.finditer(active_text):
            kind = m.group(1)  # "table" or "figure"
            body = m.group(2)
            lbl_m = lbl_re.search(body)
            cap_m = cap_re.search(body)
            label = lbl_m.group(1).strip() if lbl_m else ""
            caption = _clean_latex(cap_m.group(1)) if cap_m else ""
            if len(caption) > 120:
                caption = caption[:117].rstrip() + "…"
            if kind == "table":
                table_idx += 1
                short_name = f"Table {table_idx}"
            else:
                fig_idx += 1
                short_name = f"Figure {fig_idx}"

            dedup = label or f"{rel}:{short_name}"
            if dedup in seen_labels:
                continue
            seen_labels.add(dedup)
            artifacts.append(
                {
                    "id": dedup,
                    "kind": kind,
                    "short_name": short_name,
                    "label": label,
                    "caption": caption,
                    "file": rel,
                    "updated_at": mtime,
                }
            )

    return sections, artifacts


def _file_url(path: Path) -> str:
    return f"/api/paper/file?path={quote(str(path), safe='')}"


def _scan_pdfs(repo_dir: Path, ignore: list[str]) -> list[dict[str, Any]]:
    pdfs: list[dict[str, Any]] = []
    for pf in sorted(repo_dir.glob("*.pdf"), key=lambda p: p.stat().st_mtime, reverse=True):
        if _is_ignored(pf.name, pf.name, ignore):
            continue
        try:
            sz_kb = round(pf.stat().st_size / 1024, 1)
        except Exception:
            sz_kb = 0.0
        pdfs.append(
            {
                "name": pf.name,
                "path": str(pf),
                "url": _file_url(pf),
                "size_kb": sz_kb,
                "updated_at": _fmt_mtime(pf),
            }
        )
        if len(pdfs) >= 5:
            break
    return pdfs


def _scan_figures(fig_dir_str: str | None, paper_dir: Path | None, ignore: list[str]) -> list[dict[str, Any]]:
    candidates: list[Path] = []
    if fig_dir_str:
        p = Path(fig_dir_str).expanduser()
        if p.is_dir():
            candidates.append(p)
    if paper_dir:
        for sub in ("figures", "figs", "images"):
            if (paper_dir / sub).is_dir():
                candidates.append(paper_dir / sub)
    figs: list[dict[str, Any]] = []
    exts = _IMAGE_EXTS | {".pdf"}
    seen: set[str] = set()
    for base in candidates:
        try:
            files = sorted(
                [f for f in base.iterdir() if f.is_file() and f.suffix.lower() in exts and not f.name.startswith(".")],
                key=lambda f: f.stat().st_mtime,
                reverse=True,
            )
        except Exception:
            continue
        for f in files[:24]:
            key = f"{base.name}/{f.name}"
            if key in seen or _is_ignored(f.name, key, ignore):
                continue
            seen.add(key)
            ext = f.suffix.lower()
            figs.append(
                {
                    "name": f.name,
                    "dir": base.name,
                    "path": str(f),
                    "url": _file_url(f),
                    "is_image": ext in _IMAGE_EXTS,
                    "is_pdf": ext == ".pdf",
                    "updated_at": _fmt_mtime(f),
                }
            )
    return figs[:24]


def _fmt_ts(ts: float | None) -> str:
    if not ts:
        return ""
    try:
        return datetime.fromtimestamp(ts, tz=TZ_BJ).strftime("%m-%d %H:%M")
    except Exception:
        return ""


def _node_latest_mtime(repo_root: Path | None, node: ResearchNode) -> float:
    """Return latest Unix mtime across a node's metrics_source runs (metrics.jsonl / summary.json) or updated_at."""
    latest = 0.0
    if repo_root and node.metrics_source:
        src = Path(node.metrics_source)
        if not src.is_absolute():
            src = (repo_root / src).resolve()
        if src.is_file():
            try:
                latest = max(latest, src.stat().st_mtime)
            except Exception:
                pass
        elif src.is_dir():
            for fname in ("metrics.jsonl", "summary.json"):
                try:
                    for fp in src.rglob(fname):
                        latest = max(latest, fp.stat().st_mtime)
                except Exception:
                    pass
    if latest == 0.0 and node.updated_at:
        try:
            clean = node.updated_at.replace(" UTC+8", "").strip()
            dt = datetime.strptime(clean, "%Y-%m-%d %H:%M:%S").replace(tzinfo=TZ_BJ)
            latest = dt.timestamp()
        except Exception:
            pass
    return latest


def _link_node_ids(lk: Any) -> list[str]:
    ids: list[str] = []
    if getattr(lk, "node_id", ""):
        ids.append(lk.node_id)
    for nid in getattr(lk, "node_ids", []) or []:
        if nid and nid not in ids:
            ids.append(nid)
    return ids


def inspect_paper(
    cfg: ProjectConfig,
    nodes: list[ResearchNode],
    active: ResearchNode | None,
    repo_root: Path | None = None,
) -> dict[str, Any]:
    paper_dir: Path | None = None
    if cfg.paper_repo:
        p = Path(cfg.paper_repo).expanduser()
        if p.exists():
            paper_dir = p.resolve()

    ignore = list(cfg.paper_ignore) if cfg.paper_ignore else list(DEFAULT_PAPER_IGNORE)
    head = git_head_meta(cfg.paper_repo) if cfg.paper_repo else {"exists": False}
    sync = "untracked"
    sync_note = "尚未配置论文仓库路径"
    if paper_dir and head.get("exists") and head.get("sha"):
        if active and active.paper_sha:
            if active.paper_sha == head["sha"]:
                if active.status == "bet":
                    sync = "pending"
                    sync_note = f"节点 {active.id} 进行中，结果待同步"
                else:
                    sync = "synced"
                    sync_note = f"已与节点 {active.id} 对齐（{head['sha']}）"
            else:
                sync = "updated"
                sync_note = f"论文提交已推进至 {head['sha']}（节点记录 {active.paper_sha}）"
        else:
            sync = "linked"
            sync_note = f"已关联论文仓库（{head['sha']}）"

    sections, artifacts = _scan_tex_and_artifacts(paper_dir, ignore) if paper_dir else ([], [])

    node_map = {n.id: n for n in nodes}
    node_mtimes = {n.id: _node_latest_mtime(repo_root, n) for n in nodes}

    # Build unified deliverables with automatic staleness detection
    deliverables: list[dict[str, Any]] = []
    matched_links: set[int] = set()

    def _compute_staleness(
        bound_ids: list[str],
        rel_file: str,
        synced_at: float | None,
    ) -> tuple[str, str, str, str]:
        if not bound_ids:
            return "unbound", "未关联实验节点", "", ""
        tex_mtime = 0.0
        if paper_dir and rel_file:
            tf = paper_dir / rel_file
            if tf.is_file():
                try:
                    tex_mtime = tf.stat().st_mtime
                except Exception:
                    pass
        if synced_at and synced_at > tex_mtime:
            tex_mtime = synced_at

        bound_nodes = [node_map[nid] for nid in bound_ids if nid in node_map]
        if not bound_nodes:
            return "unbound", "关联节点不存在", "", _fmt_ts(tex_mtime)

        exp_mtime = max((node_mtimes.get(n.id, 0.0) for n in bound_nodes), default=0.0)
        exp_str = _fmt_ts(exp_mtime)
        tex_str = _fmt_ts(tex_mtime)

        any_running = any(n.status == "bet" for n in bound_nodes)
        if exp_mtime > 0 and tex_mtime > 0 and exp_mtime > tex_mtime + 60:
            return (
                "stale",
                f"实验更新于 {exp_str}，晚于论文 {rel_file or '文件'}（{tex_str}），待回写",
                exp_str,
                tex_str,
            )
        if any_running:
            running_ids = ", ".join(n.id for n in bound_nodes if n.status == "bet")
            return "running", f"关联实验 {running_ids} 进行中", exp_str, tex_str
        return "synced", "论文已同步最新实验结果", exp_str, tex_str

    for art in artifacts:
        match_idx = -1
        for idx, lk in enumerate(cfg.paper_links):
            if (
                (art["label"] and lk.label == art["label"])
                or art["short_name"].lower() in lk.target.lower()
                or (art["label"] and art["label"] in lk.target)
            ):
                match_idx = idx
                break
        matched = cfg.paper_links[match_idx] if match_idx >= 0 else None
        if match_idx >= 0:
            matched_links.add(match_idx)
        bound_ids = _link_node_ids(matched) if matched else []
        target_file = (matched.file if matched and matched.file else art["file"])
        staleness, reason, exp_str, tex_str = _compute_staleness(
            bound_ids, target_file, matched.synced_at if matched else None
        )
        deliverables.append(
            {
                "id": art["id"],
                "target": matched.target if matched else (f"{art['short_name']} · {art['caption']}" if art["caption"] else art["short_name"]),
                "short_name": art["short_name"],
                "kind": art["kind"],
                "label": art["label"],
                "caption": art["caption"],
                "file": target_file,
                "node_ids": bound_ids,
                "claim_ids": list(matched.claim_ids) if matched else [],
                "note": matched.note if matched else "",
                "staleness": staleness,
                "staleness_reason": reason,
                "exp_updated_at": exp_str,
                "tex_updated_at": tex_str,
                "manual_index": match_idx if match_idx >= 0 else None,
            }
        )

    for idx, lk in enumerate(cfg.paper_links):
        if idx in matched_links:
            continue
        bound_ids = _link_node_ids(lk)
        staleness, reason, exp_str, tex_str = _compute_staleness(bound_ids, lk.file, lk.synced_at)
        deliverables.append(
            {
                "id": lk.label or f"link-{idx}",
                "target": lk.target,
                "short_name": lk.target.split("·")[0].strip(),
                "kind": lk.kind,
                "label": lk.label,
                "caption": lk.note,
                "file": lk.file,
                "node_ids": bound_ids,
                "claim_ids": list(lk.claim_ids),
                "note": lk.note,
                "staleness": staleness,
                "staleness_reason": reason,
                "exp_updated_at": exp_str,
                "tex_updated_at": tex_str,
                "manual_index": idx,
            }
        )

    stale_count = sum(1 for d in deliverables if d["staleness"] == "stale")

    reviews: list[dict[str, Any]] = []
    for n in reversed(nodes):
        for d in reversed(n.debates):
            if d.round_id and (d.role != "review" or d.state != "done"):
                continue
            reviews.append(
                {
                    "node_id": n.id,
                    "node_title": n.title,
                    "by": d.by,
                    "topic": d.topic,
                    "takeaway": d.takeaway,
                    "session_id": d.session_id,
                    "created_at": d.created_at,
                }
            )

    return {
        "configured": bool(cfg.paper_repo),
        "exists": paper_dir is not None,
        "path": str(paper_dir) if paper_dir else (cfg.paper_repo or ""),
        "head": head,
        "sync": sync,
        "sync_note": sync_note,
        "stale_count": stale_count,
        "dirty_files": _dirty_files(paper_dir) if paper_dir else [],
        "commits": _recent_commits(paper_dir) if paper_dir else [],
        "pdfs": _scan_pdfs(paper_dir, ignore) if paper_dir else [],
        "sections": sections,
        "artifacts": artifacts,
        "deliverables": deliverables,
        "figures": _scan_figures(cfg.figures_dir, paper_dir, ignore),
        "links": [lk.model_dump() for lk in cfg.paper_links],
        "claims": [cl.model_dump() for cl in cfg.paper_claims],
        "ignore": ignore,
        "reviews": reviews[:12],
    }
