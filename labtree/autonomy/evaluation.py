"""Run an agent's metric definitions on immutable sample evidence, without launching experiments."""

from __future__ import annotations

import ast
import json
import math
import operator
import re
from collections import Counter
from itertools import groupby
from typing import Literal

from pydantic import Field, model_validator

from . import evidence
from .schema import ID, Model, Protocol, Score
from .storage import history, record, tasks

# Common metric keys have stable meanings even when an agent gives them a different name in prose.
STANDARD = {
    "accuracy": "correct / n",
    "precision": "tp / (tp + fp)",
    "recall": "tp / (tp + fn)",
    "specificity": "tn / (tn + fp)",
    "f1": "2 * tp / (2 * tp + fp + fn)",
    "fnr": "fn / (tp + fn)",
    "fpr": "fp / (tn + fp)",
    "roc_auc": "auc",
    "mae": "absolute_error / n",
    "mse": "squared_error / n",
    "rmse": "sqrt(squared_error / n)",
}
VARIABLES = {
    "tp",
    "fp",
    "tn",
    "fn",
    "correct",
    "n",
    "auc",
    "absolute_error",
    "squared_error",
    "elapsed_ms",
}
OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
}
MAX_FILE = 8 * 1024**2
SAMPLE_FILES = {"samples.jsonl", "samples.json", "samples.scored.jsonl"}
ALIASES = {
    "aucroc": "roc_auc",
    "auroc": "roc_auc",
    "rocauc": "roc_auc",
    "f1score": "f1",
}


class Metric(Model):
    expression: str = Field(default="", max_length=256)
    direction: Literal["max", "min"] = "max"
    threshold: float | None = None


class Evaluation(Model):
    positive_label: str | None = Field(default=None, min_length=1, max_length=128)
    future: bool = False
    metrics: dict[ID, Metric] = Field(min_length=1, max_length=16)
    protocols: list[ID] = Field(default_factory=list)
    nodes: list[ID] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_metrics(self):
        normalized = {}
        for key, metric in self.metrics.items():
            name = key.lower()
            key = ALIASES.get(
                re.sub("[-_]", "", name), name if name in STANDARD else key
            )
            if key in normalized:
                raise ValueError("同一指标只能定义一次。")
            normalized[key] = metric
            if key in STANDARD:
                metric.expression = STANDARD[key]
                metric.direction = (
                    "min" if key in ("fnr", "fpr", "mae", "mse", "rmse") else "max"
                )
            parse_formula(metric.expression)
        self.metrics = normalized
        return self


def parse_formula(text):
    """Accept only arithmetic over aggregates. Never compile or execute agent code."""
    try:
        root = ast.parse(text, mode="eval").body
    except (ValueError, SyntaxError, RecursionError) as exc:
        raise ValueError("指标公式格式不正确。") from exc
    nodes = list(ast.walk(root))
    if len(nodes) > 80 or not any(
        isinstance(x, ast.Name) and x.id in VARIABLES for x in nodes
    ):
        raise ValueError("指标需要使用样本统计量，不能直接填写分数。")

    def checked(node):
        if isinstance(node, ast.Name) and node.id in VARIABLES:
            return lambda values: values[node.id]
        if (
            type(node) is ast.Constant
            and type(node.value) in (int, float)
            and math.isfinite(node.value)
        ):
            return lambda _: float(node.value)
        if type(node) is ast.BinOp and type(node.op) in OPS:
            left, right = checked(node.left), checked(node.right)
            return lambda values: OPS[type(node.op)](left(values), right(values))
        if type(node) is ast.UnaryOp and isinstance(node.op, ast.USub):
            child = checked(node.operand)
            return lambda values: -child(values)
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id == "sqrt"
            and len(node.args) == 1
            and not node.keywords
        ):
            child = checked(node.args[0])
            return lambda values: math.sqrt(child(values))
        raise ValueError("指标只支持样本统计量、四则运算和平方根。")

    return checked(root)


def roc_auc(pairs):
    """Concordant positive/negative pairs, with half credit for tied scores."""
    positives = sum(label for _, label in pairs)
    negatives = len(pairs) - positives
    if not positives or not negatives:
        return None
    below, concordant = 0, 0
    for _, tied in groupby(sorted(pairs), key=lambda item: item[0]):
        labels = [label for _, label in tied]
        pos = sum(labels)
        neg = len(labels) - pos
        concordant += pos * (below + neg / 2)
        below += neg
    return concordant / (positives * negatives)


