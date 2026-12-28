"""Read the local workbench entry for this project. No shell or project-provided commands."""

import argparse
import json
import os
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--thread")
    parser.add_argument("--visible", action="store_true")
    args = parser.parse_args()
    if os.getenv("LABTREE_TASK") or os.getenv("LABTREE_GOAL"):
        parser.error(
            "Use the CLI and assignment supplied by this LabTree conversation."
        )
    cwd = Path.cwd().resolve()
    root = next((p for p in (cwd, *cwd.parents) if (p / ".labtree").is_dir()), None)
    links = Path.home() / ".labtree-autonomy" / "agent-links.json"
    entry = (
        json.loads(links.read_text()).get(str(root))
        if root and links.is_file()
        else None
    )
    if not entry:
        print(json.dumps({"linked": False, "project": str(root) if root else None}))
        return
    repo = Path(entry["repo"])
    for path, expected in ((root, entry["source_id"]), (repo, entry["repo_id"])):
        stat = (path / ".labtree").lstat()
        if [stat.st_dev, stat.st_ino] != expected:
            parser.error(
                "Project changed since linking. Do not fall back to a different project."
            )
    command = [
        entry["python"],
        "-I",
        "-m",
        "labtree.cli",
        "--repo",
        str(repo),
        "context",
    ]
    if args.thread:
        command.extend(["--thread", args.thread])
    if args.visible:
        command.append("--visible")
    os.execve(command[0], command, dict(os.environ, LABTREE_HOME=entry["home"]))


if __name__ == "__main__":
    main()
