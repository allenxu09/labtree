"""Only the operator can name a worker. An allowlist alone is not a delegation."""

from __future__ import annotations

import json
import re

from . import schema as s
from .storage import history, record, rows

NAMES = {
    "any": "子 Agent",
    "explore": "探索",
    "review": "审查",
    "rebut": "反驳",
    "verify": "验证",
    "implement": "实现",
    "recover": "故障接手",
}
DRAW = r"盲抽|抽(?:卡|\s*[0-9一二两三四五六七八九十几]+\s*[张个份种])|draw (?:cards|ideas)"
ROLES = {
    "rebut": r"反驳|质疑|挑战|反方|rebut(?:tal)?|challenge",
    "review": r"审[阅查核]|评审|复核|review",
    "explore": r"采样|创意|探索|构思|explore|ideat(?:e|ion)|sample|" + DRAW,
    "verify": r"验证|测试|实验|verify|test",
    "implement": r"实现|编码|编程|写代码|implement",
    "any": r"子\s*(?:代理|智能体|agent)|sub-?agents?|助手",
}
TOOL = r"claude(?:\s*code)?|cc|agy|antigravity|codex"
DRAW_TEAM = re.compile(
    rf"(?:让|用|请|ask\s+|use\s+)\s*((?:{TOOL})(?:\s*(?:和|与|、|以及|and)\s*(?:{TOOL}))+)"
    rf"\s*(?:分别|各自|各|独立|帮我|each\s+)*\s*(?:{DRAW})", re.IGNORECASE,
)
LEVEL = r"xhigh|high|medium|low|max|none|minimal|ultra|persistent"
INVITE = re.compile(r"^@(" + TOOL + r"|agent-[0-9a-f]+)(?:[\s,，:：]+)(.+)$", re.IGNORECASE | re.DOTALL)
DIRECTIVE = re.compile(
    r"(?P<role>" + "|".join(ROLES.values()) + r")(?:都|请|统一|优先|默认|必须|只|要|就|全部|时|\s)*"
    r"(?:用|使用|交给|分给|指派给|让|[=:：]|use|via|with)\s*(?P<tool>" + TOOL + r")(?![a-z0-9_-])",
    re.IGNORECASE,
)
TOOL_FIRST = re.compile(
    r"(?:让|请|用|交给|委托|ask\s+|use\s+)\s*(?P<tool>" + TOOL + r")(?![a-z0-9_-])"
    r"\s*(?:来|负责|帮我|做|去|进行|to\s+|for\s+)?\s*(?P<role>" + "|".join(ROLES.values()) + r")",
    re.IGNORECASE,
)
MODEL = re.compile(
    r"(?:(?:模型|model)\s*(?:为|是|用|[=:：])?\s*|^\s*的\s*)([a-z0-9][a-z0-9_./-]{0,100})|"
    r"\b((?:sonnet|opus|haiku|gpt|claude|gemini)[\w.-]*)\b",
    re.IGNORECASE,
)
EFFORT = re.compile(r"(?:effort|推理强度)\s*(?:设为|为|用|[=:：])?\s*(" + LEVEL + r")\b", re.IGNORECASE)


def provider(name):
    key = name.lower()
    return "claude" if key.startswith("claude") or key == "cc" else "agy" if key == "antigravity" else key


def role(text, default="any"):
    return next((r for r, pat in ROLES.items() if re.search(pat, text, re.IGNORECASE)), default)


def positive_instructions(text):
    for sentence in re.split(r"[。；;\n!！]", text):
        if re.search(
            r"[?？]|假如|(?<![个种份张])假设|举例|示例|比如|如果|不要|不再|不能|不用|禁止|别用|别让|不让|不想|取消|不许|改掉|而非|并非|可不可以|是不是|['“\x60\"]|\b(?:not|never|don't|if)\b",
            sentence,
            re.IGNORECASE,
        ):
            continue
        yield sentence


def draw_team(text):
    """Only the user's own assignment can name several tools for a single draw."""
    for sentence in positive_instructions(text):
        if match := DRAW_TEAM.search(sentence):
            return list(dict.fromkeys(provider(n) for n in re.findall(TOOL, match[1], re.IGNORECASE)))
    return []


def directives(text):
    """Parse positive, explicit instructions only. Ambiguous prose stays with the user."""
    once, persistent = {}, {}
    for sentence in positive_instructions(text):
        matches = list(DIRECTIVE.finditer(sentence))
        for alt in TOOL_FIRST.finditer(sentence):
            if not any(m.start() < alt.end() and m.end() > alt.start() for m in matches):
                matches.append(alt)
        matches.sort(key=lambda m: m.start())
        for i, match in enumerate(matches):
            tail = sentence[match.end() : matches[i + 1].start() if i + 1 < len(matches) else None]
            if re.search(r"(?:或|还是|或者|和|/|\bor\b)\s*(?:" + TOOL + r")", tail, re.IGNORECASE):
                continue
            model = MODEL.search(tail)
            level = EFFORT.search(tail)
            name = next(filter(None, model.groups())) if model else ""
            if name.lower() in ("sonnet", "haiku", "opus"):
                name = name.lower()
            rule = s.Route(
                provider=provider(match["tool"]),
                model=name,
                effort=level[1].lower() if level else "",
            )
            before = sentence[matches[i - 1].end() if i else 0 : match.end()]
            target = (
                persistent
                if re.search(
                    r"以后|接下来都|今后|从现在起|后续都|始终|默认|always|from now",
                    before,
                    re.IGNORECASE,
                )
                else once
            )
            target[role(match["role"])] = rule.model_dump()
    return once, persistent


