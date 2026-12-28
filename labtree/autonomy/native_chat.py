"""Opt-in handoff to the original terminal UI. Never join unrelated native sessions."""

from __future__ import annotations

import fcntl
import json
import shlex
import subprocess
import sys
from contextlib import nullcontext
from pathlib import Path

from labtree.store import LabTreeStore

from . import agy_acp, agy_view, goal_chat, observations, progress
from .storage import database, encode, key, mission, record


def _question(db, mid, ident, provider, run_id, text, selection=None):
    return record(
        db,
        mid,
        "lead",
        {
            "intent": "discuss",
            "text": text[:32000],
            "chat_id": ident,
            "targets": [],
            "chat_provider": provider,
            "native_run": run_id,
            **({"observation": selection["id"], "focus": selection["node"]} if selection else {}),
        },
        provider,
    )


def _answer(db, mid, provider, question, text):
    record(db, mid, "lead_reply", {"target": question, "intent": "discuss", "text": text[:32000]}, provider)


def claude_hook(store, mid, ident, run_id, data, observation=None):
    if data.get("agent_id") or data.get("hook_event_name") not in ("UserPromptSubmit", "Stop"):
        return
    with database(store) as db:
        _, spec = mission(db, mid)
        chat = goal_chat.status(store, mid, spec)
        path = goal_chat._file(store, mid, "claude")
        if not (
            chat
            and chat["enabled"]
            and chat.get("native")
            and chat["id"] == ident
            and chat["provider"] == "claude"
            and path.with_suffix(".lock").read_text() == run_id
            and goal_chat._read(path).get("session") == data.get("session_id")
        ):
            return
        if data["hook_event_name"] == "UserPromptSubmit" and data.get("prompt"):
            selected = None
            if observation and not db.execute(
                "SELECT 1 FROM journal WHERE mission=? AND kind='lead' AND source='claude' "
                "AND json_extract(body,'$.native_run')=?", (mid, run_id)
            ).fetchone():
                selected = observations.resolve(db, mid, observation)
            else:
                selected = observations.visible(store, db, mid, save=True)
            _question(db, mid, ident, "claude", run_id, data["prompt"], selected)
            if selected:
                return {"hookSpecificOutput": {"hookEventName": "UserPromptSubmit",
                                               "additionalContext": observations.GUIDANCE + "\n" + encode(selected)}}
        if data["hook_event_name"] == "Stop" and data.get("last_assistant_message"):
            question = db.execute(
                "SELECT id FROM journal WHERE mission=? AND kind='lead' AND source='claude' "
                "AND json_extract(body,'$.native_run')=? ORDER BY seq DESC LIMIT 1",
                (mid, run_id),
            ).fetchone()
            if (
                question
                and not db.execute(
                    "SELECT 1 FROM journal WHERE mission=? AND kind='lead_reply' AND json_extract(body,'$.target')=?",
                    (mid, question[0]),
                ).fetchone()
            ):
                _answer(db, mid, "claude", question[0], data["last_assistant_message"])


def _claude_args(store, mid, ident, run_id, session, observation=None):
    command = shlex.join(
        [sys.executable, "-I", "-m", "labtree.autonomy.native_chat", str(store.root), mid, ident, run_id, *([observation] if observation else [])]
    )
    hooks = {
        name: [{"hooks": [{"type": "command", "command": command}]}] for name in ("UserPromptSubmit", "Stop")
    }
    return [
        "claude",
        "--resume",
        session,
        "--setting-sources",
        "user",
        "--settings",
        encode({"hooks": hooks}),
        "--permission-mode",
        "plan",
        "--strict-mcp-config",
    ]


def _history(session, cwd, env):
    result = subprocess.run(
        [sys.executable, "-I", agy_acp.__file__, "", "", "", session, "--history"],
        cwd=cwd,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=25,
        check=False,
    )
    if result.returncode:
        raise ValueError("无法通过 agy ACP 读取该目标的历史。")
    return json.loads(result.stdout)["turns"]


