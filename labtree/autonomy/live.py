"""Bounded previews of public agent activity and supervised experiment output."""

from __future__ import annotations

import json
import os
import re
import stat
import time
from heapq import nlargest
from pathlib import Path
from urllib.parse import unquote

from .storage import atomic, encode, rows


class Turn:
    def __init__(self, folder, started, *, capture_text: bool = True):
        self.folder = folder
        self.started = started or time.time()
        self.capture_text = capture_text
        self.text = ""
        self.tools = 0
        self.activity = ""
        self.steps = []
        self.times = {}
        self.offset = 0
        self.last_write = 0
        self.dirty = False
        self.skip_line = False

    def enable(self, argv, provider, transport):
        if provider == "claude":
            argv.append("--include-partial-messages")
        elif transport in ("acp", "app-server"):
            argv.append("--public-stream")

    def accept(self, event, text="", at=None):
        elapsed = round(max(0, (at or time.time()) - self.started), 3)
        if event == "submitted":
            self.times.setdefault("submitted_seconds", elapsed)
        elif event == "text" and self.capture_text and isinstance(text, str) and text:
            self.text = (self.text + text)[:32000]
            if self.text.strip():
                self.times.setdefault("first_text_seconds", elapsed)
        elif event in ("tool", "status"):
            if event == "tool":
                self.tools += 1
                self.text = ""
            label = " ".join(str(text or "").split())[:120]
            if label:
                self.activity = label
            if label and not any(s["label"] == label for s in self.steps[-2:]):
                self.steps.append({"label": label, "elapsed": round(elapsed, 1)})
                self.steps = self.steps[-12:]
        elif event == "reset":
            self.text = ""
        else:
            return
        self.dirty = True

    def flush(self):
        if self.dirty:
            try:
                payload = {"text": self.text, "tools": self.tools, **self.times}
                if self.activity:
                    payload["activity"] = self.activity
                if self.steps:
                    payload["steps"] = self.steps
                atomic(self.folder / "public.json", encode(payload))
            except (OSError, UnicodeError):
                # Preview failure must not cancel a submitted provider turn.
                pass
            self.last_write = time.monotonic()
            self.dirty = False

    def desktop(self, event, text=""):
        self.accept(event, text)
        if time.monotonic() - self.last_write >= 0.15 or event != "text":
            self.flush()

    def poll(self):
        # The supervisor already owns stdout. Only consume complete lines, in bounded chunks.
        with (self.folder / "stdout").open("rb") as stream:
            stream.seek(self.offset)
            while stream.tell() - self.offset < 1024 * 1024:
                start = stream.tell()
                line = stream.readline(512 * 1024)
                if not line.endswith(b"\n"):
                    if len(line) == 512 * 1024:
                        self.skip_line = True
                        continue
                    stream.seek(start)
                    break
                if self.skip_line:
                    self.skip_line = False
                    continue
                try:
                    data = json.loads(line)
                    if isinstance(data, dict):
                        self._event(data)
                except (ValueError, TypeError, AttributeError, KeyError):
                    continue
            self.offset = stream.tell()
        self.flush()

    def _event(self, item):
        # ACP and app-server adapters emit only current-turn message deltas.
        kind = item.get("type")
        if kind == "labtree.public":
            self.accept(item["event"], item.get("text", ""), item.get("at"))
        elif kind in ("item.started", "item.completed") and isinstance(item.get("item"), dict):
            step = item["item"]
            if step.get("type") == "command_execution":
                self.accept("tool", "Run " + str(step.get("command") or "")[:90])
            elif step.get("type") == "file_change":
                changes = step.get("changes")
                first = changes[0] if isinstance(changes, list) and changes else None
                path = first.get("path") if isinstance(first, dict) else None
                self.accept("tool", "Edit " + str(path or "files"))
            elif step.get("type") == "mcp_tool_call":
                self.accept("tool", "Tool " + str(step.get("tool") or step.get("name") or ""))
        elif kind == "stream_event" and not item.get("parent_tool_use_id"):
            event = item.get("event") or {}
            if event.get("type") == "message_start":
                self.accept("reset")
            elif event.get("type") == "content_block_delta":
                delta = event.get("delta") or {}
                if delta.get("type") == "text_delta":
                    self.accept("text", delta.get("text"))
            elif event.get("type") == "content_block_start" and event.get("content_block", {}).get("type") == "tool_use":
                self.accept("tool", event.get("content_block", {}).get("name", ""))


