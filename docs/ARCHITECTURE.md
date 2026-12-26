# LabTree · alpha 架构与运行手册

## 现行架构与演进边界

本地优先、模块化单体。Web、操作员 API 和后台调度器可以分进程运行，使用同一份项目状态。日常使用不依赖托管账户或外部队列服务。以下为代码位置与目标分工，具体建设顺序见[路线图](ROADMAP.md)。

| 领域 | alpha 代码入口 | 下一步 |
| --- | --- | --- |
| 核心状态 | `labtree/store.py`，`labtree/autonomy/{storage,service,schema}.py` | [统一对象关系](DATA_MODEL.md)、权限边界和历史项目导入 |
| Agent | `agents.py`、`continuity.py`、`profiles.py`、各工具适配器 | [分支会话、委派与工具接入](AGENTS.md) |
| 执行 | `scheduler.py`、`runner.py`、`workspace.py`、`resources.py`、`ssh.py`、`remote.py` | [机器队列、费用与常驻控制](COMPUTE.md) |
| 实验与证据 | `evidence.py`、`checkpoints.py`、`labtree/metrics.py` | 实验组、模型注册、评测矩阵与缺项补跑 |
| 成果与知识 | `evidence.py`、`insights.py`、`labtree/paper.py` | 成果血缘、精确论文引用与快照 |
| 接口 | FastAPI、CLI、SSE，`web/src` 下的 React、TypeScript、Vite、Tailwind | [公共组件](DESIGN.md)、全站[动效](MOTION.md)，MCP 复用已授权动作 |

未注明路径的 Python 文件均在 `labtree/autonomy/` 下。CLI 与 HTTP 动作共享校验、调度和回执。变更通知通过 SSE 传递，客户端按序号读取最新状态。WebSocket 留给确有双向流需求的场景。

## 保持既有科研环境独立

**仍有共享写入。** `LABTREE_HOME` 隔离注册表、授权和运行配置。`runtime.db` 位于项目自身的 `.labtree/` 下，`service.py` 中的 `fork` 与 `verdict` 还会调用 `store.add_node` 和 `store.update_node` 写入原实验树。旧版项目和新版指向同一目录时，独立端口或 Git 工作区无法防止交叉写入。

本分支可以和 main 共用 Git 对象库。开发和验收使用分开的源码、虚拟环境、项目目录、注册表、端口及后台进程。在 labtree-autonomy 工作区使用下面的命令。不要把当前科研仓库当作演示项目，也不要全局安装或覆盖已安装的 Skill。

```sh
uv sync --frozen
.venv/bin/python examples/cpu_demo.py
./examples/preview autonomy serve
```

第一行只在没有独立环境时需要。第二行在系统临时目录运行可重复的 CPU 示例。第三行把预览 API 绑定到 127.0.0.1 的 8876 端口。API 令牌、前端调用和快照示例见 [API.md](API.md)。独立服务与完整版 UI 二选一，端口冲突先查明归属，不要杀掉未知进程。

| 对象 | 旧科研工作区 | 这个工作区 |
|---|---|---|
| 源码 | labtree 的 main | labtree-autonomy 的 alpha |
| 入口 | 原安装的 labtree | 当前目录的 .venv/bin/labtree |
| UI 端口与进程文件 | 8765、ui.pid | 8876、autonomy-ui.pid |
| 注册表 | ~/.labtree | 默认 ~/.labtree-autonomy，预览脚本单独使用 .preview/operator |
| 演示项目 | 保持不变 | .preview/project 或临时目录 |
| Skill | 保持现有安装 | 本地 skills/labtree，由新版运行器按需读取 |

`examples/preview` 只用于隔离版，初次运行会建空项目和空许可。生产项目需要另行明确启用。切换 Git 工作区不等于同时运行两个版本时可以共享同一个实验目录。不要让两个版本同时写一份实验数据。

### 旧项目接入目标（尚未交付）

- **只读，默认**。查看既有记录。索引和界面偏好写入独立位置，源目录不落库、不写树、不自动同步、不启动任务。
- **独立导入**。明确导入版本和保留的外部引用。此后的记录进入新的项目目录，原件保持不变。
- **完整管理**。先预览影响范围，备份并验证恢复路径，获得明确授权后再迁移。保留可回滚的旧版本。

上述策略应同时覆盖旧版 API、CLI、Agent 和后台进程。验收时用临时项目检查文件清单、内容及无意写入，覆盖读取、切换、重连和被拒的写入。**当前联调只使用独立样例。**

## 实际操作

下面的命令使用一个全新的目录。项目名、权限文件和任务目标都可替换。只想试接口就使用上述预览脚本，无需授权模型。

```sh
LT="$PWD/.venv/bin/labtree"
DEMO=$(mktemp -d)
export LABTREE_HOME="$DEMO/operator"
mkdir "$DEMO/project"
"$LT" --repo "$DEMO/project" init --name "Exploration"
"$LT" --repo "$DEMO/project" autonomy enable
MID=$("$LT" --repo "$DEMO/project" explore "验证小样本泛化")
"$LT" --repo "$DEMO/project" action "$MID" '{"op":"idea","mechanism":"正则化","text":"小模型先做交叉验证"}'
"$LT" --repo "$DEMO/project" missions "$MID"
```

