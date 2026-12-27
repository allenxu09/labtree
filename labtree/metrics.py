"""Project-agnostic metric & time-series loader with config-driven specs and auto-discovery."""

from __future__ import annotations

import json
import math
import statistics
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from labtree.models import MetricRow, MetricSpec, ProjectConfig, ResearchNode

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


def _extract_summary_metric(d: dict[str, Any], spec: MetricSpec) -> float | None:
    flat = _flatten_dict(d)
    candidates: list[str] = []
    for base in (spec.summary_key, spec.key):
        if not base:
            continue
        candidates.append(base)
        short = base.split("/")[-1]
        if short != base:
            candidates.append(short)
        candidates.append(f"final_{base}")
        candidates.append(f"final_{short}")
        candidates.append(f"{base}/auc")
        candidates.append(f"final_{base}/auc")
        candidates.append(f"final_{short}/auc")
    for candidate in candidates:
        if candidate in flat:
            v = _num(flat.get(candidate))
            if v is not None:
                return _scale_val(v, spec.scale)
    return None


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

    if path.is_dir():
        grouped: dict[tuple[str, str], list[dict[str, Any]]] = {}
        all_summaries: list[dict[str, Any]] = []
        for sp in sorted(path.rglob("summary.json")):
            try:
                d = json.loads(sp.read_text(encoding="utf-8"))
            except Exception:
                continue
            if not isinstance(d, dict) or not d.get("completed", True):
                continue
            rel_parts = sp.parent.relative_to(path).parts
            if len(rel_parts) >= 3:
                regime, arm = rel_parts[-3], rel_parts[-2]
            elif len(rel_parts) == 2:
                regime, arm = "", rel_parts[-2]
            else:
                regime, arm = "", str(d.get("method") or sp.parent.name)
            grouped.setdefault((regime, arm), []).append(d)
            all_summaries.append(d)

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