def samples(path):
    if path.stat().st_size > MAX_FILE:
        raise ValueError("样本超过 8 MiB，请使用已授权的批量评测器。")
    text = path.read_text(encoding="utf-8")
    rows = (
        json.loads(text)
        if text.lstrip().startswith("[")
        else [json.loads(line) for line in text.splitlines() if line.strip()]
    )
    if not rows or any(
        not isinstance(r, dict)
        or not isinstance(r.get("id"), str)
        or not r["id"].strip()
        for r in rows
    ):
        raise ValueError("缺少有效样本 ID。")
    if len({r["id"] for r in rows}) != len(rows):
        raise ValueError("样本 ID 重复。")
    return rows


def measure(rows, plan):
    """Undefined values are omitted with reasons. In particular, a hard label is not a ranking score."""
    values = {"n": len(rows)}
    if all(type(row.get("correct")) is bool for row in rows):
        values["correct"] = sum(row["correct"] for row in rows)
    if all(
        type(row.get("elapsed_ms")) in (int, float) and row["elapsed_ms"] >= 0
        for row in rows
    ):
        values["elapsed_ms"] = sum(row["elapsed_ms"] for row in rows)
    labels = {
        str(r["positive_label"]) for r in rows if r.get("positive_label") is not None
    }
    positive = plan.positive_label or (next(iter(labels)) if len(labels) == 1 else None)
    has_truth = all(r.get("expected") is not None for r in rows)
    if has_truth:
        truth = [str(r["expected"]) for r in rows]
        classes = set(truth) | {
            str(r["output"]) for r in rows if r.get("output") is not None
        }
        if not positive and not labels and classes <= {"0", "1"}:
            positive = "1"
        # ROC-AUC needs ground truth and scores, but no thresholded output.
        if positive is not None and all(
            type(r.get("positive_score")) in (int, float)
            and math.isfinite(r["positive_score"])
            and str(r.get("positive_label", positive)) == positive
            for r in rows
        ):
            ranked = roc_auc(
                [
                    (r["positive_score"], label == positive)
                    for r, label in zip(rows, truth)
                ]
            )
            if ranked is not None:
                values["auc"] = ranked
    if has_truth and all(r.get("output") is not None for r in rows):
        pairs = [(str(r["expected"]), str(r["output"])) for r in rows]
        values.setdefault("correct", sum(a == b for a, b in pairs))
        if positive is not None:
            counts = Counter((a == positive, b == positive) for a, b in pairs)
            values.update(
                tp=counts[True, True],
                fp=counts[False, True],
                fn=counts[True, False],
                tn=counts[False, False],
            )
        try:
            differences = [float(a) - float(b) for a, b in pairs]
            values["absolute_error"] = sum(map(abs, differences))
            values["squared_error"] = sum(d * d for d in differences)
        except (ValueError, OverflowError):
            pass
    scores, unavailable = {}, {}
    for name, metric in plan.metrics.items():
        try:
            value = parse_formula(metric.expression)(values)
            if not math.isfinite(value):
                raise ValueError
            scores[name] = value
        except KeyError as exc:
            field = exc.args[0]
            if field == "auc":
                unavailable[name] = (
                    "需要正负两类真实标签及对应正类的连续预测分数 positive_score。"
                )
            elif field in ("tp", "fp", "tn", "fn"):
                unavailable[name] = "需要真实标签、预测类别和明确的正类。"
            elif field in ("absolute_error", "squared_error"):
                unavailable[name] = "需要可转成数值的真实值与预测值。"
            else:
                unavailable[name] = "缺少样本字段 " + str(field)
        except (ArithmeticError, ValueError):
            unavailable[name] = "分母为零或没有有效数值。"
    return scores, unavailable, positive


def sample_files(events):
    files = {}
    for event in events:
        body = event["body"]
        if event["kind"] != "artifact" or body["name"] not in SAMPLE_FILES:
            continue
        previous = files.get(body["run"])
        if (
            not previous
            or body["name"] == "samples.scored.jsonl"
            or previous["body"]["name"] != "samples.scored.jsonl"
        ):
            files[body["run"]] = event
    return files