### 允许模型或作业执行

本地操作员用 `autonomy enable --policy /absolute/path/policy.json` 显式配置授权。重复传入 policy 会替换本项目许可。策略放在项目源码外。不要把凭据放进启动参数。模型使用本机各 CLI 自身的授权。先确认账户额度和计费。下例需要项目中已有 predict.py 与 measure.py。

```json
{
  "providers": ["codex", "claude", "agy"],
  "primary": "local",
  "targets": {
    "local": {
      "commands": {"predict":["python3","predict.py"]},
      "evaluators": {"measure":["python3","-I","measure.py"]},
      "devices": []
    }
  }
}
```

确认授权后可用以下命令开始一次低预算探索。每个命令都使用同一个 LABTREE_HOME。不要把真实任务、数据或模型密钥放进预览环境。

```sh
MID=$("$LT" --repo "$DEMO/project" explore "寻找能低成本证伪的路线" \
  --mode autonomous --provider codex --provider claude --provider agy \
  --options '{"limits":{"turns":5,"parallel":2,"seconds":600}}' --ideas-only --background)
"$LT" --repo "$DEMO/project" agents "$MID"
"$LT" --repo "$DEMO/project" ideas "$MID"
"$LT" --repo "$DEMO/project" pause "$MID"
"$LT" --repo "$DEMO/project" report "$MID"
```

本轮时间预算按墙钟时间计算，自该轮启动时开始。草稿与单独讨论不开始计时。暂停期间时间仍流逝，未停止的作业继续消耗资源。用 `resume` 恢复，`drain` 只等待在途任务，`finish` 还会处理排队工作，`stop` 请求终止。使用 `pause --all`、`drain --all`、`stop --all` 或 `emergency --all` 可以控制本项目内的所有活动探索。用 `worker --background` 重新启动已退出的调度器。相同项目的 worker 锁避免竞争。项目内任务全部结束时调度器自行退出。机器休眠时本地调度不推进。

## 控制与数据路径

1. CLI、HTTP 和托管 Agent 的提议共用 schema.py 与 service.py。Start 记录目标及上限。每条动作由执行身份校验。操作员决定可选 Provider、主机、命令和设备。Agent 无权扩大授权或回答需要人的决策。没有自主执行授权时，旧版接口仍有各自的读写能力。
2. SQLite 使用 WAL、写事务和项目内唯一任务 ID。领取写入 attempt 后才启动独立 supervisor。模型调用和实际计算分开记账。运行中的任务由 supervisor 持有锁并轮询停止信号。被动打开页面不会自动派发。普通工作区不具备执行许可。
3. Lead 按需提出想法、创建分支、向不同模型派发、请求人类判断、等待、继续或结束。执行结果附带公共摘要和动作，服务端逐条验证。失败的动作留下 rejected 事件。模型输出普通文字时保留摘要并等待。连续没有进展、预算不足或 Lead 出错会停止继续派发。调整 providers 的顺序可在两轮之间交接 Lead。已有独立计算作业保留。
4. 每轮使用适量的目标、条件、已选证据和近期结果。fresh 从空目录与新会话开始，仅携带原始问题、约束和本次指派，不载入既有方案。review 只读且按指定输入核查。focused 聚焦一条路线。记录实际 Prompt、模型选择和 SHA256，可用 `autonomy context TASK` 回看。原生子 Agent 仍由 CLI 自主管理，独立的托管任务才能单独控制。不同模型之间只交接项目记录。
5. 每次有写入的实验使用单独目录。Git 项目用临时 index 保存已跟踪修改并创建 detached worktree，工作区中的新代码会生成本地快照，使用 refs/labtree/snapshots 保留提交。未跟踪的原项目文件不随 Git 快照带入。非 Git 目录复制源码，跳过常见环境、凭据和缓存，去除符号链接。此时不要把大数据集和敏感材料放在项目目录。计算优先沿用节点或祖先最近成功的代码修改。显式 revision 可固定历史版本。贡献边不等于代码合并。
6. 评测器从操作员登记的原目录运行，和 Agent 的可写 checkout 分离。按协议固定命令及直接引用的文件摘要。数据集与解释器依赖版本由操作者在评测条件中标明。不同协议和来源各自计算非支配候选，人工结果不会改写程序测量值。用新协议另开测量，原记录保留。

| 位置 | 内容 |
|---|---|
| .labtree/config.yaml 与 tree.jsonl | 保留项目设置和实验事件。主父边仍可单独读取，额外继承关系存在 contributions |
| .labtree/runtime.db | 探索目标、任务、动作日志、评测、消息、反馈与请求去重。保留数据库才能恢复完整历史 |
| .labtree/memory/ | 项目经验和修订的独立 JSON 文件。显式全局经验保存到操作员目录 |
| .labtree/runs/任务ID/ | 运行日志和 output 目录，可能含私有资料，不要公开 |
| .labtree/artifacts/ | 按版本保存的小文件。大于 128 MiB 的文件用 artifact 动作显式引用，读取时重新检查摘要 |
| .labtree/reports/ | 完成或停止后生成的 Markdown，运行中可按分支和时间查询 |
| LABTREE_HOME | 每项目访问策略和令牌、注册表、工作副本、跨项目设备占用表 |

