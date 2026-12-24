"""Core data models for .labtree/config.yaml and .labtree/tree.jsonl."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

NodeStatus = Literal["bet", "kept", "dead", "parked"]
SignalKind = Literal["waiting", "good", "bad", "mixed"]
ReviewRole = Literal["lead", "code", "literature", "idea", "review"]
ReviewState = Literal["pending", "working", "blocked", "done"]


class AssetLink(BaseModel):
    label: str
    path: str | None = None
    url: str | None = None
    kind: Literal["paper", "figures", "swanlab", "docs", "other"] = "other"


AutoSyncMode = Literal["off", "event", "event_and_periodic"]


class GpuProbeConfig(BaseModel):
    label: str = "Remote GPU"
    command: str = ""
    rsync_command: str = ""
    interval_seconds: int = 10
    timeout_seconds: int = 12
    auto_sync: bool = True
    auto_sync_mode: AutoSyncMode = "event_and_periodic"
    auto_sync_interval_seconds: int = 120
    auto_sync_cooldown_seconds: int = 45


class PaperLink(BaseModel):
    target: str  # e.g. "Table 1 · Main Results" or "Figure 2"
    kind: Literal["table", "figure", "section", "claim"] = "table"
    label: str = ""  # e.g. "tab:main_results" or "fig:overview"
    file: str = ""  # e.g. "sections/experiments.tex"
    node_id: str = ""  # primary bound experiment node (backward-compatible)
    node_ids: list[str] = Field(default_factory=list)  # multi-node binding
    claim_ids: list[str] = Field(default_factory=list)
    synced_at: float | None = None  # Unix timestamp when manually confirmed synced
    note: str = ""


class PaperClaim(BaseModel):
    id: str
    title: str  # Core thesis / hypothesis statement
    section: str = ""  # e.g. "Section 4.1"
    node_ids: list[str] = Field(default_factory=list)
    wave_refs: list[str] = Field(default_factory=list)
    status: Literal["draft", "testing", "evidenced", "refuted", "needs_update"] = "draft"
    note: str = ""


DEFAULT_PAPER_IGNORE: list[str] = [
    "example_paper.tex",
    "sample*.tex",
    "template*.tex",
    "*_numpapers.pdf",
    "icml*_*.pdf",
    "neurips*_*.pdf",
]


class MetricSpec(BaseModel):
    """Project-level definition of a tracked metric for charts and summary tables."""

    key: str  # key inside metrics.jsonl (e.g. eval/accuracy, train/loss)
    summary_key: str | None = None  # optional key inside summary.json
    label: str  # human display label (e.g. Accuracy ↑, Loss)
    group: str = "eval"  # chart section group (e.g. eval, train)
    scale: float = 1.0  # e.g. 100.0 to display [0,1] as percent
    unit: str = ""  # e.g. "%"
    higher_is_better: bool = True
    in_table: bool = True  # whether to show as a column in Overview table
    primary: bool = False  # used for vs-parent delta highlight
    smooth: bool | None = None  # None = auto heuristic (false for eval/lr/kl/step_sec/grad_norm); bool = explicit override


class AliasGlossary(BaseModel):
    arms: dict[str, str] = Field(default_factory=dict)
    regimes: dict[str, str] = Field(default_factory=dict)
    waves: dict[str, str] = Field(default_factory=dict)


class ProjectConfig(BaseModel):
    name: str
    subtitle: str = ""
    paper_repo: str | None = None
    figures_dir: str | None = None
    swanlab_url: str | None = None
    ours_patterns: list[str] = Field(default_factory=list)
    metrics: list[MetricSpec] = Field(default_factory=list)
    metric_smooth_overrides: dict[str, bool] = Field(default_factory=dict)
    assets: list[AssetLink] = Field(default_factory=list)
    paper_links: list[PaperLink] = Field(default_factory=list)
    paper_claims: list[PaperClaim] = Field(default_factory=list)
    paper_ignore: list[str] = Field(default_factory=lambda: list(DEFAULT_PAPER_IGNORE))
    gpu_probe: GpuProbeConfig | None = None
    aliases: AliasGlossary = Field(default_factory=AliasGlossary)


class DebateNote(BaseModel):
    id: str
    by: str = "agent"
    topic: str
    takeaway: str
    session_id: str | None = None
    created_at: str
    round_id: str = ""
    role: ReviewRole | None = None
    state: ReviewState = "done"
    evidence: str = ""
    dissent: str = ""
    next_step: str = ""


class SessionRecord(BaseModel):
    id: str
    source: str = "other"
    role: str = "work"  # work | review | chat | exec
    title: str = ""
    created_at: str = ""


class MetricRow(BaseModel):
    arm: str
    regime: str = ""
    # Generic dynamic values & SEMs keyed by MetricSpec.key (or legacy short key)
    values: dict[str, float | None] = Field(default_factory=dict)
    sems: dict[str, float | None] = Field(default_factory=dict)
    # Backward-compatible optional shorthand fields for existing tree.jsonl records
    clean: float | None = None
    hack: float | None = None
    undet: float | None = None
    humaneval: float | None = None
    clean_sem: float | None = None
    hack_sem: float | None = None
    seeds: int | None = None
    note: str = ""
    stage: str = ""
    goal: str = ""
    extra: str = ""
    hparams: dict[str, Any] = Field(default_factory=dict)
    command: str = ""
    is_ours: bool = False


class ResearchNode(BaseModel):
    id: str
    parent: str | None = None
    contributions: dict[str, str] = Field(default_factory=dict)
    title: str
    status: NodeStatus = "bet"
    signal: SignalKind = "waiting"
    eta: str = ""
    benchmark: str = ""
    model: str = ""
    pass_criteria: str = ""
    bet: str = ""
    verdict: str = ""
    created_at: str
    updated_at: str
    code_sha: str | None = None
    paper_sha: str | None = None
    key_files: list[str] = Field(default_factory=list)
    metrics_source: str | None = None
    metric_specs: list[MetricSpec] = Field(default_factory=list)
    metrics: list[MetricRow] = Field(default_factory=list)
    debates: list[DebateNote] = Field(default_factory=list)
    sessions: list[str] = Field(default_factory=list)
    session_records: list[SessionRecord] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)

    def rounds(self) -> dict[str, dict[str, DebateNote]]:
        """Latest update per assignment, newest activity first (including same-second writes)."""
        rounds: dict[str, dict[str, DebateNote]] = {}
        for note in reversed(self.debates):
            if note.round_id and note.role:
                rounds.setdefault(note.round_id, {}).setdefault(note.role, note)
        return rounds


class TreeEvent(BaseModel):
    op: Literal["add_node", "update_node", "add_debate", "set_metrics", "link_session", "unlink_session"]
    ts: str
    node_id: str
    payload: dict[str, Any] = Field(default_factory=dict)
