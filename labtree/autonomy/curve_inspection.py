"""Read-only, version-scoped lookups for workbench observations."""

from __future__ import annotations

import math
import re

from labtree.experiment_runs import discover_runs
from labtree.metrics import (
    _flatten_dict,
    _resolve_path,
    effective_node_config,
    load_curves_from_dir,
)
from labtree.models import MetricSpec


def _step_bounds(steps):
    match = re.fullmatch(r"(\d+)(?::(\d+))?", steps)
    if not match or int(match[1]) > int(match[2] or match[1]):
        raise ValueError("Use --steps A:B with 0 <= A <= B, or one step")
    return int(match[1]), int(match[2] or match[1])


def _select(data, runs, seed):
    grouped = data["series"]
    individual = [r for r in data["run_series"] if seed is None or r["seed"] == seed]
    if not runs:
        if seed is not None and not individual:
            raise ValueError("No measured run with that seed")
        return ("seeds", individual) if seed is not None else ("grouped", grouped)
    selected = {}
    modes = set()
    for name in runs:
        exact = [s for s in grouped if s["id"] == name] if seed is None else []
        if not exact:
            exact = [s for s in individual if s["id"] == name]
        candidates = individual if seed is not None else grouped
        matches = exact or [s for s in candidates if name in {s["arm"], f'{s["regime"]}/{s["arm"]}'}]
        if len(matches) != 1:
            raise ValueError("Ambiguous arm, use an exact series ID" if matches else "No matching measured series")
        series = matches[0]
        modes.add("seeds" if "seed" in series else "grouped")
        selected[series["id"]] = series
    if len(modes) > 1:
        raise ValueError("Do not mix grouped series and individual seed IDs in one query")
    return modes.pop(), list(selected.values())


def inspect_curves(store, node, runs, metric, steps, seed, raw, last):
    item = store.get_node(node)
    if not item:
        raise ValueError("Unknown project version")
    bounds = _step_bounds(steps) if steps is not None else None
    cfg = effective_node_config(store.load_config(), item)
    if metric and all(m.key != metric for m in cfg.metrics):
        # Explicit lookups need not fall within the dashboard's auto-discovery limit.
        cfg = cfg.model_copy(update={"metrics": [MetricSpec(key=metric, label=metric, in_table=False)]})
    data = load_curves_from_dir(store.root, item.metrics_source, cfg, raw=raw)
    mode, selected = _select(data, runs, seed)
    result = []
    for series in selected:
        measurements = {}
        for key, points in series["metrics"].items():
            if metric is not None and key != metric:
                continue
            if bounds:
                points = [p for p in points if bounds[0] <= p["step"] <= bounds[1]]
            if points:
                measurements[key] = points[-(last or 10):] if last or not bounds else points
        if measurements or runs:
            result.append({k: series[k] for k in ("id", "arm", "regime", "seed") if k in series}
                          | {"metrics": measurements})
    keys = {key for row in result for key in row["metrics"]}
    if not keys and (runs or seed is not None or metric is not None or steps is not None):
        raise ValueError("No recorded measurements for the requested series, metric and steps")
    specs = [s for s in data["available_metrics"] if s["key"] in keys]
    units = {
        s["key"]: "ratio" if raw and s["unit"] == "%" and s["scale"] == 100 else
        "source" if raw and s["scale"] != 1 else s["unit"] or "unitless"
        for s in specs
    }
    response = {
        "node": node, "mode": mode, "raw": raw, "smoothing": 0,
        "metrics": list(units), "units": units, "series": result,
    }
    if raw:
        response["display_scale"] = {s["key"]: s["scale"] for s in specs}
    return response


def _parameters(config):
    # Keep numeric hyperparameters and short categorical labels, never paths or free-form text.
    result = {}
    for key, value in _flatten_dict(config).items():
        if not re.fullmatch(r"[\w./-]+", key) or re.search(
            r"password|passwd|secret|auth|credential|cookie|private|command|cmd|path|dir$|token$|api.?key|access.?key", key, re.IGNORECASE
        ):
            continue
        number = isinstance(value, (int, float)) and math.isfinite(value)
        label = isinstance(value, str) and re.fullmatch(r"[\w.-]{1,64}", value) and re.search(
            r"(^|[/_])(arm|method|optimizer|model|dataset|benchmark|split|mode|type|version|precision|fpr_key|protocol)$", key
        )
        if number or label:
            result[key] = value
    return result


def _resolve_pair(store, version, names):
    candidates = []
    for node in store.load_nodes():
        if version and node.id != version:
            continue
        base = _resolve_path(store.root, node.metrics_source)
        if not base or not base.is_dir():
            continue
        root = store.root if base.is_relative_to(store.root) else base.parent
        runs = {str(r.path.relative_to(root)): r for r in discover_runs(base)}
        matches = [
            [name] if name in runs else [key for key, run in runs.items()
                                         if name in {run.arm, f"{run.regime}/{run.arm}"}]
            for name in names
        ]
        if all(matches):
            candidates.append((node, matches, runs))
    if not candidates:
        raise ValueError("No version contains both runs. Check the run IDs and --version")
    if len(candidates) > 1:
        raise ValueError("Multiple matching versions, specify --version: " + ", ".join(n.id for n, _, _ in candidates))
    node, matches, runs = candidates[0]
    if any(len(group) != 1 for group in matches):
        raise ValueError("Ambiguous arm, use exact individual run IDs")
    ids = [group[0] for group in matches]
    if ids[0] == ids[1]:
        raise ValueError("Select two distinct runs")
    return node, ids, [_parameters(runs[key].setup) for key in ids]


def compare(store, run_a, run_b, version, diff_only):
    node, ids, parameters = _resolve_pair(store, version, (run_a, run_b))
    cfg = effective_node_config(store.load_config(), node)
    data = load_curves_from_dir(store.root, node.metrics_source, cfg)
    by_id = {r["id"]: r for r in data["runs"]}
    if not all(key in by_id for key in ids):
        raise ValueError("Run data changed during comparison. Retry with the current IDs")
    rows = [by_id[key] for key in ids]

    def fields(items):
        a, b = items
        return {
            key: [a.get(key), b.get(key)] for key in sorted(a.keys() | b.keys())
            if not diff_only or a.get(key) != b.get(key)
        }

    meta = ("regime", "seed", "status", "last_step", "final_step", "samples", "summary_source")
    final = fields([r["summary"] for r in rows])
    return {
        "node": node.id, "runs": ids,
        "details": fields([{k: r.get(k) for k in meta} for r in rows]),
        "parameters": fields(parameters),
        "final": final,
        "units": {s.key: s.unit or "unitless" for s in cfg.metrics if s.key in final},
    }
