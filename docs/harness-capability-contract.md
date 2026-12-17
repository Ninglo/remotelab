# RemoteLab Harness 能力契约

RemoteLab 连接飞书、网页和可替换的 Harness。平台保存工作所需的事实并可靠传递输入和结果。Harness 负责理解任务、规划、选择工具、管理上下文和决定何时回答。

## 职责与验收

| 边界 | 平台负责 | Harness 自主决定 |
| --- | --- | --- |
| 信息供给 | 当前原话、修正、引用、发言人、附件、公告及可追溯的历史入口 | 哪些背景值得展开，如何理解冲突 |
| 运行与交付 | 身份及目标、排队、接续、取消、唤起、去重、回执和失败恢复 | 任务拆解、执行顺序、是否提问和回答内容 |
| 跨 Harness 记忆 | 共用文件和检索入口，保留来源、版本、适用范围和本人确认 | 何时调用记忆、如何使用事实与技能 |
| 可选展示与业务 | 依本人或项目设置提供清单、进度和项目验收记录 | 如何完成工作，何时结束当前对话 |

换用 Harness 时应能找回原交办、最新修正、明确暂停、既有产物、实际操作回执和未决事项。既有原生线程可续接时沿用原生上下文。新线程缺少接收证据时允许补充背景。同一操作不能因为切换而重复投递。平台不承诺迁移模型内部推理。切回已存在的原生线程时，普通对话按执行记录补入近期其他 Harness 的用户输入、已接收的追加和答复摘录。[范围和上限](native-harness-input.md#ownership-and-recovery)适用于升级后记录的轮次。

普通对话没有强制的开工检查、交付自审或项目结束检查。启用的个人或群组设置只在适用输入中提供。关闭时通过规则差量移除旧设置。项目验收仍核对依赖与证据，回答状态问题不改变项目完成度。旧行动手册仅供历史追溯，自动学习和常规检索已停用。

新增机制先说明它提供的外部事实、跨入口能力或用户可见结果。业务流程可以明确启用，界面投影和后台分类不得成为普通对话的完成条件。

## 统一事件契约

| 能力 | RemoteLab 交接物 |
| --- | --- |
| 进展 | `message` 事件中的 `<progress>…</progress>`，或 `messageKind: progress_message` |
| 问题与回复 | `messageKind: user_question` 及原生输入回执 |
| 终答 | 带原生 phase 或终局投影的 assistant `message` |
| 规则注入与恢复 | 受理时的 `ruleContextDelivery` 与不可变 `rule-context/<session-hash>/<snapshot-hash>.json` |
| 记忆 | Session 历史和指针优先的跨 Harness 写回 |
| 计划清单 | `messageKind: todo_list`，仅作执行计划投影 |
| 文件改动 | `file_change`，包含 `filePath`、`changeType` 和可选 diff |
| 产物 | `artifact` 及本地路径和附件元数据 |
| 子 Agent 归属 | 子事件带 `parentToolCallId`，或在归一化前过滤出主时间线 |
| 用量 | `usage` 事件和按 provider turn 的输入、缓存、输出与成本字段 |

子 Agent 的文字、工具和结果不能进入 opening、progress、reply 或 final。主线程的工具调用和结果继续沿原事件路径投影。投影状态是可持久化的，新增字段必须允许旧状态恢复。

飞书 `/agy-c`、`/agy-n`、`/agy-h` 选择 SG 主机登录，同话题延续。切回 `/harness antigravity` 后优先使用个人绑定。每条请求接收时确定账号，提示词和回执只说明账号类型。切换账号时保留话题记录，另起原生对话。

飞书 `/agy-us` 使用 US 客户端的 `result.response` 作为原话题的纯文本终答。运行详情保留公开的中间输出、输入摘要和原生会话 ID。配置与续聊范围见[飞书接入说明](feishu-bot-setup.md#configure-us-antigravity)。

## Harness 支持矩阵

状态取值为 `native`、`remotelab` 或 `missing`，机器可读源文件是 [`chat/harness-capabilities.json`](../chat/harness-capabilities.json)。

| 能力 | Codex | Claude | Pi |
| --- | --- | --- | --- |
| 进展工具 | RemoteLab MCP | RemoteLab MCP | 缺失 |
| 问题与回复 | 原生 App Server | 原生 Claude stream-json | 原生 Pi RPC |
| 规则注入 | RemoteLab | RemoteLab | 原生 |
| 压缩恢复 | RemoteLab SessionStart | RemoteLab Claude SessionStart | 缺失 |
| 计划清单 | 原生 | RemoteLab TodoWrite 映射 | 缺失 |
| 文件改动 | 原生 | RemoteLab 工具映射 | 缺失 |
| 产物 | 原生 | 缺失 | 缺失 |
| 子 Agent 归属 | 原生 | RemoteLab 主线过滤 | 原生 |
| 用量 | 原生 | 原生 | 原生 |

Claude 的批处理和原生路径都接收 `--append-system-prompt`。两条路径都通过 `--mcp-config` 挂载同一 RemoteLab MCP bridge。原生路径还通过 `--settings` 安装 `SessionStart(matcher=compact)` 规则恢复钩子。钩子只接受 transcript 中的原生 user 消息，严格校验 Session 目录和 snapshot digest，读取失败会阻止继续而不会猜测规则。

Claude 和 Pi 当前没有可复用的中途 additionalContext 注入接口。为避免系统代写进展内容，本轮不伪造提醒消息，长任务静默提醒记录为已知差距。阈值和一次性提醒的归一化状态仍由后续接入原生追加上下文机制时补齐。

## 基线与统计口径

基线时间窗从 2026-11-13 起，统计已完成、非 `internalOperation`、`requestId` 以 `feishu:` 开头的 Run。长任务定义为工具调用数至少 15 次。Claude 只统计主线程事件，带 `parent_tool_use_id` 的消息在适配器层过滤。进展是完成前由 `<progress>` 或 `remotelab_progress` 投影的可见 surface。脚本 [`scripts/harness-alignment-report.mjs`](../scripts/harness-alignment-report.mjs) 支持 `--since 2026-11-13`，按 Harness 输出长任务进展率、每 100 次工具调用的进展数、终答前无可见消息比例和最长静默间隔 P50/P90。

2026-11-13 基线记录在本次实现前的独立测量中。Codex 长任务进展率 63%，每 100 次工具调用 2.2 条，超过 10 分钟的 Run 在终答前无可见消息 0%，最长静默中位数/P90 为 6.7/19.9 分钟。Pi 为 53%、1.4 条、7%、10.6/26.3 分钟。Claude 主线程为 18%、0.33 条、43%、30.1/69.4 分钟。新脚本重新跑同一时间窗时，需保留实际输出和运行版本，不能把历史基线当作上线验收。
