"""Independent proposals, shared evidence and revision-specific conclusions."""

from __future__ import annotations

import hashlib
import json
import unicodedata
from collections import Counter

from . import schema as s
from .storage import access_for, encode, find, record


def normalize(label):
    value = " ".join(unicodedata.normalize("NFKC", label).casefold().split())
    return "" if value == "未分类" else value


def entry(db, mid, ref, *kinds):
    row = find(db, "journal", ref)
    if row["mission"] != mid or row["kind"] not in kinds:
        raise ValueError("请引用同一目标下的想法、论点或证据。")
    return json.loads(row["body"])


def basis(store, db, mid, node, protocol, refs):
    """Track operative conditions, not display names, thread changes or vote counts."""
    from .evidence import artifact
    from .workspace import branch_source

    facts = {}
    if node:
        n = store.get_node(node)
        if n:
            criteria = [
                n.bet,
                n.pass_criteria,
                n.metrics_source,
                n.model,
                n.benchmark,
                n.parent,
            ]
            facts["conditions"] = hashlib.sha256(encode(criteria).encode()).hexdigest()
        edit = branch_source(db, node)
        facts["revision"] = edit["final_revision"] if edit else None
        row = db.execute(
            "SELECT id FROM journal WHERE kind='checkpoint' AND json_extract(body,'$.node')=? "
            "ORDER BY seq DESC LIMIT 1",
            (node,),
        ).fetchone()
        facts["checkpoint"] = row[0] if row else None
    if protocol:
        body = entry(db, mid, protocol, "protocol")
        facts["protocol"] = protocol
        facts["dataset_version"] = body.get("dataset_version", "")
        facts["evaluators"] = body.get("evaluators", {})
    for ref in refs:
        if find(db, "journal", ref)["kind"] == "artifact":
            artifact(store, db, ref, preview=True)
    return facts


def register(store, db, mid, cmd, source):
    if isinstance(cmd, s.Regroup):
        if source != "human":
            raise ValueError("只有操作者可以调整归类。")
        if cmd.proposal:
            proposal = entry(db, mid, cmd.proposal, "argument")
            if proposal.get("suggested_mechanism") != cmd.mechanism or set(proposal["evidence"]) != set(cmd.ideas):
                raise ValueError("待确认的归类与原建议不一致。")
        if cmd.undo:
            previous = entry(db, mid, cmd.undo, "regroup")
            if previous.get("undo") or db.execute(
                "SELECT 1 FROM journal WHERE mission=? AND kind='regroup' AND json_extract(body,'$.undo')=?",
                (mid, cmd.undo),
            ).fetchone():
                raise ValueError("该归类已撤销。")
        for idea in cmd.ideas:
            entry(db, mid, idea, "idea")
        return record(db, mid, "regroup", cmd.model_dump(exclude_none=True), source)
    verify = isinstance(cmd, s.Verification)
    if not verify and cmd.suggested_mechanism:
        job = find(db, "tasks", source)
        if job["mission"] != mid or not json.loads(job["request"]).get("grouping_review"):
            raise ValueError("请通过语义归类评审提出建议。")
    body = cmd.model_dump()
    parent = {}
    if cmd.target:
        parent = entry(db, mid, cmd.target, "idea", "argument", "verification")
        body["root"] = parent.get("root") or cmd.target
    if not verify and cmd.kind != "claim" and not cmd.target:
        raise ValueError("请指定要回应的论点。")
    if verify:
        for idea in cmd.predictions:
            entry(db, mid, idea, "idea")
    runs = {cmd.run} if verify and cmd.run else set()
    nodes = {cmd.node} if cmd.node else set()
    protocols = {cmd.protocol} if cmd.protocol else set()
    proven = False
    for ref in cmd.evidence:
        detail = entry(
            db,
            mid,
            ref,
            "score",
            "artifact",
            "verification",
            "argument",
            "checkpoint",
            "verdict",
            "idea",
        )
        kind = find(db, "journal", ref)["kind"]
        if kind in ("score", "artifact"):
            proven = True
            runs.add(detail["run"])
            if detail.get("protocol"):
                protocols.add(detail["protocol"])
        if detail.get("node"):
            nodes.add(detail["node"])
    for run in runs:
        job = find(db, "tasks", run)
        if job["mission"] != mid:
            raise ValueError("请使用本目标下的任务。")
        if job["node"]:
            nodes.add(job["node"])
        if protocol := json.loads(job["request"]).get("protocol"):
            protocols.add(protocol)
        if verify and {"refuted", "verified"}.intersection(cmd.outcomes.values()) and job["state"] != "done":
            raise ValueError("任务没有成功完成，不能作为验证结论。")
    if verify:
        if len(runs) > 1:
            raise ValueError("每条验证记录只能对应一次观察。")
        if {"verified", "refuted"}.intersection(cmd.outcomes.values()) and not proven:
            raise ValueError("验证或证伪需要引用实际评分或成果。证据不够时请选择证据不足。")
        body["run"] = next(iter(runs), None)
    elif cmd.kind == "conclusion" and not cmd.evidence:
        raise ValueError("结论需要引用证据。")
    if len(nodes) > 1 or len(protocols) > 1:
        raise ValueError("请分开记录不同版本或不同评测条件的结论。")
    node = next(iter(nodes), parent.get("node"))
    protocol = next(iter(protocols), parent.get("protocol"))
    body.update(
        node=node,
        protocol=protocol,
        basis=basis(store, db, mid, node, protocol, cmd.evidence),
    )
    return record(db, mid, cmd.op, body, source)


