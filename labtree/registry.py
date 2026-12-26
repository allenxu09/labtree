"""Global local project registry (LABTREE_HOME/projects.json) for 1-click multi-project switching."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from labtree.store import LABTREE_DIR, LabTreeStore, now_bj_iso

REGISTRY_PATH = Path(os.getenv("LABTREE_HOME", Path.home() / ".labtree-autonomy")).expanduser().resolve() / "projects.json"


def _load_raw() -> list[dict[str, Any]]:
    if not REGISTRY_PATH.exists():
        return []
    try:
        data = json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _save_raw(items: list[dict[str, Any]]) -> None:
    REGISTRY_PATH.parent.mkdir(parents=True, exist_ok=True)
    REGISTRY_PATH.write_text(json.dumps(items, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def register_project(repo_root: Path, name: str | None = None, subtitle: str = "") -> dict[str, Any]:
    resolved = str(repo_root.expanduser().resolve())
    items = _load_raw()
    now = now_bj_iso()
    entry: dict[str, Any] = {
        "path": resolved,
        "name": name or Path(resolved).name,
        "subtitle": subtitle,
        "last_opened": now,
    }
    filtered = [it for it in items if isinstance(it, dict) and str(it.get("path") or "") != resolved]
    filtered.insert(0, entry)
    _save_raw(filtered[:30])
    return entry


def list_projects(current_root: Path | None = None) -> list[dict[str, Any]]:
    from labtree.autonomy.storage import operator
    from labtree.legacy import check_paths, managed, metadata

    items = _load_raw()
    seen: set[str] = set()
    out: list[dict[str, Any]] = []

    candidates: list[dict[str, Any]] = []
    if current_root is not None:
        cur_str = str(current_root.expanduser().resolve())
        existing = next((it for it in items if isinstance(it, dict) and it.get("path") == cur_str), None)
        candidates.append(existing or {"path": cur_str, "name": current_root.name, "subtitle": "", "last_opened": now_bj_iso()})
    candidates.extend(it for it in items if isinstance(it, dict))

    for it in candidates:
        p_str = str(it.get("path") or "").strip()
        if not p_str or p_str in seen:
            continue
        p = Path(p_str)
        if not (p / LABTREE_DIR).is_dir():
            continue
        seen.add(p_str)
        try:
            st = LabTreeStore(p)
            if not managed(st):
                continue
            check_paths(st)
            info = metadata(st)
            cfg = st.load_config()
            nodes = st.load_nodes()
            active = st.active_node()
            out.append(
                {
                    "path": p_str,
                    "project_id": operator(st).name,
                    "legacy": info.model_dump() if info else None,
                    "name": cfg.name or p.name,
                    "subtitle": cfg.subtitle,
                    "node_count": len(nodes),
                    "active_node": active.id if active else None,
                    "last_opened": it.get("last_opened") or "",
                }
            )
        except Exception:
            continue
    return out
