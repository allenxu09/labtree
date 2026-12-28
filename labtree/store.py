"""Append-only .labtree/tree.jsonl store, folding, git metadata, and search."""

from __future__ import annotations

import json
import subprocess
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import yaml

from labtree.models import (
    DebateNote,
    MetricRow,
    MetricSpec,
    NodeStatus,
    ProjectConfig,
    ResearchNode,
    ReviewRole,
    ReviewState,
    SessionRecord,
    SignalKind,
    TreeEvent,
)

TZ_BJ = ZoneInfo("Asia/Shanghai")
LABTREE_DIR = ".labtree"
CONFIG_FILE = "config.yaml"
TREE_FILE = "tree.jsonl"


def now_bj_iso() -> str:
    return datetime.now(TZ_BJ).strftime("%Y-%m-%d %H:%M:%S UTC+8")


def find_repo_root(start: Path | None = None) -> Path:
    cur = (start or Path.cwd()).resolve()
    for candidate in (cur, *cur.parents):
        if (candidate / LABTREE_DIR).is_dir():
            return candidate
    for candidate in (cur, *cur.parents):
        if (candidate / ".git").exists():
            return candidate
    return cur


def git_head_sha(repo_path: Path | str | None) -> str | None:
    if not repo_path:
        return None
    p = Path(repo_path).expanduser()
    if not p.exists():
        return None
    try:
        out = subprocess.check_output(
            ["git", "-C", str(p), "rev-parse", "--short", "HEAD"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=3,
        ).strip()
        return out or None
    except Exception:
        return None


def git_head_meta(repo_path: Path | str | None) -> dict[str, Any]:
    if not repo_path:
        return {"exists": False}
    p = Path(repo_path).expanduser()
    if not p.exists():
        return {"exists": False, "path": str(p)}
    try:
        sha = subprocess.check_output(
            ["git", "-C", str(p), "rev-parse", "--short", "HEAD"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=3,
        ).strip()
        subject = subprocess.check_output(
            ["git", "-C", str(p), "log", "-1", "--format=%s"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=3,
        ).strip()
        ts_raw = subprocess.check_output(
            ["git", "-C", str(p), "log", "-1", "--format=%ct"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=3,
        ).strip()
        dirty = bool(
            subprocess.check_output(
                ["git", "-C", str(p), "status", "--porcelain"],
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=3,
            ).strip()
        )
        ts_bj = datetime.fromtimestamp(int(ts_raw), tz=TZ_BJ).strftime("%m-%d %H:%M") if ts_raw.isdigit() else ""
        return {
            "exists": True,
            "path": str(p),
            "sha": sha,
            "subject": subject,
            "updated_at": ts_bj,
            "dirty": dirty,
        }
    except Exception:
        return {"exists": True, "path": str(p), "sha": None}


def git_diff_stat(repo_path: Path, base_sha: str | None, head_sha: str | None) -> str:
    if not base_sha or not head_sha or base_sha == head_sha or (repo_path / LABTREE_DIR / "legacy.json").is_file():
        return ""
    try:
        out = subprocess.check_output(
            ["git", "-C", str(repo_path), "diff", "--stat", f"{base_sha}..{head_sha}"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=4,
        ).strip()
        lines = out.splitlines()
        if len(lines) > 12:
            return "\n".join(lines[:10] + [f"... ({len(lines) - 11} more files)", lines[-1]])
        return out
    except Exception:
        return ""


class LabTreeStore:
    def __init__(self, root: Path) -> None:
        self.root = root.resolve()
        self.dir = self.root / LABTREE_DIR
        self.config_path = self.dir / CONFIG_FILE
        self.tree_path = self.dir / TREE_FILE

    def is_initialized(self) -> bool:
        return self.config_path.exists()

    def init(self, config: ProjectConfig) -> None:
        from labtree.legacy import check_new_root, mark_managed

        # Reserve a new project atomically. Opening one must never reset its configuration.
        check_new_root(self)
        self.dir.mkdir(parents=True)
        mark_managed(self)
        self.save_config(config)
        if not self.tree_path.exists():
            self.tree_path.write_text("", encoding="utf-8")

    def load_config(self) -> ProjectConfig:
        if not self.config_path.exists():
            return ProjectConfig(name=self.root.name)
        raw = yaml.safe_load(self.config_path.read_text(encoding="utf-8")) or {}
        return ProjectConfig.model_validate(raw)

    def save_config(self, config: ProjectConfig) -> None:
        from labtree.legacy import ensure_writable

        ensure_writable(self)
        self.dir.mkdir(parents=True, exist_ok=True)
        data = config.model_dump(exclude_none=True)
        self.config_path.write_text(
            yaml.safe_dump(data, allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )

    def append_event(self, event: TreeEvent) -> None:
        from labtree.legacy import ensure_writable

        ensure_writable(self)
        self.dir.mkdir(parents=True, exist_ok=True)
        with self.tree_path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(event.model_dump(exclude_none=True), ensure_ascii=False) + "\n")

    def load_events(self) -> list[TreeEvent]:
        if not self.tree_path.exists():
            return []
        events: list[TreeEvent] = []
        for line in self.tree_path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            events.append(TreeEvent.model_validate_json(line))
        if (self.dir / "legacy.json").is_file():
            from labtree.legacy import observed_events

            return observed_events(self, events)
        return events

    def load_nodes(self) -> list[ResearchNode]:
        nodes: dict[str, ResearchNode] = {}
        order: list[str] = []
        for ev in self.load_events():
            p = ev.payload
            if ev.op == "add_node":
                node = ResearchNode(
                    id=ev.node_id,
                    parent=p.get("parent"),
                    contributions=p.get("contributions") or {},
                    title=p.get("title", ev.node_id),
                    status=p.get("status", "bet"),
                    signal=p.get("signal", "waiting"),
                    eta=p.get("eta", ""),
                    benchmark=p.get("benchmark", ""),
                    model=p.get("model", ""),
                    pass_criteria=p.get("pass_criteria", ""),
                    bet=p.get("bet", ""),
                    verdict=p.get("verdict", ""),
                    created_at=p.get("created_at") or ev.ts,
                    updated_at=ev.ts,
                    code_sha=p.get("code_sha"),
                    paper_sha=p.get("paper_sha"),
                    key_files=list(p.get("key_files") or []),
                    metrics_source=p.get("metrics_source"),
                    metric_specs=[MetricSpec.model_validate(s) for s in (p.get("metric_specs") or [])],
                    metrics=[MetricRow.model_validate(m) for m in (p.get("metrics") or [])],
                    debates=[DebateNote.model_validate(d) for d in (p.get("debates") or [])],
                    sessions=list(p.get("sessions") or []),
                    tags=list(p.get("tags") or []),
                )
                if ev.node_id not in nodes:
                    order.append(ev.node_id)
                nodes[ev.node_id] = node
            elif ev.op == "update_node" and ev.node_id in nodes:
                cur = nodes[ev.node_id]
                for field in (
                    "parent",
                    "title",
                    "status",
                    "signal",
                    "eta",
                    "benchmark",
                    "model",
                    "pass_criteria",
                    "bet",
                    "verdict",
                    "code_sha",
                    "paper_sha",
                    "metrics_source",
                ):
                    if field in p and p[field] is not None:
                        setattr(cur, field, p[field])
                if p.get("metric_specs") is not None:
                    cur.metric_specs = [MetricSpec.model_validate(s) for s in p["metric_specs"]]
                if p.get("key_files") is not None:
                    cur.key_files = list(dict.fromkeys([*cur.key_files, *p["key_files"]]))
                if p.get("replace_key_files") is not None:
                    cur.key_files = list(p["replace_key_files"])
                if p.get("sessions") is not None:
                    cur.sessions = list(dict.fromkeys([*cur.sessions, *p["sessions"]]))
                if p.get("tags") is not None:
                    cur.tags = list(dict.fromkeys([*cur.tags, *p["tags"]]))
                cur.updated_at = ev.ts
            elif ev.op == "add_debate" and ev.node_id in nodes:
                cur = nodes[ev.node_id]
                debate = DebateNote.model_validate({
                    **p, "id": p.get("id") or f"d-{len(cur.debates) + 1}",
                    "created_at": p.get("created_at") or ev.ts,
                })
                cur.debates.append(debate)
                if debate.session_id:
                    if debate.session_id not in cur.sessions:
                        cur.sessions.append(debate.session_id)
                    self._upsert_session_record(
                        cur,
                        SessionRecord(
                            id=debate.session_id,
                            source=self._session_source(debate.session_id),
                            role="work" if debate.role == "lead" else "review",
                            title=debate.topic,
                            created_at=debate.created_at,
                        ),
                        overwrite_meta=False,
                    )
                if not debate.round_id:
                    cur.updated_at = ev.ts
            elif ev.op == "set_metrics" and ev.node_id in nodes:
                cur = nodes[ev.node_id]
                if "metrics_source" in p:
                    cur.metrics_source = p["metrics_source"]
                if "metrics" in p and p["metrics"] is not None:
                    cur.metrics = [MetricRow.model_validate(m) for m in p["metrics"]]
                cur.updated_at = ev.ts
            elif ev.op == "link_session" and ev.node_id in nodes:
                cur = nodes[ev.node_id]
                sid = str(p.get("session_id") or "").strip()
                if sid:
                    if sid not in cur.sessions:
                        cur.sessions.append(sid)
                    self._upsert_session_record(
                        cur,
                        SessionRecord(
                            id=sid,
                            source=str(p.get("source") or self._session_source(sid)),
                            role=str(p.get("role") or "work"),
                            title=str(p.get("title") or ""),
                            created_at=str(p.get("created_at") or ev.ts),
                        ),
                    )
                cur.updated_at = ev.ts
            elif ev.op == "unlink_session" and ev.node_id in nodes:
                cur = nodes[ev.node_id]
                sid = str(p.get("session_id") or "").strip()
                if sid:
                    cid = self._canonical_sid(sid)
                    cur.sessions = [s for s in cur.sessions if self._canonical_sid(s) != cid]
                    cur.session_records = [r for r in cur.session_records if self._canonical_sid(r.id) != cid]
                cur.updated_at = ev.ts
        for nid in order:
            cur = nodes[nid]
            for sid in cur.sessions:
                self._upsert_session_record(
                    cur,
                    SessionRecord(
                        id=sid,
                        source=self._session_source(sid),
                        role="work",
                        title="",
                        created_at=cur.created_at,
                    ),
                    overwrite_meta=False,
                )
        return [nodes[nid] for nid in order]

    @staticmethod
    def _session_source(sid: str) -> str:
        prefix, sep, _ = sid.partition(":")
        return {"antigravity": "agy", "codex": "codex", "claude": "claude"}.get(prefix, "other") if sep else "other"

    @staticmethod
    def _canonical_sid(sid: str) -> str:
        s = sid.strip()
        for prefix in ("antigravity:", "codex:", "claude:", "kimi:", "pi:", "kiro:"):
            if s.startswith(prefix):
                return s[len(prefix) :]
        return s

    @classmethod
    def _upsert_session_record(
        cls,
        node: ResearchNode,
        rec: SessionRecord,
        *,
        overwrite_meta: bool = True,
    ) -> None:
        cid = cls._canonical_sid(rec.id)
        for existing in node.session_records:
            if cls._canonical_sid(existing.id) == cid:
                if overwrite_meta:
                    if rec.title:
                        existing.title = rec.title
                    if rec.role and rec.role != "work":
                        existing.role = rec.role
                    if rec.source and rec.source != "other":
                        existing.source = rec.source
                return
        node.session_records.append(rec)

    def get_node(self, node_id: str) -> ResearchNode | None:
        for n in self.load_nodes():
            if n.id == node_id:
                return n
        return None

    def active_node(self) -> ResearchNode | None:
        nodes = self.load_nodes()
        bets = [n for n in nodes if n.status == "bet"]
        if bets:
            return bets[-1]
        return nodes[-1] if nodes else None

    def ancestors(self, node_id: str) -> list[ResearchNode]:
        by_id = {n.id: n for n in self.load_nodes()}
        chain: list[ResearchNode] = []
        seen: set[str] = set()
        cur = by_id.get(node_id)
        while cur and cur.parent and cur.parent not in seen:
            seen.add(cur.parent)
            parent = by_id.get(cur.parent)
            if not parent:
                break
            chain.append(parent)
            cur = parent
        chain.reverse()
        return chain

    def add_node(
        self,
        *,
        node_id: str,
        title: str,
        parent: str | None = None,
        contributions: dict[str, str] | None = None,
        status: NodeStatus = "bet",
        signal: SignalKind = "waiting",
        eta: str = "",
        benchmark: str = "",
        model: str = "",
        pass_criteria: str = "",
        bet: str = "",
        verdict: str = "",
        code_sha: str | None = None,
        paper_sha: str | None = None,
        key_files: list[str] | None = None,
        metrics_source: str | None = None,
        metric_specs: list[MetricSpec] | None = None,
        metrics: list[MetricRow] | None = None,
        sessions: list[str] | None = None,
        tags: list[str] | None = None,
    ) -> ResearchNode:
        cfg = self.load_config()
        resolved_code_sha = code_sha or git_head_sha(self.root)
        resolved_paper_sha = paper_sha or git_head_sha(cfg.paper_repo)
        ev = TreeEvent(
            op="add_node",
            ts=now_bj_iso(),
            node_id=node_id,
            payload={
                "parent": parent,
                "contributions": contributions or {},
                "title": title,
                "status": status,
                "signal": signal,
                "eta": eta,
                "benchmark": benchmark,
                "model": model,
                "pass_criteria": pass_criteria,
                "bet": bet,
                "verdict": verdict,
                "code_sha": resolved_code_sha,
                "paper_sha": resolved_paper_sha,
                "key_files": key_files or [],
                "metrics_source": metrics_source,
                "metric_specs": [s.model_dump(exclude_none=True) for s in (metric_specs or [])],
                "metrics": [m.model_dump(exclude_none=True) for m in (metrics or [])],
                "sessions": sessions or [],
                "tags": tags or [],
            },
        )
        self.append_event(ev)
        node = self.get_node(node_id)
        assert node is not None
        return node

    def update_node(
        self,
        node_id: str,
        *,
        status: NodeStatus | None = None,
        signal: SignalKind | None = None,
        eta: str | None = None,
        benchmark: str | None = None,
        model: str | None = None,
        pass_criteria: str | None = None,
        title: str | None = None,
        bet: str | None = None,
        verdict: str | None = None,
        code_sha: str | None = None,
        paper_sha: str | None = None,
        key_files: list[str] | None = None,
        metrics_source: str | None = None,
        metric_specs: list[MetricSpec] | None = None,
        sessions: list[str] | None = None,
        tags: list[str] | None = None,
    ) -> ResearchNode:
        if not self.get_node(node_id):
            raise KeyError(f"Node not found: {node_id}")
        payload: dict[str, Any] = {}
        for k, v in (
            ("status", status),
            ("signal", signal),
            ("eta", eta),
            ("benchmark", benchmark),
            ("model", model),
            ("pass_criteria", pass_criteria),
            ("title", title),
            ("bet", bet),
            ("verdict", verdict),
            ("code_sha", code_sha),
            ("paper_sha", paper_sha),
            ("key_files", key_files),
            ("metrics_source", metrics_source),
            ("sessions", sessions),
            ("tags", tags),
        ):
            if v is not None:
                payload[k] = v
        if metric_specs is not None:
            payload["metric_specs"] = [s.model_dump(exclude_none=True) for s in metric_specs]
        self.append_event(TreeEvent(op="update_node", ts=now_bj_iso(), node_id=node_id, payload=payload))
        node = self.get_node(node_id)
        assert node is not None
        return node

    def add_debate(
        self,
        node_id: str,
        *,
        topic: str,
        takeaway: str,
        by: str = "agent",
        session_id: str | None = None,
        round_id: str = "",
        role: ReviewRole | None = None,
        state: ReviewState = "done",
        evidence: str = "",
        dissent: str = "",
        next_step: str = "",
    ) -> ResearchNode:
        node = self.get_node(node_id)
        if not node:
            raise KeyError(f"Node not found: {node_id}")
        if bool(role) != bool(round_id):
            raise ValueError("Use --round and --role together.")
        if round_id:
            previous = next((d for d in reversed(node.debates) if d.round_id == round_id), None)
            if previous:
                if topic and topic != previous.topic:
                    raise ValueError("This round already has a different question. Use a new --round.")
                topic = previous.topic
            elif role != "lead":
                raise ValueError("Unknown round. Start it with --role lead and --topic first.")
        if not topic.strip() or not takeaway.strip():
            raise ValueError("Provide a question (--topic) and a non-empty --takeaway.")
        note = DebateNote(
            id="", created_at=now_bj_iso(), by=by, topic=topic, takeaway=takeaway,
            session_id=session_id, round_id=round_id, role=role, state=state,
            evidence=evidence, dissent=dissent, next_step=next_step,
        )
        self.append_event(
            TreeEvent(
                op="add_debate",
                ts=note.created_at,
                node_id=node_id,
                payload=note.model_dump(exclude={"id", "created_at"}, exclude_defaults=True),
            )
        )
        node = self.get_node(node_id)
        assert node is not None
        return node

    def set_metrics(
        self,
        node_id: str,
        *,
        metrics: list[MetricRow],
        metrics_source: str | None = None,
    ) -> ResearchNode:
        if not self.get_node(node_id):
            raise KeyError(f"Node not found: {node_id}")
        payload: dict[str, Any] = {
            "metrics": [m.model_dump(exclude_none=True) for m in metrics],
        }
        if metrics_source is not None:
            payload["metrics_source"] = metrics_source
        self.append_event(TreeEvent(op="set_metrics", ts=now_bj_iso(), node_id=node_id, payload=payload))
        node = self.get_node(node_id)
        assert node is not None
        return node

    def link_session(
        self,
        node_id: str,
        session_id: str,
        *,
        source: str = "",
        role: str = "work",
        title: str = "",
        created_at: str = "",
    ) -> ResearchNode:
        if not self.get_node(node_id):
            raise KeyError(f"Node not found: {node_id}")
        sid = session_id.strip()
        if not sid:
            raise ValueError("session_id cannot be empty")
        payload: dict[str, Any] = {"session_id": sid, "role": role}
        if source:
            payload["source"] = source
        if title:
            payload["title"] = title
        if created_at:
            payload["created_at"] = created_at
        self.append_event(
            TreeEvent(
                op="link_session",
                ts=now_bj_iso(),
                node_id=node_id,
                payload=payload,
            )
        )
        node = self.get_node(node_id)
        assert node is not None
        return node

    def unlink_session(self, node_id: str, session_id: str) -> ResearchNode:
        if not self.get_node(node_id):
            raise KeyError(f"Node not found: {node_id}")
        sid = session_id.strip()
        if not sid:
            raise ValueError("session_id cannot be empty")
        self.append_event(
            TreeEvent(
                op="unlink_session",
                ts=now_bj_iso(),
                node_id=node_id,
                payload={"session_id": sid},
            )
        )
        node = self.get_node(node_id)
        assert node is not None
        return node

    def search(self, query: str) -> list[ResearchNode]:
        q = query.strip().lower()
        if not q:
            return self.load_nodes()
        terms = [t for t in q.split() if t]
        hits: list[ResearchNode] = []
        for n in self.load_nodes():
            haystack = " ".join(
                [
                    n.id,
                    n.title,
                    n.status,
                    n.bet,
                    n.benchmark,
                    n.model,
                    n.pass_criteria,
                    n.verdict,
                    " ".join(n.key_files),
                    " ".join(n.tags),
                    " ".join(n.sessions),
                    " ".join(rec.title for rec in n.session_records),
                    " ".join(f"{d.topic} {d.takeaway} {d.by} {d.round_id} {d.evidence} {d.dissent} {d.next_step}" for d in n.debates),
                    " ".join(f"{m.arm} {m.regime} {m.note}" for m in n.metrics),
                ]
            ).lower()
            if all(t in haystack for t in terms):
                hits.append(n)
        return hits

    def search_history(self, query: str, limit: int = 5) -> list[str]:
        """Search the original notes and changes, including superseded verdicts."""
        terms = query.lower().split()
        if not terms:
            return []
        nodes = {n.id: n for n in self.load_nodes()}
        hits = []
        events = self.load_events()
        for number, event in reversed(list(enumerate(events, 1))):
            if event.op not in ("add_node", "update_node", "add_debate", "link_session"):
                continue
            node = nodes.get(event.node_id)
            if not node:
                continue
            p = event.payload
            fields = ("title", "bet", "pass_criteria", "verdict", "topic", "takeaway",
                      "evidence", "dissent", "next_step", "key_files", "tags")
            body = " · ".join(str(p[k]) for k in fields if p.get(k))
            body = " ".join(body.split())
            origin = " ".join(str(p[k]) for k in ("round_id", "role", "state", "by", "session_id") if p.get(k))
            context = f"{node.id} {node.benchmark} {node.model} {origin}".lower()
            positions = [body.lower().find(t) for t in terms]
            if not body or not all(pos >= 0 or t in context for t, pos in zip(terms, positions)):
                continue
            start = max(0, min((pos for pos in positions if pos >= 0), default=0) - 65)
            snippet = ("…" if start else "") + body[start:start + 220] + ("…" if len(body) > start + 220 else "")
            hits.append(f"[{node.id} · {node.status} · event {number} · {event.ts}] {origin[:140]} — {snippet}")
            if len(hits) == limit:
                break
        return hits
