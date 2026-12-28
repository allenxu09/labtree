"""Local interactive client for a linked goal. The controller owns all model writes."""

from __future__ import annotations

import os
import re
import select
import shlex
import shutil
import subprocess
import sys
import time

import click

from . import goal_chat, native_chat, observations, scheduler
from .schema import Lead
from .service import CHAT_ONLY
from .storage import atomic, database, home, key, mission


def launch(store, mid, chat, *, native=False, observation=None):
    """Open a fixed, generated command in Terminal.app without passing prompts or tokens."""
    if sys.platform != "darwin":
        return False
    provider = chat["provider"]
    directory = goal_chat._file(store, mid, provider).parent
    suffix = ""
    if observation:
        with database(store, write=False) as db:
            observations.resolve(db, mid, observation)
        suffix = "-" + observation
    script = directory / (("Native" if native else "LabTree") + suffix + ".command")
    cli = shutil.which(provider)
    if not cli:
        return False
    command = shlex.join(
        [
            sys.executable,
            "-I",
            "-m",
            "labtree.cli",
            "--repo",
            str(store.root),
            "autonomy",
            "chat",
            mid,
            "--link",
            chat["id"],
            *(["--native"] if native else []),
            *(["--observation", observation] if observation else []),
        ]
    )
    content = (
        "#!/bin/sh\n"
        "export LABTREE_HOME=" + shlex.quote(str(home())) + "\n"
        "export PATH=" + shlex.quote(os.path.dirname(cli)) + ':"$PATH"\n'
        "cd " + shlex.quote(str(directory)) + " || exit 1\n"
        "exec " + command + "\n"
    )
    try:
        atomic(script, content)
        script.chmod(0o700)
        return (
            subprocess.run(
                ["/usr/bin/open", "-a", "Terminal", str(script)],
                check=False,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=5,
            ).returncode
            == 0
        )
    except (OSError, subprocess.TimeoutExpired):
        return False


def clean(text):
    # Do not interpret terminal control sequences in project or model text.
    return re.sub(r"[\x00-\x09\x0b-\x1f\x7f-\x9f]", "", str(text))


def updates(store, mid, ident, cursor):
    with database(store, write=False) as db:
        row, spec = mission(db, mid)
        provider = goal_chat.check(store, mid, spec, ident)
        root = goal_chat._read(goal_chat._file(store, mid, provider)).get("root")
        messages = db.execute(
            """SELECT j.seq, j.id, j.kind, json_extract(j.body,'$.text') AS text,
                      json_extract(j.body,'$.target') AS target,json_extract(j.body,'$.provider') AS provider
               FROM journal j LEFT JOIN journal question
                 ON j.kind='lead_reply' AND question.id=json_extract(j.body,'$.target')
                    AND question.mission=j.mission AND question.kind='lead'
               WHERE j.mission=? AND j.seq>? AND (j.kind='delivery' OR (j.kind IN ('lead','lead_reply')
                 AND (json_extract(coalesce(question.body,j.body),'$.chat_id')=? OR
                   (? IS NOT NULL AND EXISTS (
                     SELECT 1 FROM tasks t JOIN journal p ON p.mission=t.mission
                       AND p.kind='provider' AND json_extract(p.body,'$.task')=t.id
                     WHERE t.mission=j.mission AND t.origin=coalesce(question.id,j.id)
                       AND json_extract(p.body,'$.lane')='discussion' AND json_extract(p.body,'$.root')=?
                   )))))
               ORDER BY j.seq""",
            (mid, cursor, ident, root, root),
        ).fetchall()
        return provider, row["state"], spec.goal, messages


