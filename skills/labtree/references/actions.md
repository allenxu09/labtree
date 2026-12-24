# External operator guide

Use the project-local binary. `labtree --repo PATH missions ID` returns the current
goal, permissions selected for the mission, pending questions, tasks and evidence.
Inspect `labtree autonomy schema` before writing. Pass one JSON object per action.

```sh
labtree --repo PATH action ID '{"op":"idea","text":"Try a smaller model","mechanism":"regularization","probe":"one fold"}'
labtree --repo PATH action ID '{"op":"dispatch","kind":"agent","context":"fresh","instruction":"Find a distinct failure mechanism"}'
labtree --repo PATH report ID
```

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
