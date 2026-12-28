"""Find run directories without requiring either a first reading or a final report."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

CONFIG_FILES = ("config.json", "args.json", "hparams.json")
RUN_FILES = {*CONFIG_FILES, "summary.json", "metrics.jsonl"}
# These identify a launch, not its experimental conditions.
LAUNCH_KEYS = {
    "seed", "run_dir", "output_dir", "run_id", "run_name", "log_dir", "fingerprint",
    "timestamp", "created_at", "updated_at", "command", "cmd",
}


def run_files(source: Path):
    # A report is not permission to scan its parent tree. An individual trace
    # can still use the other files belonging to that one run.
    if source.is_file():
        if source.name not in RUN_FILES:
            return
        paths = source.parent.iterdir()
    else:
        paths = source.rglob("*")
    for path in paths:
        if path.name in RUN_FILES and path.is_file() and not path.is_symlink():
            try:
                yield path, path.stat()
            except OSError:
                # A writer may replace a file between directory traversal and stat.
                continue


def _read_dict(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


@dataclass
class ExperimentRun:
    path: Path
    regime: str
    arm: str
    seed: str
    config: dict[str, Any]
    summary: dict[str, Any]
    has_trace: bool
    mtime: float

    @property
    def setup(self) -> dict[str, Any]:
        # The table only renders a handful of values. Compare the entire nested config.
        return {k: v for k, v in self.config.items() if k not in LAUNCH_KEYS}

    @property
    def status(self) -> str:
        state = str(self.summary.get("status", "")).lower()
        if state in {"error", "failed", "cancelled", "canceled", "aborted"} or self.summary.get("failed"):
            return "failed"
        if self.summary.get("completed", bool(self.summary) and state in {"", "done", "completed", "success"}):
            return "completed"
        return "partial" if self.has_trace or self.summary else "pending"


def discover_runs(source: Path) -> list[ExperimentRun]:
    base = source.parent if source.is_file() else source
    directories: dict[Path, dict[str, float]] = {}
    for path, info in run_files(source):
        directories.setdefault(path.parent, {})[path.name] = info.st_mtime
    runs = []
    for directory, files in sorted(directories.items()):
        summary = _read_dict(directory / "summary.json") if "summary.json" in files else {}
        config: dict[str, Any] = {}
        for key in ("hparams", "args", "config"):
            if isinstance(summary.get(key), dict):
                config.update(summary[key])
        for name in reversed(CONFIG_FILES):
            if name in files:
                config.update(_read_dict(directory / name))

        if not ({"metrics.jsonl", "summary.json"} & files.keys()) and not (
            {"seed", "arm", "method", "run_id", "run_dir", "train_steps", "steps"} & config.keys()
        ):
            continue  # Ignore e.g. model checkpoint config.json files.
        parts = directory.relative_to(base).parts
        regime = parts[-3] if len(parts) >= 3 else ""
        arm = parts[-2] if len(parts) >= 2 else directory.name
        seed = config.get("seed", summary.get("seed"))
        if not isinstance(seed, (str, int)) or isinstance(seed, bool):
            match = re.fullmatch(r"(?:s(?:eed)?[_-]?)?(\d+)", directory.name, re.IGNORECASE)
            seed = match[1] if match and len(parts) >= 2 else ""
        runs.append(ExperimentRun(
            directory, regime, arm, str(seed), config, summary,
            "metrics.jsonl" in files, max(files.values()),
        ))
    # A shared parent directory alone cannot establish a multi-seed experiment.
    groups: dict[tuple[str, str], list[ExperimentRun]] = {}
    for run in runs:
        groups.setdefault((run.regime, run.arm), []).append(run)
    for group in groups.values():
        if len(group) == 1:
            continue
        seeds = {r.seed for r in group if r.seed}
        if len(seeds) != len(group) or any(r.setup != group[0].setup for r in group[1:]):
            for run in group:
                run.arm = str(run.path.relative_to(base))
    return runs
