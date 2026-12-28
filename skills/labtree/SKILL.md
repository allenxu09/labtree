---
name: labtree
description: >-
  Use on a new session or handoff in a project with .labtree/, or when the user
  asks about LabTree experiments, curves, ideas, multi-agent review or recording
  results. 适用于接手实验、看曲线、登记结果、抽卡、独立复核和多 Agent 协作。
---

# LabTree

Stay in the user's current coding agent. Use LabTree for project context, shared evidence,
assignments and receipts. Reply in the user's language. A question alone calls for a read-only
answer. Never modify the project ledger or runtime database by hand.

## Starting a session

- **Managed assignment** with a required response format: follow that contract. An independent
  draw or limited review uses only the supplied material. Do not look up project history or
  start another coordinator. Return the requested public summary and structured actions.
- **Bound conversation** with a supplied CLI prefix: use that exact prefix in place of
  `labtree` below. Answer from the provided observation first. See [conversation](references/conversation.md).
- **New native session** in a LabTree project: from the user's project, run
  `python3 -I "<skill-directory>/scripts/context.py"` once. Resolve the script relative to this
  SKILL.md. Use the returned `cli` prefix in place of `labtree` for subsequent commands. This
  selects the correct installation and workspace even when the shell has another version.
  Keep the original repository read-only when a working copy is linked.
- If the script returns `linked: false`, use `labtree --help` to check local capabilities.
  Use `labtree context` on an enabled workbench or `labtree status` and `labtree brief NODE`
  for a classic project. An expired or changed binding needs clarification. Never silently
  redirect writes to another copy or enable permissions during startup.

Use the goal named by the user. To continue an existing discussion, run
`labtree context --thread THREAD` and use the returned bound `cli`. If the user points to a
shared curve, select the thread marked `shares_view` and add `--visible`. Preserve the metric,
run, seed, step and raw versus smoothed values. If no view is shared, do not substitute an
old observation. A recently active chat, the latest version or an idle GPU grants no authority.

## Collaborate and record

- For project progress use `labtree progress`. For a specific version use `labtree brief NODE`.
  Check open tasks and prior results before starting work. Read only the missing evidence.
- For 抽卡, read the user's exploration pool and locks. If count or scope is unclear, more than
  one model is involved, or cost is significant, propose the count, exposure split and models in
  2–3 lines and wait for a quick go-ahead. Use `labtree draw --spec - --key UNIQUE` for distinct
  blind, evidence-only and history-aware prompts. Return a 机制地图 with minority routes and a
  cheap test that distinguishes them. See [conversation](references/conversation.md) and
  [exploration](references/exploration.md) for recipes, follow-ups and version branches.
- When asked to record a decision, use `labtree debate NODE --topic "question" --takeaway "finding and limits" --evidence "source" --next "check"`.
  Use the [action guide](references/actions.md) for public notes, ideas, evidence and native
  results. Verify the saved entry. Keep private messages, reasoning and credentials out of it.

Use the relevant guide for [research and papers](references/research.md), [independent checks](references/collaboration.md),
[exploration](references/exploration.md), [GPU work](references/gpu.md),
[evaluation](references/evaluation.md) or [evaluation design](references/design-evaluation.md).
