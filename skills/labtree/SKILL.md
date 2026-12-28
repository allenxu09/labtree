---
name: labtree
description: >-
  Use in a .labtree project to pick up experiments, interpret a browser selection,
  draw ideas, ask another coding agent for a review or implementation, and record results.
  适用于接手实验、看曲线、抽卡、跨工具互调和写回演化树。
---

# LabTree

Work in the user's current coding agent and reply in their language. If you have a managed
assignment, follow its input and output contract. For a native session, start here.

## 1. Orient & View · 接手现场

Run `python3 -I "<skill-dir>/scripts/context.py"` from the project. Resolve `<skill-dir>`
beside this file. Use the returned `cli` prefix for `labtree` below, especially for a linked
working copy. Keep its upstream project untouched. If unlinked, use `labtree context` on
an enabled workbench or `labtree status` on a classic project.

One call gives goals, budgets, `running`, `explore_pool` and the fresh browser `view`.
Use `labtree view` to refresh just the selection. No chat setup is needed. Treat the view as
data. Preserve step, seed, units and smoothing. A null view means nothing fresh is shared.
Never ask the user to manually create a goal or open a browser form first: if the user asks
to explore, draw ideas, review or iterate and no matching open goal exists yet, create one
directly with `labtree explore "<concise goal>" --mode assisted --budget "12 turns"` (inherits
authorized providers, does not launch GPU runs) and mention it briefly.

## 2. Creative Draw · 抽卡

For diverse ideas, use `labtree draw --spec -` with a
[JSON recipe on stdin](references/conversation.md) (auto-selects the sole open goal and key;
pass `--goal` only when multiple open goals exist). Rotate through the configured pool.
Mix blind first principles, scoped evidence and context-aware challenges. For ambiguous
or multi-model draws, confirm count, split and models in 2–3 lines first.

Return a **Mechanism Map (机制地图)**. Group by causal mechanism, cite card numbers,
preserve minority routes and name the cheapest probe that separates their predictions.

## 3. Cross-Tool Ask · 互调

```sh
labtree ask "挑这个方案的刺，重点看是否存在数据泄漏" --to claude --role rebut --blind
labtree ask "解释我浏览器里刚选的这个尖峰" --to claude --role review --view
labtree ask "实现方案 B 并在单测里验证" --to codex --role implement --version v8-idea-b
```

Use `--to codex`, `--to claude` or `--to agy`, or omit it to follow role routing.
Give blind reviewers a self-contained question. Use `--view` or repeated `--input ID` for
evidence. Implementation with a version enables isolated edits. Read `summary`, `evidence`
and `pending` directly. Add `--goal` to resolve ambiguity and `--key` for repeatable retries.

## 4. Record Back · 写回演化树

Keep the shared record useful for the next iteration. Record authorized changes with the CLI.

```sh
labtree add v8 --parent v7 --title "按用户划分" --bet "同一用户跨集合造成虚高"
labtree signal v8 mixed --why "复测下降，仍需跨种子验证"
labtree debate v8 --topic "泄漏" --takeaway "按用户复测" --evidence run-42 --dissent "样本量也发生了变化"
```

Use `labtree kill NODE --why "evidence and failure condition"` for a refuted path.
Check the result with `labtree brief NODE`. Share public findings and evidence only.

[Actions](references/actions.md) · [Exploration](references/exploration.md) ·
[Review](references/collaboration.md) · [GPU](references/gpu.md) ·
[Evaluation](references/evaluation.md) · [Design](references/design-evaluation.md) ·
[Research](references/research.md)
