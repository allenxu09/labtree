"""Restart only a confirmed, explicitly checkpointed exit. Never resubmit an unknown job."""

from __future__ import annotations

import hashlib
import shutil

from .evidence import digest, output_dir
from .storage import encode, find, history, record

NAME = "checkpoint.bin"


def signature(target, command):
    # Do not log operator arguments or dataset paths in the public journal.
    return hashlib.sha256(
        encode([target.host, target.commands[command], target.datasets]).encode()
    ).hexdigest()


def source(db, task):
    if task["kind"] != "run" or not (task["origin"] or "").startswith("run-"):
        return None
    parent = find(db, "tasks", task["origin"])
    if parent["mission"] != task["mission"] or parent["state"] != "interrupted":
        raise ValueError("Invalid checkpoint lineage")
    return parent


def checkpoint(store, ident):
    root = output_dir(store, ident)
    path = root / NAME
    if (
        not root.resolve().is_relative_to(store.dir.resolve())
        or root.is_symlink()
        or path.is_symlink()
        or not path.is_file()
        or not path.stat().st_size
    ):
        raise ValueError("No complete checkpoint published")
    return path


def prepare(store, db, task, folder, target, cmd):
    previous = source(db, task)
    if previous is None:
        return False
    entry = next(
        e["body"] for e in history(db, task["mission"], "recovery") if e["body"]["task"] == task["id"]
    )
    if cmd.command not in target.recovery or signature(target, cmd.command) != entry["config"]:
        raise ValueError("Recovery settings changed since checkpoint creation")
    path = checkpoint(store, previous["id"])
    resume = folder / "resume.bin"
    shutil.copyfile(path, resume)
    if digest(resume) != entry["sha256"]:
        raise ValueError("Checkpoint changed since the interrupted attempt")
    return True


def schedule(store, db, task, request, meta, enqueue):
    mid, ident = task["mission"], task["id"]
    if task["state"] != "running":
        return None
    previous = next((e["body"] for e in history(db, mid, "recovery") if e["body"]["task"] == ident), {})
    attempt = previous.get("retry", 0) + 1
    if attempt > meta["retries"]:
        raise ValueError("Checkpoint retry limit reached")
    next_id = enqueue(store, db, mid, request, ident, recovery=True)
    record(
        db,
        mid,
        "recovery",
        {
            "previous": ident,
            "task": next_id,
            "retry": attempt,
            "node": task["node"],
            "sha256": meta["sha256"],
            "config": meta["config"],
            "revision": task["revision"],
        },
    )
    return next_id
