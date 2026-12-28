"""Attach the visible selection only when the owner asks the linked agy terminal a question."""

from __future__ import annotations

import json
import os
import shlex
import sys
from contextlib import contextmanager, suppress
from pathlib import Path

from labtree.store import LabTreeStore

from . import observations
from .storage import database, encode, mission, record


def available(root):
    folder = root / ".agents"
    if (
        os.name != "posix"
        or folder.is_symlink()
        or os.path.lexists(folder / "hooks.json")
    ):
        return False
    return os.access(folder if folder.exists() else root, os.W_OK)


@contextmanager
def during_handoff(root, env, run_id, ident, observation):
    """No global configuration. An existing workspace hook always takes precedence."""
    if not available(root):
        yield False
        return
    folder = root / ".agents"
    path = folder / "hooks.json"
    command = shlex.join([sys.executable, "-I", "-m", "labtree.autonomy.agy_view"])
    # Other windows in this workspace must not participate, even for the same account.
    handler = {
        "type": "command",
        "command": f'if [ "$LABTREE_NATIVE_RUN" = {shlex.quote(run_id)} ]; then exec {command}; else echo "{{}}"; fi',
    }
    content = encode({"labtree-view": {"PreInvocation": [handler], "Stop": [handler]}})
    created = None
    own_folder = False
    try:
        try:
            if not folder.exists():
                folder.mkdir(mode=0o700)
                own_folder = True
            if not folder.is_symlink():
                with path.open("x") as file:
                    file.write(content)
                    created = os.fstat(file.fileno())
        except OSError:
            pass
        if created:
            env.update(
                LABTREE_NATIVE_RUN=run_id,
                LABTREE_NATIVE_LINK=ident,
                LABTREE_NATIVE_OBSERVATION=observation or "",
            )
        yield bool(created)
    finally:
        # If the operator edited or replaced the file while working, leave it intact.
        with suppress(OSError):
            if (
                created
                and os.path.samestat(created, path.lstat())
                and path.read_bytes() == content.encode()
            ):
                path.unlink()
        if own_folder:
            with suppress(OSError):
                folder.rmdir()


def message(view):
    # Structured data must stay in the user channel, never in developer or system instructions.
    return (
        "[LabTree view "
        + view["id"]
        + "]\n"
        + observations.GUIDANCE
        + "\n"
        + encode(view)
        + "\n[/LabTree view]"
    )


def hook(store, mid, ident, run_id, observation, data):
    from . import goal_chat

    session = data.get("conversationId")
    event = data.get("hookEventName")
    if (
        event not in ("PreInvocation", "Stop")
        or not session
        or data.get("rootConversationId", session) != session
        or data.get("cwd") != str(store.root)
    ):
        return {}
    with database(store) as db:
        _, spec = mission(db, mid)
        chat = goal_chat.status(store, mid, spec)
        if (
            not chat
            or chat["provider"] != "agy"
            or not chat.get("native")
            or not chat["enabled"]
            or chat["id"] != ident
        ):
            return {}
        path = goal_chat._file(store, mid, "agy")
        if (
            path.with_suffix(".lock").read_text() != run_id
            or goal_chat._read(path).get("session") != session
        ):
            return {}
        busy = path.with_suffix(".view")
        if event == "Stop":
            busy.unlink(missing_ok=True)
            return {}
        if not data.get("lastUserInput") or (
            busy.is_file() and busy.read_text() == run_id
        ):
            return {}
        busy.write_text(run_id)
        previous = db.execute(
            "SELECT json_extract(body,'$.observation') FROM journal WHERE mission=? AND kind='native_view' "
            "AND json_extract(body,'$.run')=? ORDER BY seq DESC LIMIT 1",
            (mid, run_id),
        ).fetchone()
        if observation and not previous:
            view = observations.resolve(db, mid, observation)
        else:
            view = observations.visible(store, db, mid, save=True)
        if not view or (previous and previous[0] == view["id"]):
            return {}
        record(
            db, mid, "native_view", {"run": run_id, "observation": view["id"]}, "agy"
        )
        return {"injectSteps": [{"userMessage": message(view)}]}


if __name__ == "__main__":
    try:
        result = hook(
            LabTreeStore(Path(os.environ["LABTREE_REPO"])),
            os.environ["LABTREE_GOAL"],
            os.environ["LABTREE_NATIVE_LINK"],
            os.environ["LABTREE_NATIVE_RUN"],
            os.getenv("LABTREE_NATIVE_OBSERVATION"),
            json.load(sys.stdin),
        )
    except (KeyError, ValueError, OSError):
        result = {}
    print(encode(result))
