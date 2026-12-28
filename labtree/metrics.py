"""Project-agnostic metric & time-series loader with config-driven specs and auto-discovery."""

from __future__ import annotations

import json
import math
import statistics
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from labtree.experiment_runs import ExperimentRun, discover_runs
from labtree.models import MetricRow, MetricSpec, ProjectConfig, ResearchNode
from labtree.seed_comparisons import seed_comparisons

TZ_BJ = ZoneInfo("Asia/Shanghai")

LEGACY_KEYS = ("clean", "hack", "undet", "humaneval")
SKIP_AUTO_KEYS = {
    "step",
    "step_sec",
    "elapsed_sec",
    "epoch",
    "seed",
    "train_steps",
    "wall_seconds",
    "total_seconds",
    "train_seconds",
    "train_tokens",
    "rollout_count",
    "eval_every",
    "eval_limit",
    "eval_workers",
    "steps",
}


def _num(val: Any) -> float | None:
    if isinstance(val, bool) or not isinstance(val, (int, float)) or not math.isfinite(val):
        return None
    return float(val)


def _flatten_dict(d: dict[str, Any], prefix: str = "") -> dict[str, Any]:
    """Flatten nested JSON dicts into slash notation (e.g. {'eval': {'pass_all': 0.5}} -> {'eval/pass_all': 0.5})."""
    out: dict[str, Any] = {}
    for k, v in d.items():
        key = f"{prefix}/{k}" if prefix else str(k)
        if isinstance(v, dict):
            for nk, nv in _flatten_dict(v, key).items():
                out[nk] = nv
        else:
            out[key] = v
    return out


def _smart_round(val: float) -> float:
    a = abs(val)
    if a == 0.0:
        return 0.0
    if a < 1.0:
        return round(val, 6)
    if a < 10.0:
        return round(val, 4)
    return round(val, 2)


def _scale_val(val: float | None, scale: float) -> float | None:
    if val is None:
        return None
    if scale == 100.0 and abs(val) > 1.0:
        return _smart_round(val)
    return _smart_round(val * scale)


def _mean_sem(vals: list[float]) -> tuple[float | None, float | None]:
    if not vals:
        return None, None
    mean = round(statistics.mean(vals), 2)
    sem = round(statistics.stdev(vals) / math.sqrt(len(vals)), 2) if len(vals) > 1 else None
    return mean, sem


def _resolve_path(repo_root: Path, source: str | None) -> Path | None:
    if not source:
        return None
    p = Path(source).expanduser()
    if not p.is_absolute():
        p = (repo_root / p).resolve()
    return p if p.exists() else None


def is_ours_arm(arm: str, patterns: list[str]) -> bool:
    low = arm.lower()
    return any(p.lower() in low for p in patterns if p)


def discover_metric_specs(sample_rows: list[dict[str, Any]], max_specs: int = 8) -> list[MetricSpec]:
    """Auto-discover numeric scalar metrics from metrics.jsonl when config.metrics is empty."""
    seen: list[str] = []
    for row in sample_rows:
        for k, v in row.items():
            if (
                k in SKIP_AUTO_KEYS
                or k.endswith(("_count", "_sum", "_seconds", "_tokens", "_mib", "_gib", "_sec", "_error"))
            ):
                continue
            if _num(v) is not None and k not in seen:
                seen.append(k)
    eval_keys = [k for k in seen if k.startswith(("eval", "val", "test"))]
    train_keys = [k for k in seen if k not in eval_keys]
    ordered = eval_keys[:4] + train_keys[:4]
    specs: list[MetricSpec] = []
    for idx, k in enumerate(ordered[:max_specs]):
        is_eval = k in eval_keys
        short = k.split("/")[-1].replace("_", " ")
        lower_better = any(w in k.lower() for w in ("loss", "err", "hack", "fpr", "ppl", "perplexity"))
        specs.append(
            MetricSpec(
                key=k,
                summary_key=k,
                label=short,
                group="eval" if is_eval else "train",
                scale=1.0,
                unit="",
                higher_is_better=not lower_better,
                in_table=is_eval,
                primary=(idx == 0),
            )
        )
    return specs


