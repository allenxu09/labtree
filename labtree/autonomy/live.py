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


def read_run(store, job, *, max_bytes=16384):
    if job["kind"] != "run":
        raise ValueError("Expected an experiment run")
    folder = store.dir / "runs" / job["id"]
    stdout = _tail(folder / "stdout", max_bytes)
    stderr = _tail(folder / "stderr", max_bytes)
    lines = [line.strip()[:180] for line in (stdout.strip() or stderr).splitlines() if line.strip()]
    files = nlargest(60, _files(store, job), key=lambda item: item["mtime"])
    return {
        "task": job["id"], "state": job["state"], "node": job["node"], "started": job["started"],
        "ended": job["ended"], "exit_code": job["exit_code"], "stdout": stdout, "stderr": stderr,
        "lines": lines[-5:], "files": files, "image_count": sum(f["kind"] == "image" for f in files),
    }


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
