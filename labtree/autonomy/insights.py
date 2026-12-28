"""Attribution is based on recorded lineage, never on similarities between scores."""

from __future__ import annotations

import re
from collections import Counter, defaultdict

from . import exploration
from .storage import rows


def terms(text):
    words = re.findall(r"[a-z0-9_]+|[\u3400-\u9fff]+", text.casefold())
    return {
        part
        for word in words
        for part in (
            [word] if word.isascii() or len(word) < 3 else [word[i : i + 2] for i in range(len(word) - 1)]
        )
    }


def similar_mechanisms(ideas, states, limit=12):
    """Only surface a comparison. A shared name, prediction or test cannot establish equivalence."""
    groups = defaultdict(list)
    for ident, state in states.items():
        if state["mechanism"]:
            groups[state["mechanism"]].append(ideas[ident]["body"])
    words = {}
    index = defaultdict(list)
    matches = {}
    for name, members in groups.items():
        label = exploration.normalize(name)
        words[name] = terms(label)
        signals = {("word", w) for w in words[name]}
        for alias in {label, *(exploration.normalize(m["mechanism"]) for m in members)}:
            compact = re.sub(r"[\W_]+", "", alias)
            if compact:
                signals.add(("alias", compact))
            parts = re.findall(r"[a-z0-9]+", alias)
            if len(parts) > 1:
                signals.add(("alias", "".join(word[0] for word in parts)))
            for short in re.findall(r"\(([^()]+)\)", alias):
                signals.add(("alias", short.strip()))
        for field in ("prediction", "probe"):
            for member in members:
                text = exploration.normalize(member.get(field, ""))
                if len(text) >= 4:
                    signals.add((field, text))
        for kind, value in sorted(signals):
            key = kind, value
            # Compare at most a few neighbours per shared term even in large pools.
            for other in index[key][-6:]:
                if kind == "word":
                    shared = words[name] & words[other]
                    if len(shared) < 2 or 4 * len(shared) < len(words[name]) + len(words[other]):
                        continue
                    score, reason = 1, "机制名称共有词语 " + "、".join(sorted(shared)[:4])
                else:
                    reason = {
                        "alias": "名称、缩写或曾用分类相同",
                        "prediction": "预测相同",
                        "probe": "验证方法相同",
                    }[kind] + " · " + value[:80]
                    score = 3 if kind == "alias" else 2
                pair = (other, name)
                if pair not in matches or score > matches[pair][0]:
                    matches[pair] = score, reason
            index[key].append(name)
    return [
        {"left": left, "right": right, "reason": reason}
        for (left, right), (_, reason) in sorted(matches.items(), key=lambda x: -x[1][0])[:limit]
    ]


def recall(entries, text, node, limit=12, *, relevant=False):
    """Prefer relevant evidence and the assigned branch. Retain a few recent updates."""
    words = terms(text)
    ranked = []
    for pos, item in enumerate(entries):
        if item["node"] and item["node"] != node:
            continue
        overlap = len(terms(item["text"] + " " + item["applies"]) & words)
        # An explicit general preference applies across questions. Scoped or inferred
        # preferences still need a matching branch or topic.
        general = item.get("kind") == "preference" and item.get("source") == "human" and not item.get("applies")
        if relevant and not general and not overlap and not (node and item["node"] == node):
            continue
        ranked.append(((overlap, bool(item["node"]), pos), item))
    if not ranked:
        return []
    chosen = sorted(ranked, key=lambda x: x[0], reverse=True)[:limit]
    return [x[1] for x in chosen]


def choices(db, node=None, *, lead=False):
    """Repeated explicit selections only. A skipped vote or an individual note cannot establish a preference."""
    events = list(rows(db.execute("SELECT id,body FROM journal WHERE kind='feedback' ORDER BY seq")))
    corrected = {ref for e in events if e["body"]["kind"] == "correction" for ref in e["body"]["targets"]}
    wins = defaultdict(list)
    shown = Counter()
    for e in events:
        item = e["body"]
        scope, ids = item["scope"], item["targets"]
        if e["id"] in corrected or scope == "once" or item["kind"] != "choice":
            continue
        if scope == "branch" and not lead and node not in ids:
            continue
        if item["winner"] not in ids or item["winner"] in ("both", "neither", "skip"):
            continue
        for ident in set(ids):
            shown[scope, ident] += 1
        wins[scope, item["winner"]].append(e["id"])
    return [
        {
            "candidate": ident,
            "scope": scope,
            "wins": len(votes),
            "comparisons": shown[scope, ident],
            "evidence": votes,
            "provisional": True,
        }
        for (scope, ident), votes in wins.items()
        if len(votes) >= 2 and len(votes) * 2 > shown[scope, ident]
    ]


