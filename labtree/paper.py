"""Paper repository inspection: git commits, LaTeX sections, PDF build status, figures, and node links."""

from __future__ import annotations

import re
import subprocess
from datetime import datetime
from pathlib import Path
from typing import Any

from labtree.models import ProjectConfig, ResearchNode
from labtree.store import TZ_BJ, git_head_meta


def _fmt_mtime(p: Path) -> str:
    try:
        return datetime.fromtimestamp(p.stat().st_mtime, tz=TZ_BJ).strftime("%m-%d %H:%M")
    except Exception:
        return ""


def _recent_commits(repo_dir: Path, limit: int = 6) -> list[dict[str, str]]:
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


def _scan_tex_sections(repo_dir: Path) -> list[dict[str, Any]]:
    sections: list[dict[str, Any]] = []
    sec_re = re.compile(r"\\section\*?\{([^}]+)\}")
    tex_files = sorted(repo_dir.glob("*.tex")) + sorted((repo_dir / "sections").glob("*.tex") if (repo_dir / "sections").is_dir() else [])
    seen: set[Path] = set()
    for tf in tex_files[:25]:
        if tf in seen:
            continue
        seen.add(tf)
        try:
            text = tf.read_text(encoding="utf-8", errors="ignore")
        except Exception:
            continue
        titles = [m.group(1).strip() for m in sec_re.finditer(text)]
        rel = str(tf.relative_to(repo_dir))
        sections.append(
            {
                "file": rel,
                "titles": titles[:8],
                "updated_at": _fmt_mtime(tf),
            }
        )
    return sections


def _scan_pdfs(repo_dir: Path) -> list[dict[str, Any]]:
    pdfs: list[dict[str, Any]] = []
    for pf in sorted(repo_dir.glob("*.pdf"), key=lambda p: p.stat().st_mtime, reverse=True)[:5]:
        try:
            sz_kb = round(pf.stat().st_size / 1024, 1)
        except Exception:
            sz_kb = 0.0
        pdfs.append({"name": pf.name, "path": str(pf), "size_kb": sz_kb, "updated_at": _fmt_mtime(pf)})
    return pdfs


def _scan_figures(fig_dir_str: str | None, paper_dir: Path | None) -> list[dict[str, str]]:
    candidates: list[Path] = []
    if fig_dir_str:
        p = Path(fig_dir_str).expanduser()
        if p.is_dir():
            candidates.append(p)
    if paper_dir:
        for sub in ("figures", "figs", "images"):
            if (paper_dir / sub).is_dir():
                candidates.append(paper_dir / sub)
    figs: list[dict[str, str]] = []
    exts = {".png", ".pdf", ".svg", ".jpg", ".jpeg"}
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
        for f in files[:16]:
            key = f"{base.name}/{f.name}"
            if key in seen:
                continue
            seen.add(key)
            figs.append({"name": f.name, "dir": base.name, "path": str(f), "updated_at": _fmt_mtime(f)})
    return figs[:20]


def inspect_paper(
    cfg: ProjectConfig,
    nodes: list[ResearchNode],
    active: ResearchNode | None,
) -> dict[str, Any]:
    paper_dir: Path | None = None
    if cfg.paper_repo:
        p = Path(cfg.paper_repo).expanduser()
        if p.exists():
            paper_dir = p.resolve()

    head = git_head_meta(cfg.paper_repo) if cfg.paper_repo else {"exists": False}
    sync = "untracked"
    sync_note = "尚未在项目设置中绑定论文仓库路径"
    if paper_dir and head.get("exists") and head.get("sha"):
        if active and active.paper_sha:
            if active.paper_sha == head["sha"]:
                if active.status == "bet":
                    sync = "pending"
                    sync_note = f"当前实验 {active.id} 尚在进行中，结果待回写论文"
                else:
                    sync = "synced"
                    sync_note = f"论文 ({head['sha']}) 已与节点 {active.id} 对齐"
            else:
                sync = "updated"
                sync_note = f"论文已推进至 {head['sha']}（节点快照 {active.paper_sha}）"
        else:
            sync = "linked"
            sync_note = f"已关联论文仓库 ({head['sha']})，尚未标记对齐节点"

    # Collect recent review debates across nodes (newest first)
    reviews: list[dict[str, Any]] = []
    for n in reversed(nodes):
        for d in reversed(n.debates):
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
        "dirty_files": _dirty_files(paper_dir) if paper_dir else [],
        "commits": _recent_commits(paper_dir) if paper_dir else [],
        "pdfs": _scan_pdfs(paper_dir) if paper_dir else [],
        "sections": _scan_tex_sections(paper_dir) if paper_dir else [],
        "figures": _scan_figures(cfg.figures_dir, paper_dir),
        "links": [lk.model_dump() for lk in cfg.paper_links],
        "reviews": reviews[:12],
    }