def _running_turn(job):
    return (
        job["kind"] in ("lead", "agent") and job["state"] == "running"
        and job["id"].startswith(("lead-", "agent-"))
    )


def read(store, job):
    if not _running_turn(job):
        return None
    path = store.dir / "runs" / job["id"] / "public.json"
    try:
        if path.resolve() != path or path.stat().st_size > 256 * 1024:
            return None
        data = json.loads(path.read_bytes())
    except (ValueError, OSError):
        return None
    if not isinstance(data, dict) or not isinstance(data.get("text"), str):
        return None
    return {k: data[k] for k in ("text", "tools", "activity", "steps", "submitted_seconds", "first_text_seconds") if k in data}


def read_task(store, db, job):
    data = read(store, job)
    if data is not None or not _running_turn(job):
        return data
    # Turns started before live previews still report project commands in the journal.
    events = db.execute(
        "SELECT created, json_extract(body,'$.name') AS name, count(*) OVER () AS tools "
        "FROM journal WHERE mission=? AND kind='tool' AND json_extract(body,'$.task')=? "
        "ORDER BY seq DESC LIMIT 12", (job["mission"], job["id"]),
    ).fetchall()
    if not events:
        return None
    started = job["started"] or events[-1]["created"]
    return {
        "text": "", "tools": events[0]["tools"], "activity": events[0]["name"],
        "steps": [
            {"label": e["name"], "elapsed": round(max(0, e["created"] - started), 1)}
            for e in reversed(events)
        ],
    }


read_lead = read_task


def autonomous_summary(store, db):
    missions = db.execute(
        "SELECT id, state, json_extract(spec,'$.goal') AS goal, "
        "(SELECT count(*) FROM journal WHERE mission=m.id AND kind IN ('start','round')) AS round "
        "FROM missions m WHERE state IN ('active','waiting') AND json_extract(spec,'$.mode')='autonomous' "
        "ORDER BY changed DESC LIMIT 4"
    )
    summary = []
    for mission in missions:
        jobs = db.execute(
            "SELECT id, mission, kind, state, started, json_extract(request,'$.instruction') AS label "
            "FROM tasks WHERE mission=? AND kind IN ('lead','agent','run') AND state IN ('starting','running') "
            "ORDER BY state='running' DESC, created DESC", (mission["id"],),
        ).fetchall()
        lead = next((job for job in jobs if job["kind"] == "lead"), None)
        agents = [job for job in jobs if job["kind"] == "agent"]
        runs = [job for job in jobs if job["kind"] == "run"]
        active = lead or (agents[0] if agents else None)
        if active:
            activity = (read_task(store, db, active) or {}).get("activity", "")
            if not activity and active["kind"] == "agent":
                activity = "子 Agent · " + " ".join((active["label"] or "").split())[:90]
        else:
            activity = runs[0]["label"] if runs else ""
        summary.append({
            **mission, "lead_task": lead["id"] if lead else None,
            "active_task": active["id"] if active else None,
            "started": (active and active["started"]) or (runs[0]["started"] if runs else None),
            "activity": activity,
            "running_agents": len(agents),
            "running_runs": len(runs),
        })
    return summary


ANSI = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])")
IMAGES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif"}


def file_kind(path):
    suffix = path.suffix.lower()
    if suffix in IMAGES:
        return "image"
    if suffix in (".json", ".jsonl"):
        return "json"
    if suffix in (".log", ".txt", ".md", ".csv", ".tsv", ".ldr"):
        return "text"
    return "other"


def workspace_output(store, name):
    path = (store.root / name).resolve()
    if not path.is_relative_to(store.root.resolve()):
        raise ValueError("Output directory must stay inside the workspace")
    return path


def _visible(name):
    return not name.startswith(".") and name not in ("__pycache__", "node_modules")


def _roots(store, job):
    roots = {}
    output = store.dir / "runs" / job["id"] / "output"
    request = job["request"]
    if isinstance(request, str):
        request = json.loads(request)
    try:
        if output.resolve() == output:
            roots["output"] = output
        if directory := request.get("output_dir"):
            path = workspace_output(store, directory)
            if all(map(_visible, path.relative_to(store.root).parts)):
                roots["out"] = path
    except (ValueError, OSError, RuntimeError):
        # A run may move or replace its output directory between polls.
        pass
    return roots


