"""Conservative, offline parsing of explicit time, count and spending ceilings."""

from __future__ import annotations

import re
import time
import unicodedata
from datetime import datetime, timedelta

from .schema import Budget

_NUMBER = r"(?<![\d.])(\d+(?:\.\d+)?)"
_DURATION = (
    _NUMBER + r"\s*(小时|分钟|秒钟?|天|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s|days?|d)(?![a-z])"
)
_UNLIMITED = {
    "seconds": r"(?:总?时长|总?时间|duration|time)",
    "parallel": r"(?:并发|并行|同时任务|parallelism)",
    "turns": r"(?:agent\s*任务|智能体任务|模型调用|turns?)",
    "runs": r"(?:实验|训练|runs?|experiments?)",
}
_RULES = [
    ("gpu_hours", _NUMBER + r"\s*(?:gpu[\s-]*(?:hours?|hrs?|h|小时)|卡时|卡小时)"),
    ("gpus", _NUMBER + r"\s*(?:张|块)?\s*(?:gpus?|[ahlv]\d{2,3}|显卡|卡)(?![a-z])"),
    ("gpus", _NUMBER + r"\s*张(?=\s|$|[,。;])"),
    ("parallel", r"(?:并发(?:数)?|并行|同时(?:运行)?|parallel(?:ism)?)\s*[:=]?\s*" + _NUMBER + r"\s*(?:个)?\s*(?:agents?|智能体)?"),
    ("turns", _NUMBER + r"\s*(?:个|次)?\s*(?:agents?|智能体)\s*任务"),
    ("turns", r"(?:agent\s*任务|智能体任务)(?:数|上限)?\s*[:=]?\s*" + _NUMBER + r"\s*(?:个|次)?"),
    ("parallel", _NUMBER + r"\s*(?:个)?\s*(?:agents?|智能体|并发|并行|workers?)"),
    ("runs", _NUMBER + r"\s*(?:次|个)?\s*(?:实验|训练|runs?|experiments?)"),
    ("runs", r"(?:实验|训练)(?:次数|上限)?\s*[:=]?\s*" + _NUMBER + r"\s*次"),
    ("turns", _NUMBER + r"\s*(?:次|轮)?\s*(?:模型调用|调用|turns?|轮对话)"),
    ("cost_usd", r"(?:\$|usd)\s*" + _NUMBER),
    ("cost_usd", _NUMBER + r"\s*(?:美元|美金|usd|dollars?)"),
]
_DIGITS = "零一二三四五六七八九"


def _number(match):
    word = match.group().replace("两", "二")
    if "十" in word:
        a, b = word.split("十", 1)
        return str((_DIGITS.index(a) if a else 1) * 10 + (_DIGITS.index(b) if b else 0))
    return str(_DIGITS.index(word))


