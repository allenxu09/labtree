"""Every writer operates on an independent revision. Never check out the user's branch."""

from __future__ import annotations

import fnmatch
import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path

from .schema import TOOL_FREE_CONTEXTS
from .storage import find, home

MODEL_FILE = ".labtree-eval-input"
EXCLUDE = (".git", ".labtree", ".venv", ".env", ".env.*", "__pycache__", "node_modules", ".preview", MODEL_FILE)


def git(root, *args, env=None):
    return subprocess.check_output(
        ["git", "-c", "core.hooksPath=/dev/null", "-C", str(root), *args],
        text=True,
        stderr=subprocess.PIPE,
        timeout=90,
        env=env,
    ).strip()


def git_root(root):
    if not (root / ".git").exists():
        return False
    # An initialized repository with no HEAD is copied like a plain directory.
    try:
        git(root, "rev-parse", "--verify", "--quiet", "HEAD")
    except subprocess.CalledProcessError as exc:
        if exc.returncode == 1:
            return False
        raise
    return Path(git(root, "rev-parse", "--show-toplevel")).resolve() == root


def files_revision(root):
    result = hashlib.sha256()
    def excluded(name):
        return any(fnmatch.fnmatch(name, pattern) for pattern in EXCLUDE)
    paths = []
    for directory, names, files in os.walk(root):
        names[:] = [n for n in names if not excluded(n)]
        paths.extend(Path(directory) / n for n in files if not excluded(n))
    for name in sorted(paths):
        if name.is_symlink() or not name.is_file():
            continue
        result.update(str(name.relative_to(root)).encode())
        with name.open("rb") as f:
            result.update(hashlib.file_digest(f, "sha256").digest())
    return "files-" + result.hexdigest()


def snapshot(root, tmp, *, created=False):
    if not git_root(root):
        return files_revision(root)
    # An alternate index captures tracked edits without staging anything in the source.
    env = dict(
        os.environ,
        GIT_INDEX_FILE=str(tmp / "index"),
        GIT_AUTHOR_NAME="LabTree",
        GIT_COMMITTER_NAME="LabTree",
        GIT_AUTHOR_EMAIL="local@labtree.invalid",
        GIT_COMMITTER_EMAIL="local@labtree.invalid",
    )
    git(root, "read-tree", "HEAD", env=env)
    git(
        root,
        "add",
        "-A" if created else "-u",
        "--",
        ".",
        ":(exclude).labtree",
        ":(exclude).env*",
        ":(exclude).venv",
        ":(exclude).preview",
        env=env,
    )
    tree = git(root, "write-tree", env=env)
    if tree == git(root, "rev-parse", "HEAD^{tree}"):
        return git(root, "rev-parse", "HEAD")
    commit = git(root, "commit-tree", tree, "-p", "HEAD", "-m", "LabTree execution snapshot", env=env)
    git(root, "update-ref", f"refs/labtree/snapshots/{commit}", commit)
    return commit


def edit_basis(store, db, task):
    """Compare the same branch tip at checkout and publication, including a local dirty base."""
    from .batches import source_tag

    req = json.loads(task["request"])
    current = branch_source(db, task["node"], req["idea"])
    return current["final_revision"] if current else source_tag(store)


def combine(store, db, mid, cmd):
    """Combine two explicitly chosen managed edits into a detached snapshot. Never touch HEAD."""
    if not git_root(store.root):
        raise ValueError("自动合并需要 Git 快照。普通目录可以记录方案来源。")
    parents = []
    nodes = []
    for ident in cmd.combine:
        job = find(db, "tasks", ident)
        req = json.loads(job["request"])
        if (
            job["mission"] != mid
            or not job["node"]
            or job["state"] != "done"
            or not req["edit"]
            or not job["final_revision"]
            or job["final_revision"].startswith("files-")
        ):
            raise ValueError("请选择当前目标内两个已完成的编辑快照。")
        current = branch_source(db, job["node"])
        if (
            not current
            or current["id"] != ident
            or db.execute(
                "SELECT 1 FROM tasks WHERE node=? AND state IN ('starting','running','stopping','killing','unknown') "
                "AND json_extract(request,'$.edit')",
                (job["node"],),
            ).fetchone()
        ):
            raise ValueError("来源版本已经变化或仍在编辑，请复核最新快照。")
        parents.append(job["final_revision"])
        nodes.append(job["node"])
    if (
        cmd.revision
        or len(set(nodes)) != 2
        or len(nodes) != 2
        or nodes[0] != cmd.parent
        or set(cmd.contributions) != {nodes[1]}
    ):
        raise ValueError("合并需要按主版本和贡献版本顺序指定两个不同的编辑任务。")
    try:
        tree = git(store.root, "merge-tree", "--write-tree", *parents)
    except subprocess.CalledProcessError as exc:
        if exc.returncode == 1:
            raise ValueError("两个快照存在合并冲突，已保留双方版本，请先处理冲突。") from exc
        raise ValueError("无法合并这两个快照，请检查共同来源和本机 Git。") from exc
    env = dict(
        os.environ,
        GIT_AUTHOR_NAME="LabTree",
        GIT_COMMITTER_NAME="LabTree",
        GIT_AUTHOR_EMAIL="local@labtree.invalid",
        GIT_COMMITTER_EMAIL="local@labtree.invalid",
    )
    commit = git(
        store.root,
        "commit-tree",
        tree,
        "-p",
        parents[0],
        "-p",
        parents[1],
        "-m",
        "LabTree isolated combination",
        env=env,
    )
    git(store.root, "update-ref", "refs/labtree/snapshots/" + commit, commit)
    return commit


