"""Remote job IDs are generated locally. Never resend a start after an ambiguous SSH failure."""

import json
import subprocess
import time
from pathlib import Path

from .storage import atomic, encode


class UnknownRemote(Exception):
    pass


def execute(host, task_id, workspace, folder, spec, poll, reconnect=False):
    base = f".labtree-jobs/{task_id}"
    ssh = ["ssh", "-oBatchMode=yes", "-oConnectTimeout=10", host]
    sync = ["rsync", "-rt", "-e", "ssh -oBatchMode=yes -oConnectTimeout=10"]

    def remote(command):
        return subprocess.check_output([*ssh, command], timeout=25, text=True, stderr=subprocess.PIPE)

    if not reconnect:
        remote(f"mkdir -p .labtree-jobs && mkdir -m 700 {base} && mkdir {base}/code")
        atomic(folder / "job.json", encode(spec))
        subprocess.run(
            [
                *sync,
                "--exclude=.git",
                "--exclude=.labtree",
                "--exclude=.env*",
                f"{workspace}/",
                f"{host}:{base}/code/",
            ],
            check=True,
            timeout=300,
        )
        subprocess.run(
            [
                *sync,
                str(folder / "job.json"),
                str(Path(__file__).with_name("remote.py")),
                *([str(folder / "resume.bin")] if spec.get("resume") else []),
                f"{host}:{base}/",
            ],
            check=True,
            timeout=45,
        )
        if poll():
            return -1, "Cancelled before remote start"
    try:
        if not reconnect:
            remote(f"python3 {base}/remote.py start")
        cancel_sent = None
        while True:
            cancel = poll()
            if cancel:
                cancel_sent = cancel_sent or time.monotonic()
                if time.monotonic() - cancel_sent > 30:
                    raise UnknownRemote(f"Stop unconfirmed. Inspect {host}:{base}")
                remote(f"touch {base}/cancel" + (f" {base}/kill" if cancel == "kill" else ""))
            result = remote(f"if test -f {base}/result; then cat {base}/result; fi")
            if result:
                data = json.loads(result)
                subprocess.run(
                    [*sync, f"{host}:{base}/output/", str(folder / "output") + "/"], check=True, timeout=300
                )
                return data["code"], data["reason"]
            time.sleep(3)
    except (subprocess.SubprocessError, OSError, ValueError, KeyError) as exc:
        raise UnknownRemote(f"Verify {host}:{base} before retrying ({type(exc).__name__})") from exc