def evaluate(store, db, mid, request, plan, source, *, new_run=None):
    """Attach new score cohorts to the original runs without changing their original protocol or cache keys."""
    events = history(db, mid)
    protocols = {
        e["id"]: e["body"]
        for e in events
        if e["kind"] == "protocol" and not e["body"].get("derived_from")
    }
    if set(plan.protocols) - protocols.keys():
        raise ValueError("请求的评测条件不属于当前目标。")
    if plan.nodes:
        selected = {t["node"] for t in tasks(db, mid)}
        selected.update(e["body"]["node"] for e in events if e["kind"] == "fork")
        for event in events:
            if event["kind"] in ("start", "discussion", "draft", "change"):
                selected.update((event["body"].get("scope") or {}).get("nodes", []))
        if set(plan.nodes) - selected:
            raise ValueError("请选择当前目标中的方案。")
    files = sample_files(events)
    jobs = [
        t
        for t in tasks(db, mid)
        if t["kind"] == "run"
        and (not new_run or t["id"] == new_run)
        and t["state"] == "done"
        and (not plan.nodes or t["node"] in plan.nodes)
        and (not plan.protocols or t["request"].get("protocol") in plan.protocols)
    ]
    if (
        len(jobs) > 256
        or sum(files[t["id"]]["body"]["size"] for t in jobs if t["id"] in files)
        > 64 * 1024**2
    ):
        raise ValueError("样本较多，请在描述中指定要评测的方案或数据集。")
    metrics = plan.model_dump()["metrics"]
    derived = {
        (e["body"]["derived_from"], e["body"].get("positive_label")): e["id"]
        for e in events
        if e["kind"] == "protocol"
        and e["body"].get("derived_from")
        and e["body"].get("request") == request
    }
    reasons, totals, scores = Counter(), Counter(), []
    for job in jobs:
        original = job["request"].get("protocol")
        file = files.get(job["id"])
        if not file:
            reasons["需要保存含真实值与预测值的 samples.jsonl。"] += 1
            continue
        try:
            path = evidence.artifact(store, db, file["id"])
            values, missing, positive = measure(samples(path), plan)
        except (OSError, ValueError, ArithmeticError, TypeError, RecursionError):
            reasons["样本校验失败，已跳过该次运行。"] += 1
            continue
        for key, problem in missing.items():
            reasons[key + " · " + problem] += 1
        if not values:
            continue
        # No protocol means no evidence of common conditions. Keep these runs separate.
        key = (original or job["id"], positive)
        if key not in derived:
            base = protocols.get(original, {})
            proto = Protocol(
                name=base.get("name") or job["id"],
                dataset=base.get("dataset", ""),
                split=base.get("split", ""),
                dataset_version=base.get("dataset_version", ""),
                conditions=base.get("conditions", ""),
                directions={k: v.direction for k, v in plan.metrics.items()},
                thresholds={
                    k: v.threshold
                    for k, v in plan.metrics.items()
                    if v.threshold is not None
                },
            )
            derived[key] = record(
                db,
                mid,
                "protocol",
                proto.model_dump()
                | {
                    "derived_from": original or job["id"],
                    "request": request,
                    "positive_label": positive,
                    "metrics": metrics,
                    "evaluators": {},
                },
                source,
            )
        measured = Score(
            run=job["id"], protocol=derived[key], values=values, evidence=[file["id"]]
        )
        scores.append(evidence.score(db, mid, measured, source, "program"))
        totals.update(values.keys())

    if not jobs:
        reasons["还没有符合条件的已完成运行。"] += 1
    summary = "已复评 " + str(len(scores)) + " / " + str(len(jobs)) + " 次运行。"
    if totals:
        summary += "已计算 " + "、".join(totals) + "。"
    if reasons:
        summary += " ".join(list(reasons)[:4])
    if plan.future and not new_run:
        summary += "后续符合条件的运行会沿用这套评测。"
    record(
        db,
        mid,
        "evaluation_update" if new_run else "evaluation",
        {
            **({"run": new_run} if new_run else {"plan": plan.model_dump()}),
            "request": request,
            "scores": scores,
            "protocols": list(derived.values()),
            "counts": dict(totals),
            "missing": dict(reasons),
            "total": len(jobs),
            "summary": summary,
        },
        source,
    )
    return summary