def predecessor(db, task):
    req = json.loads(task["request"])
    if (
        task["kind"] != "run"
        and req["edit"]
        and db.execute(
            "SELECT 1 FROM journal WHERE kind='handoff' AND json_extract(body,'$.task')=?", (task["id"],)
        ).fetchone()
    ):
        return find(db, "tasks", task["origin"])
    if req["resume"]:
        return find(db, "tasks", req["resume"])
    return branch_source(db, task["node"], req["idea"])


def branch_source(db, name, idea=None):
    while name or idea:
        row = db.execute(
            "SELECT * FROM tasks WHERE state='done' AND node IS ? AND final_revision IS NOT NULL "
            "AND (node IS NOT NULL OR json_extract(request,'$.idea')=?) "
            "AND json_extract(request,'$.edit')=1 ORDER BY ended DESC LIMIT 1",
            (name, idea),
        ).fetchone()
        if row:
            return row
        parent = db.execute(
            "SELECT body FROM journal WHERE kind='fork' AND json_extract(body,'$.node')=? "
            "ORDER BY seq DESC LIMIT 1",
            (name,),
        ).fetchone()
        if not parent:
            return None
        fork = json.loads(parent[0])
        if fork.get("combined_revision"):
            return {"id": fork["node"], "final_revision": fork["combined_revision"], "node": fork["node"]}
        if fork["revision"]:
            return find(db, "tasks", fork["revision"])
        name = fork["parent"]
    return None


def prepare(store, task, base, run_dir, session=None):
    req = json.loads(task["request"])
    workspace = home() / "workspaces" / task["mission"] / task["id"]
    if session and session.lane:
        # Native runtimes can bind a conversation to its original working directory.
        workspace = workspace.with_name("live-" + session.root)
        if session.lane.startswith("edit:") and workspace.exists():
            raise ValueError("An editor checkout is already active")
    workspace.parent.mkdir(parents=True, exist_ok=True)
    if (req["context"] in TOOL_FREE_CONTEXTS and task["kind"] == "agent") or task["kind"] == "lead":
        if workspace.is_symlink():
            raise ValueError("Invalid agent workspace")
        workspace.mkdir(exist_ok=bool(session and session.previous))
        return workspace, None
    if base and not base["final_revision"]:
        raise ValueError("没有可复用的执行版本。")
    if git_root(store.root) and not (base and base["final_revision"].startswith("files-")):
        revision = base["final_revision"] if base else snapshot(store.root, run_dir)
        git(store.root, "worktree", "add", "--detach", str(workspace), revision)
        for link in workspace.rglob("*"):
            if link.is_symlink() and not link.resolve().is_relative_to(workspace):
                raise ValueError("External symlink in checkout")
        return workspace, revision
    source = Path(base["workspace"]) if base else store.root
    if source.is_relative_to(workspace) or workspace.is_relative_to(source):
        raise ValueError("Keep LABTREE_HOME outside the experimental repository")
    shutil.copytree(source, workspace, ignore=shutil.ignore_patterns(*EXCLUDE), symlinks=True)
    # Do not leave writable symlinks back into the author's directory.
    for entry in workspace.rglob("*"):
        if entry.is_symlink():
            entry.unlink()
    revision = snapshot(workspace, run_dir)
    if base and revision != base["final_revision"]:
        raise ValueError("Source version has changed")
    return workspace, revision

def archive_editor(store, cwd, task):
    """Archive a completed checkout before the session pathname can be used again."""
    saved = cwd.with_name(task["id"])
    if git_root(cwd):
        git(store.root, "worktree", "move", str(cwd), str(saved))
    else:
        cwd.rename(saved)
    return saved
