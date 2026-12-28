# External operator guide

Use the bound CLI prefix in place of `labtree`. `labtree missions ID` returns the current
goal, permissions selected for the mission, pending questions, tasks and evidence.
Inspect `labtree autonomy schema` before writing. Pass one JSON object per action.
Use the operator's assigned role. When a decision ID is returned, no worker has
been queued. The operator can assign or defer it in the workbench. See
[the conversation guide](conversation.md) for delegation and receipts.

Choose the destination before writing. GOAL identifies the experiment budget and evidence.
CHANNEL identifies the current conversation segment from `context --thread THREAD`.
For a public handoff note use `autonomy attach CHANNEL --post`. It does not wake a model.
Keep the cursor returned by `context --thread THREAD` to verify just the new entries.
For a requested idea, write on the selected goal. Use `native_result` only for an actual
external child whose work was managed by the native client. It is a self-report, separate
from LabTree-managed receipts. Never duplicate a result already returned through `inbox`.

```sh
labtree autonomy attach CHANNEL --post "Held-out score unchanged. Recheck the control seed." --key UNIQUE
labtree action GOAL '{"op":"idea","text":"Try a smaller model","mechanism":"regularization","probe":"one fold"}' --key UNIQUE
labtree action CHANNEL '{"op":"native_result","role":"review","provider":"codex","text":"The control used a different seed."}' --key UNIQUE
labtree evidence ID
```

Replace example values with observed results. Verify the returned event ID using
`evidence ID` for a public idea or `autonomy attach CHANNEL --after CURSOR` for a note.
A typed action may be queued without an active worker. For delegation use the
[conversation guide](conversation.md).

Use a unique `--key` per write and reuse it if delivery is uncertain. Use only approved
targets and commands. Never change an operator policy to grant yourself more resources.
Inspect the job ID and checkpoint before retrying. A registered worker owns its children.
An uncertain remote job may still be consuming resources. Verify it before reconnecting
with `labtree autonomy reconnect JOB`. Do not start another copy.

Use memory entries for reusable project knowledge. Give evidence, applicability and
counterexamples. Correct a mistaken conclusion with a replacement and preserve the
original trail. Only the user chooses cross-project scope or changes a constraint.
Do not import full chat histories, credentials or local API tokens into any prompt.

When the user gives a budget in ordinary language, map explicit time and resource
limits to the structured mission limits. Convert hours to seconds, keep GPU-hours
separate, and show the effective settings. Reuse authorization already given.
Don't infer spending permission from a preferred model. Preserve omitted fields
when updating limits. Keep qualitative stopping preferences in strategy. If the
requested cap cannot be enforced, keep the affected computation on hold and
explain the gap. Explore other permitted options meanwhile.

For independent draws, use the optional sample action. Choose count, providers and
perspectives according to the remaining turns. Use `labtree insights ID` to inspect
the assumptions covered, untested routes, work that reached validation and the
evidence behind preferences. Reuse a mechanism label for equivalent proposals.
Use [the fork and verdict rules](exploration.md) when recording proposals, combining
nodes or correcting a rejected action. Multiple groups
can contribute to one result. Do not treat association as evidence of causation.

Use `labtree autonomy budget "..." --mission ID` before translating a budget edit.
Flag ambiguous fragments. Do not turn a soft preference into a hard deadline.
Review recovery and handoff events before retrying. A new task may already be
continuing the original attempt. Only the operator sets eligible providers and
checkpoint policies. Never infer a right to repeat a lost remote job.
