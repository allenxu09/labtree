"""Run two real CPU experiments with external (scripted) decisions, in a new disposable project."""

from __future__ import annotations

import os
import sys
import tempfile
import time
from pathlib import Path

root = Path(tempfile.mkdtemp(prefix="labtree-cpu-"))
os.environ["LABTREE_HOME"] = str(root / "operator")

from labtree.autonomy import evidence, scheduler, service
from labtree.autonomy.schema import Access, Start, Target, parse_command
from labtree.autonomy.storage import authorize, database, tasks
from labtree.models import ProjectConfig
from labtree.store import LabTreeStore

store = LabTreeStore(root / "experiment")
store.init(ProjectConfig(name="CPU demo"))
(store.root / "predict.py").write_text("""import json, os
from pathlib import Path
power = json.loads(os.environ["LABTREE_PARAMS"])["power"]
output = Path(os.environ["LABTREE_OUTPUT"])
(output / "predictions.json").write_text(json.dumps([x ** power for x in range(5)]))
""")
(store.root / "measure.py").write_text("""import json, os
from pathlib import Path
values = json.loads((Path(os.environ["LABTREE_OUTPUT"]) / "predictions.json").read_text())
errors = [(v - x ** 2)**2 for x, v in enumerate(values)]
print(json.dumps({"mse":sum(errors)/len(errors)}))
""")
authorize(
    store,
    Access(
        targets={
            "local": Target(
                commands={"predict": [sys.executable, "predict.py"]},
                evaluators={"check": [sys.executable, "-I", "measure.py"]},
            )
        }
    ),
)
with database(store) as db:
    mid = service.start(store, db, Start(goal="Choose between x and x² on five held-out inputs"))


def send(op, **args):
    with database(store) as db:
        return service.apply(store, db, mid, parse_command.validate_python(dict(op=op, **args)))


protocol = send(
    "protocol", name="Five examples", directions={"mse": "min"}, evaluator="check", split="integers 0..4"
)
for name, power in (("linear", 1), ("quadratic", 2)):
    idea = send("idea", text=f"Try x^{power}", mechanism=name)
    send("fork", node=name, title=name, idea=idea)
    send(
        "dispatch",
        kind="run",
        node=name,
        instruction="Predict",
        command="predict",
        protocol=protocol,
        params={"power": power},
    )

send("control", action="pause")
scheduler.worker(store, once=True)
send("control", action="resume")
# Stop this dispatcher after claiming. The job supervisors outlive it.
scheduler.worker(store, once=True)
for _ in range(120):
    with database(store, write=False) as db:
        jobs = tasks(db, mid)
    if all(t["state"] in ("done", "failed") for t in jobs):
        break
    time.sleep(0.1)
assert [t["state"] for t in jobs] == ["done", "done"], (root, jobs)
comment = send("feedback", text="Preserve the simplest exact solution", targets=["quadratic"])
with database(store, write=False) as db:
    results = evidence.overview(db, mid)
(winner,) = results["comparisons"][protocol]["fronts"]["program"]
assert any(e["id"] == winner and e["body"]["node"] == "quadratic" for e in results["events"])
send("verdict", node="quadratic", status="kept", reason="Exactly fits this test", evidence=[winner])
send("reply", target=comment, text="Kept the quadratic candidate", state="done", results=[winner])
send("control", action="finish")
scheduler.worker(store, once=True)
print((store.dir / "reports" / f"{mid}.md").read_text())
print("Isolated example:", root)
