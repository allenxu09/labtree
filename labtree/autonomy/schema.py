"""The same commands are used by the CLI, HTTP clients and managed agents."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator

Provider = Literal["codex", "claude", "agy"]
Effort = Literal["", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
ID = Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$")]
Text = Annotated[str, Field(min_length=1, max_length=32000)]
Context = Literal["fresh", "informed", "focused", "review"]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, str_strip_whitespace=True)


class Recovery(Model):
    # Scripts publish a complete checkpoint via LABTREE_CHECKPOINT before using this exit code.
    exit_code: int = Field(default=75, ge=1, le=125)
    retries: int = Field(default=1, ge=1, le=10)


class Target(Model):
    # An SSH config alias. Remote paths are derived from opaque job IDs.
    host: ID | None = None
    devices: list[ID] = []
    commands: dict[ID, list[Text]] = {}
    evaluators: dict[ID, list[Text]] = {}
    recovery: dict[ID, Recovery] = {}
    # Explicitly configured by the operator, never inferred from GPU telemetry.
    datasets: dict[ID, str] = {}


class Access(Model):
    handoff_edits: bool = False
    providers: list[Provider] = []
    targets: dict[ID, Target] = {"local": Target()}
    primary: ID = "local"

    @model_validator(mode="after")
    def check(self):
        if self.primary not in self.targets:
            raise ValueError("Unknown primary target")
        for name, target in self.targets.items():
            if (name == "local") != (target.host is None):
                raise ValueError("Only local can omit host")
            if target.recovery.keys() - target.commands.keys():
                raise ValueError("A recovery policy requires an approved command")
            if any(not v for v in [*target.commands.values(), *target.evaluators.values()]):
                raise ValueError("Empty approved command")
        return self


MAX_PARALLEL = 64


class Budget(Model):
    seconds: int | None = Field(default=3600, gt=0)
    parallel: int | None = Field(default=2, ge=1, le=MAX_PARALLEL)
    runs: int | None = Field(default=20, ge=0)
    turns: int | None = Field(default=30, ge=0)
    task_seconds: int = Field(default=900, gt=0)
    gpus: int = Field(default=0, ge=0)
    gpu_hours: float | None = Field(default=None, gt=0)
    # Runtime providers cannot guarantee an upper bound for a single paid call.
    cost_usd: float | None = Field(default=None, ge=0)

    def deadline(self, started):
        return started + self.seconds if self.seconds is not None else float("inf")


class BudgetPreview(Model):
    text: Text
    mission: ID | None = None


class Scope(Model):
    nodes: list[ID] = []
    ideas: list[ID] = []


def check_effort(provider, effort):
    if not effort or provider == "codex":
        return
    if effort in ("minimal", "ultra", "persistent") or (provider == "claude" and effort == "none"):
        raise ValueError(f"{provider} does not support effort {effort}")


class Subagent(Model):
    provider: Provider | None = None
    model: str = ""
    effort: Effort = ""
    instructions: str = Field(default="", max_length=4000)


class Start(Model):
    draft: bool = False
    scope: Scope = Scope()
    goal: Text
    mode: Literal["manual", "assisted", "autonomous"] = "assisted"
    providers: list[Provider] = []
    models: dict[Provider, str] = {}
    efforts: dict[Provider, Effort] = {}
    subagent: Subagent = Subagent()
    strategy: str = "auto"
    limits: Budget = Budget()
    budget_text: Text | None = None
    ideas_only: bool = False


class Idea(Model):
    op: Literal["idea"] = "idea"
    text: Text
    mechanism: str = ""
    prediction: str = ""
    probe: str = ""
    sources: list[ID] = []
    replaces: ID | None = None
    status: Literal["open", "testing", "parked", "promoted", "rejected"] = "open"


class Fork(Model):
    op: Literal["fork"] = "fork"
    title: Text
    node: ID
    parent: ID | None = None
    contributions: dict[ID, Text] = {}
    idea: ID | None = None
    bet: str = ""
    criteria: str = ""
    revision: ID | None = None


class Memory(Model):
    op: Literal["memory"] = "memory"
    kind: Literal[
        "fact", "hypothesis", "conclusion", "preference", "constraint", "question", "experience", "guide"
    ]
    text: Text
    evidence: list[str] = []
    applies: str = ""
    node: ID | None = None
    replaces: ID | None = None
    withdrawn: bool = False
    scope: Literal["project", "global"] = "project"


class Dispatch(Model):
    op: Literal["dispatch"] = "dispatch"
    kind: Literal["agent", "run"]
    instruction: Text
    node: ID | None = None
    context: Context = "informed"
    inputs: list[ID] = []
    provider: Provider | None = None
    model: str = ""
    effort: Effort = ""
    resume: ID | None = None
    edit: bool = False
    target: ID | None = None
    command: ID | None = None
    protocol: ID | None = None
    idea: ID | None = None
    gpus: int = Field(default=0, ge=0)
    timeout: int | None = Field(default=None, gt=0)
    params: dict[str, str | int | float | bool] = {}
    after: list[ID] = []


class Sample(Model):
    """Queue independent attempts. The caller chooses how many and which perspectives."""

    op: Literal["sample"] = "sample"
    instruction: Text
    count: int = Field(default=3, ge=1, le=64)
    perspectives: list[Text] = []
    providers: list[Provider] = []
    model: str = ""
    effort: Effort = ""
    node: ID | None = None
    context: Context = "fresh"
    inputs: list[ID] = []


class Handoff(Model):
    op: Literal["handoff"] = "handoff"
    task: ID
    provider: Provider
    instruction: Text
    model: str = ""
    effort: Effort = ""


class Protocol(Model):
    op: Literal["protocol"] = "protocol"
    name: Text
    directions: dict[ID, Literal["min", "max"]] = {}
    dataset: str = ""
    split: str = ""
    conditions: str = ""
    evaluator: ID | None = None
    thresholds: dict[ID, float] = {}
    supersedes: ID | None = None

    @model_validator(mode="after")
    def check(self):
        if self.thresholds.keys() - self.directions.keys():
            raise ValueError("Threshold needs a direction")
        return self


class Score(Model):
    op: Literal["score"] = "score"
    run: ID
    protocol: ID
    values: dict[ID, float] = {}
    text: str = ""
    evidence: list[str] = []


class Artifact(Model):
    op: Literal["artifact"] = "artifact"
    run: ID
    path: Text
    label: str = ""
    reference: bool = False
    preview_of: ID | None = None


class Feedback(Model):
    op: Literal["feedback"] = "feedback"
    kind: Literal["note", "directive", "choice", "favorite", "reply", "correction"] = "note"
    targets: list[ID] = []
    text: str = ""
    winner: ID | Literal["both", "neither", "skip"] | None = None
    location: dict = {}
    scope: Literal["once", "branch", "project"] = "once"

    @model_validator(mode="after")
    def check(self):
        if self.kind == "choice":
            if len(set(self.targets)) < 2 or self.winner not in [*self.targets, "both", "neither", "skip"]:
                raise ValueError("Choose one of the candidates, both, neither, or skip")
        elif not self.text and self.kind != "favorite":
            raise ValueError("Feedback requires text")
        return self


class Decision(Model):
    op: Literal["decision"] = "decision"
    text: Text
    node: ID | None = None
    choices: list[str] = []
    evidence: list[str] = []
    blocking: bool = False


class Reply(Model):
    op: Literal["reply"] = "reply"
    target: ID
    text: Text
    state: Literal["working", "accepted", "deferred", "done", "resolved"]
    results: list[ID] = []


class Change(Model):
    op: Literal["change"] = "change"
    reason: Text
    goal: Text | None = None
    strategy: Text | None = None
    mode: Literal["manual", "assisted", "autonomous"] | None = None
    limits: Budget | None = None
    budget_text: Text | None = None
    providers: list[Provider] | None = None
    models: dict[Provider, str] | None = None
    efforts: dict[Provider, Effort] | None = None
    subagent: Subagent | None = None
    wake_after: int | None = Field(default=None, gt=0)


class Control(Model):
    op: Literal["control"] = "control"
    action: Literal["pause", "drain", "stop", "emergency", "resume", "finish", "reconcile"]
    node: ID | None = None
    task: ID | None = None
    note: str = ""


class NextRound(Model):
    op: Literal["next_round"] = "next_round"
    instruction: Text
    limits: Budget


class Lead(Model):
    op: Literal["lead"] = "lead"
    after_completion: bool = False
    intent: Literal["discuss", "suggest", "execute"]
    text: Text
    targets: list[ID] = []


class Message(Model):
    op: Literal["message"] = "message"
    text: Text
    targets: list[ID] = []
    evidence: list[str] = []


class Verdict(Model):
    op: Literal["verdict"] = "verdict"
    node: ID
    status: Literal["bet", "kept", "dead", "parked"]
    reason: Text
    evidence: list[ID]


Command = Annotated[
    Idea
    | Fork
    | Memory
    | Dispatch
    | Sample
    | Handoff
    | Protocol
    | Score
    | Artifact
    | Feedback
    | Decision
    | Reply
    | Change
    | Control
    | Message
    | Lead
    | NextRound
    | Verdict,
    Field(discriminator="op"),
]
parse_command = TypeAdapter(Command)
