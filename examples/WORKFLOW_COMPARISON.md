# 用已有记录对照四种工作流

在 LabTree 源码目录执行。命令读取已启用项目的目标记录，输出 JSON，不启动模型、评测器或训练任务。每组用一个独立目标，保留相同的用户问题与完整预算。

```sh
python -m examples.workflow_comparison --repo "$PROJECT" \
  --skill "$SKILL_GOAL" --native "$NATIVE_GOAL" \
  --single "$SINGLE_GOAL" --mixed "$MIXED_GOAL"
```

| 参数 | 记录 | 核对方式 |
| --- | --- | --- |
| `--skill` | 原生工具加 Skill | 操作者声明所用 Skill，无子任务回执或托管分工 |
| `--native` | 原生工具分工 | 有公开的 `native_result` 回执，没有 LabTree 托管子任务 |
| `--single` | LabTree 同工具分工 | 包含托管子任务，实际使用一种工具 |
| `--mixed` | LabTree 跨工具分工 | 包含托管子任务，实际使用多种工具 |

先看 `problems` 和 `comparable`。问题、预算、分组或任务状态不匹配时，四组不能直接比较。`missing` 标出缺少用量或计时的组。相同预算只说明声明的上限相同，LabTree 无法核实原生工具内部的预算执行情况。

- `timing` 从用户问题落入日志开始，包含排队时间。提交、首条可见正文和最后一项任务结束分别计时。缺少运行时首条正文时间时保留 `null`，不会用最终回执时间替代。
- `tasks`、`native_results` 和 `usage.requests` 分别记录已启动的任务数、自报回执和工具报告的模型请求数。`managed_usage` 单列 LabTree 托管任务用量。只要原生子任务的用量未知，整组总用量就保留未知。
- `usage.cost_usd` 仅汇总工具报告或操作者提供的美元金额，缺失为 `null`。无需按 token 估价。核对实际扣费还需要原始账单。缓存命中量单列，不能再加到输入 token 上。
- `proposals` 是当前提案数。`testable` 仅收录同时写明预测和验证方法的提案，保留出处、验证记录和证据 ID。`verification` 只有在四组都具备同条件、同来源且仍有效的验证或证伪记录时才可比。输出不会给模型打分。

## 原生工具的公开回执

前两项也可传 `@文件名`，例如 `--native @native.json`。只提供愿意公开的结果。示例中的提案和预算用于说明格式，未执行模型调用。

```json
{
  "id": "native-example",
  "provider": "codex",
  "question": "用不超过 20 块积木做一只站得稳的小鸟，提出两种可以分别验证的受力结构。",
  "limits": {"seconds": 3600, "parallel": 2, "runs": 0, "turns": 3, "task_seconds": 900, "gpus": 0, "gpu_hours": null, "cost_usd": null},
  "native_results": [{"id": "r1", "provider": "codex", "text": "建议增大脚距", "evidence": []}],
  "ideas": [{"id": "i1", "mechanism": "脚距", "prediction": "侧倾失稳角增大", "probe": "在同一底板上逐度倾斜"}],
  "includes_children": false,
  "usage": {},
  "submitted_seconds": null,
  "first_text_seconds": null,
  "elapsed_seconds": null
}
```

原生单工具组省略 `native_results`。只有工具提供覆盖全部子任务的汇总时，才填写 `"includes_children": true`。可提供的用量字段为 `requests`、`input_tokens`、`output_tokens`、`cached_input_tokens` 和 `cost_usd`。公开 JSON 的结论一律标记为自报，不能替代有证据的验证记录。

## 核验时间与人工复核

当提案已有同协议、可追溯且仍有效的验证或证伪记录，`timing.first_verified_conclusion_seconds` 记录从提问到首个有效结论的时间。四组验证条件不一致时不作横向比较。计算资源单列在 `managed_compute`，只包含 LabTree 调度的 GPU 秒数和按已配置费率计算的估价。客户端自行运行的任务不计入其中。

如已完成人工复核，为同一命令加 `--audit review.json`。各记录使用原目标 ID 或自报文件的 ID，下面仅示意一条。每次重复工作、错误归因或人工介入以一个对应的公开记录 ID 标记。相同 ID 只记一次，空数组表示已核对且未发现，缺项为未知。四组都复核过的字段才会标记为可比。机制相近、意见不同、正常并行验证均不能直接推断为重复工作。

```json
{"mission-example":{"repeated_work":["agent-example"],"misattributions":[],"human_interventions":["reply-example"]}}
```

## 离线检查

运行 `python -m unittest tests.test_workflow_comparison` 可用临时项目回放四组固定脚本。处理其他固定回放记录时加 `--fixed`，输出会标记为 `fixed_replay` 并关闭各项横向比较。固定脚本只检验记录和计算流程，无法反映模型速度、费用或创造力。