def annotate(store, db, view):
    """Return a projection only. The recorded judgement and its original basis never change."""
    events = view["events"]
    mid = view["mission"]["id"]
    superseded = {e["body"].get("supersedes") for e in events if e["kind"] == "protocol"}
    obsolete = {e["body"].get("replaces") for e in events if e["kind"] == "idea"}
    from .evidence import evaluator_version

    stale = set()
    checked = {}
    protocols = {e["id"]: e["body"] for e in events if e["kind"] == "protocol"}
    jobs = {t["id"]: t for t in view["tasks"]}
    for e in events:
        if e["kind"] not in ("argument", "verification"):
            continue
        b = e["body"]
        reasons = []
        if b.get("protocol") and b["protocol"] in superseded:
            reasons.append("评测条件已更新")
        if set(b.get("predictions", {})).intersection(obsolete) or (
            b.get("target") and b["target"] in obsolete
        ):
            reasons.append("想法已修订")
        if stale.intersection(b["evidence"]):
            reasons.append("引用结论待复核")
        try:
            fresh = basis(store, db, mid, b.get("node"), b.get("protocol"), b["evidence"])
            if fresh != b["basis"]:
                reasons.append("版本或验证条件已更新")
            observed = jobs.get(b.get("run"))
            if (
                observed
                and observed.get("revision")
                and fresh.get("revision")
                and observed["revision"] != fresh["revision"]
            ):
                reasons.append("观察使用较早的代码快照")
            protocol = protocols.get(b.get("protocol"), {})
            if protocol.get("evaluator") and protocol.get("evaluators"):
                pid = b["protocol"]
                if pid not in checked:
                    targets = access_for(store).targets
                    checked[pid] = all(
                        name in targets
                        and protocol["evaluator"] in targets[name].evaluators
                        and evaluator_version(store, targets[name].evaluators[protocol["evaluator"]])
                        == version
                        for name, version in protocol["evaluators"].items()
                    )
                if not checked[pid]:
                    reasons.append("评测器已变化")
        except (OSError, ValueError):
            reasons.append("证据已变更或不可用")
        if reasons:
            stale.add(e["id"])
            e["review"] = reasons
    view["exploration"] = summarize(view)


