<p align="center">
  <img src="assets/icon.svg" width="76" height="76" alt="labtree icon" />
</p>

<h1 align="center">labtree</h1>

<p align="center">
  <strong>Agent-maintained research evolution tree &amp; local experiment workbench.</strong>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/python-3.11%2B-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.11+" />
  <img src="https://img.shields.io/badge/skill-bundled%20SKILL.md-4E9553?style=flat-square" alt="Bundled Skill" />
  <img src="https://img.shields.io/badge/agents-Antigravity%20%C2%B7%20Codex%20%C2%B7%20Claude-1C74DD?style=flat-square" alt="Agents" />
  <img src="https://img.shields.io/badge/license-MIT-6B7280?style=flat-square" alt="MIT" />
</p>

<p align="center">
  <img src="assets/preview.png" alt="labtree workbench overview" width="100%" />
</p>

---

## Why `labtree`?

When you run ML research across multiple Antigravity, Codex, and Claude Code sessions:

- **Agents lose the plot** — new chats bloat context, forget why earlier ideas died, and re-propose failed paths.
- **Experiments drift into chaos** — method names mutate, verdicts stay vague, and nobody remembers the pass/fail bar.
- **You shouldn't maintain a board by hand** — GPU jobs, curves, paper tables, Codex reviews, and chat IDs live everywhere, and manual trackers die in two days.

`labtree` fixes all three by pairing a **bundled Agent Skill** with a **plain-text `.labtree/` state** and a **live local Web UI**.

---

## Powered by the Bundled Agent Skill

The Web UI is only half of `labtree`. The real engine is [`skills/labtree/SKILL.md`](skills/labtree/SKILL.md), installed in one command:

```bash
labtree install-skill --target agents   # agents | codex | claude | all
```

Once installed, your coding agents automatically enforce four rules without you lifting a finger:

1. **Zero-bloat handoffs** — start every chat with `labtree brief` (`≤ 1.5k` tokens: active goal, pass gate, verified metrics, and a **Graveyard** of dead paths, with `--for agy | codex | paper` presets).
2. **Traffic-light verdicts & naming freeze** — open every report with `🟢 / 🔴 / 🟡 / 🟠`, lock method names in `aliases`, and pre-register `pass_criteria` before burning GPU.
3. **Automatic tree & session logging** — agents append nodes, tombstones, Codex conclusions (`labtree debate`), and exact node-scoped session IDs (`labtree session --current` / `codex:<id>`) directly to `.labtree/tree.jsonl`.
4. **Live UI, zero refresh** — every CLI write or automatic GPU `rsync` hot-reloads the browser over SSE in `< 1s`.

---

## Workbench Highlights

<p align="center">
  <img src="assets/pathway.png" alt="labtree interactive pathway dependency DAG" width="100%" />
</p>

<p align="center">
  <img src="assets/charts.png" alt="labtree editorial charts and click-to-expand lightbox" width="100%" />
</p>

- **Unified Storyline & Paper DAG (`Hypothesis → Experiment → Paper`)** — drag-to-wire React Flow canvas coupling core scientific hypotheses directly to experiment nodes and auto-parsed LaTeX `\begin{table}` / `\begin{figure}` deliverables, with automatic staleness detection (`待回写` when experiment results outpace `.tex`), 1-click scoped Agent handoff briefs, and built-in `main.pdf` + figure preview.
- **Editorial 3×3 Draggable Charts** — high-density MiMo-style metric cards with drag-to-reorder persistence, micro-scale Y-axis auto-scaling (down to `1e-4` KL), `linear | log`, EMA smoothing, and a click-to-expand Lightbox with `last / Δ / min / max / mean / points` stats and crosshair hover readout.
- **Multi-GPU Telemetry & 4-Tab Settings** — linear-time sliding-window sparklines (`5m–60m`), `10s` default polling, `off | event | event + periodic` auto-sync, live probe testing, Doctor health checks, and customizable default view / animations / chart columns.

---

## Quick Start

```bash
# 1. Install CLI + Agent Skill
git clone https://github.com/allenxu09/labtree.git ~/Opensource/labtree
cd ~/Opensource/labtree
uv tool install --force -e .
labtree install-skill --target agents

# 2. Initialize inside your research repo (or click "New Project" in the UI)
cd /path/to/your-research-repo
labtree init --name "SparseRouter" --subtitle "NeurIPS 2027" --with-agents-md

# 3. Create your first node & launch the workbench
labtree add v1-baseline --root-node \
  --title "v1 · Baseline" --benchmark "MATH-500" --model "Llama-3.1-8B" \
  --bet "Establish baseline." --pass-criteria "Acc >= 70% with Imbalance <= 5%" \
  --metrics-source runs/v1

labtree ui   # http://127.0.0.1:8765
```

---

## CLI Cheat Sheet

| Command | Action |
| :--- | :--- |
| `labtree install-skill [--target agents\|codex\|claude\|all]` | Install bundled [`SKILL.md`](skills/labtree/SKILL.md) |
| `labtree brief [--for agy\|codex\|paper]` | Compile deterministic Context Capsule for experiment, review, or paper writing |
| `labtree claim add\|set\|ls` / `labtree paper status\|link\|brief` | Maintain Hypothesis ↔ Experiment ↔ Paper graph, detect stale tables, and emit scoped write-back packets |
| `labtree add` / `signal` / `kill` / `debate` | Evolve hypothesis tree, set verdicts/ETA, log tombstones & Codex reviews |
| `labtree session <id> --current` / `codex:<tid>` | Record conversation & Codex review IDs on a node |
| `labtree sync` / `gpu` / `metrics` / `doctor` | Pull remote logs, check multi-GPU/ETA, print metrics, or audit setup |
| `labtree ui [--daemon \| --status \| --stop \| --reload]` | Run or manage the local multi-project Web UI |
