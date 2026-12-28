<p align="center">
  <img src="assets/icon.svg" width="76" height="76" alt="labtree icon" />
</p>

<h1 align="center">labtree</h1>

**自主探索预览版** · 请从[隔离环境与运行手册](docs/ARCHITECTURE.md)开始。使用本工作区的 `.venv/bin/labtree` 和 8876 端口。保留现有科研环境时，跳过下文的全局安装与 Skill 覆盖。另见[产品约定](docs/PRODUCT.md)、[设计系统](docs/DESIGN.md)、[阶段路线图](docs/ROADMAP.md)、[从零跑一批 CPU 评测](docs/EXPERIMENTS.md)、[旧项目只读接入](docs/LEGACY.md)和 [API](docs/API.md)。

<p align="center">
  <strong>由 AI Agent 自动维护的科研演化树与本地实验工作台。</strong>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/python-3.11%2B-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.11+" />
  <img src="https://img.shields.io/badge/skill-内置%20SKILL.md-4E9553?style=flat-square" alt="Bundled Skill" />
  <img src="https://img.shields.io/badge/license-MIT-6B7280?style=flat-square" alt="MIT" />
</p>

<p align="center">
  <img src="assets/collaboration.png" alt="labtree 协作页示例" width="100%" />
</p>

---

## 为什么做 `labtree`？

如果你同时开几个对话做科研，可能遇到过这些问题。

- **Agent 失忆与上下文膨胀** — 新开对话动辄翻烂旧记录，忘记之前为什么失败，反复重提已经被证伪的死路。
- **实验命名漂移、结论含糊** — 方法名到处乱改、汇报看不出好坏、跑前没对齐过关红线。
- **看板根本维护不动** — 远端 GPU 进度、曲线、论文图表、独立评审和对话 ID 散落各处，靠人手动填表两天就废。

`labtree` 用 **内置 Agent Skill + 纯文本 `.labtree/` + 实时本地工作台** 一次性解决。

---

## 核心驱动：内置 Agent Skill

Web UI 只是呈现层，真正让科研流程跑起来的是仓库内置的 [`skills/labtree/SKILL.md`](skills/labtree/SKILL.md)，一行命令即可装给你的所有 Agent：

```bash
labtree install-skill --target agents   # 支持: agents | codex | claude | agy | all
```

在已启用的工作台项目里运行 `labtree install-skill --target all --link-project` 后，新会话可找到该项目的命令并读取目标、分工和任务进度。详见[新会话接手](docs/COOPERATION.md#新会话接手)。

### 交接与协作

- **复制交接** 默认继续选中的实验。点旁边的预览，可切换到独立审查或论文写作。常规交接最多 4,200 个字符，保留回查入口。独立审查先隐藏本轮讨论和当前判词。
- **协作** 按研究问题整理进度。点「复制协作指令」让主 Agent 组织核查，或用「复制任务」把某个角色交给另一个窗口。各方通过 CLI 写回进度和证据，负责人汇总取舍、分歧与下一步。单人核查要明确标注。[查看协作流程](skills/labtree/references/collaboration.md)
- **历史回查** 用 `labtree search "关键词" --history` 搜索各分支的原始决策和旧判词，默认最多 5 条。用 `labtree brief <节点> --round <轮次>` 查看这一轮各角色的最新回复。只有关键依据缺失时，才按已关联的会话 ID 定向查找原文。
- **实验与用卡** 保持方法命名一致，按预先约定的标准汇报结果。先确认已有作业、用卡授权、预算与停止条件，再由负责人启动。Labtree 展示 GPU 状态，资源分配仍由调度器或明确分工决定。[查看用卡规则](skills/labtree/references/gpu.md)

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
| `labtree install-skill [--target agents\|codex\|claude\|agy\|all]` | 一键安装配套 [`SKILL.md`](skills/labtree/SKILL.md) |
| `labtree brief [node] [--for work\|review\|paper]` | 编译实验 / 审查 / 论文写作专用精简上下文启动包 |
| `labtree claim add\|set\|ls` / `labtree paper status\|link\|brief` | 维护「论点 ↔ 实验 ↔ 论文图表」耦合图、自动检测待回写过期表、生成定向 Agent 数据包 |
| `labtree add` / `signal` / `kill` / `debate` | 推进演化树、更新红绿灯/ETA、记录失败原因与协作结论 |
| `labtree session <id> --current` / `labtree session <id> <session-id>` | 将当前对话或已知会话 ID 关联到指定节点 |
| `labtree sync` / `gpu` / `metrics` / `doctor` | 拉取远端日志、查看多卡 GPU/ETA、输出指标表或体检配置 |
| `labtree ui [--daemon \| --status \| --stop \| --reload]` | 启动或管理多项目本地 Web 工作台 |