def project(db):
    saved = db.execute(
        "SELECT body FROM journal WHERE kind='routing' AND source='human' ORDER BY seq DESC LIMIT 1"
    ).fetchone()
    return json.loads(saved[0]) if saved else {}


def remember(db, channel, text):
    one, saved = directives(text)
    if saved:
        record(db, channel, "direction", saved)
    return saved | one


def directions(db, channel):
    rules = {}
    for item in history(db, channel, "direction"):
        if item["source"] == "human":
            rules.update(item["body"])
    return rules


def policy(db, spec, channel, once=None):
    one, ongoing = directives(spec.subagent.instructions)
    defaults = {k: v.model_dump() for k, v in spec.subagent.rules.items()}
    if spec.subagent.provider:
        defaults.setdefault("any", spec.subagent.model_dump(include={"provider", "model", "effort"}))
    settings = project(db)
    layers = (once or {}, directions(db, channel), ongoing | one, defaults, settings)
    rules = {}
    for r in NAMES:
        for layer in (settings, defaults):
            locked = next((layer[k] for k in (r, "any") if layer.get(k, {}).get("locked")), None)
            if locked:
                rules[r] = locked
                break
        if r not in rules:
            for layer in layers:
                if choice := layer.get(r) or layer.get("any"):
                    rules[r] = choice
                    break
    if not rules.get("explore", {}).get("locked") and not ({"explore", "any"} & (once or {}).keys()):
        pool = [r.model_dump() for r in spec.subagent.explore_pool] or settings.get("explore_pool")
        if pool:
            rules["explore_pool"] = pool
    return rules


def purpose(cmd):
    if getattr(cmd, "edit", False):
        return "implement"
    if cmd.role != "any":
        return cmd.role
    if cmd.context == "review":
        return role(cmd.instruction, "review")
    return role(cmd.instruction)


def check_rules(rules, providers, pool=()):
    for rule in (*rules.values(), *pool):
        if rule.provider not in providers:
            raise ValueError("该分工使用了未授权的工具。")


def resolve(cmd, rules, *, operator):
    """Apply the selected role. A model suggestion cannot substitute for an operator choice."""
    kind = purpose(cmd)
    cmd.role = kind
    rule = rules.get(kind)
    chosen = cmd.providers if cmd.op == "sample" else ([cmd.provider] if cmd.provider else [])
    if not rule and kind == "explore" and rules.get("explore_pool"):
        pool = rules["explore_pool"]
        if chosen:
            rule = next((entry for entry in pool if entry.get("provider") in chosen), None)
        else:
            rule = pool[0]
    if not rule and (not chosen or not operator):
        return False
    if rule:
        if rule.get("locked") and (
            (chosen and set(chosen) != {rule["provider"]})
            or any(
                rule.get(k) and getattr(cmd, k) and getattr(cmd, k) != rule[k] for k in ("model", "effort")
            )
        ):
            raise ValueError(f"{NAMES[kind]}已锁定到 {rule['provider']}，请先修改分工。")
        if not chosen or not operator or rule.get("locked"):
            if cmd.op == "sample":
                cmd.providers = [rule["provider"]]
            else:
                cmd.provider = rule["provider"]
            other = bool(chosen and set(chosen) != {rule["provider"]})
            model_changed = bool(not operator and rule.get("model") and rule["model"] != cmd.model)
            for k in ("model", "effort"):
                if (
                    other
                    or (k == "effort" and model_changed)
                    or rule.get(k)
                    and (not operator or not getattr(cmd, k))
                ):
                    setattr(cmd, k, rule.get(k, ""))
    return True


def pending(db, mid, cmd, source, channel):
    role_name = purpose(cmd)
    # One question for retries of the same request. Nothing has been queued.
    body = cmd.model_dump()
    if source != "human":
        body.update(model="", effort="")
        if cmd.op == "sample":
            body["providers"] = []
        else:
            body["provider"] = None
    for event in reversed(history(db, mid, "decision")):
        old = event["body"]
        if old.get("assignment") != body or old.get("channel") != channel:
            continue
        if not db.execute(
            "SELECT 1 FROM journal WHERE kind='reply' AND json_extract(body,'$.target')=?",
            (event["id"],),
        ).fetchone():
            return event["id"]
    return record(
        db,
        mid,
        "decision",
        {
            **s.Decision(text=f"{NAMES[role_name]}交给哪个工具？", blocking=False).model_dump(),
            "role": role_name,
            "assignment": body,
            "channel": channel,
        },
        source,
    )


def request(db, src):
    """Bind single-message overrides to the actual parent turn, never to the latest turn."""
    row = db.execute(
        "SELECT j.body FROM tasks t JOIN journal j ON j.id=t.origin WHERE t.id=? "
        "AND t.kind='lead' AND j.kind='lead'",
        (src,),
    ).fetchone()
    return json.loads(row[0]).get("routes", {}) if row else {}


def outstanding(db, *, channel=None, mid=None):
    return list(
        rows(
            db.execute(
                "SELECT * FROM journal j WHERE kind='decision' AND json_type(body,'$.assignment')='object' "
                "AND (? IS NULL OR json_extract(body,'$.channel')=?) AND (? IS NULL OR mission=?) "
                "AND NOT EXISTS (SELECT 1 FROM journal r WHERE r.kind='reply' "
                "AND json_extract(r.body,'$.target')=j.id AND json_extract(r.body,'$.state')!='working') ORDER BY seq",
                (channel, channel, mid, mid),
            )
        )
    )
