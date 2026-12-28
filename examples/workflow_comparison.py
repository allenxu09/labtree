"""Compare four existing public records without invoking any agent or evaluator."""

from __future__ import annotations

import hashlib
import json
import math
from collections import Counter
from pathlib import Path

import click

from labtree.autonomy import evidence, exploration, insights
from labtree.autonomy.schema import Budget
from labtree.autonomy.storage import database
from labtree.store import LabTreeStore

USAGE = ("requests", "input_tokens", "output_tokens", "cached_input_tokens", "cost_usd")
TIMING = ("submitted_seconds", "first_text_seconds", "elapsed_seconds")
AUDIT = ("repeated_work", "misattributions", "human_interventions")


def _number(value):
    return value if type(value) in (int, float) and math.isfinite(value) and value >= 0 else None


def _totals(reports):
    totals = {}
    for key in USAGE:
        values = [_number(report.get(key)) for report in reports]
        totals[key] = sum(values) if values and None not in values else None
    return totals


def _testable(idea):
    return bool(idea.get("prediction", "").strip() and idea.get("probe", "").strip())


def _protocol(events, verification, refs):
    if not verification:
        return None
    protocol = events.get(verification["body"].get("protocol"))
    if not protocol:
        return None
    basis = {k: v for k, v in protocol["body"].items() if k not in {"supersedes", "op"}}
    basis["origins"] = sorted({events[ref]["body"].get("origin", "artifact") for ref in refs
                               if events[ref]["kind"] in ("artifact", "score")})
    return hashlib.sha256(json.dumps(basis, sort_keys=True).encode()).hexdigest()


def recorded(store, db, mid):
    view = evidence.overview(db, mid)
    exploration.annotate(store, db, view)
    strategy = insights.strategies(view)
    events = {e["id"]: e for e in view["events"]}
    spec = view["mission"]["spec"]
    questions = [e for e in events.values() if e["kind"] == "lead"]
    native = [e for e in events.values() if e["kind"] == "native_result"]
    jobs = [j for j in view["tasks"] if j["started"] is not None]
    agents = [j for j in jobs if j["kind"] in ("lead", "agent")]
    lead = next((j for j in agents if j["kind"] == "lead"), None)
    problems = []
    if len(questions) > 1 or any(e["kind"] == "round" or (
        e["kind"] == "change" and any(e["body"].get(k) is not None for k in ("limits", "goal", "budget_text"))
    ) for e in events.values()):
        problems.append("multiple questions, rounds or changed conditions")
    if any(j["state"] != "done" for j in view["tasks"]):
        problems.append("unfinished or failed tasks")

    # Measure from the recorded question, including queue time. Do not sum parallel jobs.
    start = questions[0]["created"] if questions else None
    timing = dict.fromkeys(TIMING)
    if start is not None and lead and all(j["ended"] is not None for j in jobs):
        timing["elapsed_seconds"] = round(max(j["ended"] for j in jobs) - start, 4)
        for key in ("submitted_seconds", "first_text_seconds"):
            offset = _number(lead["usage"].get(key))
            if offset is not None:
                timing[key] = round(lead["started"] - start + offset, 4)

    ideas = []
    for event in view["ideas"]:
        body = event["body"]
        if not _testable(body):
            continue
        state = view["exploration"]["ideas"][event["id"]]
        verification = events.get(state.get("ref"))
        refs = verification["body"]["evidence"] if verification else []
        ideas.append({
            "id": event["id"], "source": event["source"], "mechanism": state["mechanism"],
            "prediction": body["prediction"], "probe": body["probe"], "outcome": state["status"],
            "verification": state.get("ref"), "protocol": _protocol(events, verification, refs),
            "evidence": [
                {"id": ref, "kind": events[ref]["kind"], "origin": events[ref]["body"].get("origin")}
                for ref in refs if ref in events
            ],
        })

    # Time to a conclusion requires an actual, still-valid verification, not a confident reply.
    checked = [events[i["verification"]]["created"] for i in ideas
               if i["outcome"] in ("verified", "refuted") and i["evidence"] and i["protocol"]]
    first = min(checked) if checked else None
    timing["first_verified_conclusion_seconds"] = (
        round(first - start, 4) if first is not None and start is not None and first >= start else None
    )
    compute = view["usage"]["round_gpu"]
    worker_ids = {j["id"] for j in jobs if j["kind"] == "agent"}
    managed = _totals([j["usage"] for j in agents])
    # Public native receipts cannot establish the number or cost of hidden child calls.
    return {
        "id": mid, "source": "labtree", "problems": problems,
        "question": questions[0]["body"]["text"] if questions else spec["goal"],
        "question_source": questions[0]["id"] if questions else "mission.goal",
        "limits": spec["limits"], "tasks": dict(Counter(j["kind"] for j in jobs)),
        "providers": sorted({j["provider"] for j in agents if j["provider"]}
                            | {e["body"]["provider"] for e in native}),
        "routes": [{key: row[key] for key in ("strategy", "provider", "model", "context", "perspective")}
                   for row in strategy["strategies"] if row["provider"] != "human"],
        "native_results": [{"id": e["id"], "provider": e["body"]["provider"], "self_reported": True,
                            "text": e["body"]["text"], "evidence": e["body"].get("evidence", [])} for e in native],
        "task_ids": [j["id"] for j in jobs],
        "managed_compute": {"gpu_seconds": compute["seconds"], "estimated_usd": compute["estimated_usd"]},
        "worker_models": sorted({(e["body"]["provider"], e["body"].get("model","")) for e in events.values()
                                 if e["kind"] == "provider" and e["body"]["task"] in worker_ids}),
        "managed_usage": managed, "usage": _totals([]) if native else managed,
        "timing": timing, "proposals": len(view["ideas"]),
        "mechanisms": len(strategy["mechanisms"]), "testable": ideas,
    }