def _run_file(root, relative):
    if relative.is_absolute() or not all(map(_visible, relative.parts)):
        raise ValueError("Invalid run file path")
    path = (root / relative).resolve(strict=True)
    if not all(map(_visible, path.relative_to(root).parts)):
        raise ValueError("Hidden run file")
    info = path.stat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("Expected a regular file")
    return path, info


def resolve_run_file(store, job, rel_spec):
    scope, _, name = rel_spec.partition(":")
    try:
        root = _roots(store, job)[scope]
        return _run_file(root, Path(name))[0]
    except (KeyError, OSError, RuntimeError, ValueError) as exc:
        raise ValueError("Invalid or missing run file") from exc


def resolve_workspace_file(store, raw_path):
    text = unquote(str(raw_path or "").strip())
    text = text.split("#", 1)[0].split("?", 1)[0].strip()
    if text.lower().startswith("file://"):
        text = text[7:]
        if text.startswith("localhost/"):
            text = text[9:]
    if not text or "\0" in text:
        raise ValueError("Invalid workspace file path")
    base = store.root.resolve()
    candidate = Path(text)
    try:
        path = candidate.resolve(strict=True) if candidate.is_absolute() else (base / candidate).resolve(strict=True)
        relative = path.relative_to(base)
    except (OSError, RuntimeError, ValueError) as exc:
        raise ValueError("Workspace file not found") from exc
    if not relative.parts or not all(map(_visible, relative.parts)):
        raise ValueError("Hidden workspace file")
    info = path.stat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("Expected a regular file")
    return path


def _files(store, job):
    for scope, root in _roots(store, job).items():
        for folder, dirs, names in os.walk(root):
            dirs[:] = [name for name in dirs if _visible(name)]
            folder = Path(folder)
            for name in names:
                if not _visible(name):
                    continue
                path = folder / name
                relative = path.relative_to(root)
                try:
                    # os.walk skips directory links. Resolve only individual file links on each poll.
                    info = path.lstat()
                    if stat.S_ISLNK(info.st_mode):
                        path, info = _run_file(root, relative)
                    elif not stat.S_ISREG(info.st_mode):
                        continue
                except (OSError, RuntimeError, ValueError):
                    continue
                rel = relative.as_posix()
                yield {
                    "path": f"{scope}:{rel}", "name": name, "relpath": rel,
                    "size": info.st_size, "mtime": info.st_mtime, "kind": file_kind(path),
                }


def _tail(path, limit):
    try:
        if path.resolve() != path or not path.is_file():
            return ""
        with path.open("rb") as stream:
            size = stream.seek(0, os.SEEK_END)
            stream.seek(max(0, size - limit))
            return ANSI.sub("", stream.read(limit).decode("utf-8", errors="replace"))
    except (OSError, RuntimeError):
        return ""


def _read_json_bounded(path: Path, limit: int = 256 * 1024):
    try:
        info = path.stat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
            return None
        raw = path.read_bytes().decode("utf-8", errors="replace").strip()
        if not raw:
            return None
        if path.suffix.lower() == ".jsonl":
            items = []
            for line in raw.splitlines()[:400]:
                line = line.strip()
                if not line:
                    continue
                obj = json.loads(line)
                if isinstance(obj, dict):
                    items.append(obj)
            return items or None
        return json.loads(raw)
    except (OSError, ValueError, TypeError):
        return None


_CURVE_X_KEYS = ("step", "global_step", "epoch", "iter", "iteration", "round")
_CURVE_SKIP_Y = {"step", "global_step", "epoch", "iter", "iteration", "round", "timestamp", "time", "created", "updated_at"}
_CURVE_SKIP_FILES = ("progress.json", "probe_status.json")