def _read_run_extras(run_dir: Path) -> tuple[dict[str, Any], str]:
    """Read compact scalar hyperparameters & optional launch command from a run directory."""
    config: dict[str, Any] = {}
    command = ""
    skip_keys = {
        "completed",
        "updated_at",
        "timestamp",
        "created_at",
        "elapsed_sec",
        "wall_seconds",
        "total_seconds",
        "train_seconds",
        "run_dir",
        "output_dir",
    }
    for fname in ("config.json", "args.json", "hparams.json", "summary.json"):
        fp = run_dir / fname
        if not fp.exists():
            continue
        try:
            data = json.loads(fp.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not isinstance(data, dict):
            continue
        if not command:
            for ck in ("command", "cmd"):
                if isinstance(data.get(ck), str) and data[ck].strip():
                    command = data[ck].strip()
                    break
        # Unwrap nested config/args dict if present in summary.json
        source_dict = data
        if fname == "summary.json":
            for nested in ("config", "args", "hparams"):
                if isinstance(data.get(nested), dict):
                    source_dict = data[nested]
                    break
            else:
                continue
        for k, v in source_dict.items():
            if len(config) >= 12:
                break
            if k in skip_keys or k.startswith(("final_", "eval_", "train_")):
                continue
            if isinstance(v, (str, int, float, bool)):
                if isinstance(v, str) and len(v) > 48:
                    continue
                if isinstance(v, float) and not math.isfinite(v):
                    continue
                config[k] = v
        if config:
            break

    if not command:
        cmd_file = run_dir / "command.txt"
        if cmd_file.exists():
            try:
                command = cmd_file.read_text(encoding="utf-8").strip().splitlines()[0][:240]
            except Exception:
                pass
    return config, command


def _label_from_run_dir(root: Path, run_dir: Path) -> tuple[str, str, str]:
    rel = run_dir.relative_to(root).parts
    if len(rel) >= 3:
        return rel[-3], rel[-2], rel[-1]
    if len(rel) == 2:
        return "", rel[-2], rel[-1]
    return "", run_dir.name, ""


def load_curves_from_dir(
    repo_root: Path,
    source: str | None,
    cfg: ProjectConfig,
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
    if base.is_file():
        base = base.parent

    # Pass 1: parse metrics.jsonl files
    parsed_runs: list[tuple[Path, str, str, str, list[dict[str, Any]]]] = []
    sample_rows: list[dict[str, Any]] = []
    for mp in sorted(base.rglob("metrics.jsonl")):
        run_dir = mp.parent
        regime, arm, seed = _label_from_run_dir(base, run_dir)
        if arm in ("probe", "primed_step0"):
            continue
        try:
            lines = [l for l in mp.read_text(encoding="utf-8").splitlines() if l.strip()]
        except Exception:
            continue
        rows_json: list[dict[str, Any]] = []
        for l in lines:
            try:
                parsed = json.loads(l)
                if isinstance(parsed, dict):
                    rows_json.append(_flatten_dict(parsed))
            except Exception:
                continue
        if not rows_json:
            continue
        parsed_runs.append((run_dir, regime, arm, seed, rows_json))
        if len(sample_rows) < 40:
            # Sample both train and eval rows so eval/ keys are discovered too
            eval_samples = [r for r in rows_json if any(k.startswith("eval/") for k in r)]
            sample_rows.extend(rows_json[:2])
            sample_rows.extend(eval_samples[:2])

    base_specs = active_metric_specs(cfg, sample_rows)
    # If node explicitly configured only eval metrics, also auto-discover train curves from metrics.jsonl!
    existing_keys = {s.key for s in base_specs}
    discovered = discover_metric_specs(sample_rows, max_specs=12) if sample_rows else []
    extra_specs = [s for s in discovered if s.key not in existing_keys and not s.in_table][:6]
    specs = [*base_specs, *extra_specs]
    primary_key = next((s.key for s in specs if s.primary), specs[0].key if specs else None)

    arm_steps: dict[tuple[str, str], dict[str, dict[int, list[float]]]] = {}
    run_series: list[dict[str, Any]] = []
    runs_meta: list[dict[str, Any]] = []

    # Imported workspaces can read metrics from the original project's directory.
    id_root = repo_root if base.is_relative_to(repo_root) else base.parent
    for run_dir, regime, arm, seed, rows_json in parsed_runs:
        bucket = arm_steps.setdefault((regime, arm), {})
        per_run_metrics: dict[str, list[dict[str, Any]]] = {}
        last_step = 0
        last_vals: dict[str, float | None] = {}

        for row in rows_json:
            step = row.get("step")
            if not isinstance(step, int):
                continue
            last_step = max(last_step, step)
            for spec in specs:
                val = _num(row.get(spec.key))
                if val is not None:
                    scaled = _scale_val(val, spec.scale)
                    assert scaled is not None
                    bucket.setdefault(spec.key, {}).setdefault(step, []).append(scaled)
                    per_run_metrics.setdefault(spec.key, []).append({"step": step, "value": scaled, "n": 1})
                    last_vals[spec.key] = _smart_round(scaled)

        sp = run_dir / "summary.json"
        completed = False
        if sp.exists():
            try:
                sd = json.loads(sp.read_text(encoding="utf-8"))
                completed = bool(sd.get("completed", True))
            except Exception:
                pass
        mp = run_dir / "metrics.jsonl"
        mtime = datetime.fromtimestamp(mp.stat().st_mtime, tz=TZ_BJ).strftime("%m-%d %H:%M")
        run_id = str(run_dir.relative_to(id_root))
        run_config, run_command = _read_run_extras(run_dir)
        runs_meta.append(
            {
                "id": run_id,
                "regime": regime,
                "arm": arm,
                "seed": seed,
                "last_step": last_step,
                "values": last_vals,
                "primary_val": last_vals.get(primary_key) if primary_key else None,
                "completed": completed,
                "updated_at": mtime,
                "config": run_config,
                "command": run_command,
            }
        )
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
                pts.append({"step": st, "value": _smart_round(statistics.mean(vals)), "n": len(vals)})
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
        "source": str(base.relative_to(repo_root)) if repo_root in base.parents or base == repo_root else str(base),
        "available_metrics": [s.model_dump() for s in active_specs],
        "series": series,
        "run_series": run_series,
        "runs": runs_meta,
    }
