# LabTree 自主探索 API · 前端联调

给 Gemini 的入口。对应分支 `codex/autonomy`。配合 [前端需求](FRONTEND_BRIEF.md)、[真实响应示例](example.json) 和 [写入 JSON Schema](commands.json) 使用。示例响应来自临时项目，内容是演示数据。以本文中的状态语义、当前运行服务的 OpenAPI 及实际响应为准。

## 1　只连接隔离版

在 **labtree-autonomy** 工作区执行下面的命令。预览脚本只操作该目录的 `.preview/project` 与 `.preview/operator`，默认没有模型、GPU、远程机器或实验命令权限。可以直接联调想法、分支、反馈与报告。不要向旧科研版的 8765 发请求。

```sh
./examples/preview autonomy serve
# 新终端。令牌只留在本地，不发给模型，不写进 Git
export LT_TOKEN="$(./examples/preview autonomy token)"
export LT_API='http://127.0.0.1:8876/api/autonomy'
curl -fsS -H "Authorization: Bearer $LT_TOKEN" "$LT_API"
```

服务只监听回环地址。接口列表见 [Swagger](http://127.0.0.1:8876/docs)，机器可读版本在 `/openapi.json`。独立服务只提供下述自主探索 API，不托管旧 SPA。React 开发时可从 `http://localhost:5173` 或 `http://127.0.0.1:5173` 直连 8876。**旧 Vite 代理默认指向 8765**。联调时把旧 API 请求也隔离开，若需要旧页面与新 API 共存，使用同一预览项目的 `./examples/preview ui --port 8876 --no-open` 代替独立服务。旧功能沿用原有 `/api/*`，新增路由独立鉴权。

所有新接口均要求 `Authorization: Bearer <项目令牌>`。令牌来自本地操作员授权，切换项目后换令牌并重连。只在内存持有，不放在 URL、打包环境变量、浏览器长期存储或日志中。请求体使用 `application/json`。时间均为 Unix 秒。

## 2　读写流程

以下路径相对 `/api/autonomy`。把服务生成的 ID 当作不透明字符串。项目是请求对应的已启用目录，mission 是该项目下一次有目标和预算的探索。

| 方法及路径 | 输入或返回 |
|---|---|
| GET 空路径 | `{missions, providers, handoff_edits, targets, leases, nodes}`。项目任务、许可后端、自动交接编辑任务的开关、执行目标与命令及评测名称、跨项目设备占用、实验树节点 |
| POST /missions | 请求见下文，成功 201 返回 `{"id":"mission-…"}`。可显式传 `?background=true` 启动本项目调度器 |
| POST /budget/preview | 只读预算预览，输入和限制见第 5 节 |
| GET /missions/{mid}/insights | 机制覆盖、来源归因、待验证想法与可纠正的偏好 |
| GET /missions/{mid} | 单次探索快照，结构见第 4 节 |
| POST /missions/{mid}/actions | 一次一条动作。成功 200 返回 `{"id":"…"}`。可传 `Idempotency-Key` 防止重发 |
| GET /missions/{mid}/report | 可选 `node`、`since`、`until`，返回 `{"markdown":"…"}` |
| GET /tasks/{ident}/context | `{prompt, sent, revision}`。排队任务为预览，执行后保留实际组装的提示。计算作业的 prompt 为空 |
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

创建没有幂等键。超时请先检查任务列表。动作重试要复用同一用户操作的键，同键不同请求返回 409。创建与启动是两个动作。没有常驻 worker 时，手动在本地运行 `./examples/preview worker --background`。可以在已有授权的实验项目使用下列自主模式示例，空白预览策略会拒绝。

```json
{
  "goal": "比较特征路线，并保留可复现的复验结果",
  "mode": "autonomous",
  "providers": ["codex", "claude", "agy"],
  "models": {},
  "strategy": "优先尝试尚未覆盖的机制",
  "ideas_only": false,
  "limits": {"seconds": 3600, "parallel": 3, "turns": 24, "runs": 8, "task_seconds": 600, "gpus": 0}
}
```

`manual` 仅记录，`assisted` 由人或外部 Agent 派发，`autonomous` 由 Lead 继续规划。providers 只能在操作员预授权集合中选择，第一项是默认后端。可选 `gpu_hours` 与 `cost_usd`。CLI 无法保证单次调用的金额上限，所以配置严格费用上限并启用模型会被拒绝。预算调整接受局部 limits 对象，未传字段保留。自然语言偏好不能直接授予权限。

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
{"op":"control","action":"pause"}
{"op":"control","action":"resume"}
```

- `fork` 的 node 是调用方提供的唯一节点 ID，返回的 id 是事件 ID。parent 与 contributions 指向已有节点。revision 可引用父节点的一次已保存执行。只记录贡献不会自动合并代码。
- `dispatch` 返回任务 ID。after 依赖成功完成，inputs 显式选取证据。fresh 不接受继承材料。review 只读。新任务排队不等于已运行。command、target、evaluator 都是本地策略中已登记的名称，网页不能上传任意 shell 命令。
- `idea` 和 `memory` 使用 replaces 指向历史 ID。想法使用 sources 表示灵感来源。偏好默认属于项目。旧条目保留，撤回记忆时提交一条带 replaces 和 withdrawn 的记录。
- 盲评由前端打乱顺序并在选择前隐藏证据信息。winner 是固定候选 ID 或 both、neither、skip。location 是可扩展的 JSON 对象。图片坐标均为 0–1，曲线使用 metric、start、end，文本使用 quote，PDF 使用 page。
- `reply` 回应反馈、决策或消息。回复和实际调整预算是独立操作。阻塞分支恢复时检查 held 队列。消息在后续调用读取，不注入已发送的提示词。
- 已有历史不会因修改目标重算。换协议用新 protocol 的 supersedes。自动评测和人工评价分开。运行文件以该次 output 目录为根。小文件自动快照，大文件用 reference 登记并在读取时比对摘要。

## 4　快照、状态与刷新

看 [example.json](example.json) 可直接获得渲染用数据。mission.spec 是当前配置。tasks 中 kind 为 lead、agent、run。events 按 seq 递增，包含 id、mission、kind、source、created、body。source 可为 human、system、scheduler 或任务 ID。pending 是待处理事件的 ID。memory、ideas 是本次仍有效的记录。mechanisms 为分类计数。usage 是累计用量，reported_usd 为 null 表示未知。comparisons 按协议、评价来源分组，fronts 的数组元素为非支配评分事件 ID。仅完整且满足硬门槛的向量可参与。按事件回查 run、原始值与条件。

| 层级 | 状态及界面语义 |
|---|---|
| 探索 | active 可派发，waiting 等待输入或结果，paused 不再派发，draining 等在途工作结束，finishing 处理已排队的工作，stopping 等待终止，completed 正常完成，stopped 已停止 |
| 任务 | queued 排队，held 暂缓，starting 已领取，running 执行中，stopping 或 killing 终止请求中，done 成功，failed 执行失败，cancelled 已取消，unknown 失联待核查，interrupted 已确认中断 |
| 实验节点 | bet、kept、dead、parked 沿用科研版。作业失败不能直接判为 dead |
| 人类反馈 | working、accepted、deferred、done、resolved 来自后续 reply。保留原消息与处理结果 |

`control` 默认作用于整次探索，可用 task 或 node 限定范围。pause 不终止在途训练，drain 等在途工作完毕，finish 继续处理已排队任务。stop 请求正常退出，emergency 请求强制退出。unknown 不显示成已停止。远程重连用本地 CLI，核实原作业结束后才能用 reconcile 并附 note。不要自动重提交。

事件示例。用带 Authorization 的 fetch 读取 SSE 流，浏览器原生 EventSource 无法设置该请求头。保存最大 seq，断线重连传 after。相同 mission 的连续事件可合并刷新一次。切换项目后清空游标和快照。

```text
id: 17
data: {"seq":17,"id":"result-…","mission":"mission-…","kind":"result"}
```

403 表示项目未授权或 token 不匹配。422 表示请求形状错误。409 表示当前状态不支持、引用缺失、版本变更或超出许可，读取 detail。前端应保留输入并显示具体原因。不要把服务端日志、模型原始输出或令牌复制到错误上报。

## 5　预算、独立采样与模型交接

**预算预览**。调用 `POST /budget/preview`，请求体示例如下。可选的 `mission` 传已有任务 ID，此时仅调整提及的字段。预览不会写入或调度。

```json
{"text":"跑 8 小时，最多 2 张 A100，并发 4 个 Agent，单次 20 分钟，12 次实验，16 GPU-hours"}
```

返回 `limits` 全量值、`changes` 提取出的字段、`deadline` 时间戳、`strict_cost`、未匹配文本 `unparsed` 和问题列表 `warnings`。展示完整有效预算和未匹配内容。解析相对日期采用控制机本地时间。存在冲突、模糊范围或条件式限制时，写入会被拒绝。时长为自任务创建起的总量，“追加两小时”在已有时长上加两小时。定性偏好写入 strategy。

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

- strategies 按 strategy、provider、model、context、perspective 分组。counts 提供 tasks、ideas、mechanisms、nodes、runs、scored、kept、rejected、frontier_scores 的数量。refs 用相同的键给出原始 ID 或机制名。未显式选模型时 model 可为空。
- mechanisms 将统一大小写、空白和字符宽度的标签映射到候选 ID。机制由人或 Agent 判断。组合方案经 sources、replaces、parent、contributions、idea 回溯，单组内去重。不同组的结果可能重叠。对比只表明关联。unexplored 列出尚未分叉或试跑的开放想法。
- preferences 是同项目中明确选择的候选。至少两次胜出且占有效比较过半才展示，保留 evidence、scope 和 provisional。一次性偏好、跳过、两者都行或都不行不计入。纠正使用 `{"op":"feedback","kind":"correction","targets":["feedback-ID"],"text":"这次选择作废"}`。依赖该反馈的临时偏好退出后续检索，原始记录保留。
- `GET /memory?q=小样本&node=branch-a` 以相关度、分支和时间排序。fresh 保持独立，不注入偏好或历史想法。

**模型交接**。以下动作返回新任务 ID。原任务必须属于同一次探索，且已确认退出。原生会话不跨模型传递。已有编辑必须具备有效版本。若探索因错误暂停，提交后还需 resume。换 Lead 时不能另有活动 Lead。

```json
{"op":"handoff","task":"agent-ID","provider":"agy","instruction":"检查现有改动，接着补齐验证"}
```

状态事件还包括 provider_blocked、fallback、handoff、lost、reconnected、recovery 和 cancel_request。handoff 和 recovery 的 previous 与 task 关联旧任务及后续任务。原任务 interrupted 时显示续跑去向。失联保持 unknown，等待 worker 观察原作业或人工核查。设备授权、自动交接编辑和断点协议只能由本地操作员配置。
