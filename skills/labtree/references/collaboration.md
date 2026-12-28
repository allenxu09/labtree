# Coordinate one question at a time

For a consequential decision (new hypothesis, surprising result, expensive run,
paper claim), state the question, comparison and what would change the decision.
Match the split, metric and budget. Choose only relevant roles. Handle small
checks directly. Keep one owner for each work item and one writer on a version. The same goal
can have independent conversations. For managed assignments use `delegate` or a
structured dispatch. LabTree registers the assignment and its return address.
Use only the tools named by the user. The manual rounds below are useful when
the work is coordinated outside the scheduler.

1. Check existing rounds first. Choose a new short key for a new question. Open the round and record each assignment
   before dispatch. A new update replaces only that role’s visible status.
   Keep each update self-contained. Replace placeholders throughout.
   ```sh
   labtree debate <node> --round <key> --role lead --by "<lead>" --state working --topic "<question>" --takeaway "<control, constraints, decision needed>"
   labtree debate <node> --round <key> --role code --by "<assignee>" --state pending --takeaway "<specific check>"
   ```
2. Where permitted, give independent agents separate contexts in parallel.
   Send only repo, node, key, question, role, boundaries and relevant inputs.
   An independent window can use **协作 → 复制任务**. Check existing assignments
   first. Workers never re-delegate, launch jobs or change shared code, claims or
   experiment status. If they cannot write, the lead records their actual findings.
   Without delegation, label the checks as single-agent and state what remains
   unverified. Never claim an independent review that did not happen.
3. Ask each role what would disprove its finding. Resolve disagreements with evidence.

   | Role | Deliverable |
   | --- | --- |
   | `code` | Trace actual data, config and evaluation paths. Cite revision, file and lines, a counterexample or focused test. |
   | `literature` | Read primary sources. Cite URL/DOI and section or table. Compare assumptions, split and budget. Separate authors' findings from extrapolation. |
   | `idea` | Offer a competing explanation, its distinguishing prediction and the cheapest test against the strongest baseline. |
   | `review` | Form a judgment from primary evidence first. Then read the round, cross-check implementation against the paper, challenge leakage, comparability and missing controls. State the strongest objection. |

4. Each worker updates its own role when starting and on result or blockage.
   Read the round after forming an independent opinion, before reporting.
   Use `working`, `blocked` or `done`. Link a real `--session` if known.
   Never invent a citation or mistake a search snippet for a paper. If the
   full text or source revision is unavailable, name the missing evidence.
   ```sh
   labtree brief <node> --round <key>
   labtree debate <node> --round <key> --role <role> --by "<name>" --state done --takeaway "<finding and limit>" --evidence "<file:line, URL + section, or run>"
   ```
5. The lead reads that round, verifies decisive citations and compares the
   actual conditions. Mark adopted and deferred ideas, preserve dissent and
   choose the smallest resolving test. Keep the round open if critical input
   is missing. Revisit late evidence. Start a fresh key for a new question.
   ```sh
   labtree debate <node> --round <key> --role lead --by "<lead>" --state done --takeaway "<decision and why>" --evidence "<decisive references>" --dissent "<unresolved objection>" --next "<owner and next test>"
   ```

For example, if a gain might be leakage, check the split code against the
paper's grouping unit. Have the reviewer try to find a shared source ID across
splits. If the groups differ, defer the generalization claim and rescore a
disjoint subset from an existing checkpoint before considering retraining.

## Further reading

- [Delegating independent investigations with explicit task boundaries](https://www.anthropic.com/research/multi-agent-research-system)
- [Retrieving context on demand](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)
- [Lost in the Middle, TACL 2024](https://aclanthology.org/2024.tacl-1.9/)

## Scope

This file governs independent review assignments. A separate experimental worker
can implement an approved change in its own checkout. The operator authorizes
compute and the managed scheduler starts the actual job. A review assignment never
implies execution authority.
