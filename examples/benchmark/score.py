"""Score each held-out point against the true unit disk and publish aligned samples."""

import json
import os
from pathlib import Path

out = Path(os.environ["LABTREE_OUTPUT"])
examples = (out / "predictions.jsonl").read_text().splitlines()
correct = positives = hits = 0
with (out / "samples.jsonl").open("w") as stream:
    for line in examples:
        row = json.loads(line)
        x, y, predicted = row["x"], row["y"], row["inside"]
        expected = x * x + y * y <= 1
        correct += expected == predicted
        positives += expected
        hits += expected and predicted
        sample = {
            "id": row["id"],
            "input": f"({x}, {y})",
            "expected": "圆内" if expected else "圆外",
            "output": "圆内" if predicted else "圆外",
            "correct": predicted == expected,
            "positive_label": "圆内",
            "positive_score": row["positive_score"],
        }
        stream.write(json.dumps(sample, ensure_ascii=False) + "\n")
print(
    json.dumps(
        {
            "accuracy": correct / len(examples),
            "recall": hits / positives if positives else 0.0,
        }
    )
)
