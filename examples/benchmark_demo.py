"""Create an isolated CPU example and leave one seed to schedule from the UI."""

import argparse
import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument(
    "--empty", action="store_true", help="Register the demo but launch no jobs."
)
parser.add_argument(
    "--serve", type=int, metavar="PORT", help="Serve the workbench on localhost."
)
args = parser.parse_args()
base = Path(tempfile.mkdtemp(prefix="labtree-bench-")).resolve()
os.environ["LABTREE_HOME"] = str(base / "operator")

from labtree.autonomy import batches, scheduler, service
from labtree.autonomy.schema import Access, Batch, Budget, Start, Target, parse_command
from labtree.autonomy.storage import authorize, database, operator, tasks
from labtree.models import ProjectConfig
from labtree.store import LabTreeStore

store = LabTreeStore(base / "workspace")
store.init(ProjectConfig(name="圆形边界识别", subtitle="CPU · 可复现示例"))
for script in ("predict.py", "score.py"):
    shutil.copyfile(Path(__file__).with_name("benchmark") / script, store.root / script)
target = Target(
    commands={"predict": [sys.executable, "-I", "predict.py"]},
    evaluators={"measure": [sys.executable, "-I", "score.py"]},
)
authorize(store, Access(targets={"local": target}))
with database(store) as db:
    mid = service.start(
        store,
        db,
        Start(
            goal="比较不同形状的边界判定精度",
            mode="assisted",
            limits=Budget(seconds=None, task_seconds=90, runs=96, turns=0, parallel=3),
        ),
    )


def send(op, **options):
    with database(store) as db:
        return service.apply(
            store, db, mid, parse_command.validate_python({"op": op, **options})
        )


checkpoints, protocols = [], []
for node, name in [("square", "正方形"), ("diamond", "菱形"), ("octagon", "八边形")]:
    send("fork", node=node, title=name, bet="用简单不等式判断二维坐标是否位于单位圆内")
    checkpoints.append(
        send("checkpoint", node=node, name=name, version="v1", params={"rule": node})
    )
for dataset, name in [
    ("uniform", "均匀分布"),
    ("offset", "偏移分布"),
    ("edge", "边界附近"),
]:
    protocols.append(
        send(
            "protocol",
            name=name,
            dataset=dataset,
            dataset_version="v1",
            split="test",
            conditions="120 个二维坐标",
            command="predict",
            evaluator="measure",
            directions={"accuracy": "max", "recall": "max"},
        )
    )
command = Batch(
    name="初始评测", checkpoints=checkpoints, protocols=protocols, seeds=[42, 43]
)
with database(store, write=False) as db:
    plan = batches.preview(store, db, mid, command)
if not args.empty:
    send(
        **(
            command.model_dump()
            | {
                "plan_id": plan["plan_id"],
                "only": [c["key"] for c in plan["cells"][:-1]],
            }
        )
    )
    until = time.monotonic() + 120
    while time.monotonic() < until:
        scheduler.worker(store, once=True)
        with database(store, write=False) as db:
            jobs = tasks(db, mid)
        if all(t["state"] == "done" for t in jobs):
            break
        if failure := next(
            (t for t in jobs if t["state"] in ("failed", "cancelled", "unknown")), None
        ):
            raise RuntimeError(f"{store.root}: {failure['summary']}")
        time.sleep(0.25)
    else:
        raise TimeoutError(f"Check the CPU example in {store.root}")
    with database(store, write=False) as db:
        verified = batches.preview(store, db, mid, command)
    if verified["count"] != 1:
        raise RuntimeError(f"Expected one remaining seed in {store.root}")
else:
    jobs = []
    verified = plan
print(
    json.dumps(
        {
            "repo": str(store.root),
            "home": os.environ["LABTREE_HOME"],
            "token_file": str(operator(store) / "token"),
            "mission": mid,
            "url": f"http://127.0.0.1:{args.serve}/evaluations?goal={mid}"
            if args.serve
            else None,
            "done": len(jobs),
            "remaining": verified["count"],
        },
        ensure_ascii=False,
        indent=2,
    ),
    flush=True,
)
if args.serve:
    import uvicorn
    from benchmark_preview import benchmark_routes

    from labtree.server import create_app

    uvicorn.run(
        create_app(store.root, benchmark=benchmark_routes(store, command, mid)),
        host="127.0.0.1",
        port=args.serve,
        log_level="warning",
    )