_NO_SMOOTH_TOKENS = (
    "lr",
    "learning_rate",
    "step_sec",
    "sec_per_step",
    "duration",
    "elapsed",
    "kl",
    "grad_norm",
    "clip_frac",
    "clipfrac",
    "epoch",
    "sub_step",
    "rollout",
    "global_step",
    "tokens",
    "temp",
    "temperature",
    "beta",
    "alpha",
)


def resolve_metric_smooth(spec: MetricSpec) -> bool:
    """Determine whether a metric should use EMA smoothing by default."""
    if spec.smooth is not None:
        return bool(spec.smooth)
    grp = (spec.group or "").lower()
    key = (spec.key or "").lower()
    if "eval" in grp or key.startswith(("eval/", "val/", "test/")):
        return False
    if spec.unit == "s":
        return False
    leaf = key.split("/")[-1]
    for tok in _NO_SMOOTH_TOKENS:
        if leaf == tok or leaf.endswith(f"_{tok}") or leaf.startswith(f"{tok}_") or f"/{tok}" in key:
            return False
    return True


def _with_resolved_smooth(
    specs: list[MetricSpec],
    overrides: dict[str, bool] | None = None,
) -> list[MetricSpec]:
    ov = overrides or {}
    return [
        s.model_copy(
            update={"smooth": bool(ov[s.key]) if s.key in ov else resolve_metric_smooth(s)}
        )
        for s in specs
    ]


def active_metric_specs(cfg: ProjectConfig, sample_rows: list[dict[str, Any]] | None = None) -> list[MetricSpec]:
    if cfg.metrics:
        return _with_resolved_smooth(cfg.metrics, cfg.metric_smooth_overrides)
    if sample_rows:
        return _with_resolved_smooth(discover_metric_specs(sample_rows), cfg.metric_smooth_overrides)
    return []


def _summary_key(flat: dict[str, Any], spec: MetricSpec) -> str | None:
    base = spec.key
    short = base.split("/")[-1]
    # An explicitly selected evaluation must not silently fall back to a different split.
    candidates = [spec.summary_key] if spec.summary_key else [
        base, short, f"final_{base}", f"final_{short}",
        f"{base}/auc", f"final_{base}/auc", f"final_{short}/auc",
    ]
    return next((key for key in candidates if _num(flat.get(key)) is not None), None)


def _extract_summary_metric(d: dict[str, Any], spec: MetricSpec) -> float | None:
    flat = _flatten_dict(d)
    key = _summary_key(flat, spec)
    return _scale_val(flat[key], spec.scale) if key else None


def _normalize_row_values(row: MetricRow, specs: list[MetricSpec]) -> MetricRow:
    """Ensure MetricRow.values/sems are populated even for legacy tree.jsonl snapshots."""
    if row.values:
        return row
    vals: dict[str, float | None] = {}
    sems: dict[str, float | None] = {}
    legacy_map = {
        "clean": (row.clean, row.clean_sem),
        "hack": (row.hack, row.hack_sem),
        "undet": (row.undet, None),
        "humaneval": (row.humaneval, None),
    }
    if specs:
        table_specs = [s for s in specs if s.in_table]
        for s in table_specs:
            # Match legacy short keys by name hint if present
            matched = None
            for lk, pair in legacy_map.items():
                if pair[0] is not None and (lk in s.key.lower() or (s.summary_key and lk in s.summary_key.lower())):
                    matched = pair
                    break
            if matched:
                vals[s.key] = matched[0]
                if matched[1] is not None:
                    sems[s.key] = matched[1]
    else:
        for lk, (v, sem) in legacy_map.items():
            if v is not None:
                vals[lk] = v
                if sem is not None:
                    sems[lk] = sem
    return row.model_copy(update={"values": vals, "sems": sems})


