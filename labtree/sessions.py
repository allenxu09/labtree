"""Auto-discovery of Antigravity, Codex, and Obelisk sessions for a research repository."""

from __future__ import annotations

import json
import os
import re
import sqlite3
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from labtree.models import ProjectConfig, ResearchNode

TZ_BJ = ZoneInfo("Asia/Shanghai")


def _fmt_epoch_bj(ts: int | float | None) -> str:
    if not ts:
        return ""
    try:
        if ts > 1e12:
            ts = ts / 1000.0
        return datetime.fromtimestamp(float(ts), tz=TZ_BJ).strftime("%m-%d %H:%M")
    except Exception:
        return ""


def _fmt_iso_bj(iso_str: str | None) -> tuple[str, float]:
    if not iso_str:
        return "", 0.0
    try:
        s = iso_str.strip()
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        bj = dt.astimezone(TZ_BJ)
        return bj.strftime("%m-%d %H:%M"), dt.timestamp()
    except Exception:
        return iso_str[:16], 0.0


def _clean_title(raw: str | None, fallback: str = "") -> str:
    txt = (raw or "").strip()
    if not txt:
        return fallback
    # Strip boilerplate markdown/prompt headers to get a readable 1-line title
    lines = [l.strip().lstrip("#").strip() for l in txt.splitlines() if l.strip()]
    for line in lines:
        if line.lower().startswith("agents.md instructions"):
            continue
        cleaned = re.sub(r"\s+", " ", line)
        if len(cleaned) >= 4:
            return cleaned[:110]
    return (lines[0] if lines else fallback)[:110]


def _canonical_id(sid: str) -> str:
    s = sid.strip()
    for prefix in ("antigravity:", "codex:", "claude:", "kimi:", "pi:", "kiro:"):
        if s.startswith(prefix):
            return s[len(prefix) :]
    return s


def _build_node_links(nodes: list[ResearchNode]) -> dict[str, list[str]]:
    links: dict[str, list[str]] = {}
    for n in nodes:
        for sid in n.sessions:
            cid = _canonical_id(sid)
            if cid:
                links.setdefault(cid, [])
                if n.id not in links[cid]:
                    links[cid].append(n.id)
        for d in n.debates:
            if d.session_id:
                cid = _canonical_id(d.session_id)
                if cid:
                    links.setdefault(cid, [])
                    if n.id not in links[cid]:
                        links[cid].append(n.id)
    return links


def _project_matchers(repo_root: Path, cfg: ProjectConfig) -> tuple[list[str], list[str]]:
    paths: list[str] = [str(repo_root.resolve()).lower()]
    keywords: list[str] = []
    if cfg.paper_repo:
        try:
            p = Path(cfg.paper_repo).expanduser().resolve()
            paths.append(str(p).lower())
            if len(p.name) >= 3:
                keywords.append(p.name.lower())
        except Exception:
            pass
    if len(repo_root.name) >= 3:
        keywords.append(repo_root.name.lower())
    if cfg.name and len(cfg.name.strip()) >= 3:
        keywords.append(cfg.name.strip().lower())
    return list(dict.fromkeys(paths)), list(dict.fromkeys(keywords))


def _matches_project(
    cwd: str | None,
    title: str | None,
    summary: str | None,
    project_paths: list[str],
    keywords: list[str],
) -> bool:
    cwd_low = (cwd or "").lower()
    if cwd_low:
        for pp in project_paths:
            if cwd_low == pp or cwd_low.startswith(pp + "/") or pp.startswith(cwd_low + "/"):
                return True
    blob = f"{title or ''} {summary or ''}".lower()
    for kw in keywords:
        if kw and kw in blob:
            return True
    return False