def strategies(view):
    """Use multi-touch attribution. A merged run is counted at most once per group."""
    pool = view.get("exploration") or exploration.summarize(view)
    jobs = {t["id"]: t for t in view["tasks"]}
    events = view["events"]
    by_id = {e["id"]: e for e in events}
    groups = {}
    task_groups = {}
    mechanism_groups = defaultdict(list)
    samples = {}
    methods = {batch["id"]: batch["method"] for batch in pool["batches"]}
    for e in events:
        if e["kind"] == "sample" and e["id"] in methods:
            for member in e["body"]["members"]:
                samples[member["task"]] = (member["perspective"], methods[e["id"]])

    def group(key):
        if key not in groups:
            groups[key] = {
                k: set()
                for k in (
                    "tasks",
                    "attempts",
                    "conclusive_attempts",
                    "observations",
                    "new_mechanisms",
                    "ideas",
                    "mechanisms",
                    "nodes",
                    "runs",
                    "scored",
                    "kept",
                    "rejected",
                    "frontier_scores",
                    "verified",
                    "refuted",
                    "recheck",
                    "implementation_failed",
                )
            }
        return groups[key]

    strategy = "auto"
    execution = {}
    for e in events:
        body = e["body"]
        if e["kind"] in ("start", "change") and body.get("strategy"):
            strategy = body["strategy"]
        if e["kind"] == "provider":
            execution[body["task"]] = (strategy, body["model"])
        if e["kind"] == "queued" and body["kind"] != "run":
            execution[body["task"]] = (strategy, "")
    for ident, job in jobs.items():
        if job["kind"] == "run":
            continue
        strategy, model = execution.get(ident, ("auto", ""))
        lens, method = samples.get(ident, ("", ""))
        key = (
            strategy,
            job["provider"] or job["request"]["provider"],
            model or job["request"].get("model", ""),
            job["request"]["context"],
            lens,
            method,
        )
        task_groups[ident] = key
        group(key)["tasks"].add(ident)
        if ident in samples and job.get("started") is not None:
            group(key)["attempts"].add(ident)

    def lineage(ident):
        pending = [ident]
        visited = set()
        origins = set()
        while pending:
            ref = pending.pop()
            if ref in visited or ref not in by_id:
                continue
            event = by_id[ref]
            if event["kind"] != "idea":
                continue
            visited.add(ref)
            body = event["body"]
            pending.extend([*body["sources"], body.get("replaces")])
            if event["source"] in task_groups:
                origins.add(task_groups[event["source"]])
            elif not body.get("replaces"):
                origins.add(("manual", "human", "", "", "", ""))
        return origins

    for idea in view["ideas"]:
        ident = idea["id"]
        origins = lineage(ident)
        result = pool["ideas"][ident]
        normalized = exploration.normalize(result["mechanism"])
        if normalized:
            mechanism_groups[normalized].append(ident)
        # A derivative may credit multiple ancestors, but only the originating draw earned this yield.
        source = idea["source"]
        if source in samples and source in task_groups:
            direct = group(task_groups[source])
            if result.get("new"):
                direct["new_mechanisms"].add(normalized)
            if result["status"] in ("verified", "refuted") and result.get("run"):
                direct["conclusive_attempts"].add(source)
        for k in origins:
            group(k)["ideas"].add(ident)
            if result["status"] in ("verified", "refuted", "recheck", "implementation_failed"):
                group(k)[result["status"]].add(ident)
            if result.get("run"):
                group(k)["runs"].add(result["run"])
                if result["status"] in ("verified", "refuted"):
                    group(k)["observations"].add(result["run"])
            if normalized:
                group(k)["mechanisms"].add(normalized)
    nodes = {}
    for event in events:
        b = event["body"]
        if event["kind"] == "fork":
            sources = lineage(b["idea"])
            for parent in [b["parent"], *b["contributions"]]:
                sources.update(nodes.get(parent, ()))
            nodes[b["node"]] = sources
            for k in sources:
                group(k)["nodes"].add(b["node"])
    runs = {}
    for ident, job in jobs.items():
        if job["kind"] == "run" and job["started"]:
            sources = set(nodes.get(job["node"], ())) | lineage(job["request"]["idea"])
            runs[ident] = sources
            for k in sources:
                group(k)["runs"].add(ident)
    best = {
        e for cohort in view["comparisons"].values() for front in cohort["fronts"].values() for e in front
    }
    for event in events:
        b = event["body"]
        if event["kind"] == "verification" and b.get("run"):
            for idea in b["predictions"]:
                for k in lineage(idea):
                    group(k)["runs"].add(b["run"])
                    if any(by_id.get(ref, {}).get("kind") == "score" for ref in b["evidence"]):
                        group(k)["scored"].add(b["run"])
        if event["kind"] == "score":
            for k in runs.get(b["run"], ()):
                group(k)["scored"].add(b["run"])
                if event["id"] in best:
                    group(k)["frontier_scores"].add(event["id"])
        if event["kind"] == "verdict":
            for k in nodes.get(b["node"], ()):
                g = group(k)
                g["kept"].discard(b["node"])
                g["rejected"].discard(b["node"])
                if b["status"] in ("kept", "dead"):
                    g["kept" if b["status"] == "kept" else "rejected"].add(b["node"])
    result = []
    for key, g in groups.items():
        result.append(
            dict(zip(("strategy", "provider", "model", "context", "perspective", "method"), key))
            | {
                "counts": {name: len(ids) for name, ids in g.items()},
                "refs": {name: sorted(ids) for name, ids in g.items()},
            }
        )
    return {
        "strategies": result,
        "mechanisms": dict(mechanism_groups),
        "unexplored": [
            ident
            for ident, data in pool["ideas"].items()
            if data["status"] in ("untested", "insufficient", "recheck", "implementation_failed")
        ],
    }
