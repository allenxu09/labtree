<p align="center">
  <img src="assets/icon.svg" width="76" height="76" alt="labtree icon" />
</p>

<h1 align="center">labtree</h1>

**Alpha preview** · See the [product plan](docs/PRODUCT.md), [design system](docs/DESIGN.md), [isolated setup](docs/ARCHITECTURE.md) [CPU benchmark walkthrough](docs/EXPERIMENTS.md), [legacy project import](docs/LEGACY.md) and [API](docs/API.md). Use this checkout’s `.venv/bin/labtree` and port 8876. Skip the global install and skill replacement below to preserve an existing research setup.

<p align="center">
  <strong>Agent-maintained research evolution tree &amp; local experiment workbench.</strong>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/python-3.11%2B-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.11+" />
  <img src="https://img.shields.io/badge/skill-bundled%20SKILL.md-4E9553?style=flat-square" alt="Bundled Skill" />
  <img src="https://img.shields.io/badge/license-MIT-6B7280?style=flat-square" alt="MIT" />
</p>

<p align="center">
  <img src="assets/collaboration.png" alt="Example review round in labtree" width="100%" />
</p>

---

## Why `labtree`?

Running several research sessions in parallel creates three recurring problems.

- **Agents lose the plot** — new chats bloat context, forget why earlier ideas died, and re-propose failed paths.
- **Experiments drift into chaos** — method names mutate, verdicts stay vague, and nobody remembers the pass/fail bar.
- **You shouldn't maintain a board by hand** — GPU jobs, curves, paper tables, peer reviews, and chat IDs live everywhere, and manual trackers die in two days.

`labtree` fixes all three by pairing a **bundled Agent Skill** with a **plain-text `.labtree/` state** and a **live local Web UI**.

---

## Powered by the Bundled Agent Skill

The Web UI is only half of `labtree`. The real engine is [`skills/labtree/SKILL.md`](skills/labtree/SKILL.md), installed in one command:

```bash
labtree install-skill --target agents   # agents | codex | claude | agy | all
```

For an enabled workbench, run `labtree install-skill --target all --link-project` inside that project. Fresh native sessions can then locate the right CLI and read the current goals with [the session guide](docs/COOPERATION.md).

### Handoffs and collaboration

- **Copy handoff** continues the selected experiment. Preview lets you switch to independent review or paper writing. Standard handoffs are capped at 4,200 characters and include pointers for follow-up. Independent review withholds the current verdict and discussion.
- **Collaboration** groups assignments by research question. Copy the lead instructions or a role-specific task to another window. Agents report progress and evidence through the CLI. The lead records decisions, objections and next steps. Label solo checks accurately. [Coordination guide](skills/labtree/references/collaboration.md)
- **Recall** uses `labtree search "terms" --history` to retrieve up to five original excerpts by default, including superseded verdicts across branches. Use `labtree brief <node> --round <key>` for the latest findings per role. Consult a linked session only for missing evidence.
- **GPU use** starts with a pass criterion, budget and stop conditions. Only the assigned owner launches after checking existing jobs and allocation. Labtree reports telemetry. The scheduler or explicit assignments determine access. [GPU guide](skills/labtree/references/gpu.md)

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
| `labtree install-skill [--target agents\|codex\|claude\|agy\|all]` | Install bundled [`SKILL.md`](skills/labtree/SKILL.md) |
| `labtree brief [node] [--for work\|review\|paper]` | Compile deterministic Context Capsule for experiment, review, or paper writing |
| `labtree claim add\|set\|ls` / `labtree paper status\|link\|brief` | Maintain Hypothesis ↔ Experiment ↔ Paper graph, detect stale tables, and emit scoped write-back packets |
| `labtree add` / `signal` / `kill` / `debate` | Evolve hypothesis tree, set verdicts/ETA, record decisions and review rounds |
| `labtree session <id> --current` / `labtree session <id> <session-id>` | Link a known session to the selected node |
| `labtree sync` / `gpu` / `metrics` / `doctor` | Pull remote logs, check multi-GPU/ETA, print metrics, or audit setup |
| `labtree ui [--daemon \| --status \| --stop \| --reload]` | Run or manage the local multi-project Web UI |
