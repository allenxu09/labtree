"""Compare final measurements from explicit, matching experimental conditions."""

from __future__ import annotations

import json
import re
import statistics
from itertools import combinations
from typing import Any

from labtree.experiment_runs import ExperimentRun
from labtree.models import MetricSpec

# Methods may have different hyperparameters, but their evaluation must be the same.
PROTOCOL = re.compile(
    r"(^|_)(eval|evaluation|validation|test|dataset|data|splits?|task|benchmark|model|"
    r"layer|layers|fpr|threshold|thr|steps|epochs|version|samples|temperature|top_p|top_k|"
    r"tokens|protocol|scorer|decoding|precision|metric|limit|regime)(_|$)", re.IGNORECASE
)


def _measurement(run: ExperimentRun, metric: MetricSpec) -> dict[str, Any]:
    summary = run.summary
    for part in (metric.summary_key or metric.key).split("/")[:-1]:
        if not isinstance(summary.get(part), dict):
            break
        summary = summary[part]
    counts = {k: summary[k] for k in ("n", "sample_count", "num_samples", "eval_count") if k in summary}
    if not counts:
        counts = {
            k: v["n"] for k, v in summary.items()
            if "eval" in k and isinstance(v, dict) and "n" in v
        }
    fields = run.setup.keys() | {
        "dataset", "split", "benchmark", "model", "protocol", "eval_mode", "eval_limit", "eval_split",
    }
    return {
        "step": run.summary.get("step", run.summary.get("steps")),
        "samples": counts,
        **{k: run.summary[k] for k in fields & run.summary.keys() if k != "eval_every" and PROTOCOL.search(k)},
    }


def _different(items: list[dict]) -> list[str]:
    missing = object()
    return sorted(k for k in set().union(*(d.keys() for d in items))
                  if any(d.get(k, missing) != items[0].get(k, missing) for d in items[1:]))


def seed_comparisons(
    runs: list[ExperimentRun], records: list[dict[str, Any]], metric: MetricSpec,
) -> list[dict[str, Any]]:
    groups: dict[tuple[str, str, str], list[int]] = {}
    setups, measurements = {}, {}
    for i, run in enumerate(runs):
        setup = run.setup
        if not setup or not run.seed:
            continue
        # A different evaluation frequency can still give the same final observation.
        setup.pop("eval_every", None)
        method = str(setup.get("arm") or setup.get("method") or run.arm)
        setups[i] = setup
        measurements[i] = _measurement(run, metric)
        measurements[i]["summary_source"] = records[i]["summary_source"]
        counts = list(measurements[i]["samples"].values())
        if counts and type(counts[0]) is int and all(n == counts[0] for n in counts):
            records[i]["samples"] = counts[0]
        key = run.regime, method, json.dumps(setup, sort_keys=True)
        groups.setdefault(key, []).append(i)

    results = []
    paired = []

    def add(kind: str, indices: list[int], fields: list[str], *stats: dict[str, float]) -> None:
        results.append({
            "kind": kind, "metric": metric.key, "runs": [records[i]["id"] for i in indices],
            "fields": fields,
            **({"statistics": list(stats)} if stats else {}),
        })

    for (regime, method, _), indices in groups.items():
        first = indices[0]
        if len(indices) == 1:
            # Explain why an apparent peer was excluded, without exposing its raw config.
            peers = [
                group[0] for (r, m, _), group in groups.items() if (r, m) == (regime, method)
                and runs[group[0]].seed != runs[first].seed
                and (len(group) > 1 or group[0] < first)
            ]
            if peers:
                peer = min(peers, key=lambda j: len(_different([setups[first], setups[j]])))
                add("conditions", [peer, first], _different([setups[first], setups[peer]]))
            continue

        indices.sort(key=lambda i: runs[i].seed)
        seeds = [runs[i].seed for i in indices]
        if len(set(seeds)) != len(seeds):
            add("duplicate", indices, ["seed"])
            continue
        if any(not records[i]["completed"] or metric.key not in records[i]["summary"] for i in indices):
            add("incomplete", indices, [])
            continue
        fields = _different([measurements[i] for i in indices])
        if any(str(runs[i].summary.get("seed", runs[i].seed)) != runs[i].seed for i in indices):
            fields.append("seed")
        counts = measurements[first]["samples"]
        if any(type(n) is not int or n <= 0 for n in counts.values()):
            fields.append("samples")
        cadence = _different([{"eval_every": runs[i].config.get("eval_every")} for i in indices])
        if cadence and measurements[first]["step"] is None:
            fields.extend(cadence)
        if fields:
            add("conditions", indices, fields)
            continue

        values = [records[i]["summary"][metric.key] for i in indices]
        stats = {
            "n": len(values), "mean": statistics.mean(values),
            "sample_variance": statistics.variance(values), "sample_stddev": statistics.stdev(values),
        }
        add("paired", indices, cadence, stats)
        protocol = {k: v for k, v in setups[first].items() if PROTOCOL.search(k)}
        paired.append((indices, (regime, seeds, protocol, measurements[first]), stats))

    for (left, a, left_stats), (right, b, right_stats) in combinations(paired, 2):
        if a != b:
            continue
        differences = [
            records[i]["summary"][metric.key] - records[j]["summary"][metric.key]
            for i, j in zip(left, right)
        ]
        if min(differences) < 0 < max(differences):
            fields = _different([runs[i].setup for i in left + right])
            if "eval_every" not in fields or measurements[left[0]]["step"] is not None:
                add("reversal", left + right, fields, left_stats, right_stats)
    return results