def load_metrics_from_source(
    repo_root: Path,
    source: str | None,
    cfg: ProjectConfig,
) -> list[MetricRow]:
    """Read real metrics from either a report JSON or a directory of seed summary.json files."""
    path = _resolve_path(repo_root, source)
    if path is None:
        return []

    specs = cfg.metrics

    if path.is_file() and path.suffix == ".json":
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return []
        if isinstance(data, dict) and isinstance(data.get("regimes"), dict):
            rows: list[MetricRow] = []
            for regime, arms in data["regimes"].items():
                if not isinstance(arms, dict):
                    continue
                for arm, payload in arms.items():
                    if not isinstance(payload, dict):
                        continue
                    seeds_map = payload.get("seeds") if isinstance(payload.get("seeds"), dict) else payload
                    if not isinstance(seeds_map, dict):
                        continue
                    items = [v for v in seeds_map.values() if isinstance(v, dict)]
                    if not items:
                        continue
                    eff_specs = specs or discover_metric_specs(items)
                    values: dict[str, float | None] = {}
                    sems: dict[str, float | None] = {}
                    for sp in [s for s in eff_specs if s.in_table]:
                        arr = [v for d in items if (v := _extract_summary_metric(d, sp)) is not None]
                        m, sem = _mean_sem(arr)
                        if m is not None:
                            values[sp.key] = m
                            if sem is not None:
                                sems[sp.key] = sem
                    if not values:
                        continue
                    rows.append(
                        MetricRow(
                            arm=arm,
                            regime=regime,
                            values=values,
                            sems=sems,
                            seeds=len(items),
                            is_ours=is_ours_arm(arm, cfg.ours_patterns),
                        )
                    )
            return rows

    if path.is_dir() or path.name == "summary.json":
        grouped: dict[tuple[str, str], list[dict[str, Any]]] = {}
        all_summaries: list[dict[str, Any]] = []
        for run in discover_runs(path):
            if run.status != "completed":
                continue
            grouped.setdefault((run.regime, run.arm), []).append(run.summary)
            all_summaries.append(_flatten_dict(run.summary))

        eff_specs = specs or discover_metric_specs(all_summaries)
        table_specs = [s for s in eff_specs if s.in_table]
        primary_key = next((s.key for s in table_specs if s.primary), table_specs[0].key if table_specs else None)

        rows = []
        for (regime, arm), items in grouped.items():
            values: dict[str, float | None] = {}
            sems: dict[str, float | None] = {}
            for spec in table_specs:
                arr = [v for d in items if (v := _extract_summary_metric(d, spec)) is not None]
                m, sem = _mean_sem(arr)
                if m is not None:
                    values[spec.key] = m
                    if sem is not None:
                        sems[spec.key] = sem
            if not values:
                continue
            rows.append(
                MetricRow(
                    arm=arm,
                    regime=regime,
                    values=values,
                    sems=sems,
                    seeds=len(items),
                    is_ours=is_ours_arm(arm, cfg.ours_patterns),
                )
            )
        rows.sort(
            key=lambda r: (
                r.regime,
                0 if r.is_ours else 1,
                -(r.values.get(primary_key) or -1e9) if primary_key else 0,
            )
        )
        return rows
    return []


def effective_node_config(cfg: ProjectConfig, node: ResearchNode) -> ProjectConfig:
    if node.metric_specs:
        return cfg.model_copy(
            update={"metrics": _with_resolved_smooth(node.metric_specs, cfg.metric_smooth_overrides)}
        )
    if cfg.metrics:
        return cfg.model_copy(
            update={"metrics": _with_resolved_smooth(cfg.metrics, cfg.metric_smooth_overrides)}
        )
    return cfg


def resolve_node_metrics(
    repo_root: Path,
    node: ResearchNode,
    cfg: ProjectConfig,
) -> list[MetricRow]:
    eff_cfg = effective_node_config(cfg, node)
    live = load_metrics_from_source(repo_root, node.metrics_source, eff_cfg)
    rows = live if live else node.metrics
    return [_normalize_row_values(r, eff_cfg.metrics) for r in rows]


def _primary_metric(cfg: ProjectConfig) -> MetricSpec | None:
    visible = [spec for spec in cfg.metrics if spec.in_table]
    return next((s for s in visible if s.primary), visible[0] if visible else None)


def comparable_parent(node: ResearchNode, parent: ResearchNode, cfg: ProjectConfig) -> bool:
    if (node.model, node.benchmark) != (parent.model, parent.benchmark):
        return False

    def signature(n: ResearchNode):
        metric = _primary_metric(effective_node_config(cfg, n))
        if not metric:
            return None
        return (metric.key, metric.summary_key, metric.unit, metric.scale, metric.higher_is_better)

    return signature(node) == signature(parent)