def evaluate_new_run(store, db, mid, job):
    """Apply the newest explicitly persistent plan for this scope without another model call."""
    plans = history(db, mid, "evaluation")
    if not plans:
        return
    config = json.loads(job["request"])
    for event in reversed(plans):
        body = event["body"]
        rule = body.get("plan") or {}
        if not rule.get("future"):
            continue
        if rule.get("protocols") and config.get("protocol") not in rule["protocols"]:
            continue
        if rule.get("nodes") and job["node"] not in rule["nodes"]:
            continue
        db.execute("SAVEPOINT future_metric")
        try:
            evaluate(
                store,
                db,
                mid,
                body["request"],
                Evaluation.model_validate(rule),
                job["id"],
                new_run=job["id"],
            )
        except (OSError, ValueError, KeyError, TypeError) as exc:
            db.execute("ROLLBACK TO future_metric")
            record(
                db,
                mid,
                "evaluation_update",
                {
                    "request": body["request"],
                    "run": job["id"],
                    "summary": "附加评测未完成。" + str(exc)[:300],
                },
                job["id"],
            )
        finally:
            db.execute("RELEASE future_metric")
        return


# Offline projects can ask for named measurements. Open-ended design uses the configured Lead.
NAMES = {
    "recall": r"召回|查全|漏判|漏检|漏掉|recall|sensitivity",
    "roc_auc": r"roc[ _-]*auc|auc[ _-]*roc|auroc|\bauc\b|曲线下面积",
    "precision": r"查准|精确率|precision",
    "f1": r"f[ _-]*1",
    "accuracy": r"准确率|accuracy",
    "specificity": r"特异度|specificity",
    "fnr": r"漏报率|fnr",
    "fpr": r"误报率|误判率|fpr",
    "mae": r"平均绝对误差|\bmae\b",
    "mse": r"(?<!根)均方误差(?!根)|\bmse\b",
    "rmse": r"均方根误差|均方误差根|rmse",
}


def named_metrics(text):
    return [
        key for key, pattern in NAMES.items() if re.search(pattern, text, re.IGNORECASE)
    ]


def local_request(store, db, mid, request, text):
    names = named_metrics(text)
    if not names:
        raise ValueError(
            "本地复评只支持常用指标。请在目标设置中启用 Lead，让它根据描述设计评测。"
        )
    # Simple local requests may explicitly identify a positive class. Never
    # silently reuse a different class when the request is ambiguous.
    label = re.search(
        r"""(?:把|将|以)\s*[「“"']?([^，。！？、\s」”"']{1,128}?)[」”"']?\s*(?:作为|当作|当成|设为|视为|当|为)正类""",
        text,
    )
    if "正类" in text and not label:
        raise ValueError("请用「把某个标签当正类」说明正类，或连接 Lead 处理复杂条件。")
    plan = Evaluation(
        positive_label=label.group(1) if label else None,
        metrics={name: Metric() for name in names},
        future=bool(
            re.search(
                r"以后|后续|今后|接下来每|每次都|from now on|future runs",
                text,
                re.IGNORECASE,
            )
        ),
    )
    result = evaluate(store, db, mid, request, plan, "local")
    record(
        db,
        mid,
        "lead_reply",
        {"target": request, "intent": "evaluate", "text": result, "local": True},
        "local",
    )


def describe_inputs(store, db, view):
    """Share the format and coverage with the planner, not sample contents."""
    runs = [t for t in view["tasks"] if t["kind"] == "run" and t["state"] == "done"]
    sources = sample_files(view["events"])
    # Examine a small, bounded set of verified schemas. Only a declared
    # positive label and the known field names go into the planner prompt.
    formats = []
    for file in list(sources.values())[-3:]:
        if file["body"]["size"] > MAX_FILE:
            continue
        try:
            rows = samples(evidence.artifact(store, db, file["id"]))
        except (OSError, ValueError, TypeError, RecursionError):
            continue
        keys = ("expected", "output", "correct", "positive_score", "elapsed_ms")
        fields = [k for k in keys if all(r.get(k) is not None for r in rows)]
        labels = {
            str(r["positive_label"])
            for r in rows
            if r.get("positive_label") is not None
        }
        label = next(iter(labels)) if len(labels) == 1 else ""
        schema = {"fields": fields}
        if label and len(label) <= 128:
            schema["positive_label"] = label
        elif (
            not labels
            and "expected" in fields
            and all(str(r["expected"]) in ("0", "1") for r in rows)
        ):
            schema["positive_label"] = "1"
        if schema not in formats:
            formats.append(schema)
    return {
        "future_plans": [
            e["body"]["plan"]
            for e in view["events"]
            if e["kind"] == "evaluation" and (e["body"].get("plan") or {}).get("future")
        ][-3:],
        "sample_formats": formats,
        "completed_runs": len(runs),
        "runs_with_samples": len(sources),
        "nodes": sorted({t["node"] for t in runs if t["node"]}),
    }
