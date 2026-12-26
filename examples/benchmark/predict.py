"""CPU-only classification fixture. No network, GPU, package downloads or model API."""

import json
import math
import os
import random
from pathlib import Path


def classify(x, y, rule):
    if rule == "square":
        return max(abs(x), abs(y)) <= 0.8
    if rule == "diamond":
        return abs(x) + abs(y) <= 1.30
    if rule == "octagon":
        return max(abs(x), abs(y)) <= 1 and abs(x) + abs(y) <= 1.35
    raise ValueError("Unknown shape")


params = json.loads(os.environ["LABTREE_PARAMS"])
out = Path(os.environ["LABTREE_OUTPUT"])
rng = random.Random(params["seed"])
dataset = params["dataset"]
rule = params["rule"]
with (out / "predictions.jsonl").open("w") as stream:
    for i in range(120):
        if dataset == "edge":
            theta = rng.uniform(0, 2 * math.pi)
            r = rng.uniform(0.84, 1.16)
            x, y = math.cos(theta) * r, math.sin(theta) * r
        elif dataset == "offset":
            x, y = rng.gauss(0.4, 0.7), rng.gauss(-0.3, 0.7)
        elif dataset == "uniform":
            x, y = rng.uniform(-1.5, 1.5), rng.uniform(-1.5, 1.5)
        else:
            raise ValueError("Dataset not registered by this example")
        x, y = round(x, 4), round(y, 4)
        row = {
            "id": f"{dataset}-{params['seed']}-{i:03d}",
            "x": x,
            "y": y,
            "inside": classify(x, y, rule),
        }
        stream.write(json.dumps(row) + "\n")