def compute_parent_deltas(
    current: list[MetricRow],
    parent: list[MetricRow],
    cfg: ProjectConfig,
) -> list[dict[str, Any]]:
    parent_by_arm: dict[tuple[str, str], MetricRow | None] = {}
    for r in parent:
        key = (r.regime, r.arm)
        # Duplicate reference rows are ambiguous. Never pick one by input order.
        parent_by_arm[key] = None if key in parent_by_arm else r
    primary = _primary_metric(cfg)
    primary_key = primary.key if primary else "clean"

    enriched: list[dict[str, Any]] = []
    for row in current:
        item = row.model_dump()
        ref = parent_by_arm.get((row.regime, row.arm))
        cur_p = row.values.get(primary_key)
        ref_p = ref.values.get(primary_key) if ref else None
        if cur_p is not None and ref_p is not None:
            item["delta_primary"] = round(cur_p - ref_p, 2)
        enriched.append(item)
    return enriched


def _read_run_extras(run: ExperimentRun) -> tuple[dict[str, Any], str]:
    """Expose only compact scalar hyperparameters for the experiment table."""
    config: dict[str, Any] = {}
    command = next((
        value.strip() for data in (run.config, run.summary) for key in ("command", "cmd")
        if isinstance(value := data.get(key), str) and value.strip()
    ), "")
    for key, value in run.config.items():
        if len(config) >= 12:
            break
        if key in {"command", "cmd", "run_dir", "output_dir", "timestamp", "created_at", "updated_at",
                   "completed", "elapsed_sec", "wall_seconds", "total_seconds", "train_seconds"}:
            continue
        if key.startswith(("final_", "eval_", "train_")) or key.lower().endswith(
            ("password", "secret", "token", "api_key")
        ):
            continue
        if isinstance(value, bool) or _num(value) is not None or (isinstance(value, str) and len(value) <= 48):
            config[key] = value

    if not command:
        cmd_file = run.path / "command.txt"
        if cmd_file.is_file() and not cmd_file.is_symlink():
            try:
                command = cmd_file.read_text(encoding="utf-8").strip().partition("\n")[0][:240]
            except (OSError, UnicodeError):
                command = ""
    return config, command


