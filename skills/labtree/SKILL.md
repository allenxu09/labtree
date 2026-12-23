---
name: labtree
description: >
  Mandatory research workflow, naming freeze, traffic-light reporting, strict node-scoped
  session logging, and hypothesis-tree state management via the global `labtree` CLI.
  Activate whenever working inside any ML/AI research repository that contains `.labtree/`,
  or whenever starting a new research project, pivoting an experiment, reporting progress,
  or coordinating with Codex / Claude Code.
---

# labtree Research Workflow

When working in a repository with `.labtree/` (or starting a new research project):

## 1. Start of Every Session (Zero Context Bloat)
1. Run `labtree brief` first to load the active node, pre-agreed pass/fail criteria, Graveyard of dead paths, and verified metrics.
2. Read the repo's `AGENTS.md` (if present) for project-specific terminology and engineering rules.
3. Record this conversation on the active node immediately:
   ```bash
   labtree session <node-id> --current --role work --title "<short plain topic>"
   ```
4. Respect the **Graveyard**: never re-propose components marked `dead` unless the user explicitly asks to revive them.

## 2. Traffic-Light Reporting (ALWAYS FIRST LINE)
Every progress or result report to the user MUST open with an explicit verdict:
- **`【状态：🟢 已通过】`** — meets `pass_criteria`.
- **`【状态：🔴 未通过】`** — fails `pass_criteria`; recommend stopping or pivoting.
- **`【状态：🟡 进行中】`** — decisive run/wave still in progress; state which run and measured ETA (`labtree update <node-id> --eta "..."`).
- **`【状态：🟠 待定】`** — mixed results; state clearly which metric passed and which regressed.

Follow with at most 3 plain sentences (and **STOP there** on routine progress/waiting updates — never pad replies with multi-screen recaps or repetitive prose; add a compact table only when reporting newly completed results or a concrete user decision):
1. What this experiment/wave actually tests.
2. Win or lose vs the strongest baseline (using human names from `.labtree/config.yaml` `aliases`).
3. Recommended next action.

## 3. Pre-Registered Gate, Benchmark Purity & Naming Freeze
- **Pre-register before burning GPU**: Agree on a 1-sentence `pass_criteria` and save it via `labtree add/update --pass-criteria "..."`.
- **Naming Freeze & Front-Loaded Short Aliases (Zero UI Truncation)**: Never rename existing methods or baselines arbitrarily, and never leak raw code slugs or relative labels (`old`/`new`). Keep `aliases.arms` and `aliases.waves` in `.labtree/config.yaml` **compact (`<= 20` narrow chars)** and **front-load distinguishing tags** (regime, setting, or ablation key at the start of the alias rather than a long trailing parenthetical) so narrow `labtree ui` sidebars and chart legends never truncate distinct runs into identical prefixes.
- **Clean Node Metadata & Metric Smoothness**: When creating a node (`labtree add`), always pass `--benchmark "<Dataset>"` (pure benchmark name only — keep step counts/KL/LR in hyperparams), `--model "<Backbone>"`, and `--metrics-source <local-runs-dir>`. When configuring `metrics` in `.labtree/config.yaml` or node `metric_specs`, explicitly set `smooth: false` for deterministic/step-wise/spike metrics (`lr`, `kl`, `step_sec`, `grad_norm`, `eval/*`) and `smooth: true` only for noisy training curves (`reward`, `loss`, `pass`).

## 4. Mandatory Bookkeeping via CLI (Zero Manual Board Work)
Update `.labtree/tree.jsonl` automatically whenever state changes (`labtree ui` hot-reloads over SSE within 1 second):

- **Update signal & ETA**:
  ```bash
  labtree signal <node-id> good|bad|waiting|mixed --why "<1-sentence verdict>" --eta "<HH:MM · ~45m>"
  ```
  Clear ETA with `--eta ""` as soon as runs finish or stop.
- **Pivot / abandon a hypothesis**:
  ```bash
  labtree kill <old-id> --why "<1-sentence failure cause>"
  labtree add <new-id> --parent <old-id> --title "<short title>" --benchmark "<Dataset>" --model "<Model>" --bet "<1-sentence goal>" --pass-criteria "<pass gate>" --metrics-source <runs-dir>
  ```
- **Record every Codex / reviewer session & decision**:
  - Pass `labtree brief --for codex` before asking Codex to review.
  - Log key conclusions:
    ```bash
    labtree debate <node-id> --by codex --topic "<plain topic>" --takeaway "<2-3 line conclusion>" --session "codex:<thread-id>"
    ```
  - Log standalone Codex audit/fix threads:
    ```bash
    labtree session <node-id> "codex:<thread-id>" --role review --title "<what Codex checked>"
    ```
- **Agent-Native Hypothesis ↔ Experiment ↔ Paper Coupling**:
  - Maintain core paper hypotheses via `labtree claim add <H1> --title "..." --section "Sec 4.1" --nodes <node-id> --status testing` and update conclusions via `labtree claim set <H1> --status evidenced|refuted|needs_update`.
  - Bind paper tables/figures to experiment nodes via `labtree paper link --target "Table 1 · Main Results" --label tab:main --file sections/04_experiments.tex --nodes <node-id>`.
  - Run `labtree paper status` before paper writing to see every **STALE (`待回写`)** table/figure whose bound experiment has newer verified results than the `.tex` file.
  - Pull laser-focused write-back packets via `labtree paper brief --kind deliverable --id <label>` (or `labtree brief --for paper`) so writing Agents only cite exact verified numbers, locked `aliases` names, and never resurrect Graveyard items.
  - Record paper-writing chats with `--role paper`: `labtree session <node-id> --current --role paper --title "<paper section edit>"`.
- **Live GPU probe (Single-GPU & Multi-GPU) & event-driven auto-sync**:
  - When configuring `gpu_probe.command` (`--json`), emit `"node_id"`, `"eta"` / `"eta_min"`, per-worker `"eval_history"` (and optional `"gpu_ids": [0, 1]`), optional multi-GPU `"gpus": [{"index": 0, "name": "...", "util": 92, "mem_used_mib": 68000, "mem_total_mib": 81920, "temp_c": 61}, ...]`, and per-wave structured fields (`stage`, `extra`, `goal`, `model`, `benchmark`, `hparams`, `command`).
  - `labtree ui` automatically runs `gpu_probe.rsync_command` on new eval checkpoints, wave completions, or worker switches (toggleable in Settings).
- **Quick Terminal Utilities**:
  - `labtree sync` · `labtree gpu` · `labtree metrics [node-id]` · `labtree sessions [node-id]` · `labtree doctor` · `labtree ui --daemon|--status|--stop`.