def summarize(view):
    """A fork is a proposal, never proof. Count distinct mechanisms separately from draws."""
    ideas = {i["id"]: i for i in view["ideas"]}
    tasks = {t["id"]: t for t in view["tasks"]}
    labels = {k: v["body"]["mechanism"] for k, v in ideas.items()}
    states = {
        k: {
            "status": {
                "testing": "testing",
                "parked": "deferred",
                "rejected": "deferred",
            }.get(v["body"]["status"], "untested")
        }
        for k, v in ideas.items()
    }
    samples = []
    versions = {}
    undone = {e["body"].get("undo") for e in view["events"] if e["kind"] == "regroup"}
    for e in view["events"]:
        body = e["body"]
        if e["kind"] == "regroup" and not body.get("undo") and e["id"] not in undone:
            for idea in body["ideas"]:
                if idea in ideas:
                    labels[idea] = body["mechanism"]
        if e["kind"] == "fork" and body.get("idea"):
            versions[body["node"]] = body["idea"]
        if e["kind"] == "sample" and not body.get("grouping_review"):
            samples.append(e)
        if e["kind"] == "verification":
            for idea, outcome in body["outcomes"].items():
                if idea in ideas:
                    states[idea] = {
                        "status": "recheck" if e.get("review") else outcome,
                        "ref": e["id"],
                        "run": body.get("run"),
                        "text": body["text"],
                    }
    for job in tasks.values():
        if job["kind"] != "run":
            continue
        idea = job["request"].get("idea") or versions.get(job["node"])
        if idea not in ideas or states[idea].get("ref"):
            continue
        status = {
            "failed": "implementation_failed",
            "done": "insufficient",
            "cancelled": "deferred",
            "interrupted": "implementation_failed",
        }.get(job["state"], "testing")
        states[idea] = {"status": status, "run": job["id"]}
    names = {}
    by_task = {}
    earliest = {}
    for ident, idea in ideas.items():
        label = labels[ident]
        normalized = normalize(label)
        if normalized:
            earliest[normalized] = min(earliest.get(normalized, idea["seq"]), idea["seq"])
            label = names.setdefault(normalized, label.strip())
        states[ident]["mechanism"] = label if normalized else ""
        by_task.setdefault(idea["source"], []).append(ident)
    batches = []
    for event in samples:
        body = event["body"]
        members = [tasks[m["task"]] for m in body["members"] if m["task"] in tasks]
        refs = [i for t in members for i in by_task.get(t["id"], [])]
        distinct = {normalize(states[i]["mechanism"]) for i in refs} - {""}
        novel = set()
        conclusive = set()
        observations = set()
        for ident in refs:
            state = states[ident]
            key = normalize(state["mechanism"])
            if key and earliest[key] == ideas[ident]["seq"] > event["seq"]:
                novel.add(key)
                state["new"] = True
            if state["status"] in ("verified", "refuted") and state.get("run"):
                conclusive.add(ideas[ident]["source"])
                observations.add(state["run"])
        finished = sum(t["state"] in ("failed", "interrupted", "done", "cancelled") for t in members)
        count = Counter(states[i]["status"] for i in refs)
        batches.append(
            {
                "id": event["id"],
                "work": body.get("work"),
                "method": body.get("method")
                or (
                    "多视角"
                    if any(member.get("perspective") for member in body["members"])
                    else "独立采样"
                    if body["context"] == "fresh"
                    else "定向探索"
                ),
                "instruction": body["instruction"],
                "count": body["count"],
                "completed": finished,
                "attempts": sum(t.get("started") is not None for t in members),
                "conclusive_attempts": len(conclusive),
                "observations": len(observations),
                "failures": sum(t["state"] in ("failed", "interrupted") for t in members),
                "ideas": refs,
                "mechanisms": len(distinct),
                "new": len(novel),
                "unclassified": sum(not states[i]["mechanism"] for i in refs),
                "outcomes": dict(count),
            }
        )
    from .insights import similar_mechanisms

    counts = Counter(v["mechanism"] or "未分类" for v in states.values())
    return {
        "ideas": states,
        "batches": batches,
        "mechanisms": dict(counts),
        "candidates": similar_mechanisms(ideas, states),
        "minority": [
            ident for ident, v in states.items()
            if v["mechanism"] and counts[v["mechanism"]] == 1
            and v["status"] in ("untested", "insufficient", "recheck", "implementation_failed")
        ],
    }
