"""The same commands are used by the CLI, HTTP clients and managed agents."""

from __future__ import annotations

from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, field_validator, model_validator

Provider = Literal["codex", "claude", "agy"]
Effort = Literal["", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
ID = Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$")]
Text = Annotated[str, Field(min_length=1, max_length=32000)]
Scalar = str | int | float | bool
Context = Literal["fresh", "informed", "focused", "review", "full"]
TOOL_FREE_CONTEXTS = ("fresh", "review", "full")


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
    reserved: list[ID] = []
    hourly_rate: float | None = Field(default=None, ge=0)
    commands: dict[ID, list[Text]] = {}
    evaluators: dict[ID, list[Text]] = {}
    recovery: dict[ID, Recovery] = {}
    # Explicitly configured by the operator, never inferred from GPU telemetry.
    datasets: dict[ID, str] = {}

    @property
    def schedulable(self):
        return [d for d in dict.fromkeys(self.devices) if d not in self.reserved]


class Access(Model):
    native_agent: bool = False
    handoff_edits: bool = False
    providers: list[Provider] = []
    targets: dict[ID, Target] = {"local": Target()}
    primary: ID = "local"

    @model_validator(mode="after")
    def check(self):
        if self.primary not in self.targets:
            raise ValueError("Unknown primary target")
        reserved = {(t.host, d) for t in self.targets.values() for d in t.reserved}
        for name, target in self.targets.items():
            if (name == "local") != (target.host is None):
                raise ValueError("Only local can omit host")
            if set(target.reserved) - set(target.devices):
                raise ValueError("Reserved devices must belong to the target")
            if any((target.host, d) in reserved for d in target.schedulable):
                raise ValueError("Reserved devices must stay reserved across targets on the same host")
            if target.recovery.keys() - target.commands.keys():
                raise ValueError("A recovery policy requires an approved command")
            if any(not v for v in [*target.commands.values(), *target.evaluators.values()]):
                raise ValueError("Empty approved command")
        return self


MAX_PARALLEL = 64


class Budget(Model):
    seconds: int | None = Field(default=None, gt=0)
    parallel: int | None = Field(default=None, ge=1, le=MAX_PARALLEL)
    runs: int | None = Field(default=20, ge=0)
    turns: int | None = Field(default=30, ge=0)
    task_seconds: int | None = Field(default=None, gt=0)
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


Role = Literal["any", "explore", "review", "rebut", "verify", "implement", "recover"]


class Route(Model):
    provider: Provider
    model: str = Field(default="", max_length=200)
    effort: Effort = ""
    locked: bool = False

    @model_validator(mode="after")
    def check(self):
        check_effort(self.provider, self.effort)
        return self


class ProjectRouting(Model):
    any: Route | None = None
    explore: Route | None = None
    review: Route | None = None
    rebut: Route | None = None
    verify: Route | None = None
    implement: Route | None = None
    recover: Route | None = None
    explore_pool: list[Route] = []


class Subagent(Model):
    rules: dict[Role, Route] = {}
    explore_pool: list[Route] = []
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
    assumptions: str = Field(default="", max_length=32000)
    falsifier: str = Field(default="", max_length=32000)
    difference: str = Field(default="", max_length=32000)
    prediction: str = ""
    probe: str = ""
    sources: list[ID] = []
    replaces: ID | None = None
    status: Literal["open", "testing", "parked", "promoted", "rejected"] = "open"


class Regroup(Model):
    """Correct a mechanism label without merging or deleting the underlying proposals."""

    op: Literal["regroup"] = "regroup"
    ideas: list[ID] = Field(default=[], max_length=128)
    mechanism: str = Field(default="", max_length=32000)
    reason: Text
    undo: ID | None = None
    proposal: ID | None = None

    @model_validator(mode="after")
    def check_action(self):
        if self.undo:
            if self.ideas or self.mechanism or self.proposal:
                raise ValueError("撤销归类时只需指定原记录和原因。")
        elif not self.ideas or not self.mechanism:
            raise ValueError("请选择想法并填写机制名称。")
        return self


class Argument(Model):
    op: Literal["argument"] = "argument"
    kind: Literal["claim", "challenge", "response", "recheck", "dissent", "conclusion"]
    suggested_mechanism: str = Field(default="", max_length=32000)
    text: Text
    target: ID | None = None
    node: ID | None = None
    protocol: ID | None = None
    evidence: list[ID] = []
    prediction: str = ""
    probe: str = ""


Outcome = Literal["testing", "deferred", "insufficient", "implementation_failed", "refuted", "verified"]


class Verification(Model):
    """Link competing predictions to the same observation. A failed implementation is not a refutation."""

    op: Literal["verification"] = "verification"
    predictions: dict[ID, Text] = Field(min_length=1)
    outcomes: dict[ID, Outcome]
    text: Text
    run: ID | None = None
    node: ID | None = None
    protocol: ID | None = None
    evidence: list[ID] = []
    target: ID | None = None

    @model_validator(mode="after")
    def align(self):
        if self.predictions.keys() != self.outcomes.keys():
            raise ValueError("每个想法都需要自己的预测和验证状态。")
        return self


class Fork(Model):
    combine: list[ID] = Field(default=[], max_length=2)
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


PromptSignature = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class Dispatch(Model):
    role: Role = "any"
    expected_prompt: PromptSignature | Literal[""] = ""
    grouping_review: bool = False
    constraints: list[Text] = []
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
    inplace: bool = False
    output_dir: str = Field(default="", max_length=512)
    command: ID | None = None
    protocol: ID | None = None
    idea: ID | None = None
    gpus: int = Field(default=0, ge=0)
    timeout: int | None = Field(default=None, gt=0)
    params: dict[str, Scalar] = {}
    after: list[ID] = []

    @field_validator("output_dir")
    @classmethod
    def relative_output(cls, value):
        if value and (Path(value).is_absolute() or ".." in Path(value).parts):
            raise ValueError("Output directory must be workspace-relative")
        return value

    @model_validator(mode="after")
    def review_context(self):
        if self.kind == "agent" and self.role in ("review", "rebut") and "context" not in self.model_fields_set:
            self.context = "review"
        return self


class DrawCard(Model):
    model: str = Field(default="", max_length=200)
    effort: Effort = ""
    perspective: str = Field(default="", max_length=32000)
    exposure: Literal["blind", "scoped", "context"] | None = None
    prompt: str = Field(default="", max_length=32000)
    strategy: str = Field(default="", max_length=120)


class DrawRoute(DrawCard):
    provider: Provider
    inputs: list[ID] | None = Field(
        default=None, description="Inherit batch inputs unless a subset or blind exposure is specified."
    )


class Sample(Model):
    """Queue independent attempts. The caller chooses how many and which perspectives."""

    op: Literal["sample"] = "sample"
    role: Role = "explore"
    constraints: list[Text] = []
    method: str = Field(default="", max_length=120)
    grouping_review: bool = False
    instruction: str = Field(default="", max_length=32000)
    count: int = Field(default=3, ge=1, le=64)
    perspectives: list[Text] = []
    routes: list[DrawRoute] = Field(default=[], max_length=64)
    confirmations: list[PromptSignature] = Field(default=[], max_length=64)
    providers: list[Provider] = []
    model: str = ""
    effort: Effort = ""
    node: ID | None = None
    context: Context = "fresh"
    inputs: list[ID] = []

    @model_validator(mode="after")
    def check_routes(self):
        if not self.instruction and (not self.routes or any(not r.prompt for r in self.routes)):
            raise ValueError("请提供共同题目或为每张卡指定独立题目。")
        if self.grouping_review:
            if "context" in self.model_fields_set and self.context != "review":
                raise ValueError("语义归类请使用只读评审。")
            self.role = "review"
            self.context = "review"
        if self.confirmations and len(self.confirmations) != self.count:
            raise ValueError("请重新预览每份题面。")
        if self.routes:
            allowed = set(self.inputs)
            for route in self.routes:
                if self.grouping_review and (route.exposure or route.inputs is not None):
                    raise ValueError("语义归类不接受逐卡上下文。")
                if route.exposure == "blind":
                    if route.inputs:
                        raise ValueError("盲抽不能附带观察。")
                    continue
                if route.inputs is None:
                    continue
                if self.context == "fresh" and not route.exposure:
                    raise ValueError("独立抽卡不接受分组引用。")
                if (allowed or route.exposure != "scoped") and not set(route.inputs) <= allowed:
                    raise ValueError("每组只能引用本批已选材料。")
            providers = list(dict.fromkeys(route.provider for route in self.routes))
            if self.providers and self.providers != providers:
                raise ValueError("采样工具与逐项分配不一致。")
            if self.perspectives or self.model or self.effort:
                raise ValueError("逐项分配时请分别指定模型、推理强度与视角。")
            self.providers = providers
        return self


class Handoff(Model):
    op: Literal["handoff"] = "handoff"
    task: ID
    provider: Provider
    instruction: Text
    model: str = ""
    effort: Effort = ""


class Checkpoint(Model):
    """An immutable evaluation input. May be an algorithm/configuration without weights."""

    op: Literal["checkpoint"] = "checkpoint"
    node: ID
    name: Text
    version: Text
    artifact: ID | None = None
    params: dict[ID, Scalar] = {}


class Protocol(Model):
    op: Literal["protocol"] = "protocol"
    name: Text
    command: ID | None = None
    dataset_version: str = ""
    params: dict[ID, Scalar] = {}
    directions: dict[ID, Literal["min", "max"]] = {}
    dataset: str = ""
    split: str = ""
    conditions: str = ""
    evaluator: ID | None = None
    thresholds: dict[ID, float] = {}
    supersedes: ID | None = None

    @model_validator(mode="after")
    def check(self):
        if self.command and not (self.evaluator and self.directions and self.dataset_version):
            raise ValueError("可执行评测需要数据版本、评测器和指标。")
        if self.thresholds.keys() - self.directions.keys():
            raise ValueError("Threshold needs a direction")
        return self


class Batch(Model):
    """Expand a grid or an explicit list of variants, always scoped to one goal."""

    op: Literal["batch"] = "batch"
    name: Text
    checkpoints: list[ID] = []
    nodes: list[ID] = []
    protocols: list[ID] = []
    command: ID | None = None
    target: ID = "local"
    gpus: int = Field(default=0, ge=0)
    timeout: int | None = Field(default=None, gt=0)
    seeds: list[Annotated[int, Field(ge=0, le=4294967295)]] = Field(default=[42], min_length=1)
    params: dict[ID, Scalar] = {}
    axes: dict[ID, list[Scalar]] = {}
    cases: list[dict[ID, Scalar]] = []
    only: list[ID] | None = None
    force: bool = False
    plan_id: ID | None = None
    start: bool = False

    @model_validator(mode="after")
    def check(self):
        if bool(self.checkpoints) == bool(self.nodes):
            raise ValueError("请选择一组输入版本或一组方案节点。")
        if bool(self.protocols) == bool(self.command):
            raise ValueError("请选择评测协议或单独的运行命令。")
        if self.axes and self.cases:
            raise ValueError("参数网格与指定组合不能同时填写。")
        if any(not values for values in self.axes.values()):
            raise ValueError("网格参数至少需要一个值。")
        for items in (self.checkpoints, self.nodes, self.protocols, self.seeds, self.only or []):
            if len(set(items)) != len(items):
                raise ValueError("存在重复的版本、协议、随机种子或单元格。")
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
    scope: Scope | None = None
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


class NativeResult(Model):
    """Voluntary public report for a child managed by the native client."""

    op: Literal["native_result"] = "native_result"
    role: Role
    provider: Provider
    model: str = Field(default="", max_length=200)
    effort: Effort = ""
    text: Text
    evidence: list[ID] = []


class Assign(Model):
    """Answer one pending routing request. No work is launched without a selection."""

    op: Literal["assign"] = "assign"
    decision: ID
    route: Route | None = None
    remember: bool = False


class Takeover(Model):
    op: Literal["takeover"] = "takeover"
    work: ID
    previous: ID
    thread: ID


class Lead(Model):
    thread: ID | None = None
    observation: ID | None = None
    focus: ID | None = None
    op: Literal["lead"] = "lead"
    chat_id: ID | None = None
    after_completion: bool = False
    intent: Literal["discuss", "suggest", "execute", "evaluate"]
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
    | Argument
    | Verification
    | Regroup
    | Memory
    | Dispatch
    | Sample
    | Handoff
    | Assign
    | NativeResult
    | Takeover
    | Protocol
    | Checkpoint
    | Batch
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