def load_curves_from_dir(
    repo_root: Path,
    source: str | None,
    cfg: ProjectConfig,
    *,
    raw: bool = False,
    read_traces: bool = True,
) -> dict[str, Any]:
    """Parse metrics.jsonl files under a source dir into grouped & per-seed curves."""
    base = _resolve_path(repo_root, source)
    if base is None:
        return {
            "source": source,
            "available_metrics": [s.model_dump() for s in cfg.metrics],
            "series": [],
            "run_series": [],
            "runs": [],
        }
    run_source = base
    if base.is_file():
        base = base.parent

    parsed_runs: list[tuple[ExperimentRun, list[dict[str, Any]]]] = []
    sample_rows: list[dict[str, Any]] = []
    for run in discover_runs(run_source):
        rows_json: list[dict[str, Any]] = []
        if read_traces and run.has_trace:
            try:
                with (run.path / "metrics.jsonl").open(encoding="utf-8", errors="replace") as stream:
                    for line in stream:
                        try:
                            row = json.loads(line)
                        except ValueError:
                            continue  # A live trace can end in an unfinished JSON line.
                        if isinstance(row, dict):
                            rows_json.append(_flatten_dict(row))
            except OSError:
                pass
        parsed_runs.append((run, rows_json))
        if len(sample_rows) < 40:
            sample_rows.extend(rows_json[:2])
            sample_rows.extend([r for r in rows_json if any(k.startswith("eval/") for k in r)][:2])
            if run.status == "completed":
                sample_rows.append(_flatten_dict(run.summary))

    base_specs = active_metric_specs(cfg, sample_rows)
    # If node explicitly configured only eval metrics, also auto-discover train curves from metrics.jsonl!
    existing_keys = {s.key for s in base_specs}
    discovered = discover_metric_specs(sample_rows, max_specs=12) if sample_rows else []
    extra_specs = [s for s in discovered if s.key not in existing_keys and not s.in_table][:6]
    specs = [*base_specs, *extra_specs]
    primary = _primary_metric(cfg) or next((s for s in specs if s.in_table), None)
    primary_key = primary.key if primary else (specs[0].key if specs else None)

    arm_steps: dict[tuple[str, str], dict[str, dict[int, list[float]]]] = {}
    run_series: list[dict[str, Any]] = []
    runs_meta: list[dict[str, Any]] = []

    # Imported workspaces can read metrics from the original project's directory.
    id_root = repo_root if base.is_relative_to(repo_root) else base.parent
    for run, rows_json in parsed_runs:
        regime, arm, seed = run.regime, run.arm, run.seed
        per_run_metrics: dict[str, list[dict[str, Any]]] = {}
        final_step = run.summary.get("step", run.summary.get("steps"))
        last_step = final_step if isinstance(final_step, int) and run.status == "completed" else 0
        last_vals: dict[str, float | None] = {}

        for row in rows_json:
            step = row.get("step")
            if not isinstance(step, int):
                continue
            last_step = max(last_step, step)
            for spec in specs:
                val = _num(row.get(spec.key))
                if val is not None:
                    scaled = val if raw else _scale_val(val, spec.scale)
                    assert scaled is not None
                    bucket = arm_steps.setdefault((regime, arm), {})
                    bucket.setdefault(spec.key, {}).setdefault(step, []).append(scaled)
                    per_run_metrics.setdefault(spec.key, []).append({"step": step, "value": scaled, "n": 1})
                    last_vals[spec.key] = _smart_round(scaled)

        completed = run.status == "completed"
        final = {
            s.key: value for s in specs if completed and s.in_table
            and (value := _extract_summary_metric(run.summary, s)) is not None
        }
        mtime = datetime.fromtimestamp(run.mtime, tz=TZ_BJ).strftime("%m-%d %H:%M")
        run_id = str(run.path.relative_to(id_root))
        run_config, run_command = _read_run_extras(run)
        runs_meta.append(
            {
                "id": run_id,
                "regime": regime,
                "arm": arm,
                "seed": seed,
                "last_step": last_step,
                "values": last_vals,
                "summary": final,
                "summary_source": _summary_key(_flatten_dict(run.summary), primary) if completed and primary else None,
                "status": run.status,
                "eval_every": run.config.get("eval_every") if _num(run.config.get("eval_every")) else None,
                "final_step": final_step if completed and type(final_step) is int else None,
                "primary_val": last_vals.get(primary_key) if primary_key else None,
                "completed": completed,
                "updated_at": mtime,
                "config": run_config,
                "command": run_command,
            }
        )
        if not per_run_metrics:
            continue
        run_series.append(
            {
                "id": run_id,
                "regime": regime,
                "arm": arm,
                "seed": seed,
                "display_suffix": f" · #{seed}" if seed else "",
                "is_ours": is_ours_arm(arm, cfg.ours_patterns),
                "completed": completed,
                "last_step": last_step,
                "primary_val": last_vals.get(primary_key) if primary_key else None,
                "metrics": per_run_metrics,
            }
        )

    series: list[dict[str, Any]] = []
    for (regime, arm), metrics_map in sorted(
        arm_steps.items(),
        key=lambda kv: (kv[0][0], 0 if is_ours_arm(kv[0][1], cfg.ours_patterns) else 1, kv[0][1]),
    ):
        series_id = f"{regime}/{arm}" if regime else arm
        formatted_metrics: dict[str, list[dict[str, Any]]] = {}
        for mkey, step_dict in metrics_map.items():
            pts = []
            for st in sorted(step_dict.keys()):
                vals = step_dict[st]
                mean = statistics.mean(vals)
                pts.append({"step": st, "value": mean if raw else _smart_round(mean), "n": len(vals)})
            formatted_metrics[mkey] = pts
        series.append(
            {
                "id": series_id,
                "regime": regime,
                "arm": arm,
                "is_ours": is_ours_arm(arm, cfg.ours_patterns),
                "metrics": formatted_metrics,
            }
        )

    # Keep only chart specs that actually have >=1 data point in any run (avoid empty placeholder boxes)
    non_empty_keys = {k for s in series for k, pts in s["metrics"].items() if pts}
    active_specs = [s for s in specs if s.key in non_empty_keys] if non_empty_keys else specs
    active_specs = _with_resolved_smooth(active_specs, cfg.metric_smooth_overrides)

    return {
        "source": str(run_source.relative_to(repo_root)) if run_source.is_relative_to(repo_root) else str(run_source),
        "available_metrics": [s.model_dump() for s in active_specs],
        "series": series,
        "run_series": run_series,
        "runs": runs_meta,
        "comparisons": seed_comparisons([r for r, _ in parsed_runs], runs_meta, primary) if primary else [],
    }