def public_report(path):
    """Read only explicit native receipts, never conversation files or provider histories."""
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("usage", {}), dict):
        raise TypeError("Expected a public JSON object with optional usage")
    receipts = data.get("native_results", [])
    complete = not receipts or data.get("includes_children") is True
    return {
        "id": data["id"], "source": "self_reported", "problems": [],
        "question": data.get("question"), "question_source": "self_reported",
        "limits": data.get("limits"), "tasks": {},
        "providers": [data["provider"]] if data.get("provider") else [],
        "native_results": [
            {"id": item["id"], "provider": item["provider"], "self_reported": True,
             "text": item["text"], "evidence": item.get("evidence", [])} for item in receipts
        ],
        "usage": _totals([data.get("usage", {})] if complete else []),
        "includes_children": complete,
        "timing": {key: _number(data.get(key)) for key in TIMING},
        "proposals": len(data["ideas"]) if "ideas" in data else None,
        "testable": [
            {key: idea.get(key) for key in ("id", "mechanism", "prediction", "probe")}
            | {"outcome": "unverified", "source": "self_reported"}
            for idea in data["ideas"] if _testable(idea)
        ] if "ideas" in data else None,
    }


def compare(rows, *, fixed=False, audit=None):
    problems = []
    if fixed:
        problems.append("fixed replay, unsuitable for model performance or cost claims")
    if len({row["id"] for row in rows.values()}) != 4:
        problems.append("four distinct records required")
    questions = {" ".join((row["question"] or "").split()) for row in rows.values()}
    if len(questions) != 1 or "" in questions:
        problems.append("different or missing questions")
    budgets = [row["limits"] for row in rows.values()]
    if not all(isinstance(b, dict) and Budget.model_fields.keys() <= b.keys()
               and b == budgets[0] for b in budgets):
        problems.append("different or missing budgets")

    for mode, row in rows.items():
        managed = row["tasks"].get("agent", 0)
        receipts = len(row["native_results"])
        routes = row.get("worker_models") or row["providers"]
        if mode in ("skill", "native"):
            if managed or (mode == "native") != bool(receipts):
                problems.append(f"{mode}: missing or conflicting native receipts")
        elif not managed or receipts or (mode == "mixed") != (len(routes) > 1):
            problems.append(f"{mode}: provider or assignment mismatch")
        if not row["providers"] or (not row["tasks"] and row["source"] == "labtree" and not receipts):
            problems.append(f"{mode}: no recorded execution")
        problems.extend(f"{mode}: {p}" for p in row["problems"])
        timing = row["timing"]
        times = [timing[k] for k in TIMING if timing[k] is not None]
        if times != sorted(times) or any(t < 0 for t in times):
            problems.append(f"{mode}: inconsistent timestamps")
        # Independent proposals can share a mechanism. Count repeat work and attribution
        # mistakes only when a human review names the affected public evidence.
        notes = (audit or {}).get(row["id"], {})
        row["review"] = {}
        for key in AUDIT:
            refs = notes.get(key)
            if refs is not None and (not isinstance(refs, list) or not all(
                isinstance(ref, str) and ref.strip() for ref in refs
            )):
                raise ValueError(f"{mode}.{key} must contain a list of public evidence IDs")
            row["review"][key] = None if refs is None else list(dict.fromkeys(refs))
        row["review_counts"] = {key: len(refs) if refs is not None else None for key, refs in row["review"].items()}
        ideas = row["testable"]
        row["counts"] = None if ideas is None else {
            "testable": len(ideas),
            "mechanisms": len({exploration.normalize(i["mechanism"] or "") for i in ideas} - {""}),
            "outcomes": dict(Counter(i["outcome"] for i in ideas)),
        }
    eligible = {
        key: not problems and all(row[section][key] is not None for row in rows.values())
        for section, keys in (("usage", USAGE), ("timing", TIMING)) for key in keys
    }
    for key in AUDIT:
        eligible[key] = not problems and all(row["review"][key] is not None for row in rows.values())
    eligible["testable"] = not problems and all(row["counts"] is not None for row in rows.values())
    protocols = {idea.get("protocol") for row in rows.values() for idea in row["testable"] or []}
    eligible["verification"] = (
        eligible["testable"] and len(protocols) == 1 and None not in protocols
        and all(row["source"] == "labtree" and row["testable"] and
                all(idea["outcome"] in ("verified", "refuted") for idea in row["testable"])
                for row in rows.values())
    )
    eligible["first_verified_conclusion_seconds"] = eligible["verification"] and all(
        row["timing"].get("first_verified_conclusion_seconds") is not None for row in rows.values()
    )
    return {
        "source": "fixed_replay" if fixed else "records",
        "problems": problems, "comparable": eligible,
        "missing": {
            key: [mode for mode, row in rows.items() if row[section][key] is None]
            for section, keys in (("usage", USAGE), ("timing", TIMING)) for key in keys if not eligible[key]
        },
        "workflows": rows,
    }