def _extract_progress(roots):
    for root in roots.values():
        for name in ("progress.json", "probe_status.json"):
            data = _read_json_bounded(root / name, 64 * 1024)
            if not isinstance(data, dict):
                continue
            if any(k in data for k in ("waves", "workers", "status", "eval_step", "step", "eta")):
                out = {}
                for key in ("status", "eta", "updated_at", "node_id", "detail", "step", "total"):
                    if key in data and isinstance(data[key], (str, int, float, bool)):
                        out[key] = data[key]
                if isinstance(data.get("waves"), list):
                    out["waves"] = [
                        {"name": str(w.get("name", ""))[:80], "status": str(w.get("status", ""))[:40]}
                        for w in data["waves"][:16]
                        if isinstance(w, dict) and w.get("name")
                    ]
                if isinstance(data.get("workers"), list):
                    workers = []
                    for w in data["workers"][:8]:
                        if not isinstance(w, dict):
                            continue
                        item = {}
                        for key in ("name", "regime", "detail", "status"):
                            if isinstance(w.get(key), str):
                                item[key] = w[key][:120]
                        for key in ("eval_step", "step", "total", "progress"):
                            if isinstance(w.get(key), (int, float)):
                                item[key] = w[key]
                        if item:
                            workers.append(item)
                    if workers:
                        out["workers"] = workers
                if out:
                    return out
    return None