## 计算作业和远程恢复

使用前台脚本作为已授权命令，命令直接传 argv。脚本可以读取 LABTREE_PARAMS 与 LABTREE_DATASETS 中的 JSON，向 LABTREE_OUTPUT 写入产物。GPU 按显式设备列表分配，通过 CUDA_VISIBLE_DEVICES 传入。独立评测器读取 LABTREE_OUTPUT 和 LABTREE_PROTOCOL，在标准输出写一行指标 JSON，例如 `{"mse":0.0}`。可以先看 [CPU 示例](../examples/cpu_demo.py)。

远程 target 增加 host，值为本机 SSH config 的主机别名。指定远端可用的程序路径和预置数据位置。要求双方有 rsync，远端具备 Python 3、POSIX 环境、可用的非交互 SSH 及已验证主机密钥。代码传到远端用户目录下的 .labtree-jobs/任务ID，监督脚本用独立进程组管理任务。只拉回 output，评测器仍在控制端运行。不要将启动后立即分离的 sbatch、tmux 或其他外部作业当作前台进程。此类作业需要现有集群工具持续跟踪实际状态。

远端回执丢失或本地 supervisor 消失时标记 unknown 并保留设备占用。用 `autonomy reconnect 任务ID` 重新连接已有远端目录。它不会重新启动计算。无法重新连接时先通过实际主机或调度器确认作业已经结束，再提交带证据的 `control/reconcile`。后台 worker 在失联后按 15、60、180 秒的间隔最多自动重连三次，只观察原作业，不重发启动命令。能够配合下面断点协议的程序支持自动续训。

## 使用边界

- 面向单用户、可信项目和本机授权进程。Git 工作区隔离改动，无法替代操作系统安全沙箱。外部命令按当前用户运行，项目脚本和各 Runtime 自身的权限、联网与账户策略仍然适用。强隔离任务需在独立账户、容器或隔离主机中运行。
- 临时设置参考 [Antigravity 非交互执行文档](https://antigravity.google/docs/cli/headless/) 与 [权限规则](https://antigravity.google/docs/permissions/)。工作台通过独立目录保存工具历史。登录复用和传输选择见 [API 第 6 节](API.md)。冷启动缺少 CLI 时尝试允许的其他后端。对明确的额度、临时不可用或认证失败进行只读切换。编辑任务自动交接默认关闭，原生会话恢复失败保留现场。
- 自然语言影响探索策略。权限、截止时间和预算要以实际配置为准。没有可靠费用上限的 CLI 不接受严格美元预算。GPU 设备锁只覆盖共用同一操作员目录和主机别名的 LabTree 任务，不能取代集群调度器。
- 用户知识、模型结果与文件应留在获授权的本地环境中。备份时先令 worker 和监督进程停稳，完整保留 .labtree 及必要的 Git 对象和外部文件。不会自动清理工作副本和历史结果。

## 断点与故障接管

只有能够安全续训的命令才在 target 中设置 recovery。下面是完整的本地策略示例。已授权的模型之间共享所指派的工作内容，开启 handoff_edits 前须确认编辑副本允许被这些模型读取。它默认关闭。

```json
{
  "providers": ["codex","claude","agy"],
  "handoff_edits": true,
  "targets": {
    "local": {
      "commands": {"train":["python3","train.py"]},
      "recovery": {"train":{"exit_code":75,"retries":2}}
    }
  }
}
```

- 训练脚本从环境变量 LABTREE_CHECKPOINT 获取检查点发布路径。请先写临时文件，完成后原子替换，再以约定的退出码退出。下一次从 LABTREE_RESUME_FROM 读取经摘要校验的检查点。没有该变量意味着第一次启动。退出码 0 为正常完成。停止、超时、未知状态、空断点或未声明的退出码不会触发重跑。
- 每次恢复使用新的任务、输出目录和预算份额。参数、目标机器、代码版本和评测协议沿用原作业。依赖链上的下游任务等待最新一次续跑成功。达到重试次数或总预算时停止。远端须有足够的本地和远端磁盘空间，检查点会回传到控制端并复制至续跑目录。
- 只读调用在明确额度拒绝、服务暂不可用或认证失败时尝试其他已授权 CLI。短暂故障冷却 60 秒，其他上述故障冷却 300 秒，优先选未冷却的 CLI。不会重放原生 resume。注册的编辑任务只有在授权、确认退出、已保存版本且还有可用后端和预算时才自动转交。每条自动交接链不会重复选择已经失败的后端。需要手动接管时使用 handoff 动作。
- 使用 `labtree autonomy budget "8 小时，并行 3 个任务，12 次实验"` 预览，使用 `labtree explore "目标" --budget "8 小时，并行 3 个任务，12 次实验"` 创建。只识别明确数量与常见时间表达。运行和模型调用需另行配置。所有动作和结果字段见 [API.md](API.md)。
