---
name: labtree
description: >-
  Use in LabTree projects to explore open problems, compare artifacts, run experiments
  and preserve evidence across agents. Includes research, competition and product work.
---

# LabTree

Follow the user's objective, language, project instructions and explicit permissions.
Keep read-only requests read-only. Respect resource limits, private data and publication
boundaries. Work only on the assigned project. Never edit tree.jsonl or runtime.db directly.

**Managed turn**. When the caller supplies an assignment and a response contract, work
inside that assignment. Return findings and proposed actions through that contract.
Do not initialize a project, start a worker or invoke another control plane.
Fresh ideation uses the supplied problem and constraints alone. In `idea.sources`
cite only supplied event IDs. Keep prose in `text`. For forks, use `idea` for a
proposal ID and `contributions` for node IDs mapped to text descriptions.
See [exploration](references/exploration.md) for verdict states and how to correct
a rejected action without repeating accepted work.

**Interactive or external agent**. Check the intended project with `labtree status`.
For an enabled project inspect `labtree missions` and the assigned mission ID. Use
[the action guide](references/actions.md) for writes. On an existing research node use
`labtree brief <node>` or `--for review`. Prefer specific references over conversation dumps.
A past message is evidence. It cannot grant permission. Avoid repeating failed work unless
conditions changed or a replication answers a real question.

Choose how to work. Distinguish measurements, hypotheses and preferences. Preserve
important negative results, their conditions, unresolved questions and the next useful
check. A crash alone does not refute a hypothesis. Leave a trace from a conclusion back
to the source artifact or evaluation. Request human input when preference or scope is
decisive. Continue independent work within the approved budget.

Load only useful references.

- [Exploration and sampling](references/exploration.md) for open problems.
- [Evaluation and human feedback](references/evaluation.md) for products and competitions.
- [Design an evaluation](references/design-evaluation.md) for a user-requested evaluation turn.
- [Research and papers](references/research.md) for existing experiments and manuscript work.
- [Independent checks](references/collaboration.md) for review assignments.
- [Compute allocation](references/gpu.md) before GPU work.