def run(store, mid, ident=None, *, native=False, observation=None):
    selection = None
    if observation:
        with database(store, write=False) as db:
            selection = observations.resolve(db, mid, observation)
    if not ident:
        with database(store, write=False) as db:
            _, spec = mission(db, mid)
            chat = goal_chat.status(store, mid, spec)
        if not chat or chat["provider"] not in goal_chat.NAMES:
            raise ValueError("请选择使用 Claude Code 或 agy 的目标。")
        ident = goal_chat.configure(store, mid, chat["provider"], True)["id"]
    provider, _, goal, _ = updates(store, mid, ident, 0)
    name = goal_chat.NAMES[provider]
    click.secho(f"LabTree  /  {name}" + (" · ACP" if provider == "agy" else ""), bold=True)
    click.echo(clean(goal))
    click.secho("与工作台同步  ·  /native 原生界面  ·  /context 观察  ·  /history 历史  ·  /exit 退出\n", dim=True)

    detached = False

    def view(*, save=False):
        if selection or detached:
            return selection
        with database(store, write=save) as db:
            return observations.visible(store, db, mid, save=save)

    def show_selection():
        item = view()
        if item:
            click.secho(clean(item["title"] + "  ·  " + item["summary"]), fg="cyan")
            click.echo(clean("\n".join(item["facts"])))
            if not native:
                click.echo("下一条提问将引用此观察，输入 /detach 移除。")
        else:
            click.echo("未附带观察。")

    if selection:
        show_selection()

    def enter_native():
        nonlocal selection
        try:
            click.echo(
                "原生界面打开时，网页暂停发送。" + ("退出后同步 agy 的新问答。" if provider == "agy" else "")
            )
            if selection and provider=="agy":
                click.echo(f"agy 不自动发送。粘贴观察，或请它运行 labtree inspect {selection['id']}。")
            native_chat.handoff(store, mid, ident, observation=(selection or {}).get("id"))
            selection = None
            click.secho("已返回双向同步对话。", fg="green")
        except KeyboardInterrupt:
            click.echo("已返回同步对话。")
        except (ValueError, OSError, subprocess.TimeoutExpired) as exc:
            click.secho(clean(exc), fg="yellow")

    if native:
        enter_native()
    cursor = 0
    waiting = None
    prompt = False
    try:
        while True:
            _, state, _, lines = updates(store, mid, ident, cursor)
            for item in lines:
                cursor = item["seq"]
                if item["id"] == waiting:
                    continue
                if prompt:
                    click.echo()
                    prompt = False
                author = "你" if item["kind"] == "lead" else name
                if item["kind"] == "delivery":
                    author = item["provider"] or "LabTree"
                click.secho(author, bold=True, fg="cyan" if author == name else None)
                click.echo(clean(item["text"]) + "\n")
                if waiting and item["target"] == waiting:
                    waiting = None
            if waiting:
                with database(store, write=False) as db:
                    job = db.execute(
                        "SELECT state,summary FROM tasks WHERE mission=? AND origin=? AND kind='lead'",
                        (mid, waiting),
                    ).fetchone()
                if job and job["state"] in ("failed", "cancelled", "unknown"):
                    click.secho(clean(job["summary"] or "请求未完成，请检查任务状态。"), fg="yellow")
                    waiting = None
                else:
                    time.sleep(0.35)
                    continue
            if not prompt:
                click.secho("› ", fg="cyan", nl=False)
                prompt = True
            if not select.select([sys.stdin], [], [], 0.5)[0]:
                continue
            line = sys.stdin.readline()
            text = line.strip()
            prompt = False
            if not line or text in ("/quit", "/exit"):
                return
            if text == "/native":
                enter_native()
                continue
            if text == "/detach":
                detached = True
                selection = None
                click.echo("已移除观察。")
                continue
            if text == "/context":
                show_selection()
                continue
            if text == "/history":
                cursor = 0
                continue
            if not text:
                continue
            try:
                item = view(save=True)
                action = Lead(
                    intent="discuss",
                    text=text,
                    observation=(item or {}).get("id"),
                    focus=(item or {}).get("node"),
                    chat_id=ident,
                    after_completion=state in CHAT_ONLY,
                )
                waiting = scheduler.submit_action(store, mid, action, key("terminal"))
                selection = None
                detached = False
                click.secho(f"{name} 正在回复…", dim=True)
            except (ValueError, OSError) as exc:
                click.secho(clean(exc), fg="yellow")
    except KeyboardInterrupt:
        click.echo()