def preview(text, base=None, *, created=None, now=None):
    """Produce a reviewable patch. Unclear constraints cannot silently start work."""
    now = time.time() if now is None else now
    created = now if created is None else created
    text = unicodedata.normalize("NFKC", text).lower()
    text = re.sub(r"([0-9零一二两三四五六七八九十]+)个半小时", r"\1.5小时", text)
    text = text.replace("半小时", "0.5小时").replace("点半", "点30分")
    text = re.sub(
        r"[零一二两三四五六七八九]?十[零一二三四五六七八九]?|[零一二两三四五六七八九]", _number, text
    )
    changes, warnings, remaining = {}, [], []

    def put(name, value):
        if name in changes and value != changes[name]:
            warnings.append(f"Conflicting values for {name}")
        changes[name] = value

    for clause in re.split(r"[,;。!\n、]+", text):
        original = clause.strip()
        if not original:
            continue
        if re.search(
            r"至少|以上|不少于|at least|[<>]|(?<![0-9])\.(?=\d)|\d+(?:个)?半(?!小时)|(?:\d)\s*[-~至到]\s*\d|-\s*\d",
            clause,
        ):
            warnings.append("Ambiguous limit: " + original)
            continue
        if re.search(r"如果|考虑|建议|大概|尽量|左右|视情况|possibly|approximately|consider", clause):
            warnings.append("Conditional or approximate limit. Move this to strategy: " + original)
            continue
        if re.search(
            r"(?:不要|不允许|不能|禁止|不|别)(?:产生|使用|用|花)?\s*(?:额外|付费|花钱|收费)|no extra (?:cost|charge)",
            clause,
        ):
            put("cost_usd", 0)
            clause = re.sub(
                r"(?:不要|不允许|不能|禁止|不|别)(?:产生|使用|用|花)?\s*(?:额外|付费|花钱|收费)(?:\s*api)?\s*(?:费用|花费)?|no extra (?:cost|charge)",
                "",
                clause,
            )
        if re.search(r"(?:不用|禁用|不使用)\s*(?:gpu|显卡)|cpu[ -]only|no gpus?", clause):
            put("gpus", 0)
            clause = re.sub(r"(?:不用|禁用|不使用)\s*(?:gpu|显卡)|cpu[ -]only|no gpus?", "", clause)
        clock = re.search(
            r"(今天|今晚|明天|明早|tomorrow|today)\s*(?:早上|上午|下午|晚上)?\s*(\d{1,2})(?::(\d{2})|点(?:(\d{1,2})分?)?)",
            clause,
        )
        if clock:
            day, hour, mins, cn_mins = clock.groups()
            hour = int(hour)
            if re.search(r"晚上|下午|今晚", clock.group()) and hour < 12:
                hour += 12
            local = datetime.fromtimestamp(now)  # noqa: DTZ006 - wall time on the project controller
            target = local.replace(hour=hour, minute=int(mins or cn_mins or 0), second=0, microsecond=0)
            if day in ("明天", "明早", "tomorrow"):
                target += timedelta(days=1)
            if target.timestamp() <= now:
                raise ValueError("Deadline has already passed")
            put("seconds", int(target.timestamp() - created))
            clause = clause.replace(clock.group(), "")
        # Only remove a limit when its scope is explicit. A bare "不限" is ambiguous.
        for name, scope_name in _UNLIMITED.items():
            if re.fullmatch(
                rf"(?:最大|本轮|运行)?{scope_name}(?:任务数|任务|次数|数|上限)?\s*[:=]?\s*(?:不限(?:制)?|无限|unlimited)",
                clause.strip(),
            ):
                put(name, None)
                clause = ""
                break
        for name, pattern in _RULES:
            for match in re.finditer(pattern, clause):
                put(name, float(match[1]))
            clause = re.sub(pattern, " ", clause)
        if "cost_usd" in changes:
            clause = re.sub(r"(?:api\s*)?(?:费用|花费|成本)", "", clause)
        if re.search(r"单次|单个|每次|每个|每轮|per\s+(?:run|task|job)|each\s+(?:job|task|run)", clause):
            scope = "task_seconds"
        else:
            scope = "seconds"
        duration = 0
        seen = set()
        for num, unit in re.findall(_DURATION, clause):
            scale = {"天": 86400, "小": 3600, "分": 60, "秒": 1, "d": 86400, "h": 3600, "m": 60, "s": 1}[
                unit[0]
            ]
            if scale in seen:
                warnings.append("Ambiguous duration: " + original)
            seen.add(scale)
            duration += float(num) * scale
        if seen:
            if re.search(r"追加|增加|延长|再跑|extend|extra", clause):
                if base is None or created == now or scope != "seconds":
                    raise ValueError("A time extension requires an existing mission")
                if base.seconds is None:
                    raise ValueError("本轮时长已不限，若要设置上限请直接填写总时长。")
                duration += base.seconds
            put(scope, duration)
            clause = re.sub(_DURATION, "", clause)
        clause = re.sub(
            r"预算|最多|不要超过|不超过|上限|单次|每次|单个|任务|同时|时间|时长|并发|并行|每个|运行|跑到|开|今晚|每轮|用|跑|限制|控制在|per task|per run|max(?:imum)?|at most|up to|for|total|budget|of|and|[:=]",
            " ",
            clause,
        )
        if re.search(r"\d|[$¥€]|费用|花费|花钱|人民币|无限|不限|unlimited|至少|不要|禁止", clause):
            warnings.append("Unparsed budget fragment: " + original)
        elif clause.strip():
            remaining.append(clause.strip())
    if remaining and any(
        re.search(
            r"limit|cost|avoid|over|never|without|only|disable|no\s+(?:gpu|billing)|不要|不得|不能|禁|别",
            item,
        )
        for item in remaining
    ):
        warnings.append("Review unmatched conditions: " + " / ".join(remaining))
    if not changes:
        warnings.append("No explicit budget found")
    limits = Budget.model_validate((base or Budget()).model_dump() | changes)
    return {
        "limits": limits.model_dump(),
        "changes": {k: getattr(limits, k) for k in changes},
        "unparsed": remaining,
        "warnings": warnings,
        "deadline": created + limits.seconds if limits.seconds is not None else None,
        "strict_cost": limits.cost_usd is not None,
    }


def resolve(text, base, *, created=None, now=None):
    result = preview(text, base, created=created, now=now)
    if result["warnings"]:
        raise ValueError(" / ".join(result["warnings"]))
    return Budget.model_validate(result["limits"])
