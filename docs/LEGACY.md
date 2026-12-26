# 旧项目接入

工作台的「打开项目」支持三种选择。使用独立的 `LABTREE_HOME`，放在原项目目录之外。请在旧版停止写入后创建快照，以免导入过程中配置或实验记录发生变化。

| 打开方式 | 结果 |
| --- | --- |
| 自动 | 由当前操作员初始化或已显式启用的项目直接重开。首次接入的旧项目使用只读快照。 |
| 只读快照 | 将实验树保存在 `LABTREE_HOME/views/` 下。可检索和查看，无法修改、启用自主执行或启动同步。 |
| 独立导入 | 在 `LABTREE_HOME/imports/` 下创建可编辑项目。没有执行许可、令牌或运行数据库，后续写入留在副本。 |

最近项目会标注只读快照和独立副本。再次选择同一条记录会打开保存的版本。由只读快照独立导入时，使用快照本身，原目录可以离线。要看更新的记录，请重新指定原目录并创建新快照。

## CLI

以下命令可在独立的临时样例上直接运行。在 alpha 源码目录下执行，所有文件留在临时目录中。

```sh
D=$(mktemp -d)
export LABTREE_HOME="$D/operator"
LT="$PWD/.venv/bin/labtree"
mkdir -p "$D/old/.labtree"
printf 'name: 旧版样例\n' > "$D/old/.labtree/config.yaml"
printf '%s\n' '{"op":"add_node","ts":"2026-01-01","node_id":"v1","payload":{"title":"第一次验证"}}' > "$D/old/.labtree/tree.jsonl"
"$LT" --repo "$D/old" legacy
"$LT" --repo "$D/old" legacy --import
```

两次调用都返回 JSON。用返回的 `path` 作为后续 `--repo` 参数，例如 `labtree --repo "$VIEW" status`。只读项目可用前台 `ui`、`status`、`brief` 和 `search` 等命令。对未接入的原目录执行常规编辑命令会被拒绝。

## 数据范围与版本

只读取 `.labtree/config.yaml` 和 `.labtree/tree.jsonl`。保留节点关系、事件顺序、历史结论、已记录的指标和会话引用、合法的代码与论文提交摘要。项目配置中的探针、同步命令、论文与图表目录、资产链接、实时指标路径、关键文件路径和指标命令都会移除。会话编号仅作为历史记录展示，打开副本不会查询本机其他工具的会话。自由文本仍可能包含私密信息。

源码、外部指标、图表、论文、模型权重、运行日志和历史 `runtime.db` 都不复制。缺少已记录指标时，实时曲线可能为空。只读和导入都拒绝通过符号链接读取配置或实验树，并拒绝将副本写入原项目。快照独立保存在本机，重开不会重新读取原目录。

副本的 `.labtree/legacy.json` 保存 `mode`、原目录 `source`、时间 `created_at` 和 `revision`。版本摘要为原配置字节、一个零字节和原实验树字节拼接后的 SHA-256。该摘要标识导入时的两个文件，不包含外部资源。

## 本机接口

完整版 UI 使用 `POST /api/projects/switch`，请求体如下。省略 `mode` 时自动选择。显式使用 `readonly` 或 `import` 时，每次都创建新的副本。

```json
{"path": "/tmp/example/old", "mode": "readonly"}
```

响应的 `current` 是实际打开的目录。要从已打开的快照独立导入，将其 `current` 作为下一次请求的 `path`，并指定 `"mode": "import"`。`GET /api/state`、`GET /api/projects`、切换响应和项目列表项都提供 `legacy` 字段，普通项目为 `null`。只读项目的编辑请求返回 HTTP 403。

## 管理权限

`LABTREE_HOME/access/` 中的项目身份绑定绝对路径、`.labtree` 的设备号、文件编号和系统可提供的创建时间。目录被替换或迁移后，旧授权不会自动沿用。升级前仅按路径存储的 alpha 许可也需要重新确认。只在确认要原地管理时，用原有本地策略文件重新执行 `autonomy enable --policy PATH`，再用新令牌连接。

快照和独立副本使用不同的页面地址和显示偏好。完整版界面在编辑请求里附带 `GET /api/state` 返回的 `project_id`，请求头为 `X-LabTree-Project`。若其他标签页已切换项目，标识不匹配会返回 409。旧版不带此请求头的本地调用仍按当前项目执行。仅出现在最近项目列表中无法获取写入权限。新建或导入一个可编辑项目也不会自动授权模型或计算任务。

**原地启用会修改原项目。** 既有的本机 `autonomy enable` 会创建运行数据库，并允许后续操作写回该目录。只读快照拒绝该命令。旧项目接入不提供原地迁移、自动备份或恢复验证。需要继续旧版工作时，请选择独立导入，并只对副本配置执行权限。