@click.command()
@click.option("--repo", type=click.Path(path_type=Path, exists=True, file_okay=False), default=".")
@click.option("--skill", required=True, help="Native + skill goal ID or @public.json")
@click.option("--native", required=True, help="Native delegation goal ID or @public.json")
@click.option("--single", required=True, help="Single-provider LabTree goal ID")
@click.option("--mixed", required=True, help="Mixed-provider LabTree goal ID")
@click.option("--fixed", is_flag=True, help="Mark all inputs as synthetic replay, never a real comparison.")
@click.option("--audit", type=click.Path(path_type=Path, exists=True, dir_okay=False),
              help="Optional human-reviewed evidence IDs by record and error/intervention type.")
def main(repo, fixed, audit, **sources):
    """Read four existing workflows and print the evidence and comparability of each measure."""
    store = LabTreeStore(repo)
    if not (store.dir / "runtime.db").is_file():
        raise click.ClickException("Select an existing LabTree project with recorded missions")
    try:
        with database(store, write=False) as db:
            rows = {
                mode: public_report(Path(value[1:])) if mode in ("skill", "native") and value.startswith("@")
                else recorded(store, db, value)
                for mode, value in sources.items()
            }
        notes = json.loads(audit.read_text()) if audit else {}
        if not isinstance(notes, dict) or any(not isinstance(v, dict) for v in notes.values()):
            raise ValueError("Expected a review object keyed by record ID")
        if notes.keys() - {row["id"] for row in rows.values()}:
            raise ValueError("Review references a record outside the selected comparison")
        click.echo(json.dumps(compare(rows, fixed=fixed, audit=notes), ensure_ascii=False, indent=2))
    except (ValueError, KeyError, OSError, TypeError) as exc:
        raise click.ClickException(str(exc)) from exc


if __name__ == "__main__":
    main()
