# LabTree 自主探索 API · 前端联调

对应分支 `alpha`。配合 [产品约定](PRODUCT.md)、[界面规范](DESIGN.md)、[真实响应示例](example.json) 和 [写入 JSON Schema](commands.json) 使用。示例响应来自临时项目，内容是演示数据。以本文中的状态语义、当前运行服务的 OpenAPI 及实际响应为准。

## 1　只连接隔离版

在 **labtree-autonomy** 工作区执行下面的命令。预览脚本只操作该目录的 `.preview/project` 与 `.preview/operator`，默认没有模型、GPU、远程机器或实验命令权限。可以直接联调想法、分支、反馈与报告。不要向旧科研版的 8765 发请求。

```sh
./examples/preview autonomy serve
# 新终端。令牌只留在本地，不发给模型，不写进 Git
export LT_TOKEN="$(./examples/preview autonomy token)"
export LT_API='http://127.0.0.1:8876/api/autonomy'
curl -fsS -H "Authorization: Bearer $LT_TOKEN" "$LT_API"
```

服务只监听回环地址。接口列表见 [Swagger](http://127.0.0.1:8876/docs)，机器可读版本在 `/openapi.json`。独立服务只提供下述自主探索 API，不托管旧 SPA。React 开发时可从 `http://localhost:5173` 或 `http://127.0.0.1:5173` 直连 8876。本分支 Vite 默认把 `/api` 代理至 `127.0.0.1:8876`。若需要旧页面与新 API 共存，使用同一预览项目的 `./examples/preview ui --port 8876 --no-open` 代替独立服务。旧功能沿用原有 `/api/*`，新增路由独立鉴权。

**数据边界**　`fork` 和 `verdict` 会改变同一项目目录的实验树。独立的服务和操作员目录无法替代单独的项目目录。旧项目的只读快照、独立导入、跨标签页写入检查与升级兼容性见[接入说明](LEGACY.md)。

API 客户端使用 `Authorization: Bearer <项目令牌>`。令牌来自本地操作员授权，切换项目后换令牌并重连。只在内存持有，不放在 URL、打包环境变量、浏览器长期存储或日志中。请求体使用 `application/json`。事件时间为 Unix 秒，观察中的 `observedAt` 使用带时区的 ISO 8601 时间。

**本机自动连接**　单人电脑上，已启用的项目可用 `labtree --repo "$PROJECT" ui --local-connect --port 8876 --no-open` 启动完整版工作台。直接打开 [本机工作台](http://127.0.0.1:8876) 即可。刷新、新开标签页和服务重启都不用粘贴令牌。此选项不会启用新权限或启动任务，去掉它重启即可恢复手动连接。

只有启动时指定的项目返回 `local_connect: true`。网页用项目标识选择本地连接，服务校验回环地址、主机、端口和同源请求，切换项目不会转移授权。此模式信任能访问回环端口的本机进程和其他本机用户。不要用于共享主机、反向代理或端口转发。独立 API 和默认启动方式仍使用项目令牌。

默认模式下，同源工作台用 Bearer 调用 `POST /api/autonomy/session`，换取标签页 ID 与配套的 HttpOnly、SameSite=Strict 会话 Cookie。刷新时浏览器同时发送 Cookie 和 `Authorization: Session <标签页 ID>`，标签页只记住 ID 和上次选中的探索，不保存项目令牌。会话最长 12 小时，服务重启或项目令牌更换后需要重连。`DELETE /api/autonomy/session` 撤销当前会话。恢复连接只读，不创建或重新启动任务。

完整版另有无需项目令牌的 `GET /api/projects`。返回的 `current` 是当前项目绝对路径，`onboarding.home` 是操作员目录的绝对路径，`onboarding.cli` 是当前虚拟环境的 labtree 或运行中 Python 的模块调用前缀，已做 shell 引用。拼接本地指令时对 home、current 和策略文件路径分别做 shell 引用，cli 原样使用。此接口不提供令牌、策略内容或执行权限。新建已有 .labtree 的项目会收到 409，使用 `POST /api/projects/switch` 打开原项目。

## 2　读写流程

以下路径相对 `/api/autonomy`。把服务生成的 ID 当作不透明字符串。项目是请求对应的已启用目录。一个 `mission` 标识一个长期目标，可以包含多轮运行。

| 方法及路径 | 输入或返回 |
|---|---|
| POST /project/chat | 幂等取得或创建项目对话，返回 `{id}`。不启动模型，不占用目标预算 |
| GET 空路径 | `{project, project_chat, conversations, routing, worker, missions, providers, native_agent, agy_local, handoff_edits, targets, leases, nodes}`。项目任务、许可后端、自动交接编辑任务的开关、执行目标与命令及评测名称、跨项目设备占用、实验树节点 |
| GET /models/{provider} | 已授权工具的可选模型 ID 到支持的 effort 值的映射，来自本机 Codex 缓存、Claude 别名或 agy models。空列表表示没有细分信息，也可以手填模型 ID |
| GET /models/agy?details=true | 返回按模型 ID 索引的显示名 `names`、强度列表 `levels` 和目录来源 `source`。同源本机工作台优先使用隔离环境 `runtime`，无结果时查询本机 `local`，均不可用时返回 `unavailable`。本机工作台成功查询后缓存 5 分钟 |
| POST /missions | 请求见下文，成功 201 返回 `{"id":"mission-…"}`。可传 `?background=true` 启动本项目调度器，或单独使用 `?discussion=true` 只创建可讨论的长期目标 |
| POST /missions/{mid}/start | 激活草稿或检查活动探索的调度器，无请求体，返回 `{id,worker}` |
| POST /budget/preview | 只读预算预览，输入和限制见第 5 节 |
| GET /missions/{mid}/insights | 机制覆盖、来源归因、待验证想法与可纠正的偏好 |
| GET /missions/{mid} | 目标快照，包含历史轮次，结构见第 4 节 |
| POST /missions/{mid}/plan | 只读展开一份 `batch`，返回组合、已有尝试、可派发项数、额度和 `plan_id` |
| POST /missions/{mid}/actions | 一次一条动作。成功 200 返回 `{"id":"…"}`。可传 `Idempotency-Key` 防止重发 |
| GET /missions/{mid}/report | 可选 `node`、`since`、`until`，返回 `{"markdown":"…"}` |
| POST /sample/preview?mission_id=MID | 预览每份采样题面和工具配置，不创建任务 |
| PUT /missions/{mid}/visible | 仅已连接、允许完整权限的本地对话可共享图表等当前画面。传 `{thread,link,tab,item}`，同标签页用 `item:null` 清除。没有任务和日志事件 |
| POST /missions/{mid}/observations | 将明确选中的观察保存到当前段或目标，返回 `{id}`，支持 `Idempotency-Key` |
| GET /missions/{mid}/observations/{ident} | 读取指定段或目标下已保存的观察 |
| GET /missions/{mid}/tasks/{ident}/live | 运行中的 Lead 讨论或建议的公开正文片段、工具次数与已有计时。没有片段时为 `null` |
| GET /tasks/{ident}/context | `{prompt, recorded, sent, estimated_prompt_tokens, revision}`。排队中的子任务可预览，计算作业的 prompt 为空 |
| GET /memory | 支持按 q 和 node 检索，返回匹配度较高的前 12 项。不传参数时返回项目与显式全局的有效知识条目。旧版本在各自任务的事件中 |
| GET /artifacts/{ident} | 文件字节流。检查版本后以附件返回。使用事件中的 name 选择受控预览器 |
| GET /events?after=0 | 认证 SSE。只传变更通知，按事件序号增量恢复 |

首个可运行请求使用辅助模式。默认只写入目标，后台不会自行调用模型。

```sh
MID=$(curl -fsS "$LT_API/missions" -H "Authorization: Bearer $LT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"goal":"用 200 块积木搭一只小鸟","mode":"assisted"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
curl -fsS "$LT_API/missions/$MID/actions" -H "Authorization: Bearer $LT_TOKEN" \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: bird-idea-1' \
  -d '{"op":"idea","text":"先拼骨架","mechanism":"连接图"}'
curl -fsS "$LT_API/missions/$MID" -H "Authorization: Bearer $LT_TOKEN"
```

创建没有幂等键。超时请先检查任务列表。动作重试要复用同一用户操作的键，同键不同请求返回 409。仅保存时务必传 `draft:true`，详见第 6 节。可以在已有授权的实验项目使用下列自主模式示例，空白预览策略会拒绝。

```json
{
  "goal": "比较特征路线，并保留可复现的复验结果",
  "mode": "autonomous",
  "providers": ["codex", "claude", "agy"],
  "models": {"claude": "sonnet"},
  "efforts": {"codex": "high"},
  "subagent": {"provider": "claude", "model": "sonnet", "effort": "medium", "instructions": "代码复核用 Claude Code 的 sonnet，effort 用 high。"},
  "strategy": "优先尝试尚未覆盖的机制",
  "ideas_only": false,
  "limits": {"seconds": 3600, "parallel": 3, "turns": 24, "runs": 8, "task_seconds": 600, "gpus": 0}
}
```

`manual` 仅记录，`assisted` 由人或外部 Agent 派发，`autonomous` 由 Lead 继续规划。providers 只能在操作员预授权集合中选择，第一项是默认后端。可选 `gpu_hours` 与 `cost_usd`。CLI 无法保证单次调用的金额上限，所以配置严格费用上限并启用模型会被拒绝。预算调整接受局部 limits 对象，未传字段保留。自然语言偏好不能直接授予权限。

新建探索和 change 均支持 `models`、`efforts`、`subagent`。每个工具的默认值按 provider 分开设置。子任务的工具必须由用户点名。`providers` 表示可用范围。先执行项目和目标的锁定规则，然后依次应用单次要求、对话偏好、目标分工和项目默认。缺少指派时返回 `decision-ID`，不启动工具。显式选择的工具失败时不自动换工具。编辑故障接手需要操作员同时启用 `handoff_edits` 和指定 `recover` 角色。`provider` 事件记录每次实际传给 CLI 的参数，空值表示使用工具默认配置。

「子 Agent 分工」保存为 `subagent.instructions`，Lead 在每次规划时读取。临时要求也可以通过 Lead 的「执行」发送，明确的指令会解析为当次或当前对话的分工，不能扩大底层授权。可从任务详情或调用日志核查实际派发结果。

## 3　动作与对象

完整可选字段、默认值和枚举见 [commands.json](commands.json) 的 start、budget_preview、actions 和 policy 四节。每行是单独请求的示意，替换占位 ID。模型不能借动作提高权限。

```jsonl
{"op":"idea","text":"用三角支撑","mechanism":"受力路径","probe":"小型悬臂实验"}
{"op":"fork","node":"bird-a","title":"短尾鸟","idea":"idea-ID","criteria":"连接合法"}
{"op":"fork","node":"bird-c","title":"组合","parent":"bird-a","contributions":{"bird-b":"复用连接结构"}}
{"op":"dispatch","kind":"agent","context":"fresh","instruction":"从另一种结构出发，给一个低成本验证方法"}
{"op":"dispatch","kind":"agent","node":"bird-a","context":"focused","edit":true,"instruction":"实现短尾原型"}
{"op":"protocol","name":"连接检查 v1","directions":{"bricks":"min","similarity":"max"},"thresholds":{"bricks":200},"conditions":"同一参考图","evaluator":"check"}
{"op":"dispatch","kind":"run","node":"bird-a","instruction":"检查连接","command":"build","params":{"seed":7},"protocol":"protocol-ID","after":["agent-ID"]}
{"op":"score","run":"run-ID","protocol":"protocol-ID","values":{"similarity":0.8,"bricks":197},"text":"人工评测"}
{"op":"artifact","run":"run-ID","path":"preview.png","label":"正视图"}
{"op":"feedback","kind":"choice","targets":["artifact-A","artifact-B"],"winner":"artifact-B","text":"保留短尾巴"}
{"op":"feedback","kind":"note","targets":["artifact-B"],"location":{"type":"rect","x":0.22,"y":0.14,"width":0.2,"height":0.1},"text":"头部稍小"}
{"op":"feedback","kind":"directive","targets":["bird-a","bird-b"],"scope":"branch","text":"把 A 的轮廓与 B 的连接结构合起来"}
{"op":"decision","text":"需要放宽砖数吗？","node":"bird-a","choices":["保留限制","改为 220"],"blocking":true}
{"op":"reply","target":"decision-ID","state":"resolved","text":"保留限制","results":[]}
{"op":"message","targets":["agent-ID"],"text":"优先检查连接"}
{"op":"memory","kind":"preference","text":"偏好轮廓简洁","evidence":["feedback-ID"],"applies":"积木小鸟"}
{"op":"verdict","node":"bird-a","status":"kept","reason":"保留作比较","evidence":["score-ID"]}
{"op":"change","goal":"保留轮廓，优先减少砖数","reason":"人类调整目标"}
{"op":"change","scope":{"nodes":["bird-a","bird-b"]},"reason":"调整关联版本"}
{"op":"control","action":"pause"}
{"op":"control","action":"resume"}
```

- `fork` 的 node 是调用方提供的唯一节点 ID，返回的 id 是事件 ID。parent 与 contributions 指向已有节点。revision 可引用父节点的一次已保存执行。只记录贡献不会自动合并代码。
- `dispatch` 已派发时返回任务 ID，待分工时返回决定 ID。after 依赖成功完成，inputs 显式选取证据。fresh 不接受继承材料。review 只读。新任务排队不等于已运行。command、target、evaluator 都是本地策略中已登记的名称，网页不能上传任意 shell 命令。
- `idea` 和 `memory` 使用 replaces 指向历史 ID。想法用 `sources` 引用公开来源，可填写机制 `mechanism`、条件 `assumptions`、预测 `prediction`、反例 `falsifier`、检验方法 `probe` 和与其他路线的差异 `difference`。偏好默认属于项目。旧条目保留，撤回记忆时提交一条带 replaces 和 withdrawn 的记录。
- 盲评由前端打乱顺序并在选择前隐藏证据信息。winner 是固定候选 ID 或 both、neither、skip。location 是可扩展的 JSON 对象。图片坐标均为 0–1，曲线使用 metric、start、end，文本使用 quote，PDF 使用 page。
- `reply` 回应反馈、决策或消息。回复和实际调整预算是独立操作。阻塞分支恢复时检查 held 队列。消息在后续调用读取，不注入已发送的提示词。
- 已有历史不会因修改目标重算。换协议用新 protocol 的 supersedes。自动评测和人工评价分开。运行文件以该次 output 目录为根。小文件自动快照，大文件用 reference 登记并在读取时比对摘要。

### 算力与费用

`GET /api/autonomy` 的 `targets` 包含 `host`、`devices`、`reserved`、`hourly_rate`。每台机器的单价单位为美元 / GPU 小时，缺少价格用 `null` 表示。预览返回单次任务按时限运行的 `gpu_hours_per_run` 和预览单价。改价后必须重新预览 GPU 计划，已经完成的结果仍能复用。

GPU 任务的 `claimed` 事件和 `task.usage.gpu_hourly_usd` 记录领取时的已知价格。`usage.round_gpu` 分别给出本轮已用 `seconds`、含预留的 `committed_seconds`、估算 `estimated_usd` 与含预留的 `committed_usd`。任一已用任务价格未知时金额为 `null`。估算与供应商上报的 `reported_usd` 分离，详见[调度和预算范围](COMPUTE.md)。

### 自然语言评测

向当前目标的 `POST /missions/{mid}/actions` 发送用户描述，或运行以下命令。

```sh
labtree action MID '{"op":"lead","intent":"evaluate","text":"更怕漏判，同时检查排序质量，以后每次都看"}' --key my-evaluation-1
```

- 对 `discussion` 和 `completed` 另加 `"after_completion":true`。有授权模型的辅助或自主目标会单独调用一次 Lead。活跃目标占用本轮调用额度，结束后的评测保留原目标状态。此请求不重启调度器、不派发实验、不接受通用 `actions`。
- 返回的 `id` 是 `lead` 事件。查看 `lead_reply.body.target` 匹配的回执。计算状态在 `text`，模型选择指标的说明在 `rationale`。手动或无模型目标只能按名称本地复评常用指标，回执带 `local: true`，没有模型任务。
- Lead 可以提供 `evaluation` 公式，或使用同一执行目标已获准的命令及评测器注册新基准。计算器只解释受限的聚合运算。缺少字段、分母为零或无法校验文件时会说明原因，不生成该分数。每份样本文件上限 8 MiB，一次请求最多 256 次运行、64 MiB。
- `evaluation` 事件记录请求、方案、已计算项和缺失原因。复评的 `protocol.derived_from` 引用原基准，未指定基准时按运行隔离。`score` 引用原运行和样本文件，来源为 `program`。指定持续评测时，匹配的新运行完成后按最近的长期方案记录 `evaluation_update`，不消耗新的模型调用。详见[样本要求和复评示例](EXPERIMENTS.md)。

### 登记输入、评测和实验组

使用已启用的独立项目。完整运行示例见[从零跑 CPU 评测](EXPERIMENTS.md)。以下前两行分别提交至 `/missions/{mid}/actions`，将返回的实际 ID 代入第三行，先提交至 `/missions/{mid}/plan`。命令和评测器名称来自同一目标机器的本机策略。

```jsonl
{"op":"checkpoint","node":"octagon","name":"八边形","version":"v1","params":{"rule":"octagon"}}
{"op":"protocol","name":"边界附近","dataset":"edge","dataset_version":"v1","split":"test","command":"predict","evaluator":"measure","directions":{"accuracy":"max","recall":"max"}}
{"op":"batch","name":"复验","target":"local","checkpoints":["checkpoint-ID"],"protocols":["protocol-ID"],"seeds":[42,43]}
```

- `checkpoint` 的 `artifact` 可指向同一目标中该方案的已有成果。方案内版本标识唯一。`protocol.supersedes` 指向同目标旧协议，旧分数仍使用原协议 ID。
- `checkpoints` 与 `nodes` 二选一。`protocols` 与仅运行不评分的 `command` 二选一。可选 `params` 固定值、`axes` 参数网格或 `cases` 指定组合。网格和指定组合互斥。参数值支持字符串、数字和布尔值。单批上限 256 个组合。
- 预览的 `cells` 包含身份 `key`、`node`、`checkpoint`、`protocol`、`seed`、`variant`、完整 `params`、可用状态 `state`、是否可派发 `eligible`、采用的 `task`、历次 `attempts` 和 `score` 事件 ID。`count` 表示所选范围内可派发的项数，`remaining` 是本轮剩余次数，`blocked` 给出阻塞原因。`over_budget` 为真时可以缩小范围。
- 确认时在同一请求中补上 `plan_id`，可用 `only` 指定要派发的单元格 key 数组。将请求发给 `/actions` 并传 `Idempotency-Key`。输入或状态变化后返回 409，需要重新预览。成功后返回 `batch` 事件 ID，成员位于事件的 `body.members`。计划、权限或额度校验失败时不会部分入队。
- `force:true` 允许重跑已有结果，需重新预览。在途或状态未知的组合始终排除。`start:true` 请求启动项目调度器，影响项目中所有活跃目标，重放同一幂等回执不会重新启动。默认只入队，已在线的调度器仍会自动领取。
- CLI 预览使用 `labtree autonomy plan MID @plan.json`，确认使用 `labtree action MID @confirmed.json --key unique-id`。以上命令都支持 `labtree --repo PATH`。

## 4　快照、状态与刷新

看 [example.json](example.json) 可直接获得渲染用数据。mission.spec 是当前配置。tasks 中 kind 为 lead、agent、run。events 按 seq 递增，包含 id、mission、kind、source、created、body。source 可为 human、system、scheduler 或任务 ID。pending 是待处理事件的 ID。memory、ideas 是本次仍有效的记录。mechanisms 为分类计数。usage 中的 round_tasks 与 elapsed 对应当前轮次，gpu_seconds 和 tasks 跨轮累计。reported_usd 为 null 表示未知。comparisons 按协议、评价来源分组，fronts 的数组元素为非支配评分事件 ID。仅完整且满足硬门槛的向量可参与。按事件回查 run、原始值与条件。

| 层级 | 状态及界面语义 |
|---|---|
| 目标 | draft 仅保存、预算未开始，discussion 讨论与手动登记，active 可派发，waiting 等待输入或结果，paused 不再派发，draining 等在途工作结束，finishing 处理已排队的工作，stopping 等待终止，completed 正常完成，stopped 已停止 |
| 任务 | queued 排队，held 暂缓，starting 已领取，running 执行中，stopping 或 killing 终止请求中，done 成功，failed 执行失败，cancelled 已取消，unknown 失联待核查，interrupted 已确认中断 |
| 实验节点 | bet、kept、dead、parked 沿用科研版。作业失败不能直接判为 dead |
| 人类反馈 | working、accepted、deferred、done、resolved 来自后续 reply。保留原消息与处理结果 |

`control` 默认作用于当前目标。可用 task 或 node 限定暂停、恢复和停止的范围。pause 不终止在途作业。drain 和 finish 仅针对整个目标，前者等在途工作完毕，后者继续处理已排队任务。stop 请求正常退出，emergency 请求强制退出。unknown 不显示成已停止。远程重连用本地 CLI，核实原作业结束后才能用 reconcile 并附 note。不要自动重提交。

事件示例。用带 Authorization 的 fetch 读取 SSE 流，浏览器原生 EventSource 无法设置该请求头。保存最大 seq，断线重连传 after。相同 mission 的连续事件可合并刷新一次。切换项目后清空游标和快照。

```text
id: 17
data: {"seq":17,"id":"result-…","mission":"mission-…","kind":"result"}
```

403 表示项目未授权或 token 不匹配。422 表示请求形状错误。409 表示当前状态不支持、引用缺失、版本变更或超出许可，读取 detail。前端应保留输入并显示具体原因。不要把服务端日志、模型原始输出或令牌复制到错误上报。

## 5　预算、独立采样与模型交接

工作台用分钟填写本轮时长，API 的 `seconds` 仍按秒计。以下四项可分别传 `null` 表示本轮不设该项上限。省略时，新建目标采用默认值，局部修改保留现值。

| 字段 | 计数方式 |
| --- | --- |
| `seconds` | 本轮总时长。不限时返回 `deadline: null`，每项任务仍受 `task_seconds` 约束 |
| `parallel` | 同时占用的任务槽，Lead、子 Agent、实验共用。引擎每个目标最多 64 个 |
| `turns` | 每派发一个 Lead 或子 Agent 任务计一个。一个任务可发起多次模型请求 |
| `runs` | 每次实验命令计一次，包括重新派发的重试。一个命令可在内部执行多折验证 |

`turns` 和 `runs` 设为 0 会禁止相应任务。简报从 `usage.round_tasks` 读取本轮已分配的 `turns` 和 `runs`，排除启动前取消的任务及轮后追问。预算是上限，Lead 可以在证据充分时提前结束。

**预算预览**。调用 `POST /budget/preview`，请求体示例如下。可选的 `mission` 传已有任务 ID，此时仅调整提及的字段。预览不会写入或调度。

```json
{"text":"跑 8 小时，最多 2 张 A100，并发 4 个 Agent，单次 20 分钟，12 次实验，16 GPU-hours"}
```

返回 `limits` 全量值、`changes` 提取出的字段、`deadline` 时间戳、`strict_cost`、未匹配文本 `unparsed` 和问题列表 `warnings`。展示完整有效预算和未匹配内容。解析相对日期采用控制机本地时间。存在冲突、模糊范围或条件式限制时，写入会被拒绝。时长从本轮开始计算。“追加两小时”需要已有的有限时长。定性偏好写入 strategy。

创建时可提供 `budget_text`，其中识别到的值覆盖 limits 的对应字段。已有任务可提交下列任一种动作，每行单独发。调高或调低额度仍受操作员许可、已分配任务和资源占用约束。严格费用限制与启用模型 CLI 不兼容。

```jsonl
{"op":"change","reason":"延长观察","budget_text":"追加两小时，并发 3 个 Agent"}
{"op":"change","reason":"保留现有运行预算","limits":{"parallel":2}}
```

**独立采样**。下面的动作向已有 actions 端点提交。要求相应 Provider 已获授权。count 取 1 至 64，默认 3。按顺序轮换所选后端和可选视角。默认 fresh，不允许继承输入。预算不足或参数不合规时整批不入队。响应 id 指向 sample 事件，body.members 列出 task 和 perspective。每个任务独立返回，可先查看先完成的结果。

```json
{"op":"sample","instruction":"提出一个能够用小样本验证的不同机制","count":3,"providers":["codex","claude","agy"],"perspectives":["减少标注依赖","换一个基本假设","只使用 CPU"]}
```

**来源和效果**。读取 `GET /missions/{mid}/insights` 或 `labtree insights MID`。

- `strategies` 按 strategy、provider、model、context、perspective、method 分组。`counts` 统计任务、提案、机制、实验、评分及验证结果，`refs` 给出对应 ID 或机制名。未指定模型时 model 可为空。`attempts` 只计已启动的抽卡任务，`conclusive_attempts` 计有验证或证伪结果的尝试，`observations` 按支撑这些结论的运行 ID 去重。
- mechanisms 将统一大小写、空白和字符宽度的标签映射到候选 ID。机制由人或 Agent 判断。组合方案经 sources、replaces、parent、contributions、idea 回溯，单组内去重。不同组的结果可能重叠。对比只表明关联。unexplored 包括待验证、待复核、证据不足和执行失败的想法。分叉本身不构成验证。
- preferences 是同项目中明确选择的候选。至少两次胜出且占有效比较过半才展示，保留 evidence、scope 和 provisional。一次性偏好、跳过、两者都行或都不行不计入。纠正使用 `{"op":"feedback","kind":"correction","targets":["feedback-ID"],"text":"这次选择作废"}`。依赖该反馈的临时偏好退出后续检索，原始记录保留。
- `GET /memory?q=小样本&node=branch-a` 以相关度、分支和时间排序。fresh 保持独立，不注入偏好或历史想法。

**模型交接**。以下动作返回新任务 ID。原任务必须属于同一次探索，且已确认退出。原生会话不跨模型传递。已有编辑必须具备有效版本。若探索因错误暂停，提交后还需 resume。换 Lead 时不能另有活动 Lead。

```json
{"op":"handoff","task":"agent-ID","provider":"agy","instruction":"检查现有改动，接着补齐验证"}
```

状态事件还包括 provider_blocked、fallback、handoff、lost、reconnected、recovery 和 cancel_request。handoff 和 recovery 的 previous 与 task 关联旧任务及后续任务。原任务 interrupted 时显示续跑去向。失联保持 unknown，等待 worker 观察原作业或人工核查。设备授权、自动交接编辑和断点协议只能由本地操作员配置。

## 6　项目、草稿与 Lead 对话

项目索引返回 `worker: {running, pid}`，由进程持有的项目锁判断在线状态，离线时 pid 为 null。已鉴权仅表示 API 可用。项目视角 `project: {name, path, ideas, artifacts, scores, decisions}` 汇总当前项目各次探索的事件。ideas 排除已替代项，decisions 只包含尚未处理的决策，普通反馈留在单次探索内。事件的 mission 字段可回跳到来源。该视角不合并不同评测协议的排名。

项目索引中每条目标的 `version_ids` 是手动关联和实际使用过的版本 ID 并集。每个项目只保留一份版本记录。操作员可用 `change` 更改 `scope`，提供的字段会替换对应的列表。只传 `nodes` 会保留 `ideas`，传空数组会解除手动关联。已有的创建、引用和运行记录仍计入版本历史。变更不启动执行。网页可省略原因，客户端会生成字段摘要，API 仍要求 `reason`。

**仅保存**时使用以下创建请求。scope 可省略，或从已有项目节点及想法启动，传入的对象将作为上下文起点。执行权限仍由本地策略和任务预算决定。

```json
{"goal":"从已有路线验证泛化能力","mode":"autonomous","providers":["codex"],"draft":true,"scope":{"nodes":["baseline"],"ideas":["idea-ID"]}}
```

- 省略 draft 保留原行为，创建后状态为 active。即使 background 为 false，已在线的 worker 仍可能领取任务。draft 为 true 时禁止同时设置 background=true，调度器会跳过草稿，草稿只接受 change 调整。
- `POST /missions/{mid}/start` 重新检查引用和本地授权，激活草稿并开始预算计时。此时 created 变为预算起点，初始保存时间在 draft 事件中。再次请求 active 或 waiting 任务仅确保调度器在线，不重置预算。manual 模式不启动调度器。调度器属于项目，启动时也可领取其他已激活任务。暂停的任务使用 resume。
- CLI 对应 `labtree explore "目标" --draft` 和 `labtree autonomy start MID`。scope 可在 explore 的 --options 中提供。

**Lead 对话**使用动作端点。`project_chat` 保留兼容入口，独立对话见文末[对话与协作](#对话与协作)。`mission.version_ids` 汇总每个目标关联的版本。同一版本可关联多个目标。请求可附加 `focus` 指定临时查看的版本，不改变归属。

`discuss` 和 `suggest` 的回复按正文展示，回复内的 JSON 不会执行。已启用 `native_agent` 的受信项目中，Lead 在项目工作目录中直接使用原生工具和 CLI。没有此授权时保留受限讨论。`execute` 用于受调度的编排请求。消息按会话串行处理，可以在前一条处理期间排队或按任务 ID 取消。托管活动轮中的消息沿用本轮任务预算。

完整版 UI 使用 `GET /events?after=N&files=1` 合并接收任务和文件变化。文件通知为 `{"files":"state"}` 或 `{"files":"curves"}`，不推进日志游标。`tool` 事件只列出绑定任务和已登记的 CLI 命令名。`usage.context_tokens` 和 `usage.model_context_window` 表示工具报告的最近一次窗口占用和上限。

```json
{"op":"lead","intent":"discuss","text":"这次提升可能来自数据泄漏吗？","targets":["baseline","score-ID"]}
```

响应的 id 指向 lead 事件。queued 事件的 source 对应此 id，body.task 是所排任务。完成后读取 lead_reply 事件的 body.target、intent、task 和 text。回执中的文字是负责人回答，实际执行情况应核对后续任务、证据和 rejected 事件。目标可以引用本项目节点、任务或事件，原始会话不跨模型传递。

- `/tasks/{ident}/context` 中 `recorded` 表示已保存本轮实际构造的提示词。`sent` 还需要任务完成、运行时用量或提交、正文事件等依据。`estimated_prompt_tokens` 只估算附加提示的长度。
- `/missions/{mid}/tasks/{ident}/live` 返回当前可公开的 `text`、`tools` 和已有计时，最终答案以 `lead_reply` 为准。任务 `usage.submitted_seconds`、`usage.first_text_seconds` 分别从任务开始计到提交工具、首次收到非空公开正文，均不含入队等待。缺少事件时保留未知，不能用任务总时长代替。
- `usage.cost_usd` 取自工具报告。整组 `reported_usd` 缺失表示无法核实总额。不要把 token 估算或原生子任务的自报回执换算成账单。

**继续对话**　在 `discussion`、`paused`、`completed` 和 `stopped` 中，可传 `{"op":"lead","after_completion":true,"intent":"discuss","text":"这次为什么保留这条路线？"}`。使用单次超时，重试同一请求时复用 `Idempotency-Key`。追问本身不恢复派发、不重启旧轮次，也不消耗新一轮预算。完整权限下模型可执行本机命令。仅用于查询的请求应保持只读。

### 原生 Agent 的本机命令

已授权项目用 `labtree autonomy enable --native-agent` 开启，用 `--restricted` 恢复限制。仅能由本机操作员设置。完整权限允许 Agent 以本机用户权限操作文件和终端。独立工作目录不构成操作系统沙箱，预算约束托管任务。

- `labtree progress [--goal MID] [--version ID]` 读取版本、指标、结论和托管任务。按运行、Seed 和步数查询见[实验记录](EXPERIMENTS.md)。
- `labtree inspect ID` 读取一条已保存的观察，`labtree inspect --thread THREAD` 读取当前段最近一次观察。`labtree observe @item.json --thread THREAD --key KEY` 只保存所提供的观察。已绑定的客户端可省略 `--thread`。
- `labtree evidence ID` 查询公开证据，绑定后按当前段与关联目标检查范围。`labtree recall QUERY [--version ID] [--scope project|global]` 默认查项目记忆。
- `labtree action MID PAYLOAD --start --key KEY` 将 `dispatch` 或 `sample` 交给调度器。`labtree run --goal MID --version ID -- COMMAND ARGS` 在本机托管独立工作目录中的命令，参数保留在操作员目录。成果写到 `LABTREE_OUTPUT`。不要把凭据放入命令行。
- 上述两种显式派发可为辅助探索中的讨论目标开启一轮，沿用已有预算。项目对话本身没有实验预算。远端仍使用已登记的命令。浏览器无法提交任意命令行参数。

### 长期目标与多轮运行

项目共享代码、数据、授权和实验树。每个 `mission` 代表一个长期目标，有独立的对话、节点引用、评测协议和预算。已有的 mission ID 沿用原值。创建 `discussion` 目标不会启动调度器，也不会开始计时。可直接继续对话。网页可登记方案版本（`fork`）、输入版本（`checkpoint`），在「评测」描述需求让 Lead 定义基准。底层接口保留 `protocol` 供已有脚本使用。仅登记版本不会派发任务，运行仍需显式开始一轮。

用户可对 discussion、completed、stopped 状态的目标提交 `next_round`。此动作在同一目标中启动新一轮并沿用工具、协议与授权。先检查所有旧任务是否已退出。新一轮的时间、实验和 Agent 任务限额独立计算，GPU 和费用上限沿用原授权。列表仍保留旧轮次的任务。通过 `mission.round`、`mission.round_started` 和日志中的 `round` 事件定位边界。相同请求重试需复用 Idempotency-Key。

```json
{"op":"next_round","instruction":"基于上轮结果，独立复验最优方案。","limits":{"seconds":1800,"task_seconds":600,"parallel":2,"runs":4,"turns":8,"gpus":0}}
```

### 会话与 token

LabTree 将 CLI 历史放在 `$LABTREE_HOME/runtimes/` 下。Codex 使用独立的 `CODEX_HOME` 和 SQLite 目录，首次启动只导入模型、推理和服务商相关配置。Claude Code 使用独立的 `CLAUDE_CONFIG_DIR`。若个人目录存在单独的 Codex `auth.json` 或 Claude `.credentials.json`，工作台通过文件链接复用登录。agy 默认使用独立的 HOME，可以按工作台选择本机登录。已有个人会话不迁移、不删除。首次切换后从目标记录重建上下文，随后在工作台内续接。

在启用项目的目录，用与服务相同的 `LABTREE_HOME` 运行 `labtree autonomy login agy --status` 检查登录，去掉 `--status` 进行授权。也支持 `codex` 和 `claude`。命令只交给对应 CLI 处理登录，不向模型发送任务。

要让当前工作台所有已获授权的 agy 调用沿用本机登录，使用 `labtree autonomy login agy --profile local --status`。命令先由 agy 检查登录，成功后才将选择保存到同一 `LABTREE_HOME`，重启后仍然有效。需要恢复独立环境时使用 `labtree autonomy login agy --profile isolated`。网页索引的 `agy_local` 表示当前选择，不保证登录永不过期。设置只影响 agy，不授予项目额外权限，也不重发历史消息。

- 每个目标保留自动执行会话，交互会话按对话段隔离，编辑任务按分支续接。独立采样和托管评审每次重新开始。切换模型、权限、工作版本或工具时，从当前目标的公开证据重建。跨工具交接不传原生会话。
- 首轮发送完整的必要上下文，后续从上轮**输入快照**的序号追加新事件，包含推理期间到达的结果。并行任务完成后最多合并等待两秒。只在确认找不到原生会话且尚未推理时允许只读任务重建一次，编辑任务不自动重放。
- Codex 的规划和分支编辑优先走本机 App Server 的 stdio 和持久线程。设置 `LABTREE_CODEX_TRANSPORT=exec` 可使用 CLI。无工具讨论、托管独立提案和只读评审使用 CLI。Claude Code 使用 `--resume`。agy 的 CLI 模式使用 `--conversation`，ACP 模式使用 `session/load`。具体适用范围见 [Agent 适配](AGENTS.md)。运行时自己管理历史压缩，收到真实窗口且上次请求接近上限时会从证据重建。
- 工作台按 o200k_base 估算每次附加提示的 token，最多 16,000。首用 tiktoken 时需要缓存词表。该估算不包含工具自己的系统消息和历史。任务的 `usage` 保留报告值并统一输入口径（Claude 输入加缓存读写）。最近请求、窗口、首请求缓存与压缩次数仅在工具报告时显示。缺失值不参与对应比率。会话续接不承诺命中缓存。

## 7　在已有 Coding Agent 会话中讨论

### 在 Codex 桌面端继续对话

本机授权 Codex 并将它设为对话负责人后，在「对话」或 Lead 面板点「在 Codex 打开」。首次打开会为当前对话段创建并命名专属会话，按当前接力方式附上公开资料，不调用模型。重复打开前检查项目、目标、模型、推理强度与工作区权限。配置变化或旧绑定缺少证明时需重新接入，已有工作台记录保留。项目和操作员不同，绑定也不同。桌面端与工作台应使用同一个本机 Codex 配置目录。

- 同步开启后，工作台的 `discuss` 和 `suggest` 由同一对话处理，不启动项目调度器。活跃目标沿用调用预算和超时。桌面端占用会话时使用 Codex 自己的消息队列，可能要等数秒。两端以消息 ID 去重。桌面端直接发起的对话遵循桌面端的权限与计费，工作台不会再发起一次调用。
- 界面服务运行期间约每两秒检查本项目已绑定目标的新消息，重启后自动补读。仅导入用户文本和助手最终回复，来源为 `codex`。不复制原生工具输出和内部推理，也不解析回复中的动作。图片、附件和逐字流式输出不在同步范围。执行、评测和子任务仍使用隔离环境。
- 「接入 → 暂停同步」保留现有两边的记录。再次点「在 Codex 打开」后跳过暂停期间的消息。已送达 Codex 的请求可能仍会完成。
- 对已授权项目，`GET /api/autonomy/missions/{mid}` 的 `codex_chat` 返回 `enabled`，已绑定时还有 `id` 和 `error`。调用 `POST /api/autonomy/missions/{mid}/codex?enabled=true` 创建或恢复，传 `false` 暂停。可附 `observation=ID` 将同段已保存的观察加入上下文，不发送草稿。桌面端占用写入时，按提示复制观察。服务端只接受本机为该目标创建的对话，不允许指定任意私人会话 ID。同源本机界面显式传 `open_app=true` 时可在 macOS 唤起已绑定对话。其他环境使用 [Codex 对话链接](https://learn.chatgpt.com/docs/reference/commands)。
- 使用 [Codex App Server](https://learn.chatgpt.com/docs/app-server) 读取分页记录。通过 Codex CLI 0.179.0 验证。跨进程消息队列依赖该版本的实验性 `thread/queue/add`，不支持的客户端会报错，不自动重复发送。

### Claude Code 与 agy 的终端对话

在已授权的本机项目里把 Claude Code 或 agy 设为对话负责人，打开「对话」或 Lead 面板。点击对应终端按钮，macOS 会打开 Terminal.app。也可以在「接入」里选择「仅启用同步」或复制命令。只打开同步终端不调用模型。已授权完整权限且有兼容的本机 Lead 讨论时可直接续接，agy 还需本机配置与 ACP 会话相符。没有可续接会话时，首条问题才创建工具会话。其他终端可以直接运行以下命令，将 MID 换成当前对话段的 channel，并沿用服务的 `LABTREE_HOME` 和项目路径。

```sh
labtree --repo /path/to/project autonomy chat MID
```

同步终端与网页轮流使用同一个模型会话。两端都能发起讨论，显示对方发送的消息与最终回复。命令可附 `--observation ID`，用 `/context` 核对、`/detach` 移除。同步终端只在下一次提问时附上这条观察。用 `/history` 查看记录，`/exit` 退出终端。关窗不清除绑定。暂停同步后旧终端停止接收，已提交的请求可能仍会完成。模型报错或没有确认会话 ID 时，平台不会自动补发或换模型。仅在项目、目标、工具、模型及工作区权限仍匹配时恢复原绑定。

当 `ready` 为真时，可从「接入 → 原生界面」或终端的 `/native` 进入工具原有的交互界面，也可以在上述命令后加 `--native`。此时原生客户端独占写入，网页暂停发送，退出后恢复。原生操作遵循工具自身的权限、登录和计费，不经 LabTree 的调度和预算系统。请勿在其他终端另行启动同一个会话的写入进程。

- Claude Code 在同步模式中使用固定会话 ID 和 `--resume`。原生模式仅为本次进程设置 [UserPromptSubmit 和 Stop 钩子](https://code.claude.com/docs/en/hooks)，将当前目标的用户提问和最终回复写回。不会修改全局设置或收集子 Agent 输出。若本机策略禁用钩子，原生消息可能无法同步。
- agy 在同步模式中走 [ACP](https://antigravity.google/docs/ide/extensions/acp/)，要求支持 `session/load`。原生模式用 `agy --conversation` 续接，退出后通过 ACP 回放，只补入新增问答。如果原有历史被改写，平台会停止回填并提示。Antigravity App 与 CLI 的历史分开，[Web Hub 不支持指定会话启动](https://antigravity.google/docs/cli/hub/)。
- 按项目、对话段和工具分别保存本机绑定。网页读不到 Claude Code 和 agy 的原生会话 ID。执行、评测和子任务继续使用独立运行环境。受信模式会在工作台每次发消息时刷新项目状态。
- `GET /api/autonomy/missions/{mid}` 的 `agent_chat` 包含 `provider`、`enabled` 和绑定标识 `id`，终端工具还返回 `ready` 和 `native`，agy 的 `auto_view` 表示工作区能否创建临时画面钩子。调用 `POST /api/autonomy/missions/{mid}/chat/{provider}?enabled=true`，其中 provider 为 `claude` 或 `agy`。传 `false` 暂停。同源本机网页可加 `open_app=true` 打开终端，已有可恢复会话时可再加 `native=true`。带入观察时附 `observation=ID`。Claude Code 原生模式通过首个提问的钩子接收观察，agy 原生模式在已授权的工作区中使用 [PreInvocation / Stop 钩子](https://antigravity.google/docs/hooks/?tab=cli)。仅在打开原生会话期间尝试创建 `.agents/hooks.json`，已有配置或符号链接不会被改写。提问时检查运行标识、主会话和项目目录，同一轮不重复附加。正常退出会清除未被用户修改的临时文件。已有钩子、客户端不加载钩子或目录不可写时，可粘贴选中内容或用 `labtree inspect ID`。返回的 `opened` 仅表示系统接收了打开请求。
- `lead` 动作的 `discuss` 和 `suggest` 意图可附加 `chat_id`，服务验证它是否仍是当前目标已启用的绑定。终端同步不要求启动后台调度器。讨论目标和已结束目标仍需传 `after_completion=true`。

### 用 CLI 手动分享讨论结论

统一 `labtree connect`、按身份接管 Lead 和 MCP 工具仍是[后续计划](ROADMAP.md)。

在项目顶栏选择「接入 → 复制给 Agent」（有专属对话入口时先展开「用命令接入其他 Agent」），将指令贴进有本地项目访问权的会话。指令绑定运行中的 LabTree 安装、操作员目录、项目路径与探索 ID，不含 Bearer 令牌。ID 只用于定位探索。独立 API 服务使用本机的 labtree 命令和当前操作员环境。示例项目仅复制静态摘要。

在已启用自主引擎的项目根目录，可以直接调用以下命令。将 MID 替换为探索 ID。

```sh
labtree autonomy attach MID
labtree autonomy attach MID --after 42
printf '%s\n' '建议先验证基线，再决定是否增加采样。' | labtree autonomy attach MID --post - --key round-3
```

首次读取返回目标、预算、用量、未处理事项和最近的对话、证据、任务及记忆。返回值中的 cursor 可用于下次增量拉取。只有显式使用 --post 才会写入一条来源为 coding-agent 的 message，按相同 key 重试不会重复写入。草稿只允许读取。讨论记录可在 Lead 对话和日志中查看，后续 Lead 请求会读到最近的讨论。写入不启动 worker，不派发任务，不处理人工决策。手动模式由外部客户端调用命令，工作台不读取其他会话。


## 对话与协作

下列路径相对于 `/api/autonomy`。命令行和浏览器里的操作示例见[项目协作](COOPERATION.md)。

### 对话与当前段

`GET /api/autonomy` 的 `conversations` 包含稳定的 `id`、当前段 `channel`、名称、分类、目标、版本、模型和置顶归档状态。旧项目和目标讨论按原 ID 读取。`empty` 为真的兼容入口可在历史列表隐藏。`GET /conversations/{id}` 返回当前任务、当前段事件、`earlier` 历史、`thread`、`directions`、`route_requests` 和 `work`。改变工作区浏览位置不需要写入对话。

`POST /conversations` 创建新对话或将已完成子任务转为对话。其他操作带 `?thread=ID`，提交前一次读取的 `channel`，旧段写入会返回 409。传 `Idempotency-Key` 可安全重试。下列每一行是独立请求。

```jsonl
{"action":"new","title":"底座反例","provider":"codex","goals":["mission-ID"],"versions":["bird"],"tags":["结构"]}
{"action":"edit","channel":"mission-chat-ID","pinned":true,"tags":[]}
{"action":"switch","channel":"mission-chat-ID","provider":"claude","model":"sonnet","effort":"high","transfer":"continue","note":"保留横向和前倾两组证据"}
{"action":"fork","channel":"mission-chat-ID","at":"lead_reply-ID"}
{"action":"promote","task":"agent-ID"}
```

`clear`、`compact`、`switch` 保留对话 ID 并更换当前段。`transfer` 可取 `continue`、`review` 或 `fresh`。`fork` 创建新 ID，只带上截止消息前的内容。对话的 `lead` 动作发到 `/missions/{channel}/actions`，附带 `thread` 可以检测并发换段。`discussion`、`completed`、`paused` 和 `stopped` 的普通提问附加 `after_completion:true`。在 `discussion` 或 `active` 中用 `@Claude 任务` 指派一次协作。已有可续接的工具会话可用 `@agent-ID 追加要求`。原生窗口只绑定原段。

### 保存与引用观察

向 `POST /missions/{mid}/observations` 提交 `item` 和一个接收方。保存到对话时传 `thread`，路径中的 mid 使用该对话当前的 `channel`。保存到探索目标时传 `goal`，值与 mid 相同。复用已保存的观察时可在目标请求中附来源 ID `source`，内容须与原记录一致。服务只复制所选事实并保留来源 ID，不授予原对话访问权。

以下是 `item` 示例。可选 `mode` 为 `grouped` 或 `seeds`。观察过大时缩小曲线、步数或样本范围。保存成功后在 `lead` 动作中传 `observation` 的 ID，如同时提供 `focus`，两者必须指向同一版本。保存和读取本身不调用模型。

```json
{"kind":"chart","node":"bird-a","title":"稳定性","summary":"Step 28","facts":["倾角 30°"],"metric":"eval/tilt","steps":[28],"series":["base"],"mode":"grouped","smoothing":0,"observedAt":"2026-12-28T10:00:00+08:00"}
```

### 分工与交接

`PUT /routing` 用完整项目规则覆盖上一次配置，例如 `{"review":{"provider":"claude","model":"sonnet","effort":"high","locked":true}}`。`subagent.rules` 使用相同结构。角色包括 `any`、`explore`、`review`、`rebut`、`verify`、`implement`、`recover`。没有配置的角色不自动选择工具。`@` 指派只影响一次，分工语句可带「这次」或「以后」。

`dispatch` 和 `sample` 可在动作 URL 加上 `?return_thread=ID&return_channel=CHANNEL`，只有仍关联本目标且未换段的对话可以接收。工作归当前目标预算，`work[].revision` 是下一次移交的前置条件。`assignment` 和 `delivery` 记录派发和完成，`native_result` 只记录自报内容。`labtree inbox THREAD --after N` 返回最多 200 个增量回执、下一页游标和工作分组。终端和网页可同步已连接会话。未连接的原生窗口需主动拉取结果。

```jsonl
{"op":"assign","decision":"decision-ID","route":{"provider":"agy","model":"carbon","effort":"high"},"remember":true}
{"op":"assign","decision":"decision-ID","route":null}
{"op":"takeover","work":"assignment-ID","previous":"assignment-ID","thread":"mission-chat-ID"}
{"op":"native_result","role":"review","provider":"codex","text":"已复查前倾证据","evidence":["score-ID"]}
```

### 独立采样与复核

已启用本机工具的当前负责人可在用户要求时调用 `labtree draw "题目" -n 3 --lens "角度" --view 观察ID`。默认独立采样，指定 `--view` 后只带这次共享的观察。对话内用本轮任务 ID 去重，在原生终端需另传 `--key`。自动选用唯一关联的目标，关联多个时传 `--goal`。没有关联目标时使用对话自身的回合预算。探索分工留空时沿用当前对话的模型。目标未授权、已锁定的分工冲突或剩余回合不足时，整批不入队。

命令返回 `sample`、`work`、`pending` 以及按派发顺序排列的 `cards`。默认等待 180 秒，`--wait 0` 立即返回。等待超时或负责人占用唯一并发名额时，未完成的任务随后通过 `delivery` 回传，`card` 为从 1 开始的序号。每个子任务只能登记一个新想法，不能扩大权限或继续委派。普通聊天回复中的 JSON 没有执行权限。

`POST /sample/preview?mission_id=MID` 接受 `sample`，按顺序返回每份的 `provider`、`model`、`effort`、`perspective`、`context`、`inputs`、`prompt` 和 `signature`。不指定目标时只支持已授权工具的独立题面，无版本或继承材料。预览不调用模型，不占任务额度。

用户在工作台确认后，客户端把各份 `signature` 按顺序放入 `confirmations`，再向动作端点提交原请求。这个字段在 API 中可选，提供时长度须与 `count` 一致。入队和执行前都会复核题面与工具配置，发生变化需重新预览。可用 `routes` 逐项指定工具、模型、强度和视角。定向采样可在 `inputs` 传同一目标的公开证据 ID，独立采样不接收历史材料。每个 `routes[i].inputs` 可单独指定本批证据的子集。省略时沿用批次上下文和材料，显式数组强制该组使用 `review`，空数组也仍有目标、问题、本组视角与必要约束。独立采样和语义归类不接受分组覆盖。

`exploration.batches` 记录尝试、失败、提案与验证结果。新增机制按同一目标下规范化标签的首次出现计数。`exploration.candidates` 是本地提示。需要模型判断时由操作者显式提交 `grouping_review:true` 的采样，`inputs` 选择 2 至 128 个不同想法。评审只能用 `argument.kind=claim` 提交理由并引用至少两个所选 ID，可附 `suggested_mechanism`。确认建议时 `regroup.proposal` 指向该论点，想法集合和名称要与建议一致。手动归类无需 proposal。撤销时只传原归类 ID 和理由。

```jsonl
{"op":"regroup","ideas":["idea-A","idea-B"],"mechanism":"扩大支撑面","reason":"作用方式相同"}
{"op":"regroup","undo":"regroup-ID","reason":"两种结构的受力方向不同"}
{"op":"argument","kind":"claim","node":"bird","text":"加宽底座能提高稳定性"}
{"op":"argument","kind":"challenge","target":"argument-ID","text":"前倾方向可能不变","probe":"分别测两个方向"}
{"op":"verification","predictions":{"idea-A":"前倾角增加","idea-B":"只有侧倾角增加"},"outcomes":{"idea-A":"refuted","idea-B":"verified"},"text":"两个方向分别测量","evidence":["score-ID"]}
```

`argument.kind` 还支持 `response`、`dissent`、`recheck`、`conclusion`。结论要引用证据。`verification` 的 `predictions` 与 `outcomes` 一一对应，状态包括 `testing`、`deferred`、`insufficient`、`implementation_failed`、`refuted`、`verified`。后两者必须引用实际评分或成果。每条验证使用同一次观察。`basis` 保存登记时的条件。版本、检查点、协议替代关系或成果变化会在读取时产生 `review` 标记，不修改原始记录。

`fork.combine` 可显式提供按主版本、贡献版本排列的两个编辑任务 ID。仅接受同一目标各自最新、已经完成的 Git 编辑快照。冲突、来源过时或正在编辑会中止，成功后新版本引用独立合并提交，原工作区保持不变。