def _agy_import(store, mid, ident, run_id, before, after):
    if after[: len(before)] != before:
        raise ValueError("agy 历史已变化，已跳过不确定的消息以避免重复。")
    with database(store) as db:
        _, spec = mission(db, mid)
        if goal_chat.check(store, mid, spec, ident) != "agy":
            return
        shared = [observations.resolve(db, mid, row[0]) for row in db.execute(
            "SELECT json_extract(body,'$.observation') FROM journal WHERE mission=? AND kind='native_view' "
            "AND json_extract(body,'$.run')=? ORDER BY seq", (mid, run_id)
        )]
        for pair in after[len(before) :]:
            text = pair["question"].removeprefix("/plan ").strip()
            selected = None
            for item in shared:
                injected = agy_view.message(item)
                if injected in text:
                    text = text.replace(injected, "").strip()
                    selected = item
            if text:
                q = _question(db, mid, ident, "agy", run_id, text, selected)
                if pair["answer"]:
                    _answer(db, mid, "agy", q, pair["answer"])


def handoff(store, mid, ident, *, observation=None):
    """Only one client writes a native session at a time, including during handoff."""
    with database(store, write=False) as db:
        _, spec = mission(db, mid)
        provider = goal_chat.check(store, mid, spec, ident)
    path = goal_chat._file(store, mid, provider)
    run_id = key("terminal")
    with path.with_suffix(".lock").open("a+") as lock:
        with database(store) as db:
            _, spec = mission(db, mid)
            goal_chat.check(store, mid, spec, ident)
            if observation:
                observations.resolve(db, mid, observation)
            link = goal_chat._read(path)
            session = link.get("session")
            workspace, key_for_session = goal_chat.session_settings(store, spec, provider)
            if not session or link.get("key") != key_for_session or link.get("full"):
                raise ValueError("先在同步对话里发一条消息，生成原生会话后再输入 /native。")
            if db.execute(
                "SELECT 1 FROM tasks WHERE mission=? AND kind='lead' AND state IN "
                "('queued','held','starting','running','stopping','killing','unknown')",
                (mid,),
            ).fetchone():
                raise ValueError("等当前消息处理完后再切换到原生界面。")
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as exc:
                raise ValueError("这条会话已在另一个原生终端打开。") from exc
            lock.truncate(0)
            lock.write(run_id)
            lock.flush()
            record(db, mid, "chat_native", {"provider": provider, "active": True})
        try:
            env = goal_chat.environment(provider, link)
            cwd = store.root if workspace else path.parent / "discussion"
            if workspace:
                env = progress.environment(store, mid, env)
            if provider == "claude":
                argv = _claude_args(store, mid, ident, run_id, session, observation)
                if workspace:
                    argv[argv.index("--permission-mode") + 1] = "bypassPermissions"
            else:
                before = _history(session, cwd, env)
                mode = ["--dangerously-skip-permissions", "--mode", "accept-edits"] if workspace else [
                    "--sandbox", "--mode", "plan"]
                argv = ["agy", "--no-server", *mode, "--conversation", session]
            if spec.models.get(provider):
                argv += ["--model", spec.models[provider]]
            if spec.efforts.get(provider):
                argv += ["--effort", spec.efforts[provider]]
            auto_view = provider == "agy" and workspace
            context = agy_view.during_handoff(cwd, env, run_id, ident, observation) if auto_view else nullcontext(False)
            try:
                with context as attached:
                    if provider=="agy" and observation and not attached:
                        print(f"保留原项目配置。可让 agy 运行 labtree inspect {observation} 读取本次观察。")
                    result = subprocess.run(argv, cwd=cwd, env=env, check=False)
            finally:
                if provider == "agy":
                    path.with_suffix(".view").unlink(missing_ok=True)
                    _agy_import(store, mid, ident, run_id, before, _history(session, cwd, env))
            if result.returncode:
                raise ValueError("原生界面已退出，请在终端检查该工具的提示。")
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)
            with database(store) as db:
                record(db, mid, "chat_native", {"provider": provider, "active": False})


if __name__ == "__main__":
    root, mid, ident, run_id, *refs = sys.argv[1:]
    result = claude_hook(LabTreeStore(Path(root)), mid, ident, run_id, json.load(sys.stdin), refs[0] if refs else None)
    if result:
        print(encode(result))