def _extract_curves(roots):
    curves = []
    for scope, root in roots.items():
        try:
            entries = sorted(root.iterdir(), key=lambda p: p.name)
        except OSError:
            continue
        for path in entries:
            if len(curves) >= 6:
                return curves
            lower = path.name.lower()
            if not _visible(path.name) or lower in _CURVE_SKIP_FILES:
                continue
            if path.suffix.lower() not in (".json", ".jsonl"):
                continue
            if any(tag in lower for tag in ("config", "manifest", ".done.", "preferences", "traces")):
                continue
            data = _read_json_bounded(path, 256 * 1024)
            if not isinstance(data, list) or len(data) < 3 or not all(isinstance(r, dict) for r in data[:5]):
                continue
            sample = [r for r in data if isinstance(r, dict)]
            x_key = next((k for k in _CURVE_X_KEYS if isinstance(sample[0].get(k), (int, float))), None)
            if not x_key:
                continue
            y_keys = [
                k for k, v in sample[0].items()
                if k not in _CURVE_SKIP_Y and isinstance(v, (int, float)) and not isinstance(v, bool)
            ]
            # Prefer loss / accuracy / reward / score style metrics over memory counters
            preferred = [k for k in y_keys if not k.endswith("_bytes")]
            metrics = (preferred or y_keys)[:4]
            if not metrics:
                continue
            stride = max(1, len(sample) // 120)
            pts = []
            for idx in range(0, len(sample), stride):
                row = sample[idx]
                xv = row.get(x_key)
                if not isinstance(xv, (int, float)):
                    continue
                pt = {x_key: xv}
                for m in metrics:
                    mv = row.get(m)
                    if isinstance(mv, (int, float)) and not isinstance(mv, bool):
                        pt[m] = round(mv, 6) if isinstance(mv, float) else mv
                pts.append(pt)
            if sample and pts and pts[-1].get(x_key) != sample[-1].get(x_key):
                last = sample[-1]
                if isinstance(last.get(x_key), (int, float)):
                    pt = {x_key: last[x_key]}
                    for m in metrics:
                        mv = last.get(m)
                        if isinstance(mv, (int, float)) and not isinstance(mv, bool):
                            pt[m] = round(mv, 6) if isinstance(mv, float) else mv
                    pts.append(pt)
            if len(pts) >= 3:
                curves.append({
                    "name": path.stem,
                    "path": f"{scope}:{path.name}",
                    "x_key": x_key,
                    "metrics": metrics,
                    "points": pts,
                })
    return curves


def _compact_meta(data: dict):
    case = data.get("case") if isinstance(data.get("case"), dict) else {}
    row = data.get("row") if isinstance(data.get("row"), dict) else {}
    metrics = data.get("metrics") if isinstance(data.get("metrics"), dict) else {}
    meta = {}
    for dest, sources in (
        ("case_id", (case.get("id"), data.get("case_id"), data.get("id"))),
        ("family", (case.get("family"), case.get("category"), data.get("family"), data.get("category"))),
        ("split", (case.get("split"), data.get("split"))),
        ("prompt", (case.get("prompt"), data.get("prompt"), data.get("title"), data.get("caption"), data.get("description"))),
    ):
        val = next((v for v in sources if isinstance(v, str) and v.strip()), None)
        if val:
            meta[dest] = " ".join(val.split())[:240]
    badges = []
    badge_sources = [
        ("parts", row.get("parts") if "parts" in row else data.get("parts")),
        ("bricks", row.get("bricks") if "bricks" in row else data.get("bricks")),
        ("stop", row.get("stop_reason") if "stop_reason" in row else data.get("stop_reason")),
        ("valid", row.get("valid") if "valid" in row else data.get("valid")),
        ("passes", row.get("passes") if "passes" in row else data.get("passes")),
        ("score", metrics.get("score") if "score" in metrics else row.get("score", data.get("score"))),
        ("loss", metrics.get("loss") if "loss" in metrics else row.get("loss", data.get("loss"))),
        ("accuracy", metrics.get("accuracy") if "accuracy" in metrics else data.get("accuracy")),
    ]
    for label, val in badge_sources:
        if val is None or isinstance(val, (dict, list)):
            continue
        if isinstance(val, bool):
            badges.append(f"{label}: {'yes' if val else 'no'}")
        elif isinstance(val, float):
            badges.append(f"{label}: {val:.3g}")
        else:
            text = str(val).strip()
            if text and len(text) <= 40:
                badges.append(f"{label}: {text}")
        if len(badges) >= 5:
            break
    if badges:
        meta["badges"] = badges
    return meta or None


def _extract_image_meta(roots, images):
    meta = {}
    for item in images[:160]:
        scope, _, rel = item["path"].partition(":")
        root = roots.get(scope)
        if not root:
            continue
        rel_path = Path(rel)
        stem = rel_path.stem
        candidates = (
            root / "cases" / f"{stem}.json",
            root / rel_path.parent / f"{stem}.json",
            root / "meta" / f"{stem}.json",
        )
        for cand in candidates:
            if cand.is_file():
                data = _read_json_bounded(cand, 64 * 1024)
                if isinstance(data, dict):
                    compact = _compact_meta(data)
                    if compact:
                        meta[item["path"]] = compact
                break
    return meta


def _node_run_dirs(store, node_id: str) -> list[Path]:
    dirs: list[Path] = []
    seen: set[Path] = set()
    db_path = store.dir / "runtime.db"
    if db_path.is_file():
        try:
            from .storage import database

            with database(store, write=False) as db:
                for row in db.execute(
                    "SELECT request FROM tasks WHERE kind='run' AND node=? ORDER BY created DESC LIMIT 12",
                    (node_id,),
                ):
                    try:
                        req = json.loads(row["request"] or "{}")
                    except ValueError:
                        continue
                    out_dir = req.get("output_dir")
                    if not isinstance(out_dir, str) or not out_dir.strip():
                        continue
                    try:
                        p = workspace_output(store, out_dir.strip())
                    except ValueError:
                        continue
                    if p.is_dir() and p not in seen:
                        seen.add(p)
                        dirs.append(p)
        except Exception:
            pass
    fallback = (store.root / "runs" / node_id).resolve()
    try:
        if fallback.is_relative_to(store.root.resolve()) and fallback.is_dir() and fallback not in seen:
            dirs.append(fallback)
    except (OSError, ValueError):
        pass
    return dirs


def load_node_run_curves(store, node_id: str, cfg):
    """Build a standard SwanCharts CurveResponse from autonomous run output directories."""
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from labtree.metrics import _with_resolved_smooth, load_curves_from_dir
    from labtree.models import MetricSpec

    tz_bj = ZoneInfo("Asia/Shanghai")
    run_dirs = _node_run_dirs(store, node_id)
    if not run_dirs:
        return None
    for d in run_dirs:
        rel = d.relative_to(store.root.resolve()).as_posix()
        std = load_curves_from_dir(store.root, rel, cfg)
        if std.get("series"):
            return std

    all_curves = []
    source_rel = run_dirs[0].relative_to(store.root.resolve()).as_posix()
    for d in run_dirs:
        for c in _extract_curves({"out": d}):
            c["_dir"] = d
            all_curves.append(c)
    if not all_curves:
        return None

    metric_keys: list[str] = []
    for c in all_curves:
        for m in c["metrics"]:
            if m not in metric_keys:
                metric_keys.append(m)

    specs: list[MetricSpec] = []
    for idx, k in enumerate(metric_keys):
        lower_better = any(w in k.lower() for w in ("loss", "err", "ppl", "perplexity", "kl"))
        specs.append(
            MetricSpec(
                key=k,
                summary_key=k,
                label=k.replace("_", " "),
                group="train",
                scale=1.0,
                unit="",
                higher_is_better=not lower_better,
                in_table=False,
                primary=(idx == 0),
            )
        )
    active_specs = _with_resolved_smooth(specs, getattr(cfg, "metric_smooth_overrides", {}))

    series = []
    run_series = []
    runs_meta = []
    primary_key = metric_keys[0] if metric_keys else None

    for c in all_curves:
        name = c["name"]
        d: Path = c["_dir"]
        file_path = d / c["path"].partition(":")[2]
        mtime = datetime.fromtimestamp(file_path.stat().st_mtime, tz=tz_bj).strftime("%m-%d %H:%M") if file_path.is_file() else ""
        done_marker = file_path.with_suffix(".done.json")
        completed = done_marker.is_file()
        x_key = c["x_key"]
        pts_by_metric: dict[str, list[dict]] = {}
        last_step = 0
        last_vals: dict[str, float] = {}
        for row in c["points"]:
            xv = row.get(x_key)
            if not isinstance(xv, (int, float)):
                continue
            step = int(xv)
            last_step = max(last_step, step)
            for m in c["metrics"]:
                mv = row.get(m)
                if isinstance(mv, (int, float)):
                    pts_by_metric.setdefault(m, []).append({"step": step, "value": mv, "n": 1})
                    last_vals[m] = mv
        if not pts_by_metric:
            continue
        series_id = name
        series.append({
            "id": series_id,
            "regime": "",
            "arm": name,
            "is_ours": True,
            "metrics": pts_by_metric,
        })
        run_series.append({
            "id": series_id,
            "regime": "",
            "arm": name,
            "seed": "",
            "display_suffix": "",
            "is_ours": True,
            "completed": completed,
            "last_step": last_step,
            "primary_val": last_vals.get(primary_key) if primary_key else None,
            "metrics": pts_by_metric,
        })
        runs_meta.append({
            "id": series_id,
            "regime": "",
            "arm": name,
            "seed": "",
            "last_step": last_step,
            "values": last_vals,
            "summary": {},
            "summary_source": None,
            "status": "completed" if completed else "partial",
            "eval_every": None,
            "final_step": last_step if completed else None,
            "primary_val": last_vals.get(primary_key) if primary_key else None,
            "completed": completed,
            "updated_at": mtime,
            "config": {},
            "command": "",
        })

    if not series:
        return None
    return {
        "source": source_rel,
        "available_metrics": [s.model_dump() for s in active_specs],
        "series": series,
        "run_series": run_series,
        "runs": runs_meta,
        "comparisons": [],
    }


def read_run(store, job, *, max_bytes=16384):
    if job["kind"] != "run":
        raise ValueError("Expected an experiment run")
    folder = store.dir / "runs" / job["id"]
    stdout = _tail(folder / "stdout", max_bytes)
    stderr = _tail(folder / "stderr", max_bytes)
    lines = [line.strip()[:180] for line in (stdout.strip() or stderr).splitlines() if line.strip()]
    roots = _roots(store, job)
    all_images = []
    all_others = []
    for item in _files(store, job):
        if item["kind"] == "image":
            all_images.append(item)
        else:
            all_others.append(item)
    top_images = nlargest(240, all_images, key=lambda item: item["mtime"])
    top_others = nlargest(
        80,
        all_others,
        key=lambda item: (0 if "/" not in item["relpath"] else -1, item["mtime"]),
    )
    files = sorted(top_images + top_others, key=lambda item: item["mtime"], reverse=True)
    result = {
        "task": job["id"], "state": job["state"], "node": job["node"], "started": job["started"],
        "ended": job["ended"], "exit_code": job["exit_code"], "stdout": stdout, "stderr": stderr,
        "lines": lines[-5:], "files": files, "image_count": len(all_images),
        "total_file_count": len(all_images) + len(all_others),
    }
    if progress := _extract_progress(roots):
        result["progress"] = progress
    if curves := _extract_curves(roots):
        result["curves"] = curves
    if image_meta := _extract_image_meta(roots, top_images):
        result["image_meta"] = image_meta
    return result


def active_runs_summary(store, db, mid):
    jobs = db.execute(
        "SELECT * FROM tasks WHERE mission=? AND kind='run' AND state IN ('starting','running') "
        "ORDER BY created DESC LIMIT 4", (mid,),
    )
    active = []
    for row in rows(jobs):
        info = read_run(store, row, max_bytes=4096)
        active.append({
            "id": row["id"], "node": row["node"], "label": row["request"]["instruction"],
            "started": row["started"], "lines": info["lines"][-3:], "image_count": info["image_count"],
        })
    return active
