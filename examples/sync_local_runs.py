"""Mirror future direct-child runs between two operator-selected local directories."""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import stat
import tempfile
from contextlib import contextmanager
from pathlib import Path

CONFIG, TRACE, SUMMARY = "config.json", "metrics.jsonl", "summary.json"


@contextmanager
def _directory(name, parent=None):
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    try:
        yield fd
    finally:
        os.close(fd)


def _identity(fd):
    info = os.fstat(fd)
    return [info.st_dev, info.st_ino]


def _read(fd, name, *, optional=False):
    try:
        file = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    except FileNotFoundError:
        if optional:
            return b""
        raise
    with os.fdopen(file, "rb") as stream:
        info = os.fstat(file)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("expected a single regular file")
        return stream.read()


def _snapshot(fd, name):
    config = _read(fd, CONFIG)
    cfg = json.loads(config)
    if not isinstance(cfg, dict) or not any(
        type(cfg.get(k)) in (int, str) and str(cfg[k]).strip() for k in ("seed", "arm", "method", "run_id")
    ):
        raise ValueError("missing run identity")
    if cfg.get("run_dir") and Path(cfg["run_dir"]).name != name:
        raise ValueError("run directory mismatch")
    trace = _read(fd, TRACE, optional=True)
    last = None
    for line in trace.splitlines(keepends=True):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except ValueError:
            if line.endswith((b"\n", b"\r")):
                raise
            trace = trace[:-len(line)]  # A writer may still be appending this row.
            break
        step = row.get("step") if isinstance(row, dict) else None
        if type(step) is not int or step < 0 or (last is not None and step < last):
            raise ValueError("invalid step sequence")
        last = step

    if last is not None and type(cfg.get("steps")) is int and last > cfg["steps"]:
        raise ValueError("trace exceeds configured steps")
    files = {CONFIG: config}
    if trace:
        files[TRACE] = trace
    summary = _read(fd, SUMMARY, optional=True)
    if summary:
        result = json.loads(summary)
        if not isinstance(result, dict) or not result:
            raise ValueError("invalid summary")
        if any(cfg[k] != result[k] for k in ("arm", "method", "seed", "fingerprint", "steps")
               if k in cfg and k in result):
            raise ValueError("summary disagrees with config")
        if result.get("failed") or result.get("status") in ("failed", "error", "aborted"):
            files[SUMMARY] = summary
        elif result.get("completed", True) is True:
            total = cfg.get("steps", result.get("steps"))
            if last is None or (total is not None and last != total) or result.get("step", last) != last:
                raise ValueError("final measurements not yet complete")
            files[SUMMARY] = summary
    return files


def _stamp(fd, files):
    return [_identity(fd), {k: hashlib.sha256(v).hexdigest() for k, v in files.items()}]


def _publish(fd, files, previous, dry_run):
    prior = {}
    if previous:
        if set(os.listdir(fd)) != set(previous[1]):
            raise ValueError("destination changed outside this sync")
        prior = {k: _read(fd, k) for k in previous[1]}
        if _stamp(fd, prior) != previous:
            raise ValueError("destination changed outside this sync")
        if files[CONFIG] != prior[CONFIG] or not files.get(TRACE, b"").startswith(prior.get(TRACE, b"")):
            raise ValueError("source rewrote existing data")
    if not dry_run:
        for name, contents in files.items():
            if prior.get(name) == contents:
                continue
            # Never replace files. Only a trace owned by this sync can grow.
            flags = os.O_APPEND if name in prior else os.O_CREAT | os.O_EXCL
            file = os.open(name, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK | flags, 0o600, dir_fd=fd)
            with os.fdopen(file, "r+b") as stream:
                info = os.fstat(file)
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or stream.read() != prior.get(name, b""):
                    raise ValueError("destination changed during sync")
                stream.write(contents[len(prior.get(name, b"")):])
    return files != prior


def sync_local_runs(source: Path, target: Path, state: Path, *, init=False, dry_run=False, exclude=()):
    if source.is_symlink() or target.is_symlink() or state.is_symlink():
        raise ValueError("directory or state links are not supported")
    source, target = source.resolve(strict=True), target.resolve(strict=True)
    state = state.resolve()
    if source.is_relative_to(target) or target.is_relative_to(source) or any(
        state.is_relative_to(root) for root in (source, target)
    ):
        raise ValueError("source, target and state must be separate")
    changes = {"added": [], "updated": [], "skipped": {}}
    with _directory(source) as src, _directory(target) as dst:
        fcntl.flock(dst, fcntl.LOCK_EX | fcntl.LOCK_NB)
        roots = [str(source), _identity(src), str(target), _identity(dst)]
        names = {n for n in os.listdir(src) if not n.startswith(".") and n.isprintable()
                 and stat.S_ISDIR(os.stat(n, dir_fd=src, follow_symlinks=False).st_mode)}
        if init:
            if state.exists():
                raise ValueError("state already initialized")
            original = ""
            saved = {"roots": roots, "ignored": sorted(names | set(os.listdir(dst))), "active": {}}
            changes["baseline"] = len(names)
        else:
            original = state.read_text()
            saved = json.loads(original)
            if saved["roots"] != roots:
                raise ValueError("configured directories changed")
        active = saved["active"]
        ignored = set(saved["ignored"]) | set(exclude)
        for name in sorted(names - ignored):
            previous = active.get(name)
            if not previous and os.path.lexists(target / name):
                ignored.add(name)
                continue
            try:
                with _directory(name, src) as folder:
                    files = _snapshot(folder, name)
                if not previous:
                    if dry_run:
                        changes["added"].append(name)
                        continue
                    os.mkdir(name, 0o700, dir_fd=dst)
                with _directory(name, dst) as folder:
                    if _publish(folder, files, previous, dry_run):
                        changes["updated" if previous else "added"].append(name)
                    if SUMMARY in files:
                        ignored.add(name)
                    else:
                        active[name] = _stamp(folder, files)
            except (OSError, ValueError, TypeError) as exc:
                changes["skipped"][name] = str(exc)
        for name in ignored:
            active.pop(name, None)
        saved["ignored"] = sorted(ignored)
        encoded = json.dumps(saved, sort_keys=True)
        if not dry_run and encoded != original:
            with tempfile.NamedTemporaryFile("w", dir=state.parent, delete=False) as temp:
                temp.write(encoded)
            os.replace(temp.name, state)
    return changes


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("source", "target", "state"):
        parser.add_argument("--" + arg, type=Path, required=True)
    parser.add_argument("--init", action="store_true", help="Register current names without copying history.")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--exclude", action="append", default=[], help="Permanently reserve this name for another source.")
    try:
        print(json.dumps(sync_local_runs(**vars(parser.parse_args())), ensure_ascii=False))
    except (OSError, ValueError, KeyError) as error:
        parser.error(str(error))
