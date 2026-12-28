"""Standalone stdlib job supervisor. Also uploaded to an authorized SSH host."""

import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path


def supervise(directory):
    spec = json.loads((directory / "job.json").read_text())
    output = directory / "output"
    output.mkdir(exist_ok=True)
    env = dict(
        os.environ,
        LABTREE_OUTPUT=str(output),
        LABTREE_PARAMS=json.dumps(spec["params"]),
        LABTREE_DATASETS=json.dumps(spec["datasets"]),
        CUDA_VISIBLE_DEVICES=",".join(spec["devices"]),
    )
    for name in ("LABTREE_CHECKPOINT", "LABTREE_RESUME_FROM"):
        env.pop(name, None)
    if spec.get("checkpoint"):
        env["LABTREE_CHECKPOINT"] = str(output / spec["checkpoint"])
    if spec.get("resume"):
        env["LABTREE_RESUME_FROM"] = str(directory / "resume.bin")
    limit = time.monotonic() + spec["timeout"] if spec.get("timeout") is not None else float("inf")
    code, reason = -1, ""
    with (directory / "stdout").open("wb") as out, (directory / "stderr").open("wb") as err:
        try:
            proc = subprocess.Popen(
                spec["argv"],
                cwd=directory / "code",
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=out,
                stderr=err,
                start_new_session=True,
            )
            while proc.poll() is None:
                if (directory / "cancel").exists() or time.monotonic() >= limit:
                    reason = "cancelled" if (directory / "cancel").exists() else "deadline"
                    hard = (directory / "kill").exists()
                    os.killpg(proc.pid, signal.SIGKILL if hard else signal.SIGTERM)
                    try:
                        proc.wait(5)
                    except subprocess.TimeoutExpired:
                        os.killpg(proc.pid, signal.SIGKILL)
                    break
                time.sleep(0.5)
            code = proc.wait()
        except (OSError, ValueError, subprocess.SubprocessError) as exc:
            reason = str(exc)
    (directory / "result.tmp").write_text(json.dumps({"code": code, "reason": reason}))
    os.replace(directory / "result.tmp", directory / "result")


if __name__ == "__main__":
    directory = Path(__file__).parent.resolve()
    if sys.argv[1] == "start":
        # The marker remains on the host across lost SSH acknowledgements.
        (directory / "claimed").touch(exist_ok=False)
        subprocess.Popen(
            [sys.executable, __file__, "supervise"],
            start_new_session=True,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    else:
        supervise(directory)