def _discover_antigravity_live() -> list[dict[str, Any]]:
    addr = os.environ.get("ANTIGRAVITY_LS_ADDRESS", "").strip()
    csrf = os.environ.get("ANTIGRAVITY_CSRF_TOKEN", "").strip()
    if not addr or not csrf:
        return []
    url = f"http://{addr}/product.v1.ConversationService/ListConversations"
    payload = json.dumps({"pageSize": 100, "includeArchived": True}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "x-antigravity-csrf-token": csrf,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=2.5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except Exception:
        return []

    out: list[dict[str, Any]] = []
    for c in data.get("conversations", []):
        cid = str(c.get("id") or "").strip()
        if not cid:
            continue
        ann = c.get("annotations") or {}
        st = c.get("state") or {}
        meta = c.get("metadata") or {}
        raw_title = ann.get("title") or st.get("summary") or ""
        ts_str, ts_epoch = _fmt_iso_bj(st.get("updateTime") or meta.get("createTime"))
        run_state = str(st.get("runState") or "").replace("RUN_STATE_", "").lower()
        archived = bool(ann.get("archived"))
        kind = "已归档" if archived else ("运行中" if run_state == "running" else "对话")
        out.append(
            {
                "id": cid,
                "canonical_id": cid,
                "source": "agy",
                "kind": kind,
                "title": _clean_title(raw_title, cid[:12]),
                "summary": _clean_title(st.get("summary"), ""),
                "updated_at": ts_str,
                "updated_ts": ts_epoch,
                "run_state": run_state,
                "archived": archived,
                "cwd": "",
                "model": "",
                "parent_id": meta.get("parentConversationId") or "",
            }
        )
    return out


def _discover_codex_sqlite(limit: int = 120) -> list[dict[str, Any]]:
    db_path = Path.home() / ".codex" / "state_5.sqlite"
    if not db_path.exists():
        return []
    out: list[dict[str, Any]] = []
    try:
        con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=1.5)
        rows = con.execute(
            """
            SELECT id, source, cwd, title, first_user_message, model, updated_at, archived
            FROM threads
            ORDER BY updated_at DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
        con.close()
    except Exception:
        return []

    for tid, src, cwd, title, first_msg, model, updated_at, archived in rows:
        if not tid:
            continue
        src_str = str(src or "")
        if src_str == "exec":
            kind = "Codex 审查/执行"
        elif "subagent" in src_str:
            kind = "Codex 子任务"
        elif src_str in ("cli", "vscode", "desktop"):
            kind = "Codex 对话"
        else:
            kind = "Codex"
        ts_epoch = float(updated_at or 0)
        if ts_epoch > 1e12:
            ts_epoch /= 1000.0
        out.append(
            {
                "id": f"codex:{tid}",
                "canonical_id": str(tid),
                "source": "codex",
                "kind": kind,
                "title": _clean_title(title or first_msg, str(tid)[:12]),
                "summary": _clean_title(first_msg, ""),
                "updated_at": _fmt_epoch_bj(ts_epoch),
                "updated_ts": ts_epoch,
                "run_state": "archived" if archived else "idle",
                "archived": bool(archived),
                "cwd": str(cwd or ""),
                "model": str(model or ""),
                "parent_id": "",
            }
        )
    return out


def _discover_obelisk_sqlite(limit: int = 120) -> list[dict[str, Any]]:
    db_path = Path.home() / ".obelisk" / "obelisk.sqlite"
    if not db_path.exists():
        return []
    out: list[dict[str, Any]] = []
    try:
        con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=1.5)
        rows = con.execute(
            """
            SELECT id, source, project_path, title, ended_at, started_at, message_count
            FROM sessions
            ORDER BY COALESCE(ended_at, started_at) DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
        con.close()
    except Exception:
        return []

    for sid, src, project_path, title, ended_at, started_at, msg_cnt in rows:
        if not sid:
            continue
        src_norm = "agy" if src == "antigravity" else str(src or "other").lower()
        ts_str, ts_epoch = _fmt_iso_bj(ended_at or started_at)
        cid = _canonical_id(str(sid))
        out.append(
            {
                "id": str(sid),
                "canonical_id": cid,
                "source": src_norm,
                "kind": "Obelisk 索引" if src_norm not in ("agy", "codex") else ("对话" if src_norm == "agy" else "Codex"),
                "title": _clean_title(title, cid[:12]),
                "summary": "",
                "updated_at": ts_str,
                "updated_ts": ts_epoch,
                "run_state": "idle",
                "archived": False,
                "cwd": str(project_path or ""),
                "model": "",
                "message_count": msg_cnt or 0,
                "parent_id": "",
            }
        )
    return out


def discover_sessions(
    repo_root: Path,
    cfg: ProjectConfig,
    nodes: list[ResearchNode],
    *,
    scope: str = "project",
    limit: int = 80,
) -> dict[str, Any]:
    """Merge live AGY conversations, live Codex threads, Obelisk index, and explicit node links."""
    node_links = _build_node_links(nodes)
    project_paths, keywords = _project_matchers(repo_root, cfg)

    by_cid: dict[str, dict[str, Any]] = {}

    def _merge(items: list[dict[str, Any]]) -> None:
        for item in items:
            cid = item["canonical_id"]
            if cid not in by_cid:
                by_cid[cid] = item
            else:
                # Fill missing fields without overwriting higher-fidelity live metadata
                cur = by_cid[cid]
                if not cur.get("cwd") and item.get("cwd"):
                    cur["cwd"] = item["cwd"]
                if (not cur.get("title") or cur["title"] == cid[:12]) and item.get("title"):
                    cur["title"] = item["title"]
                if not cur.get("updated_ts") and item.get("updated_ts"):
                    cur["updated_ts"] = item["updated_ts"]
                    cur["updated_at"] = item["updated_at"]

    # Priority order: live AGY -> live Codex -> Obelisk archive
    _merge(_discover_antigravity_live())
    _merge(_discover_codex_sqlite())
    _merge(_discover_obelisk_sqlite())

    # Ensure every explicitly recorded session in tree.jsonl is always present
    for n in nodes:
        for raw_sid in n.sessions:
            cid = _canonical_id(raw_sid)
            if not cid or cid in by_cid:
                continue
            src = "codex" if raw_sid.startswith("codex:") else "agy" if raw_sid.startswith("antigravity:") else "other"
            by_cid[cid] = {
                "id": raw_sid,
                "canonical_id": cid,
                "source": src,
                "kind": "已记录",
                "title": raw_sid,
                "summary": "",
                "updated_at": n.updated_at[:16],
                "updated_ts": 0.0,
                "run_state": "idle",
                "archived": False,
                "cwd": str(repo_root),
                "model": "",
                "parent_id": "",
            }

    enriched: list[dict[str, Any]] = []
    for cid, item in by_cid.items():
        linked = node_links.get(cid, [])
        is_match = bool(linked) or _matches_project(
            item.get("cwd"),
            item.get("title"),
            item.get("summary"),
            project_paths,
            keywords,
        )
        # Skip anonymous subagent spawn records with empty titles unless linked
        if not linked and item.get("kind") == "Codex 子任务" and item["title"] == cid[:12]:
            continue
        enriched.append(
            {
                **item,
                "linked_nodes": linked,
                "project_match": is_match,
            }
        )

    enriched.sort(key=lambda x: (1 if x["linked_nodes"] else 0, x.get("updated_ts") or 0.0), reverse=True)
    # Better sort: pure chronological with project matches filtered cleanly
    enriched.sort(key=lambda x: x.get("updated_ts") or 0.0, reverse=True)

    project_items = [x for x in enriched if x["project_match"]]
    selected = enriched[:limit] if scope == "all" else project_items[:limit]

    return {
        "scope": scope,
        "total_project": len(project_items),
        "total_all": len(enriched),
        "sessions": selected,
    }


def lookup_session_by_id(session_id: str) -> dict[str, Any] | None:
    """Exact-ID metadata lookup (AGY -> Codex -> Obelisk) without pulling in unrelated sessions."""
    cid = _canonical_id(session_id)
    if not cid:
        return None

    # 1) Exact AGY GetConversation
    addr = os.environ.get("ANTIGRAVITY_LS_ADDRESS", "").strip()
    csrf = os.environ.get("ANTIGRAVITY_CSRF_TOKEN", "").strip()
    if addr and csrf and not session_id.startswith("codex:"):
        url = f"http://{addr}/product.v1.ConversationService/GetConversation"
        payload = json.dumps({"conversationId": cid}).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=payload,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "Connect-Protocol-Version": "1",
                "x-antigravity-csrf-token": csrf,
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=1.5) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                conv = data.get("conversation") or data
                if conv and conv.get("id"):
                    ann = conv.get("annotations") or {}
                    st = conv.get("state") or {}
                    meta = conv.get("metadata") or {}
                    ts_str, ts_epoch = _fmt_iso_bj(st.get("updateTime") or meta.get("createTime"))
                    run_state = str(st.get("runState") or "").replace("RUN_STATE_", "").lower()
                    archived = bool(ann.get("archived"))
                    return {
                        "id": f"antigravity:{cid}",
                        "source": "agy",
                        "title": _clean_title(ann.get("title") or st.get("summary"), ""),
                        "updated_at": ts_str,
                        "updated_ts": ts_epoch,
                        "run_state": "archived" if archived else (run_state or "idle"),
                        "archived": archived,
                    }
        except Exception:
            pass

    # 2) Exact Codex thread lookup
    codex_db = Path.home() / ".codex" / "state_5.sqlite"
    if codex_db.exists():
        try:
            con = sqlite3.connect(f"file:{codex_db}?mode=ro", uri=True, timeout=1.0)
            row = con.execute(
                "SELECT id, source, title, first_user_message, updated_at FROM threads WHERE id = ? LIMIT 1",
                (cid,),
            ).fetchone()
            con.close()
            if row:
                ts_epoch = float(row[4] or 0)
                if ts_epoch > 1e12:
                    ts_epoch /= 1000.0
                return {
                    "id": f"codex:{cid}",
                    "source": "codex",
                    "role": "review" if str(row[1] or "") == "exec" else "chat",
                    "title": _clean_title(row[2] or row[3], ""),
                    "updated_at": _fmt_epoch_bj(ts_epoch),
                    "updated_ts": ts_epoch,
                }
        except Exception:
            pass

    # 3) Exact Obelisk session lookup
    ob_db = Path.home() / ".obelisk" / "obelisk.sqlite"
    if ob_db.exists():
        try:
            con = sqlite3.connect(f"file:{ob_db}?mode=ro", uri=True, timeout=1.0)
            row = con.execute(
                "SELECT id, source, title, ended_at, started_at FROM sessions WHERE id = ? OR id LIKE ? LIMIT 1",
                (session_id, f"%:{cid}"),
            ).fetchone()
            con.close()
            if row:
                ts_str, ts_epoch = _fmt_iso_bj(row[3] or row[4])
                src_norm = "agy" if row[1] == "antigravity" else str(row[1] or "other").lower()
                return {
                    "id": str(row[0]),
                    "source": src_norm,
                    "title": _clean_title(row[2], ""),
                    "updated_at": ts_str,
                    "updated_ts": ts_epoch,
                }
        except Exception:
            pass
    return None

