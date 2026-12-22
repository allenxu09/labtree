<p align="center">
  <img src="assets/icon.svg" width="76" height="76" alt="labtree icon" />
</p>

<h1 align="center">labtree</h1>

<p align="center">
  <strong>由 AI Agent 自动维护的科研演化树与本地实验工作台。</strong>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/python-3.11%2B-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.11+" />
  <img src="https://img.shields.io/badge/skill-内置%20SKILL.md-4E9553?style=flat-square" alt="Bundled Skill" />
  <img src="https://img.shields.io/badge/agents-Antigravity%20%C2%B7%20Codex%20%C2%B7%20Claude-1C74DD?style=flat-square" alt="Agents" />
  <img src="https://img.shields.io/badge/license-MIT-6B7280?style=flat-square" alt="MIT" />
</p>

<p align="center">
  <img src="assets/preview.png" alt="labtree 工作台概览" width="100%" />
</p>

---

## 为什么做 `labtree`？

当你同时开多个 Antigravity、Codex、Claude Code 对话做科研时，最痛的就三件事：

- **Agent 失忆与上下文膨胀** — 新开对话动辄翻烂旧记录，忘记之前为什么失败，反复重提已经被证伪的死路。
- **实验命名漂移、结论含糊** — 方法名到处乱改、汇报看不出好坏、跑前没对齐过关红线。
- **看板根本维护不动** — 远端 GPU 进度、曲线、论文图表、Codex 审查和对话 ID 散落各处，靠人手动填表两天就废。

`labtree` 用 **内置 Agent Skill + 纯文本 `.labtree/` + 实时本地工作台** 一次性解决。

---

## 核心驱动：内置 Agent Skill

Web UI 只是呈现层，真正让科研流程跑起来的是仓库内置的 [`skills/labtree/SKILL.md`](skills/labtree/SKILL.md)，一行命令即可装给你的所有 Agent：

```bash
labtree install-skill --target agents   # 支持: agents | codex | claude | all
```

装完 Skill 后，你的 Agent 会自动遵守 4 条硬纪律，**人只管看面板拍板，零手工维护**：

1. **零膨胀交接** — 新对话起手跑 `labtree brief`（`≤ 1.5k` token：当前目标、过关红线、最新指标 + 失败路线**墓碑**，支持 `--for agy | codex | paper`）。
2. **红绿灯汇报 & 命名冻结** — 汇报首行必须亮灯（`🟢 / 🔴 / 🟡 / 🟠`），方法名冻结在 `aliases` 里，烧卡前先写 `pass_criteria`。
3. **自动记演化树与会话 ID** — Agent 自动写入新节点、废弃死因、Codex 审查定论（`labtree debate`），并把每次对话和 Codex thread ID 精确登记到当前节点（`labtree session`）。
4. **本地面板秒级热更新** — 任何 CLI 写入或自动 GPU `rsync`，浏览器通过 SSE `< 1s` 自动刷新，支持一键切换多个科研项目。

---

## 工作台亮点

<p align="center">
  <img src="assets/pathway.png" alt="labtree 交互式演化路线图与论文依赖 DAG" width="100%" />
</p>

<p align="center">
  <img src="assets/charts.png" alt="labtree 曲线对比与点击放大 Lightbox" width="100%" />
</p>

- **主线与论文耦合依赖图（`论点 → 实验 → 论文产出`）** — 基于 React Flow 的 Agent-Native 画布：支持直接在画布上拖线将核心 Hypothesis 绑定到实验节点、再连到自动解析的 LaTeX `Table / Figure`；自动对比实验与 `.tex` 修改时间高亮 **`待回写`** 过期图表，点任意节点一键复制含精确指标与超参的定向数据包给写作/实验 Agent，内置 `main.pdf` 阅读与插图画廊。
- **高密度 3×3 可拖拽图表** — MiMo 同款高密度曲线卡片，支持同组拖拽排序并持久化记忆、极小数值（如 `1e-4` KL 散度）自适应缩放、`linear | log` 与 EMA 平滑，以及点击弹出 Lightbox 查看完整统计与准星悬停读数。
- **多卡滑动窗口监控 & 完整设置面板** — 线性时间轴滑动窗口折线（`5m–60m`）、默认 `10s` 轮询、`关闭 / 仅事件 / 事件 + 训练期定时` 三档自动同步、实时探针测试与 Doctor 体检，支持配置默认视图、动效开关与图表列数。

---

## 快速上手

```bash
# 1. 安装 CLI 与配套 Agent Skill
git clone https://github.com/allenxu09/labtree.git ~/Opensource/labtree
cd ~/Opensource/labtree
uv tool install --force -e .
labtree install-skill --target agents

# 2. 在你的科研仓库初始化（也可直接在 Web UI 左上角「新建科研项目」）
cd /path/to/your-research-repo
labtree init --name "SparseRouter" --subtitle "NeurIPS 2027" --with-agents-md

# 3. 创建第一个版本节点并启动面板
labtree add v1-baseline --root-node \
  --title "v1 · Baseline" --benchmark "MATH-500" --model "Llama-3.1-8B" \
  --bet "建立基线。" --pass-criteria "Acc >= 70% 且 Imbalance <= 5%" \
  --metrics-source runs/v1

labtree ui   # http://127.0.0.1:8765
```

---

## CLI 速查

| 命令 | 用途 |
| :--- | :--- |
| `labtree install-skill [--target agents\|codex\|claude\|all]` | 一键安装配套 [`SKILL.md`](skills/labtree/SKILL.md) |
| `labtree brief [--for agy\|codex\|paper]` | 编译实验 / 审查 / 论文写作专用精简上下文启动包 |
| `labtree claim add\|set\|ls` / `labtree paper status\|link\|brief` | 维护「论点 ↔ 实验 ↔ 论文图表」耦合图、自动检测待回写过期表、生成定向 Agent 数据包 |
| `labtree add` / `signal` / `kill` / `debate` | 推进演化树、更新红绿灯/ETA、标记墓碑与 Codex 结论 |
| `labtree session <id> --current` / `codex:<tid>` | 将当前对话或 Codex 审查 ID 登记到指定节点 |
| `labtree sync` / `gpu` / `metrics` / `doctor` | 拉取远端日志、查看多卡 GPU/ETA、输出指标表或体检配置 |
| `labtree ui [--daemon \| --status \| --stop \| --reload]` | 启动或管理多项目本地 Web 工作台 |
