# 功能清单与使用说明

状态：盘点初稿，待模块作者补漏确认。核对日期：2026-10-06。

这份清单是供使用和作者补漏的底稿。完整性和负责人尚未经过作者确认，不能称为完整说明书。

本版对照主仓库的界面、主 CLI 分派和相关专题资料。命令下的每个子操作、仓库外脚本、其他实例配置和作者归属尚未全面核对。 2026-10-06增补人员学习与行动手册入口；其余功能沿用原盘点和待作者确认边界，不扩展为全部业务已验收。 2026-10-06增补 Session 开工登记、双向相关检索、人员与公司必要背景读取和人工核验参考建议。隔离状态与原生协议测试不能代替真实模型的全部行为验收。 2026-10-10补充飞书 Web 设置接入，新增条目的维护线索单独标注源码版本；其他功能仍沿用原基线。

本轮源码基线：c914b197be3e84c19cb558786d9cc78c71b06c28。8 组、64 项候选功能；43 个主 CLI 命令已有对应条目，0/8 组收到作者确认。

## 发起工作、接着做和找回历史

会话（Session）是一条持续工作的对话。人在手机、桌面或已接入的聊天工具中说明目标，执行工具在实际机器上做事；之后可以沿原会话继续。

### 网页主题列表、来源标签与自建文件夹

默认分组按系统已有的项目分类，可折叠；自由分组只显示自建文件夹。飞书和网页等来源标签与主题状态分别显示。

入口：网页左侧主题 → 自由分组 → 新建文件夹，可手动选主题或按已有项目收纳。主题行的文件夹图标可移动；一键整理把符合已有规则的主题放入文件夹。

使用条件：默认分组和自建文件夹之间不重复显示主题；置顶与归档保留在默认分组。一键整理不会动已有归属或手动移回默认的主题。自建文件夹按登录人保存在当前浏览器，整理不修改会话、文件和权限。

可以这样说：“新建‘本周交付’文件夹，把几个飞书和网页主题移进去。”

维护线索：[static/chat/session-list-ui.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/session-list-ui.js)、[static/chat/session-surface-ui.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/session-surface-ui.js)、[static/chat/sidebar-ui.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/sidebar-ui.js)、[static/chat/chat-sidebar.css](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/chat-sidebar.css)、[docs/frontend-chat-architecture.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/frontend-chat-architecture.md)、[notes/current/session-first-workflow-surfaces.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/notes/current/session-first-workflow-surfaces.md)。

### 完整上下文与规则恢复

保留完整消息，按消息身份去重，并在原生历史压缩后恢复当前规则。

入口：同一会话正常续聊；上下文来源见专题说明。

使用条件：Codex 原生压缩恢复须支持 SessionStart compact hook；其他执行器保守重发规则。群历史受来源权限限制；超长原文分页读取，链接不算已读。功能验证不代表任务质量提升。

可以这样说：“同事长消息末尾的限制条件保留；换人或规则修改后，压缩恢复采用新规则。”

维护线索：[docs/connector-turn-context.md](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/docs/connector-turn-context.md)、[chat/codex-rule-recovery.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/codex-rule-recovery.mjs)、[chat/source-context-pages.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/source-context-pages.mjs)、[chat/feishu-context-dedup.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/feishu-context-dedup.mjs)、[chat/rule-context.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/rule-context.mjs)、[chat/turn-context-hook.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/turn-context-hook.mjs)、[chat/source-context-prompt.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/source-context-prompt.mjs)、[connectors/feishu/conversation-context.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/connectors/feishu/conversation-context.mjs)、[connectors/feishu/index.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/connectors/feishu/index.mjs)、[scripts/feishu-connector.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/scripts/feishu-connector.mjs)、[connectors/feishu/group-proactivity.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/connectors/feishu/group-proactivity.mjs)、[chat/feishu-context-dedup.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/feishu-context-dedup.mjs)、[chat/native/codex.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/native/codex.mjs)、[docs/harness-capability-contract.md](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/docs/harness-capability-contract.md)、[chat/adapters/claude.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/adapters/claude.mjs)、[chat/adapters/codex.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/adapters/codex.mjs)、[chat/claude-rule-recovery.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/claude-rule-recovery.mjs)、[chat/codex-tool-bridge-config.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/codex-tool-bridge-config.mjs)、[chat/codex-tool-bridge.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/codex-tool-bridge.mjs)、[chat/harness-capabilities.json](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/harness-capabilities.json)、[chat/harness-capabilities.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/harness-capabilities.mjs)、[chat/normalizer.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/normalizer.mjs)、[chat/process-runner.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/process-runner.mjs)、[chat/runner-sidecar.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/runner-sidecar.mjs)、[chat/session-manager.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/chat/session-manager.mjs)、[scripts/harness-alignment-report.mjs](https://github.com/Ninglo/remotelab/blob/171673294ee3d534e84a68689e44611a6d39927e/scripts/harness-alignment-report.mjs)。

### 开工背景、相关工作与参考建议

开工和继续工作时读取必要背景，发现可能重复的工作，并从已完成的成果中寻找可复用方法。个人v5试验允许按需在后台追索资料，命中后为原运行补充参考，空结果不打断主任务。

入口：会话中的相关工作与参考建议；Agent 使用 work context、directory、start、update、suggest 和 people；个人试用使用 work plan 安排独立子 Session。启用隐藏项目目录后，已登记项目群及网页子会话随认知文档取得有时间和状态的检索目录；独立网页话题按需检索项目候选、当前简报和指定项目目录，不自动绑定。 成果送群审阅使用 work delivery，相关反馈回原工作，群主保留解释和讨论责任。

使用条件：项目、消息作者与被提及者分别核对；关联不限制任何一方继续。已有 Session 的参考先经人核验送达，采用另由接收方确认；新 Session 分流先核验具体任务和目的地。公司资料按需读原位置，来源故障与预算跳过有说明。

可以这样说：“核对当前任务的项目和涉及人物，看看有没有人在做同一对象、已有成果或可用方法，再给出有来源的协作建议。”

维护线索：[docs/session-work-awareness.md](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/docs/session-work-awareness.md)、[chat/work-awareness.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/work-awareness.mjs)、[chat/async-context-retrieval.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/async-context-retrieval.mjs)、[chat/prompt-assets/experiments/work-start/v5.md](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/prompt-assets/experiments/work-start/v5.md)、[chat/work-awareness-relevance.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/work-awareness-relevance.mjs)、[chat/work-context-projection.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/work-context-projection.mjs)、[chat/strict-start-check.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/strict-start-check.mjs)、[chat/prompt-assets/experiments/work-start/v2.md](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/prompt-assets/experiments/work-start/v2.md)、[chat/person-message-replies.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/person-message-replies.mjs)、[chat/router-message-reply-settings.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/router-message-reply-settings.mjs)、[lib/message-reply-command.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/lib/message-reply-command.mjs)、[chat/project-work-directory.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/project-work-directory.mjs)、[chat/project-topic-context.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/project-topic-context.mjs)、[chat/router-work-awareness.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/router-work-awareness.mjs)、[lib/work-awareness-command.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/lib/work-awareness-command.mjs)、[chat/topic-memory-context.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/topic-memory-context.mjs)、[chat/project-work-scope.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/project-work-scope.mjs)、[chat/project-memory-runtime.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/project-memory-runtime.mjs)、[chat/necessary-background.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/necessary-background.mjs)、[chat/related-person-context.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/related-person-context.mjs)、[chat/session-manager.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/session-manager.mjs)、[chat/delivery-review.mjs](https://github.com/Ninglo/remotelab/blob/2f1687fc3eca9eaaade53e87fd2b69e6382413f6/chat/delivery-review.mjs)。

Agent 命令入口：`remotelab work`。

### 真实机器上的对话与执行

处理文件、调查问题、修改项目、运行程序，并在原会话继续补充要求。

入口：会话 → 新建会话 → 发送消息。

使用条件：需要可用的执行工具及相应机器权限。浏览器关闭不等于任务停止；执行结果仍需验收。 群主线回复进入新话题时，升级后启动且尚未结束的原生执行会接收话题里的追加消息；停止后不把已绑定的追加消息当作新开工。原执行结束后按正常话题接续，实际群聊体验另行验收。 新运行分别保存控制意图、执行事实和恢复推断；读取状态不推进任务，异步推进与兼容边界见架构说明。 消息索引使用 Node.js 24 内置 SQLite，由独立存储 worker 保持异步接口；首次流式迁移保留只读 JSON 备份，单条查询不随历史总量加载全文件。 事件日志按天保留30天，启动只读当天与前一天；inbox归档保留90天；会议材料、投递及已读回执永久保留。

可以这样说：“把这份表里的重复项清掉，保留原件，给我可下载的新表。”

维护线索：[chat/session-manager.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/chat/session-manager.mjs)、[chat/runner-sidecar.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/chat/runner-sidecar.mjs)、[docs/native-harness-input.md](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/docs/native-harness-input.md)、[docs/external-message-protocol.md](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/docs/external-message-protocol.md)、[chat/feishu-thread-continuation.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/chat/feishu-thread-continuation.mjs)、[chat/native-final-publication.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/chat/native-final-publication.mjs)、[chat/source-deliveries.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/chat/source-deliveries.mjs)、[connectors/feishu/session-flow.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/connectors/feishu/session-flow.mjs)、[lib/connector-turn-flow.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/lib/connector-turn-flow.mjs)、[chat/router.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/chat/router.mjs)、[chat/router-session-main-routes.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/chat/router-session-main-routes.mjs)、[chat/session-meta-store.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/chat/session-meta-store.mjs)、[lib/session-catalog.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/lib/session-catalog.mjs)、[lib/session-activity.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/lib/session-activity.mjs)、[lib/file-lock.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/lib/file-lock.mjs)、[lib/file-lock-broker.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/lib/file-lock-broker.mjs)、[scripts/session-catalog.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/scripts/session-catalog.mjs)、[docs/session-catalog.md](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/docs/session-catalog.md)、[docs/project-architecture.md](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/docs/project-architecture.md)、[chat/request-runtime.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/chat/request-runtime.mjs)、[chat/request-completion.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/chat/request-completion.mjs)、[chat/runs.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/chat/runs.mjs)、[lib/run-state.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/lib/run-state.mjs)、[lib/connector-inbox.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/lib/connector-inbox.mjs)、[connectors/feishu/inbox-failure-alerts.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/connectors/feishu/inbox-failure-alerts.mjs)、[lib/byte-budget-cache.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/lib/byte-budget-cache.mjs)、[chat/fs-utils.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/chat/fs-utils.mjs)、[chat-server.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/chat-server.mjs)、[chat/history.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/chat/history.mjs)、[chat/session-turn-context.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/chat/session-turn-context.mjs)、[docs/engineering-principles.md](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/docs/engineering-principles.md)、[lib/connector-message-index.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/lib/connector-message-index.mjs)、[lib/sqlite-state.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/lib/sqlite-state.mjs)、[lib/sqlite-state-worker.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/lib/sqlite-state-worker.mjs)、[lib/json-record-stream.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/lib/json-record-stream.mjs)、[docs/feishu-bot-setup.md](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/docs/feishu-bot-setup.md)、[lib/feishu-event-log.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/lib/feishu-event-log.mjs)、[lib/durable-records.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/lib/durable-records.mjs)、[scripts/feishu-check.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/scripts/feishu-check.mjs)、[scripts/feishu-ops.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/scripts/feishu-ops.mjs)、[lib/feishu-replay.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/lib/feishu-replay.mjs)、[connectors/feishu/linked-project-context.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/connectors/feishu/linked-project-context.mjs)、[connectors/feishu/quick-participation.mjs](https://github.com/Ninglo/remotelab/blob/0ddae66c9b7fc239234be0b529a1c5deaa14272c/connectors/feishu/quick-participation.mjs)。

### 文件、图片和截图输入

上传样例文件，粘贴截图，让 Agent 结合材料工作。

入口：会话输入框的上传入口或直接粘贴图片。

使用条件：不同执行工具对图片和文件的支持有区别；附件成功上传不等于模型已读取。

可以这样说：“按这张截图检查页面，修好后给我预览。”

维护线索：[static/chat/compose.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/compose.js)、[chat/file-assets.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/file-assets.mjs)、[docs/object-storage-file-assets.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/object-storage-file-assets.md)。

### 语音输入、快捷键和文字整理

把口述转成可编辑的输入草稿，可配置个人热词和快捷键。

入口：会话语音入口；设置 → 连接 → 语音输入。

使用条件：需浏览器麦克风许可及可用识别服务。快捷键只在页面活跃时工作；草稿整理是可选能力。

可以这样说：“配置我的语音输入，并检查识别出的文字再发送。”

维护线索：[static/chat/voice-input.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/voice-input.js)、[static/chat/voice-shortcut.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/voice-shortcut.js)、[static/chat/voice-review.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/voice-review.js)、[chat/voice-doubao-relay.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/voice-doubao-relay.mjs)。

### 会话搜索、筛选、置顶、重命名和分组

在有权访问的会话中找回自己的工作，并按个人视图组织 Space 和 Group。

入口：会话侧栏与会话菜单；设置 → 会话 → 我的视图。

使用条件：普通账号只能访问自己创建的 Session；管理员可访问全部。侧栏“全部会话／我的会话”只筛选当前账号有权访问的范围；普通账号的“全部会话”仍只有自己创建的会话。个人筛选和分组不授予额外权限。

可以这样说：“把这些相关会话放到我的同一个分组里。”

维护线索：[static/chat/sidebar-ui.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/sidebar-ui.js)、[chat/session-person-view.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-person-view.mjs)、[README.zh.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/README.zh.md)、[static/chat/bootstrap-session-catalog.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/bootstrap-session-catalog.js)、[static/chat/i18n.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/i18n.js)、[docs/session-access.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/session-access.md)。

### 归档、自动归档和重新打开

让不活跃的会话退出常用列表，保留历史并能再次继续。

入口：会话菜单；设置 → 会话 → 自动归档。

使用条件：管理员可为整个实例设置闲置时长，最长 90 天，默认关闭。启用后服务启动时检查一次，此后每 24 小时检查一次。只自动归档已完成的普通会话。置顶、有运行或排队任务、关联待执行自动化的会话保持可见。归档保留历史和连接器绑定。侧栏搜索包含已归档会话。网页发言、飞书原话题续聊及已启用的固定目标定时任务可恢复会话。跨话题转交前须先恢复目标。

可以这样说：“把已完成且超过 30 天无活动的会话自动归档。”

维护线索：[docs/session-auto-archive.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/session-auto-archive.md)、[chat/session-auto-archive.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-auto-archive.mjs)。

### 复制会话与分出独立工作

从已有上下文探索另一条路线，或把范围明确的工作交给独立会话。

入口：会话的 Fork 菜单；要求 Agent 新建一个独立工作会话。

使用条件：新会话有自己的执行和交付记录。不同分支后续输入不会自动合并。开启计划分工后，本机 Antigravity 在原对话中自行规划、执行和验证，不能派发子会话。Claude 定方案和验收，内部 Codex 按方案执行。若主轮提前结束，子任务完成后可回原会话验收一次。已取消、已归档或有新任务时不自动恢复。

可以这样说：“保留当前方案，另开一个会话比较第二种实现。”

维护线索：[lib/session-spawn-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/session-spawn-command.mjs)、[chat/planned-execution.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/planned-execution.mjs)、[chat/codex-execution-return.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/codex-execution-return.mjs)、[chat/session-context-compaction.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-context-compaction.mjs)、[chat/native-request-dispatch.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/native-request-dispatch.mjs)、[docs/feishu-bot-setup.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/feishu-bot-setup.md)、[docs/platform-skills/session-delegate.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/platform-skills/session-delegate.md)、[chat/session-manager.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-manager.mjs)。

Agent 命令入口：`remotelab session-spawn`。

### 查看执行过程和历史文件修改

展开工具调用、执行结果和已记录的文件差异，复查当时做了什么。

入口：会话中的过程记录与文件修改条目。

使用条件：文件差异依赖执行工具提供的记录；缺失或失败的记录会保留说明，不能用今天的文件还原旧修改。

可以这样说：“展开这次改动，看看具体改了哪些行。”

维护线索：[static/chat/activity-ui.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/activity-ui.js)、[docs/historical-file-diffs.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/historical-file-diffs.md)。

### 个人运行中输入工具试用

由同一 Harness 按需查看本人输入、合并答复和停止明确指定的当前执行，沿用现有 steer 与投递。

入口：向助手要求开启或关闭；CLI message-replies input-trial on|off|status。

使用条件：默认关闭，仅为已核实本人启用；输入与任务发起人均须匹配。共享历史仍共享，关闭后拒绝新工具调用。真实体验由本人试用验收。

可以这样说：“任务执行中连续问两个问题，先回答已确定的部分，再继续主任务。”

维护线索：[docs/native-harness-input.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/native-harness-input.md)、[chat/inflight-trial.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/inflight-trial.mjs)、[chat/router-inflight-trial.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-inflight-trial.mjs)、[chat/router-control-routes.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-control-routes.mjs)、[chat/router-message-reply-settings.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-message-reply-settings.mjs)、[chat/rule-context.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/rule-context.mjs)、[lib/inflight-trial-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/inflight-trial-command.mjs)、[lib/message-reply-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/message-reply-command.mjs)、[cli.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/cli.js)。

Agent 命令入口：`remotelab input-trial`、`remotelab message-replies`。

### 个人新会话随机对照与夜间评阅

保留随机样本，比较自动背景与按需读取的实际表现。

入口：显式实例实验配置及原生Schedule；普通用户继续新开会话。

使用条件：默认关闭，只覆盖确认的单个Person新会话；自动化不入组，模型评分需校准，不自动决定上线。

可以这样说：“会话固定随机进入A/B，夜间先按初始需求打标签，再凭执行证据评分。”

维护线索：[docs/feature-experiments.md](https://github.com/Ninglo/remotelab/blob/1dfd00b36892c70a0de754efdb88a1d3d1f4c127/docs/feature-experiments.md)、[chat/feature-experiment-store.mjs](https://github.com/Ninglo/remotelab/blob/1dfd00b36892c70a0de754efdb88a1d3d1f4c127/chat/feature-experiment-store.mjs)、[chat/feature-experiment-context.mjs](https://github.com/Ninglo/remotelab/blob/1dfd00b36892c70a0de754efdb88a1d3d1f4c127/chat/feature-experiment-context.mjs)、[automation/feature-experiments/review.mjs](https://github.com/Ninglo/remotelab/blob/1dfd00b36892c70a0de754efdb88a1d3d1f4c127/automation/feature-experiments/review.mjs)、[automation/feature-experiments/runner.mjs](https://github.com/Ninglo/remotelab/blob/1dfd00b36892c70a0de754efdb88a1d3d1f4c127/automation/feature-experiments/runner.mjs)、[automation/feature-experiments/rubric-v1.md](https://github.com/Ninglo/remotelab/blob/1dfd00b36892c70a0de754efdb88a1d3d1f4c127/automation/feature-experiments/rubric-v1.md)。

### 外部原文受控读取与本机审计

对明确授权的固定原文快照逐次核对范围并持久记录，日志失败时不提供内容。

入口：remotelab source-read --file <request.json> --json 或 POST /api/protected-sources/read；实例 protected-sources.json 登记授权。

使用条件：仅覆盖此入口。保留测试阶段的 shell/sudo；独立日志托管暂缓，本机日志不防管理员删改。未登记原文默认拒绝。

可以这样说：“对合成快照验证授权成功、越权拒绝及审计写入失败时不返回内容；真实资料需另核持有人授权。”

维护线索：[docs/protected-source-reading.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/protected-source-reading.md)、[lib/protected-source-read.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/protected-source-read.mjs)、[lib/hr-access-authorization.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/hr-access-authorization.mjs)、[chat/router-protected-sources.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-protected-sources.mjs)、[lib/protected-source-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/protected-source-command.mjs)。

Agent 命令入口：`remotelab source-read`。

### HR 业务角色与授权

从业务服务读取现行角色与资源范围，并按版本核对变更。

入口：remotelab hr-access show

使用条件：部署须配置业务服务，服务根据真实身份核对操作权限。

可以这样说：“查看当前业务角色和来源，核对面试官分配的候选人范围。”

维护线索：[docs/platform-skills/hr-access.md](https://github.com/Ninglo/remotelab/blob/524b75ecf7cf2032b7e5b76d0b1d93063388d2aa/docs/platform-skills/hr-access.md)、[lib/hr-access-command.mjs](https://github.com/Ninglo/remotelab/blob/524b75ecf7cf2032b7e5b76d0b1d93063388d2aa/lib/hr-access-command.mjs)、[lib/hr-policy.mjs](https://github.com/Ninglo/remotelab/blob/524b75ecf7cf2032b7e5b76d0b1d93063388d2aa/lib/hr-policy.mjs)。

Agent 命令入口：`remotelab hr-access`。

### 消息路由与资源访问

核对请求身份、会话和回复目标后，将普通消息交给当前模型理解。

入口：网页、连接器和定时任务共用 Request 入口。

使用条件：文件访问由操作系统控制，飞书和业务资源使用各自的身份与权限。历史检索受会话归属和共享范围约束。

可以这样说：“定时复盘与配置维护进入正常执行流程。浏览器伪造的连接器来源会被拒绝。”

维护线索：[docs/project-architecture.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/project-architecture.md)、[chat/session-manager.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-manager.mjs)、[chat/session-access.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-access.mjs)、[chat/router-session-main-routes.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-session-main-routes.mjs)。

## 选择执行方式、回答问题和核对任务

RemoteLab 提供执行入口、持久记录和结果传输。任务怎么理解、工具怎么用、工作是否完成，仍由所选执行工具（Harness，例如 Codex 或 Claude）判断。

### 执行工具、模型和思考强度选择

为工作选择已接入的执行工具和运行选项。

入口：新会话的工具、模型和思考强度选择器；相关账号设置。

使用条件：选项取决于本实例安装、登录和模型目录。Codex 保留内置、配置和本地模型缓存中的选项。补充最近使用的模型时只查看近 15 天的日志日期目录，最多读 24 份日志各自的末尾 512 KiB。仅出现在更早记录中的自定义模型可能不再自动列出。目录中可见的模型仍需账号具备执行权限。

可以这样说：“用本实例已可用的执行工具处理这个仓库。”

维护线索：[chat/models.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/models.mjs)、[lib/runtime-selection.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/runtime-selection.mjs)、[static/chat/tooling.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/tooling.js)。

### 新会话模型默认值、Auto 与 Quick

为新会话使用实例或个人的默认模型。Auto 按首条消息选档，Quick 使用固定配置。

入口：网页新会话可选 Auto 或 Custom。Auto 路由在设置 → 会话。飞书用 /quick 进入 Quick。

使用条件：实例可为指定人员设置新会话默认模型。用户在会话中的显式选择优先。Auto 分档后可应用实例配置的运行实验。

可以这样说：“新建一个 Quick 会话，解释这段报错。”

维护线索：[lib/jev-auto-router.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/jev-auto-router.mjs)、[chat/runtime-experiments.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/runtime-experiments.mjs)、[chat/session-runtime-selection.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-runtime-selection.mjs)、[chat/session-runtime-defaults.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-runtime-defaults.mjs)、[docs/setup.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/setup.md)、[docs/quick-sessions.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/quick-sessions.md)、[static/chat/auto-routing-settings.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/auto-routing-settings.js)。

Agent 命令入口：`remotelab quick-stats`。

### 标准 Antigravity 服务器登录与飞书公共账号池

网页按当前用户在本实例绑定的 Google 账号列出可用模型。飞书公用账号逐个显示可用状态和 Google 返回的额度。

入口：设置 → 账号 → Google / Antigravity；个人用服务器登录，团队账号在公共账号展开 SG Antigravity · 飞书公用账号。

使用条件：Linux 服务器上的 Antigravity CLI 需支持 agy login --no-browser。飞书 /agy-c、/agy-n、/agy-h 和同话题续聊使用 SG 主机账号。/harness antigravity 优先使用个人绑定，未绑定时使用公用池。主机账号在主机上续签，其他公用账号可由管理员或获授权人员在浏览器新增或续签。只有管理员能移出账号。

可以这样说：“点击「新增公用账号」授权另一个团队 Google 账号，再检查两个账号各自的额度和重置时间；原绑定保留。”

维护线索：[docs/personal-antigravity.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/personal-antigravity.md)、[docs/feishu-bot-setup.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/feishu-bot-setup.md)、[connectors/feishu/runtime-commands.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/runtime-commands.mjs)、[chat/source-runtime-prompts.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/source-runtime-prompts.mjs)、[tests/test-feishu-agy-host.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-feishu-agy-host.mjs)、[chat/antigravity-server-auth.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/antigravity-server-auth.mjs)、[chat/antigravity-public-accounts.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/antigravity-public-accounts.mjs)、[chat/router-antigravity-server-auth.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-antigravity-server-auth.mjs)、[chat/router-control-routes.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-control-routes.mjs)、[chat/models.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/models.mjs)、[chat/antigravity-models.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/antigravity-models.mjs)、[static/chat/tooling.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/tooling.js)、[tests/test-personal-antigravity.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-personal-antigravity.mjs)、[chat/native-request-dispatch.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/native-request-dispatch.mjs)、[chat/router.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router.mjs)、[chat/runner-sidecar.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/runner-sidecar.mjs)、[chat/session-manager.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-manager.mjs)、[static/chat/antigravity-server-auth.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/antigravity-server-auth.js)、[static/chat/model-sources.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/model-sources.js)、[templates/chat.html](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/templates/chat.html)、[tests/test-antigravity-server-auth.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-antigravity-server-auth.mjs)。

### 个人 Google 账号调用 Antigravity

员工在本机登录自己的 Google 账号，用本人的 Antigravity 额度回答 Index 会话。

入口：设置 → 我的 Antigravity → 连接个人 Gemini，按步骤下载和配对。在会话中选择「Antigravity · 个人 Google」。终端授权后，Gemini 可在私人会话按需查询权限内的会话、项目记忆和工作摘要，并引用来源。

使用条件：由实例开关启用。保持本机终端在线。开启日常模式后，可在本人私人网页会话直接发消息，其他请求逐条确认。Google 凭据留在本机，按请求发起人路由，断开后重新配对。

可以这样说：“两名员工各自配对设备后，同时在各自会话发消息，回复分别回到各自会话。”

维护线索：[docs/personal-antigravity.md](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/docs/personal-antigravity.md)、[chat/personal-antigravity.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/chat/personal-antigravity.mjs)、[chat/router-personal-antigravity.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/chat/router-personal-antigravity.mjs)、[chat/personal-antigravity-context.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/chat/personal-antigravity-context.mjs)、[chat/session-log-search.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/chat/session-log-search.mjs)、[chat/session-access.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/chat/session-access.mjs)、[chat/feishu-personal-workspace.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/chat/feishu-personal-workspace.mjs)、[chat/router-session-main-routes.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/chat/router-session-main-routes.mjs)、[chat/runner-personal-antigravity.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/chat/runner-personal-antigravity.mjs)、[chat/models.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/chat/models.mjs)、[chat/router-control-routes.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/chat/router-control-routes.mjs)、[chat/process-runner.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/chat/process-runner.mjs)、[chat/router.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/chat/router.mjs)、[chat/session-manager.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/chat/session-manager.mjs)、[chat/session-state-classifier.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/chat/session-state-classifier.mjs)、[lib/tools.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/lib/tools.mjs)、[scripts/personal-antigravity-device.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/scripts/personal-antigravity-device.mjs)、[scripts/run-with-clean-instance-env.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/scripts/run-with-clean-instance-env.mjs)、[static/chat/bootstrap.js](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/static/chat/bootstrap.js)、[static/chat/compose.js](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/static/chat/compose.js)、[static/chat/init.js](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/static/chat/init.js)、[static/chat/personal-antigravity.js](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/static/chat/personal-antigravity.js)、[static/chat/chat-input.css](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/static/chat/chat-input.css)、[static/chat/tooling.js](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/static/chat/tooling.js)、[templates/chat.html](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/templates/chat.html)、[tests/test-personal-antigravity.mjs](https://github.com/Ninglo/remotelab/blob/cf9ce1b4f96a37fdaafb781c7f5ec647aa684584/tests/test-personal-antigravity.mjs)。

### 个人 Codex 绑定、公共账号优先级与并发配置

个人账号供本人优先使用，确认耗尽后提醒并转公共池；公共池按管理员设置的优先级和并发上限分配，满载时顺延或等待。

入口：管理员在设置 → 账号 → Codex → 公用账号逐项设置并发上限（留空不限）和优先级（数字越小越优先），保存后影响后续分配。具备个人绑定资格的成员在设置 → 账号 → Codex 找到自己的绑定。侧栏不再单列入口。

使用条件：每轮执行先比较优先级，同级优先原账号，再按占用分配；运行中的任务保持原账号。独立后台调用也占名额，同一订阅的重复登录共用上限。满载或冷却进入可取消等待，默认最多十分钟，可按实例配置调整；额度耗尽或登录失效仍明确报错。调低上限等待存量自然结束，不自动调参。个人账号保持本人专用和确认耗尽才转公共的规则。Pi 使用 OpenAI Codex 时复用同一账号池。

可以这样说：“把优先使用的公共账号设为并发3、优先级1，其他账号设为不限、优先级2。”

维护线索：[chat/router-codex-auth-routes.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/router-codex-auth-routes.mjs)、[chat/codex-account-list-auth.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/codex-account-list-auth.mjs)、[chat/pi-pooled-runtime.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/pi-pooled-runtime.mjs)、[lib/codex-accounts.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/lib/codex-accounts.mjs)、[lib/codex-run-slots.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/lib/codex-run-slots.mjs)、[lib/codex-session-routing.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/lib/codex-session-routing.mjs)、[chat/runner-sidecar.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/runner-sidecar.mjs)、[chat/run-projection.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/run-projection.mjs)、[static/chat/settings-ui.js](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/static/chat/settings-ui.js)、[chat/provider-runtime-queue.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/provider-runtime-queue.mjs)、[chat/session-state-classifier.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/session-state-classifier.mjs)、[chat/session-detached-assistant.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/session-detached-assistant.mjs)、[docs/codex-session-routing.md](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/docs/codex-session-routing.md)、[chat/router-claude-auth-routes.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/router-claude-auth-routes.mjs)、[chat/router-pi-auth-routes.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/router-pi-auth-routes.mjs)、[lib/codex-account-ownership.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/lib/codex-account-ownership.mjs)、[chat/personal-codex-auth.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/personal-codex-auth.mjs)、[chat/personal-codex-access.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/personal-codex-access.mjs)、[chat/router-personal-codex-routes.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/router-personal-codex-routes.mjs)、[chat/codex-account-context.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/codex-account-context.mjs)、[chat/personal-codex-notice.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/personal-codex-notice.mjs)、[chat/codex-tool-bridge-config.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/codex-tool-bridge-config.mjs)、[chat/codex-tool-bridge.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/chat/codex-tool-bridge.mjs)、[tests/test-codex-tool-bridge.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/tests/test-codex-tool-bridge.mjs)、[static/chat/personal-codex.js](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/static/chat/personal-codex.js)、[static/chat/personal-codex.css](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/static/chat/personal-codex.css)、[tests/test-personal-codex.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/tests/test-personal-codex.mjs)、[tests/test-http-personal-codex.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/tests/test-http-personal-codex.mjs)、[lib/codex-allocation-wait.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/lib/codex-allocation-wait.mjs)、[tests/test-codex-allocation-limits.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/tests/test-codex-allocation-limits.mjs)、[tests/test-codex-run-slots.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/tests/test-codex-run-slots.mjs)、[tests/test-codex-routing-controls.mjs](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/tests/test-codex-routing-controls.mjs)、[static/chat/chat-sidebar.css](https://github.com/Ninglo/remotelab/blob/64277afac8f8c2966a56eb2aee10088c788ea195/static/chat/chat-sidebar.css)。

### 个人、小组和公用模型来源

绑定人可以把一个模型来源限于本人、名单内成员或对本实例开放。

入口：设置 → 账号 → 供应商；按个人、小组、公用查看，公用默认折叠。新的受管 API 由运维先登记上传者。

使用条件：成员按已验证的 RemoteLab 身份匹配，管理员不自动获得小组权限。小组 Codex 不进入公用账号池；API 来源在新请求、排队启动及运行中追加输入时重新检查。

可以这样说：“在已绑定的 Codex 账号选择小组，勾选成员并确认；继续使用现有公用池的人不用改设置。”

维护线索：[docs/model-source-sharing.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/model-source-sharing.md)、[lib/usage-quota-gate.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/usage-quota-gate.mjs)、[lib/usage-quota-notice.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/usage-quota-notice.mjs)、[tests/test-usage-quota-gate.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-usage-quota-gate.mjs)、[lib/model-source-scope.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/model-source-scope.mjs)、[lib/tools.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/tools.mjs)、[chat/router-control-routes.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-control-routes.mjs)、[chat/router-model-source-routes.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-model-source-routes.mjs)、[chat/native-request-dispatch.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/native-request-dispatch.mjs)、[scripts/register-model-source.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/register-model-source.mjs)、[static/chat/model-sources.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/model-sources.js)、[templates/chat.html](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/templates/chat.html)、[tests/test-http-personal-codex.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-http-personal-codex.mjs)。

### 执行中的提问、追加输入与停止

在工作过程中回答缺失信息、补充约束或要求停止。

入口：原会话输入框、问题控件和停止入口。

使用条件：是否支持运行中直接追加取决于执行工具。网页或飞书的普通回复被执行工具接收后，旧问题结束等待，原卡片不可再提交；不自动选择选项或视作批准。

可以这样说：“保留刚才的目标，把输出语言改成中文。”

维护线索：[docs/native-harness-input.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/native-harness-input.md)、[static/chat/native-question-ui.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/native-question-ui.js)、[chat/native-user-questions.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/native-user-questions.mjs)、[chat/native-host.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/native-host.mjs)、[chat/native-request-dispatch.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/native-request-dispatch.mjs)、[chat/native/codex.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/native/codex.mjs)、[connectors/feishu/native-question-cards.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/native-question-cards.mjs)。

### 任务卡、进度和验收依据

需要分别跟踪和验收多项成果时，显示目标、交付项、验收条件和证据。

入口：已启用的会话任务卡；由 Agent 提交和更新。

使用条件：开启功能只表示允许按需使用，默认直接执行并给最终答复。用户明确要求清单，或至少两项独立成果值得分别跟踪和验收时才建卡；复杂、耗时、使用工具都不是单独的触发理由。一份文档及其核对、一项功能及其测试上线仍算一项交付，补充和修订不另建卡。关闭者不新建清单，已有任务续接原卡。卡片更新或执行结束不证明业务结果通过验收。 重启后从持久化进度增量恢复；飞书已过更新期的具体旧卡停止重试，新任务继续正常投递。

可以这样说：“这项工作列出可验收的交付项，每项完成后附上依据。”

维护线索：[lib/workboard-context.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/workboard-context.mjs)、[chat/message-reply-settings.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/message-reply-settings.mjs)、[lib/workboard-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/workboard-command.mjs)、[lib/workboard-state.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/workboard-state.mjs)、[lib/progress-stream.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/progress-stream.mjs)、[connectors/feishu/group-progress-card.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/group-progress-card.mjs)、[connectors/feishu/progress-policy-actions.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/progress-policy-actions.mjs)、[connectors/feishu/workboard-pilot.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/workboard-pilot.mjs)、[docs/assistant-message-visibility.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/assistant-message-visibility.md)、[chat/adapters/pi.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/adapters/pi.mjs)、[connectors/feishu/workboard-checkpoint.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/workboard-checkpoint.mjs)、[connectors/feishu/workboard-event-reader.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/workboard-event-reader.mjs)、[connectors/feishu/workboard-sync.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/workboard-sync.mjs)、[notes/current/feishu-workboard-pilot.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/notes/current/feishu-workboard-pilot.md)、[docs/external-message-protocol.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/external-message-protocol.md)。

Agent 命令入口：`remotelab workboard`。

### 按项目维护 SOP 与待办

在明确绑定的项目会话中保存核心 SOP、节点依赖、验收依据与继续或等待的决定。

入口：Agent 使用 remotelab project-track；由项目所属会话明确启用。

使用条件：仅在明确启用后提供项目背景和中断记录。项目验收由 project-track 核对依赖和证据。普通回答可在项目未完成时结束。

可以这样说：“沿这个项目已有的 SOP 推进，完成节点后保存验收依据；真正等待时记清依赖和恢复入口。”

维护线索：[docs/project-mainline.md](https://github.com/Ninglo/remotelab/blob/d0288c2dac60131fb41816ea19f25b4df1c4c90b/docs/project-mainline.md)、[lib/project-mainline.mjs](https://github.com/Ninglo/remotelab/blob/d0288c2dac60131fb41816ea19f25b4df1c4c90b/lib/project-mainline.mjs)、[lib/project-sop-source.mjs](https://github.com/Ninglo/remotelab/blob/d0288c2dac60131fb41816ea19f25b4df1c4c90b/lib/project-sop-source.mjs)、[chat/native/codex.mjs](https://github.com/Ninglo/remotelab/blob/d0288c2dac60131fb41816ea19f25b4df1c4c90b/chat/native/codex.mjs)、[chat/runner-sidecar.mjs](https://github.com/Ninglo/remotelab/blob/d0288c2dac60131fb41816ea19f25b4df1c4c90b/chat/runner-sidecar.mjs)。

Agent 命令入口：`remotelab project-track`。

### 会话与执行故障定位

区分未接纳、排队、执行失败、结果生成和外部送达问题。

入口：让 Agent 查原会话的状态和记录；相关调试入口。

使用条件：日志只证明对应阶段。不能用 HTTP 成功、Run 结束或本地文件存在替代结果验收。

可以这样说：“这次回答没到飞书，核对原投递记录后再决定是否重试。”

维护线索：[docs/platform-skills/session-debug.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/platform-skills/session-debug.md)、[docs/session-start-preflight.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/session-start-preflight.md)、[lib/remotelab-api-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/remotelab-api-command.mjs)。

Agent 命令入口：`remotelab api`、`remotelab session-preflight`。

## 自动化、日历和飞书任务

定时执行、日历事件和人的待办各有自己的用途。告诉 Agent 何时做什么、结果回哪里，它再选择相应入口。

### 一次性自动工作

在指定时间或已支持的触发条件下，继续一个范围明确的会话任务。

入口：直接在会话描述；监控器 → 一次性自动化。

使用条件：需要明确目标会话、触发条件和结果去向。支持的条件以当前 Trigger 接口为准。

可以这样说：“明天上午检查这个任务的最新结果，把结论回到这里。”

维护线索：[lib/trigger-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/trigger-command.mjs)、[docs/trigger-control-plane-v0.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/trigger-control-plane-v0.md)。

Agent 命令入口：`remotelab trigger`。

### 重复执行的自动化

按时区和周期执行既有工作，保留每次尝试与结果。

入口：在飞书说明任务与频率，收到卡片后确认启用；专属任务话题持续承接执行和修改。监控器仍保留原任务入口。

使用条件：普通新任务经本人确认、任务话题投递与绑定后才启用，每轮复用同一执行 Session。按有界等待、周期产出和关键监控登记负责人、终点和唤起条件。有界等待按终态或预算结束，周期产出复查逾期暂停，关键监控复查逾期保留脚本并通知备份责任人。新派生任务继承父任务截止和预算。既有任务不作批量迁移。新任务未指定模型时可采用实例默认，不覆盖显式选型。停止取消后续触发并请求结束当前自动化 Run，外部业务作业另按实际控制处理。

可以这样说：“每天九点按这个已验证流程整理资料，结果发到原会话。”

维护线索：[lib/schedule-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/schedule-command.mjs)、[lib/automation-lifecycle.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/automation-lifecycle.mjs)、[lib/automation-script.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/automation-script.mjs)、[lib/remotelab-http-client.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/remotelab-http-client.mjs)、[chat/automation-lineage.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/automation-lineage.mjs)、[scripts/automation-supervision.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/automation-supervision.mjs)、[scripts/plan-schedule-lifecycle-migration.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/plan-schedule-lifecycle-migration.mjs)、[static/chat/task-center.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/task-center.js)、[static/chat/i18n.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/i18n.js)、[templates/chat.html](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/templates/chat.html)、[lib/automation-runtime-default.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/automation-runtime-default.mjs)、[chat-server.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat-server.mjs)、[chat/automation-tasks.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/automation-tasks.mjs)、[chat/monitoring-recovery.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/monitoring-recovery.mjs)、[chat/recurring-schedules.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/recurring-schedules.mjs)、[chat/router-control-routes.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-control-routes.mjs)、[chat/runner-sidecar.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/runner-sidecar.mjs)、[chat/runs.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/runs.mjs)、[chat/session-manager.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-manager.mjs)、[chat/triggers.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/triggers.mjs)、[chat/usage-ledger.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/usage-ledger.mjs)、[chat/automation-confirmations.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/automation-confirmations.mjs)、[chat/router-automation-confirmations.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-automation-confirmations.mjs)、[connectors/feishu/automation-cards.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/automation-cards.mjs)、[automation/monitoring/simulation_capacity.py](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/automation/monitoring/simulation_capacity.py)、[docs/automation-trial.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/automation-trial.md)、[docs/task-center-v1.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/task-center-v1.md)、[docs/trigger-control-plane-v0.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/trigger-control-plane-v0.md)。

Agent 命令入口：`remotelab schedule`。

### 闲时经验复盘（Dreaming）

在空闲和资源条件满足时，分批复盘执行经历，按实例授权做方法小试验，保留候选与后续验证；可将实际启动后的工作摘要投递到指定群。

入口：会话中明确接入范围；监控器 → 自动化 → 记忆流程。

使用条件：实例明确启用；复用条件任务、空闲事件和执行保护。候选不是正式记忆，长期收益需要后续真实任务验证。

可以这样说：“把这个项目的执行经验接入闲时复盘，有新材料且资源允许时处理，保留来源和验证记录。”

维护线索：[automation/dreaming/store.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/automation/dreaming/store.mjs)、[automation/dreaming/runner.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/automation/dreaming/runner.mjs)、[automation/dreaming/delivery.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/automation/dreaming/delivery.mjs)、[docs/dreaming-automation.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/dreaming-automation.md)。

### 浏览、暂停和复查自动化

查看常规、一次性和已停止任务，进入源讨论或执行会话查运行、失败和结果去向。选定自动化的执行会话集中在自动化收纳夹。

入口：监控器的自动化列表与任务详情。

使用条件：它保存的是平台自动工作。项目任务、外部评测状态或人的待办仍在各自系统维护。

可以这样说：“列出最近失败的自动化，解释失败阶段和已有结果。”

维护线索：[static/chat/task-center.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/task-center.js)、[static/chat/automation-overview.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/automation-overview.js)、[chat/automation-flows.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/automation-flows.mjs)、[chat/session-runtime-selection.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-runtime-selection.mjs)、[docs/task-center-v1.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/task-center-v1.md)、[chat/automation-tasks.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/automation-tasks.mjs)、[lib/session-collection.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/session-collection.mjs)、[static/chat/bootstrap-session-catalog.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/bootstrap-session-catalog.js)。

### 日历事件和订阅提醒

把明确的时间安排写入实例日历源，再通过支持的日历客户端订阅。

入口：在会话说安排；由 Agent 使用 agenda；需要时打开订阅辅助页。

使用条件：日历提醒由订阅客户端执行，刷新时机取决于客户端；写入日历不等于启动定时 AI 工作。

可以这样说：“明天下午三点到四点开会，提前半小时提醒，给我日历订阅入口。”

维护线索：[lib/agenda-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/agenda-command.mjs)、[docs/platform-skills/calendar-write.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/platform-skills/calendar-write.md)。

Agent 命令入口：`remotelab agenda`。

### 飞书任务

人的待办统一保存在飞书任务中。

入口：在会话中说明要记录的待办，由 Agent 使用现有飞书任务能力。

使用条件：需要对应飞书身份及资源权限；RemoteLab 自建个人待办已移除，旧记录保留为归档。任务登记不等于执行完成。

可以这样说：“帮我在飞书创建本周论文阅读任务，并把来源对话放入描述。”

维护线索：[docs/platform-skills/feishu-tasks.md](https://github.com/Ninglo/remotelab/blob/c20124a67b31eee0387d7ba2815720eaeaee24e2/docs/platform-skills/feishu-tasks.md)。

### 自动化对话试用

在创建时确定输入输出、成本说明和故障处理，观察真实运行并在失败后转 Agent 修复或人工处理。

入口：飞书原话题中用自然语言交办；Agent 整理任务定义和文字回执。原独立网页入口已撤下。

使用条件：当前试用对话输出 SOP；后台状态机已验证，飞书自动结果和预警投递尚未接入。旧自动化不迁移；成本仅告知，周度审查另议。

可以这样说：“在原话题交代任务并查看创建回执；需要人处理时，直接回复必要信息。”

维护线索：[docs/automation-trial.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/automation-trial.md)、[automation/trial/model.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/automation/trial/model.mjs)、[automation/trial/store.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/automation/trial/store.mjs)、[automation/trial/engine.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/automation/trial/engine.mjs)、[automation/trial/runtime.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/automation/trial/runtime.mjs)、[automation/trial/service.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/automation/trial/service.mjs)、[automation/trial/routes.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/automation/trial/routes.mjs)、[automation/trial/server.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/automation/trial/server.mjs)、[static/automation-trial/index.html](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/automation-trial/index.html)、[static/automation-trial/app.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/automation-trial/app.js)、[static/automation-trial/style.css](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/automation-trial/style.css)。

## 飞书、邮件、外部接入和研究资料

连接器把外部输入接到会话，并将结果送回原位置。已安装的方法和已完成授权是两件事，需要按当前身份、资源和实例检查。

### 飞书群、话题与会话控制

从飞书发起工作。新会话单独发送会话链接、执行工具、模型和思考强度，关闭开场白也能收到。回答、问题、附件和进度留在原话题，超长回复以完整 Markdown 文件交付。

入口：已接入的飞书 Bot；按该群规则发消息；/status、/model 等命令；/claude 正文选择 Claude Code（Opus 5.5 high），当前会话保留模型选择。/claude fast 正文让 Claude 本轮直接执行和验证，禁止派发子会话。

使用条件：在原生话题群新发 /compare 问题，默认模型在原帖汇总，GPT、Claude、Gemini 各自在新话题独立回答。发起人回原帖发 /summary 更新总结。该命令仅用于同题比较。新输入撤回主动分流，通用并行分工由独立 parallelWork 个人开关及已登记群范围启用。旧开关只读兼容为并行选择，已接受请求保留原快照。明确交接仍须核对人类指令、目标与真实回执。群接入、参与规则、来源权限和命令范围按 Bot 配置核对。个人执行试用只在登记的人与群生效：明确要求多项并行时创建独立子 Session；Agent 额外建议拆分则异步征询，原任务继续。混入其他话题的内容先辨归属。不能把试用行为推广到所有群。 误发内容先查询已登记群的少量候选，跨群任务须本人确认完整转交预览后才发送；原作者、附件、接收回执和结果回传一并保留。讨论转开工独立使用已登记 projectLinks 和 active 参与状态，由本人原生问题卡确认后在对应干活群建话题，实际送达绑定后才启动；不依赖个人分流试点，也不启用通用自动分流。普通群及其回复话题支持主动参与、旁听、暂停；原生话题群默认按人类输入直接续接。普通群和原生话题群均可单独设为 mention_required，每条消息都须直接 @ 当前机器人，未点名的讨论不会触发模型或自动带入后续对话。主动模式允许有依据的人对人问答补充。已有话题沿实际投递来源承接执行中及结束后的追加，不混入其他话题。表情从配置候选中自选，可不选或撤销，迟到的快速反馈不覆盖撤销。 Session 创建与续接按统一契约：主线、私聊和话题先查绑定，完成或重启不换会话，使用工具本身不要求拆分。正常输入只提交一次，快速反馈读取已接收的 Request；反馈失败不阻断执行，重试保留原会话、正文和回复位置。

可以这样说：“在当前话题继续刚才的工作，把结果也回到这里。”

维护线索：[docs/platform-skills/feishu-cli.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/platform-skills/feishu-cli.md)、[docs/feishu-bot-setup.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/feishu-bot-setup.md)、[docs/session-work-awareness.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/session-work-awareness.md)、[docs/feishu-daily-report-memory.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/feishu-daily-report-memory.md)、[chat/session-entry-notification.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-entry-notification.mjs)、[chat/reply-publication.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/reply-publication.mjs)、[lib/session-navigation.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/session-navigation.mjs)、[chat/ambient-feishu-reply.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/ambient-feishu-reply.mjs)、[chat/feishu-reply-placement-feedback.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/feishu-reply-placement-feedback.mjs)、[chat/group-routing.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/group-routing.mjs)、[chat/group-sync-presentation.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/group-sync-presentation.mjs)、[chat/work-execution-plans.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/work-execution-plans.mjs)、[chat/feishu-comparison.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/feishu-comparison.mjs)、[chat/session-api-shapes.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-api-shapes.mjs)、[chat/turn-context-hook.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/turn-context-hook.mjs)、[chat/work-kickoff.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/work-kickoff.mjs)、[chat/source-deliveries.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/source-deliveries.mjs)、[chat/work-execution-prompt.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/work-execution-prompt.mjs)、[lib/work-awareness-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/work-awareness-command.mjs)、[lib/group-routing-pilot.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/group-routing-pilot.mjs)、[chat/session-observations.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-observations.mjs)、[connectors/feishu/index.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/index.mjs)、[connectors/feishu/command-parser.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/command-parser.mjs)、[connectors/feishu/runtime-commands.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/runtime-commands.mjs)、[connectors/feishu/math-renderer.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/math-renderer.mjs)、[connectors/feishu/reply-attachments.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/reply-attachments.mjs)、[connectors/feishu/group-settings.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/group-settings.mjs)、[connectors/feishu/participation-state.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/participation-state.mjs)、[connectors/feishu/card-startup.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/card-startup.mjs)、[connectors/feishu/demo-stage-cards.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/demo-stage-cards.mjs)、[connectors/feishu/quick-participation.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/quick-participation.mjs)、[connectors/feishu/private-conversations.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/private-conversations.mjs)、[connectors/feishu/guest-qa.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/guest-qa.mjs)、[chat/session-log-search.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-log-search.mjs)、[docs/platform-skills/sg-codex-content.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/platform-skills/sg-codex-content.md)、[chat/sg-codex-content-search.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/sg-codex-content-search.mjs)、[chat/sg-codex-references.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/sg-codex-references.mjs)、[lib/sg-codex-content-store.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/sg-codex-content-store.mjs)、[scripts/sg-codex-content.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/sg-codex-content.mjs)、[scripts/sg-codex-content-reader.py](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/sg-codex-content-reader.py)、[scripts/sg-codex-directory/sync-sg-codex.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/sg-codex-directory/sync-sg-codex.mjs)、[scripts/sg-codex-directory/assignment-lease.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/sg-codex-directory/assignment-lease.mjs)、[scripts/sg-codex-directory/import-bound-refs.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/sg-codex-directory/import-bound-refs.mjs)、[chat/source-runtime-prompts.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/source-runtime-prompts.mjs)、[connectors/feishu/read-reactions.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/read-reactions.mjs)、[connectors/feishu/table-card.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/table-card.mjs)、[scripts/feishu-connector.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/feishu-connector.mjs)、[chat/work-routing-discovery.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/work-routing-discovery.mjs)、[chat/router-work-awareness.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-work-awareness.mjs)、[chat/feishu-response.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/feishu-response.mjs)、[chat/feishu-response-publication.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/feishu-response-publication.mjs)、[lib/feishu-response-decision.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/feishu-response-decision.mjs)、[notes/current/core-domain-contract.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/notes/current/core-domain-contract.md)、[notes/current/session-conversations.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/notes/current/session-conversations.md)、[chat/parallel-work-policy.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/parallel-work-policy.mjs)、[chat/parallel-display-trial.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/parallel-display-trial.mjs)、[chat/message-routing-policy.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/message-routing-policy.mjs)、[connectors/feishu/recruiting-workflow.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/recruiting-workflow.mjs)、[connectors/feishu/restricted-access.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/restricted-access.mjs)、[connectors/feishu/interview-scorecard.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/interview-scorecard.mjs)、[connectors/feishu/delivery-access.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/delivery-access.mjs)、[connectors/feishu/automation-delivery-access.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/automation-delivery-access.mjs)、[docs/external-message-protocol.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/external-message-protocol.md)、[docs/automation-trial.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/automation-trial.md)。

### 飞书文档和办公操作

在授权范围内读取或维护文档、知识库、消息、日历、任务和多维表格。

入口：在会话说清具体资源和操作；Agent 按现行飞书方法选择入口。

使用条件：固定 Bot 动作只是其中一部分；其他操作需对应 CLI/Skill。应用 scope、用户授权和资源访问权分别检查。 已登记的个人授权可在正常 CLI 入口核对本人当前请求、会话和文字代发范围；基础兜底不隔离同系统账号或 sudo，也不启动后台代回。

可以这样说：“读取这篇文档，在原件补充结论并保留现有评论。”

维护线索：[lib/feishu-action-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/feishu-action-command.mjs)、[docs/platform-skills/feishu-cli.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/platform-skills/feishu-cli.md)、[lib/lark-personal-guard.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/lark-personal-guard.mjs)、[scripts/lark-cli.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/lark-cli.mjs)。

Agent 命令入口：`remotelab feishu`。

### 飞书项目入口、讨论上下文与文档评论

读取已登记的项目资料和自动化，带入绑定讨论上下文，或从原文档评论继续工作。

入口：已配置群的 /project；已绑定项目对话；Bot 自有文档的评论；文档评论内直接 @ Bot。

使用条件：项目资料沿登记范围读取。同一 Bot 对每份飞书 Docx 最多固定绑定一个 Session；停用保留目标，不能换绑。只有明确 @ 机器人的那条评论或回复才触发处理，已绑定文档和同串追问也一样。Bot 自有文档默认复用创建会话；同一文档跨评论串复用固定会话，结果回各自原评论。只读原评论串，不扫描整篇文档的评论。 群置顶卡仅在展示内容或操作变化时维护，过期且确需更新才换卡并迁移置顶；对话卡不后台刷新或到期续发，主动使用时读取当前来源。置顶依据已确认的托管回执，客户端外部取消置顶的自动感知尚未接通。

可以这样说：“查看这个已登记项目的资料和任务，并在原文档评论回复。”

维护线索：[docs/feishu-project-links.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/feishu-project-links.md)、[docs/feishu-document-bindings.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/feishu-document-bindings.md)、[docs/connector-turn-context.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/connector-turn-context.md)、[connectors/feishu/project-surface.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/project-surface.mjs)、[connectors/feishu/card-renewal.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/card-renewal.mjs)、[connectors/feishu/project-card.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/project-card.mjs)、[connectors/feishu/comment-flow.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/comment-flow.mjs)、[connectors/feishu/document-bindings.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/document-bindings.mjs)、[connectors/feishu/created-document-bindings.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/created-document-bindings.mjs)、[scripts/feishu-document-bindings.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/feishu-document-bindings.mjs)、[scripts/feishu-connector.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/feishu-connector.mjs)、[lib/feishu-document-creation.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/feishu-document-creation.mjs)、[lib/user-shell-env.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/user-shell-env.mjs)、[scripts/lark-cli.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/lark-cli.mjs)、[chat/session-conversations.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-conversations.mjs)、[connectors/feishu/linked-project-context.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/linked-project-context.mjs)、[connectors/feishu/project-member-sync.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/project-member-sync.mjs)。

### Agent 邮箱与 Gmail

使用 Agent 邮箱接收与回复邮件，或操作当前已绑定的 Gmail。

入口：在会话指定邮箱目标；mail 或 gmail；设置中的相关授权入口。

使用条件：两种邮箱身份不同，需单独确认绑定和发送授权。收到邮件、进入会话和回复送达各有记录。

可以这样说：“查看我的已绑定邮箱中这封邮件，先整理需要回复的事实。”

维护线索：[lib/agent-mail-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/agent-mail-command.mjs)、[lib/gmail-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/gmail-command.mjs)、[docs/cloudflare-email-worker.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/cloudflare-email-worker.md)。

Agent 命令入口：`remotelab mail`、`remotelab gmail`。

### 绑定的连接器动作和其他消息接入

发现当前绑定的动作，接入符合消息协议的外部服务；部分实例有微信等入口。

入口：设置 → 连接；让 Agent 先列出当前实例已绑定的能力。

使用条件：代码或能力目录里有适配器，不证明本实例已经绑定，也不证明可以向任意联系人发送。

可以这样说：“先列出这个实例已绑定的连接器，以及能做的具体操作。”

维护线索：[lib/connector-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/connector-command.mjs)、[docs/external-message-protocol.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/external-message-protocol.md)、[scripts/wechat-connector.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/wechat-connector.mjs)。

Agent 命令入口：`remotelab connector`。

### 具身前沿资料查询与内部研究协作

检索已收录的研究材料、版本和来源；有员工身份时可进入授权的内部文档与讨论。

入口：具身前沿追踪的现有网站与研究查询入口；对应研究 Skill。

使用条件：需工作台语料和相应身份配置。公共研究查询不提供内部材料，也不代表训练或评测的实时状态。

可以这样说：“查与这个方法相关的已收录材料，给出原始来源和适用条件。”

维护线索：[docs/qianyan-research-access.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/qianyan-research-access.md)、[docs/qianyan-internal-collaboration.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/qianyan-internal-collaboration.md)、[knowledge/qianyan.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/knowledge/qianyan.mjs)。

### 会后原文自动进入指定群

按实例配置的会议来源收取会后全文，保存成功与失败来源，并交给指定群的现有分析流程。

入口：实例 Connector 的 meeting-ingest-policy.json；状态与恢复使用 feishu-meeting-ingest 脚本。

使用条件：默认停用。需已有会议发现、明确目标群与增量起点。来源群或发起人模式核对原生群成员关系或精确发起人。已登记的固定日程系列可按单目标绑定核对精确实例与当前群成员关系；未命中时可先查 Bot 主日历，日程不可见或无权查看时，可按同一次日程依序查一个或多个指定成员的主日历（支持按成员隔离 CLI 配置目录与 profile）。默认用 Bot 身份，使用成员本人身份须另有本人授权并核对账号。确认日程邀请了 Bot 当前所在的群后，仍交付到原目标群。旧参与模式沿用实例已有配置。统一索引、一体式纪要用户全文读取与现有日报补收分别显式配置。来源未核实前不读取正文，分析完成以最终回执为准。会议数据永久保留，启动仅恢复未完成标记与任务，历史材料按 ID 读取。启用会议摘要格式后，群主线在完整转写登记、分析实际送达或收到匹配的飞书产物事件时补入口，原生文档限时补查不覆盖妙记、独立总结与拟行动。话题内合并为一条图文最终回复。旧布局部署前通过同一 Connector 维护入口迁移。

可以这样说：“会议结束后取回可读逐字稿，向授权录音群投递原链接，随后在同一话题提供独立总结和待人工确认的拟行动。”

维护线索：[docs/feishu-meeting-observer.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/feishu-meeting-observer.md)、[connectors/feishu/meeting-observer.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/meeting-observer.mjs)、[connectors/feishu/meeting-ingest.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/meeting-ingest.mjs)、[connectors/feishu/meeting-intake.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/meeting-intake.mjs)、[connectors/feishu/meeting-scope.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/meeting-scope.mjs)、[connectors/feishu/meeting-calendar-scope.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/meeting-calendar-scope.mjs)、[connectors/feishu/meeting-materials.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/meeting-materials.mjs)、[scripts/feishu-meeting-ingest.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/feishu-meeting-ingest.mjs)、[scripts/feishu-connector.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/feishu-connector.mjs)、[connectors/feishu/meeting-digest.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/meeting-digest.mjs)、[connectors/feishu/meeting-digest-intake.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/meeting-digest-intake.mjs)、[connectors/feishu/index.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/index.mjs)、[connectors/feishu/reply-attachments.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/reply-attachments.mjs)、[chat/native-final-publication.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/native-final-publication.mjs)、[chat/session-manager.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-manager.mjs)、[lib/conversation-target.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/conversation-target.mjs)、[lib/reply-deliveries.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/reply-deliveries.mjs)。

## 下载、分享、网页和预览

需要编辑或分享的结果，应有可打开的文件或链接。会话回答、结果文件、公开网页和需要登录的预览分别交付。

### 结果文件与附件下载

把本机生成的表格、图片、压缩包等变成会话内可下载的附件。

入口：要求 Agent 交付文件；会话附件或结果文件入口。

使用条件：Agent 需要显式发布结果，并核对附件可取。只说一个机器路径不构成交付。

可以这样说：“给我导出的 CSV，直接在会话里下载。”

维护线索：[lib/assistant-message-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/assistant-message-command.mjs)、[chat/file-assets.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/file-assets.mjs)、[docs/object-storage-file-assets.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/object-storage-file-assets.md)。

Agent 命令入口：`remotelab assistant-message`。

### 只读会话分享快照

把选定内容冻结为独立只读分享，方便别人查看当时的结果。

入口：会话的分享入口。

使用条件：只有创建者和管理员能发布会话快照。普通 Session 链接不授予访问权；明确发布的只读快照按公开分享规则访问，不随之后工作自动更新。

可以这样说：“为这次结果生成只读分享，先核对会公开哪些内容。”

维护线索：[chat/shares.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/shares.mjs)、[README.zh.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/README.zh.md)。

### 静态网页发布

发布报告、图表、演示和说明页，给出稳定可访问的链接。

入口：要求 Agent 发布已有静态文件；publish static。

使用条件：已配置员工登录时，新站默认公司员工可访问，创建人为负责人，管理员字段预留；显式公开发布与既有公开站保留公开访问。登录与内容可读分别验收。INDX 实例可启用回环只读身份读取本实例托管的员工静态发布。

可以这样说：“把这份可公开报告发布成网页，给我可直接打开的链接。”

维护线索：[lib/static-publish-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/static-publish-command.mjs)、[docs/platform-skills/stable-static-publish.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/platform-skills/stable-static-publish.md)、[lib/site-publication-policy.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/site-publication-policy.mjs)、[chat/employee-static-access.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/employee-static-access.mjs)、[chat/indx-site-reader.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/indx-site-reader.mjs)、[chat/static-content-type.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/static-content-type.mjs)、[chat/api-request-log.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/api-request-log.mjs)、[chat-server.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat-server.mjs)、[lib/config.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/config.mjs)、[lib/indx-site-reader.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/indx-site-reader.mjs)、[scripts/remotelab-read-own-static-site.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/remotelab-read-own-static-site.mjs)、[tests/test-indx-site-reader.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-indx-site-reader.mjs)、[docs/employee-site-login.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/employee-site-login.md)。

Agent 命令入口：`remotelab publish`。

### 本地服务预览与端口暴露

让动态页面复用站点认证与稳定入口，按登记路径开放提交；经审核的员工预览可由负责人发出一次性访客邀请。

入口：用 preview 发布本地服务；站点明确启用后，负责人可从项目总站进入访客邀请管理。

使用条件：员工预览由入口统一认证，服务只监听 loopback；已有 Basic Auth 保持不变。受邀身份只限选中的站点，可即时撤销。

可以这样说：“把这个已经运行的本地预览接到当前实例的认证入口。”

维护线索：[chat/preview-proxy.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/preview-proxy.mjs)、[chat/preview-guests.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/preview-guests.mjs)、[lib/preview-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/preview-command.mjs)、[lib/preview-guest-store.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/preview-guest-store.mjs)、[lib/sqlite-state-worker.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/sqlite-state-worker.mjs)、[static/preview-guests.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/preview-guests.js)、[static/preview-guests.css](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/preview-guests.css)、[tests/test-preview-guests.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-preview-guests.mjs)、[docs/platform-skills/guest-port-expose.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/platform-skills/guest-port-expose.md)、[docs/employee-site-login.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/employee-site-login.md)。

Agent 命令入口：`remotelab preview`。

### 网站统一员工登录

内部站点复用飞书员工登录，控制台可按实例启用员工自动注册。

入口：沿托管网站入口接入；员工网站统一入口走 /site-login；配置 sso.issuerOrigin 后已登记独立域名和新托管产物复用跨域登录；控制台直接在原登录卡片完成飞书确认，启用注册后自动登记本人并返回原 Session 链接。公司 SSO 由已登记的网关完成登录和回调。

使用条件：复用有效网页登录、员工和旧前沿身份；控制台默认仅映射已有账号；启用 workbenchRegistration 后，符合条件的员工明确使用飞书登录即可自动注册普通账号，无需另填账号名、身份码或密码。可按实例将飞书任务与控制台（含已有登录）限制为指定通讯录部门的直属成员和单独登记的已核实员工，不收紧员工网站访问。会话仍按本人隔离，无权链接提供进入自己工作区的入口。旧 Basic 可映射原站服务端凭据，首次飞书进入无需旧密码；私人账号保留原人员与角色，原凭据调用继续有效；公开入口保持原访问方式。公司 SSO 暂停；主动退出暂停控制台自动重入，其他网站登录保留。

可以这样说：“发布一个内部网站，公司员工均可访问，由本次创建人负责。”

维护线索：[lib/employee-site-identity.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/employee-site-identity.mjs)、[lib/employee-site-gateway.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/employee-site-gateway.mjs)、[lib/managed-site-identity.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/managed-site-identity.mjs)、[knowledge/qianyan-identity.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/knowledge/qianyan-identity.mjs)、[chat/employee-site-auth.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/employee-site-auth.mjs)、[chat/router-qianyan-internal-routes.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-qianyan-internal-routes.mjs)、[chat/router-site-login.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-site-login.mjs)、[chat/site-login-sso.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/site-login-sso.mjs)、[tests/test-site-login-sso.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-site-login-sso.mjs)、[templates/site-login.html](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/templates/site-login.html)、[static/site-login.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/site-login.js)、[docs/employee-site-login.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/employee-site-login.md)、[docs/architecture-atlas/employee-login-demo.html](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/architecture-atlas/employee-login-demo.html)、[examples/employee-site-login/README.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/examples/employee-site-login/README.md)、[chat/workbench-site-login.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/workbench-site-login.mjs)、[lib/workbench-admission.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/workbench-admission.mjs)、[tests/test-workbench-departments.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-workbench-departments.mjs)、[lib/legacy-site-login.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/legacy-site-login.mjs)、[lib/preview-upstream-auth.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/preview-upstream-auth.mjs)、[tests/test-site-login-migration.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-site-login-migration.mjs)、[tests/test-static-asset-routing.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-static-asset-routing.mjs)、[chat/router.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router.mjs)、[chat/preview-proxy.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/preview-proxy.mjs)、[lib/preview-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/preview-command.mjs)、[tests/test-workbench-site-login.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-workbench-site-login.mjs)、[tests/test-workbench-registration.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-workbench-registration.mjs)、[templates/session-access-denied.html](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/templates/session-access-denied.html)、[tests/test-workbench-login-browser.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-workbench-login-browser.mjs)、[templates/login.html](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/templates/login.html)、[static/chat/i18n.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/i18n.js)、[tests/test-legacy-site-login.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-legacy-site-login.mjs)、[chat/employee-host-proxy.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/employee-host-proxy.mjs)、[chat/site-identity-html.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/site-identity-html.mjs)、[static/site-identity.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/site-identity.js)、[static/site-identity.css](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/site-identity.css)、[chat/router-site-directory.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-site-directory.mjs)、[chat/router-monitoring-preview.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-monitoring-preview.mjs)、[tests/test-employee-host-proxy.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-employee-host-proxy.mjs)。

### 项目总站与网站登记

自动汇总已发布网站与资源，补充维护信息并导出迁移清单。

入口：员工登录后打开 /sites；新发布自动收录，其他实例或外部网站手动登记。

使用条件：目录覆盖当前实例；缺失创建人和源码不猜填。登记修改不改变原站权限或部署，导出清单不含凭据且不执行迁移。

可以这样说：“收整大家发布的网站，登记项目、维护联系人和源码部署位置。”

维护线索：[lib/site-directory.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/site-directory.mjs)、[chat/router-site-directory.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-site-directory.mjs)、[static/site-directory.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/site-directory.js)、[static/site-directory.css](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/site-directory.css)、[templates/site-directory.html](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/templates/site-directory.html)、[docs/site-directory.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/site-directory.md)。

### 网站行为回收

将已核用户的网站访问和显式操作回收到独立账本，按站点汇总。

入口：员工网站与总站自动加载同源脚本；通过原控制台鉴权查询 /api/site-usage/summary。

使用条件：服务端确定身份与登记站点。旧 Basic 需有该人的原站映射；公开兼容站仅采集已登录员工。CSP 连接仅增同源采集接口的精确路径，原脚本策略保留；匿名不补归属。网站事件不改变控制台原有统计分母。

可以这样说：“查看员工网站的去重访问人数、访问批次和明确标记的打开、下载、预览动作。”

维护线索：[chat/router-site-usage.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-site-usage.mjs)、[chat/site-usage-html.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/site-usage-html.mjs)、[static/site-usage.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/site-usage.js)、[docs/site-usage.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/site-usage.md)、[tests/test-site-usage.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-site-usage.mjs)、[tests/test-site-usage-html.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/tests/test-site-usage-html.mjs)。

## 本地助手、浏览器和设备

这些能力有额外的机器、设备或服务条件。先查绑定，再做真实的输入和结果验收。

### 会话绑定的本地助手

把另一台本地机器允许的能力连接到当前会话。

入口：让 Agent 检查 local-bridge 状态，再按绑定流程连接。

使用条件：需要安装、配对和明确授权。状态里没有绑定时，不具备那台机器的操作能力。

可以这样说：“检查当前会话有没有连接到我的本地助手。”

维护线索：[lib/local-bridge-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/local-bridge-command.mjs)、[chat/local-bridge-session.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/local-bridge-session.mjs)。

Agent 命令入口：`remotelab local-bridge`。

### 可操作的图形浏览器桌面

通过实例的认证网页进入持久浏览器，完成人只能亲自完成的登录或验证。

入口：已配置实例的 /browser/；让 Agent 核对入口。

使用条件：需要本地 noVNC 等桌面服务和实例配置。仅有工作台使用权限的管理员可进入。打开桌面不等于目标网站已登录成功。

可以这样说：“打开这个实例的浏览器桌面，让我完成网站验证。”

维护线索：[docs/browser-desktop.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/browser-desktop.md)、[chat/browser-desktop-proxy.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/browser-desktop-proxy.mjs)。

### 硬件讨论录音

将明确绑定的音源和按键用于独立开始、结束录音，再把保存的音频提交处理。

入口：由 Agent 配置 recording；已绑定的接收器和小键盘。

使用条件：需设备许可、音源、频道、按键和接收会话配置。保存音频不等于转写、分析或外部交付完成。

可以这样说：“核对录音设备和交付位置，再配置这台机器的录音入口。”

维护线索：[lib/recording-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/recording-command.mjs)、[lib/recording/intake-policy.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/recording/intake-policy.mjs)、[docs/platform-skills/hardware-recording.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/platform-skills/hardware-recording.md)。

Agent 命令入口：`remotelab recording`。

### 显示设备、主题与关联内容

通过已有显示服务管理配对设备、内容和预览。

入口：已配置实例的显示设置与设备端。

使用条件：需要显示 sidecar 和真实设备绑定。副屏、工牌和其他硬件的能力不能互相替代；本次未做物理验收。

可以这样说：“检查已配对显示设备，说明现在能展示哪些内容。”

维护线索：[chat/router-display-routes.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-display-routes.mjs)、[static/chat/display-settings.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/display-settings.js)、[display/README.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/display/README.md)、[display/USER_GUIDE.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/display/USER_GUIDE.md)。

## 人员、记忆和界面设置

人员身份用于区分发言人和个人视图；记忆让后续工作能找到已有资料。身份、资料存在和本轮实际读取各需核对。

### 人员与登录方式管理

添加人员档案、管理登录方式，并关联已核外部身份。

入口：设置 → 人员；管理员授权专页 /admin/session-administrators。

使用条件：普通账号只访问自己创建的 Session；管理员可访问全部；变更须现任管理员本人网页登录、重新验密、确认目标用户名并填写审计理由。聊天、Bearer／服务 Token、通用凭据和身份迁移不能代办或绕过，最后一名管理员不可撤销。历史未知归属及系统群主线由管理员处理，服务认证继续承接连接器和后台执行。新外部身份不按显示名或用户名自动合并，已有身份映射保留；飞书登录仍需开通过的控制台账号。

可以这样说：“检查我的网页与飞书身份是否对应同一个人员档案。”

维护线索：[lib/auth-config.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/auth-config.mjs)、[lib/auth.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/auth.mjs)、[chat/session-access.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-access.mjs)、[chat/session-attachment-access.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-attachment-access.mjs)、[docs/session-access.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/session-access.md)、[templates/chat.html](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/templates/chat.html)、[README.zh.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/README.zh.md)、[chat/router-administrator-routes.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-administrator-routes.mjs)、[templates/session-administrators.html](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/templates/session-administrators.html)。

Agent 命令入口：`remotelab generate-token`、`remotelab set-password`。

### 项目、个人与公司资料接续

让新工作沿入口查已有项目认识、个人偏好和背景资料，必要时维护原来源。已启用的实例还能保留本人确认的协作习惯。行动手册仅供查阅历史。 项目可有父子层级，上层可不绑定群；已有群卡展示项目归属与读取层级。

入口：同一说明项目的记忆章；已配置的启动和项目指针；直接告诉 Agent 应保留什么。检查和修订入口为 memory，操作说明见 docs/memory-learning.md。 网页设置 → 个人记忆：启停、按需查看本人条目、确认、修改和删除；飞书新候选保留独立确认卡。

使用条件：路径指针不等于正文已读取。个人偏好、共同规则、项目事实和候选记录有不同维护位置与生效范围。新学习默认关闭，按实例明确列出的 Person 试用；未确认候选与本人偏好分开维护。 个人对话试点覆盖本人网页及飞书输入，群主线仅对已启用的真实发言人复用记忆评审。 经实例明确启用后，新发现适用群先一般了解，重点观测才作为分析来源；暂停与排除保留。 单人Skill提炼试点由实例私有配置限定本人，复用原生确认；草稿仅本人试用，未开放公共按钮。 个人正文不常驻注入，仅按任务查询已确认条目；删除停止后续使用并保留审计。跨话题补证据沿原卡确认，私下修订不回投旧群卡。个人学习与共享方法写入分设名单。

可以这样说：“接着这个项目做，先核对现有主账和最新决定。”

维护线索：[docs/memory-architecture/README.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/memory-architecture/README.md)、[chat/project-memory-runtime.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/project-memory-runtime.mjs)、[chat/person-memory-context.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/person-memory-context.mjs)、[chat/memory-learning.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/memory-learning.mjs)、[chat/handbook-store.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/handbook-store.mjs)、[lib/memory-learning-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/memory-learning-command.mjs)、[chat/memory-abstraction.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/memory-abstraction.mjs)、[docs/memory-learning.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/memory-learning.md)、[chat/personal-memory-settings.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/personal-memory-settings.mjs)、[chat/personal-memory-conversation.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/personal-memory-conversation.mjs)、[chat/memory-review-cards.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/memory-review-cards.mjs)、[connectors/feishu/memory-review-cards.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/memory-review-cards.mjs)、[chat/router-personal-memory-settings.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-personal-memory-settings.mjs)、[static/chat/personal-memory-settings.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/personal-memory-settings.js)、[lib/memory-learning-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/memory-learning-command.mjs)、[chat/turn-context-hook.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/turn-context-hook.mjs)、[chat/session-manager.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-manager.mjs)、[docs/feishu-project-links.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/feishu-project-links.md)、[lib/project-reading.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/project-reading.mjs)、[connectors/feishu/group-configuration.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/group-configuration.mjs)、[connectors/feishu/group-configuration-card.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/group-configuration-card.mjs)、[scripts/project-reading-sync.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/project-reading-sync.mjs)、[scripts/project-reading-directory.py](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/project-reading-directory.py)、[connectors/feishu/project-group-cards.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/connectors/feishu/project-group-cards.mjs)、[chat/skill-extraction-trial.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/skill-extraction-trial.mjs)、[docs/skill-extraction-trial.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/skill-extraction-trial.md)、[docs/skill-extraction-trial/SKILL.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/skill-extraction-trial/SKILL.md)、[docs/skill-extraction-trial/evaluation.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/skill-extraction-trial/evaluation.md)、[chat/personal-memory-review.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/personal-memory-review.mjs)、[chat/session-memory-writeback.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-memory-writeback.mjs)、[chat/request-completion.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/request-completion.mjs)、[lib/file-lock.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/file-lock.mjs)。

Agent 命令入口：`remotelab memory`。

### 语言、主题、思考显示与会话开场设置

调整阅读语言、已提供主题和过程展开方式，以及会话默认视图。

入口：设置 → 常规／会话。设置按钮可再次点击关闭，页内也有关闭按钮；会话链接默认打开聊天，显式 tab=settings 链接才直接打开设置。

使用条件：不同选项可能属于浏览器、个人或共享实例；以设置说明为准。额外主题的指标展示需相应后端数据。

可以这样说：“把界面语言设成中文，并收起默认展开的过程内容。”

维护线索：[templates/chat.html](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/templates/chat.html)、[static/chat/settings-ui.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/settings-ui.js)、[static/chat/instance-settings.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/instance-settings.js)、[static/chat/bootstrap.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/bootstrap.js)、[static/chat/bootstrap-session-catalog.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/bootstrap-session-catalog.js)、[static/chat/compose.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/compose.js)、[static/chat/i18n.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/i18n.js)、[docs/frontend-chat-architecture.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/frontend-chat-architecture.md)。

### 飞书私聊个人设置与 Web 页面显示

在飞书设置主题、字体、阅读、宠物，以及个人回复展示、开工检查、多项工作并行和当前对话模型。

入口：机器人私聊底部菜单“我的设置”／“使用说明”，或发送同名文字；Web 插件 → 设置 → 页面显示／消息设置，首次连接本人账号。

使用条件：私聊入口由连接器 personalSettings.enabled 显式向所有获准用户开放；未开启时沿用 openIds 试用名单。首次进入和首次普通消息共用欢迎去重，新用户按本人身份建卡；个人记忆仍沿原试点条件且对话记忆默认关闭。显示偏好保存在当前浏览器；消息选项共用服务器上的本人配置，后续新工作生效。主动分流已撤回；旧设置仅兼容保留并行选择。多项工作并行在登记群对全员默认开启，保留个人关闭选择；群卡不再显示并行试用说明、名单或按钮；模型只改变已关联飞书对话的后续消息，Quick 固定。代码、部署、安装与本人实际使用分别核验。 Mac 原生 r13 在消息分组侧栏显示逐项测试标注和底部设置版本；新增已读同步须本人明确连接，回执仅确认已观察的结果，新结果仍待读。 交付前自检默认关闭，本人主动开启后由当前 Harness 在交付前核对验收条件、实际产物及链接／附件；当前运行与中途补充保留原设置，不启动独立后台续跑。 本人或本群任一开启即适用一次；所有群默认关闭，已接纳工作保留原策略，其他群及后台任务不继承。

可以这样说：“保留首条回复，收起全部进展，同时开启开工严格检查和多项工作并行。”

维护线索：[docs/feishu-web-settings.md](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/docs/feishu-web-settings.md)、[connectors/feishu/personal-routing-card.mjs](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/connectors/feishu/personal-routing-card.mjs)、[lib/usage-setting-schema.mjs](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/lib/usage-setting-schema.mjs)、[static/chat/i18n.js](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/static/chat/i18n.js)、[connectors/feishu/personal-settings-card.mjs](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/connectors/feishu/personal-settings-card.mjs)、[scripts/feishu-connector.mjs](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/scripts/feishu-connector.mjs)、[chat/feishu-web-settings.mjs](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/chat/feishu-web-settings.mjs)、[chat/router-feishu-web-settings.mjs](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/chat/router-feishu-web-settings.mjs)、[chat/person-message-replies.mjs](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/chat/person-message-replies.mjs)、[lib/message-reply-command.mjs](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/lib/message-reply-command.mjs)、[docs/feishu-web-topics.md](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/docs/feishu-web-topics.md)、[scripts/feishu-native/INSTALL.zh-CN.md](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/scripts/feishu-native/INSTALL.zh-CN.md)、[chat/delivery-self-review.mjs](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/chat/delivery-self-review.mjs)、[chat/prompt-assets/experiments/delivery-self-review/v1.md](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/chat/prompt-assets/experiments/delivery-self-review/v1.md)、[chat/message-reply-settings.mjs](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/chat/message-reply-settings.mjs)、[chat/router-message-reply-settings.mjs](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/chat/router-message-reply-settings.mjs)、[static/chat/message-reply-settings.js](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/static/chat/message-reply-settings.js)、[static/chat/message-reply-model.js](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/static/chat/message-reply-model.js)、[docs/session-work-awareness.md](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/docs/session-work-awareness.md)、[connectors/feishu/group-configuration.mjs](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/connectors/feishu/group-configuration.mjs)、[connectors/feishu/group-configuration-card.mjs](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/connectors/feishu/group-configuration-card.mjs)、[connectors/feishu/group-settings.mjs](https://github.com/Ninglo/remotelab/blob/37bac01af5f68241ee6c01be1eb582406371d0d0/connectors/feishu/group-settings.mjs)。

Agent 命令入口：`remotelab message-replies`。

### 飞书 Web 话题状态与版本更新

在普通插件显示真实running、标题与摘要，并看见实际加载版本，减少后续手动更新。

入口：已安装的1.2及后续插件 → 设置 → 连接状态同步，本人登录并核对姓名。

使用条件：只读当前列表中已核实对应的Bot-2群话题；账号切换清除旧显示，断线标记未同步。Mac后台检查确认版本、校验文件后由插件自动应用；首次升级仍需刷新旧插件。源码、部署、安装和本人使用分别核对。

可以这样说：“正在执行的话题立即显示running，结束后跟随真实状态变化；插件设置入口常驻显示v1.2.0。”

维护线索：[docs/feishu-web-topics.md](https://github.com/Ninglo/remotelab/blob/453bb5e5adc3407bc31580235900ab3cf7417d19/docs/feishu-web-topics.md)、[chat/feishu-web-topics.mjs](https://github.com/Ninglo/remotelab/blob/453bb5e5adc3407bc31580235900ab3cf7417d19/chat/feishu-web-topics.mjs)、[chat/feishu-native-topic-ids.mjs](https://github.com/Ninglo/remotelab/blob/453bb5e5adc3407bc31580235900ab3cf7417d19/chat/feishu-native-topic-ids.mjs)、[chat/feishu-web-group-boards.mjs](https://github.com/Ninglo/remotelab/blob/453bb5e5adc3407bc31580235900ab3cf7417d19/chat/feishu-web-group-boards.mjs)、[chat/feishu-web-topic-text.mjs](https://github.com/Ninglo/remotelab/blob/453bb5e5adc3407bc31580235900ab3cf7417d19/chat/feishu-web-topic-text.mjs)、[chat/router-feishu-web-topics.mjs](https://github.com/Ninglo/remotelab/blob/453bb5e5adc3407bc31580235900ab3cf7417d19/chat/router-feishu-web-topics.mjs)、[chat/feishu-web-settings.mjs](https://github.com/Ninglo/remotelab/blob/453bb5e5adc3407bc31580235900ab3cf7417d19/chat/feishu-web-settings.mjs)。

### 安装到桌面与浏览器通知

在支持的手机或桌面环境安装网页应用，并接收已启用的浏览器通知。

入口：设置 → 此设备 → 安装／浏览器通知。

使用条件：需要浏览器和操作系统支持及通知许可；装到桌面不改变底层服务是否在线。

可以这样说：“给我这个设备的安装步骤，并检查是否支持通知。”

维护线索：[templates/mobile-install.html](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/templates/mobile-install.html)、[chat/push.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/push.mjs)、[static/chat/notifications.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/notifications.js)。

## 监控、部署和开发协作

监控器提供当前实例的运行信息；部署和开发操作则由维护 Agent 按实际权限完成。观察到问题、收到告警、完成修复和业务恢复是不同结果。

### 近期报错

统一记录已接入的系统报错，同类 24 小时内独立发生第 3 次通知原监控群并附 Agent 原因分析和修改建议。

入口：监管中心 → 总览 → 效果下方的「近期报错」，展开直接看每次的北京时间和脱敏报错首行。

使用条件：实例维护者显式启用，按原管理员范围读取；同一请求重试不重复计算升级次数。未覆盖来源单列；证据不足不推群，能共享的实际报错和对应会话跳转随告警提供，原会话照常鉴权。分析 Agent 不执行命令或自动修复。

可以这样说：“连续三次独立投递失败，监控群收到报错和修改建议；总览可展开核对每条时间和原文。”

维护线索：[docs/monitoring.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/monitoring.md)、[chat/recent-error-service-source.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/recent-error-service-source.mjs)、[chat/recent-error-alerts.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/recent-error-alerts.mjs)、[lib/recent-error-digest.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/recent-error-digest.mjs)、[chat/prompt-review-model.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/prompt-review-model.mjs)、[chat/router-recent-errors.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-recent-errors.mjs)、[chat/session-access.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-access.mjs)、[chat/recurring-schedules.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/recurring-schedules.mjs)、[chat/source-deliveries.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/source-deliveries.mjs)、[chat/triggers.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/triggers.mjs)、[lib/automation-execution-policy.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/automation-execution-policy.mjs)、[lib/connector-inbox.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/connector-inbox.mjs)、[lib/recent-errors-store.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/recent-errors-store.mjs)、[lib/recent-errors.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/recent-errors.mjs)、[lib/sqlite-state-worker.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/sqlite-state-worker.mjs)、[scripts/feishu-connector.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/feishu-connector.mjs)、[static/chat/recent-errors.css](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/recent-errors.css)、[static/chat/recent-errors.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/recent-errors.js)。

### 监控器的总览与自动化列表

依次查看 Session、基础资源、API。总览显示 Session 均值、名称与异常指标，按群或发起人查看数量；磁盘圆盘、账户进度与近 7 天 Session／上下文／Token 曲线展示真实样本，缺失留空；完整明细按需展开。 对本实例可取回的历史及增量提交文本做Luna风险审阅，展示覆盖缺口、失败、脱敏证据及实际调用消耗。

入口：设置 → 监控器，默认总览。Prompt安全入口：监控器 → Prompt 安全（?tab=tasks&monitor=security）。实例启用独立监管站时仍转至配置站点；自动化管理与补审保留原入口。配置问题处理入口后，同一人对同一分析项重复点击‘去解决’会复用原 Session。

使用条件：需要实例登录。Session 与资源分别加载，失败明确显示；未知归属和样本缺口保留。页面统计按需读取并缓存，不触发操作；可单独启用会话准备／启动异常巡检，复用现有观察器、私信原卡更新，具体条件见监管说明。账号、磁盘、服务与 API 属于实例共享资源。 Prompt审阅需显式启用、已登录Codex账号与Pi；不覆盖未留存的Harness内部请求，不自动修改提示或整改。 独立展示由实例配置启用，默认保持原界面；跳转不传递凭据，来源采集与权限继续沿用原后端。 处理按钮要求本人登录；公共站通过可信窗口交接，不开放匿名执行。冻结分析需先复核现状，重大业务处置仍按原授权。 可选功能观察默认关闭，按明确配置的人群从首次生效输入起跟踪一周；启用输入、原生接收、Agent回执、证据引用和阶段Token分开统计，未知保留缺口。 普通会话响应按原始入站来源剔除群主线与未知；群参与区保留处理、文字／表情回执、合并覆盖及数据缺口，群主线消耗复用原账本。独立监管站需配套部署统计分区，源码更新不等于页面已上线。 组织知识库另有默认关闭的本人按需试点：短入口、正文读取、版本和用量自动留痕，效果由原任务附证据回报；关联整轮Token与净增代价分开，公开仅聚合。 知识库可按原本人试点选择混合检索＋重排，直接返回带来源的原文片段，模型与索引驻留本地；冷启动、正文返回与热检索分别计量，旧输入保留原策略。

可以这样说：“查看本实例的紧急问题和覆盖缺口，给我最新观测时间。”

维护线索：[docs/monitoring.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/monitoring.md)、[static/chat/monitoring.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/monitoring.js)、[static/chat/monitoring-prompt-risks.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/monitoring-prompt-risks.js)、[static/chat/monitoring-prompt-risks.css](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/monitoring-prompt-risks.css)、[static/chat/agent-monitor-dashboard.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/agent-monitor-dashboard.js)、[static/chat/agent-monitor-dashboard.css](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/agent-monitor-dashboard.css)、[chat/monitoring.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/monitoring.mjs)、[chat/router-organization-work.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-organization-work.mjs)、[chat/pool-monitor.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/pool-monitor.mjs)、[chat/service-incidents.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/service-incidents.mjs)、[chat/runtime-health.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/runtime-health.mjs)、[chat/cache-release.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/cache-release.mjs)、[chat/monitoring-sessions-client.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/monitoring-sessions-client.mjs)、[chat/monitoring-sessions-worker.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/monitoring-sessions-worker.mjs)、[chat/ws-clients.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/ws-clients.mjs)、[chat-server.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat-server.mjs)、[chat/monitoring-recovery.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/monitoring-recovery.mjs)、[chat/monitoring-triage.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/monitoring-triage.mjs)、[chat/disk-maintenance.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/disk-maintenance.mjs)、[chat/monitoring-alerts.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/monitoring-alerts.mjs)、[chat/monitoring-alert-message.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/monitoring-alert-message.mjs)、[lib/alert-card-history.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/alert-card-history.mjs)、[lib/alert-notification-policy.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/alert-notification-policy.mjs)、[lib/metric-alert-bundle.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/metric-alert-bundle.mjs)、[lib/alert-evidence-image.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/alert-evidence-image.mjs)、[lib/monitoring-actions.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/monitoring-actions.mjs)、[lib/codex-account-status.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/codex-account-status.mjs)、[lib/codex-accounts.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/codex-accounts.mjs)、[chat/usage-ledger.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/usage-ledger.mjs)、[static/chat/compose.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/compose.js)、[chat/router-control-routes.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-control-routes.mjs)、[chat/monitoring-sessions.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/monitoring-sessions.mjs)、[chat/monitoring-dashboard.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/monitoring-dashboard.mjs)、[chat/response-timing.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/response-timing.mjs)、[lib/response-time-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/response-time-command.mjs)、[chat/session-diagnostics.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-diagnostics.mjs)、[lib/session-diagnosis.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/session-diagnosis.mjs)、[lib/metric-diagnosis.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/metric-diagnosis.mjs)、[chat/monitoring-trust.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/monitoring-trust.mjs)、[scripts/session-diagnose.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/session-diagnose.mjs)、[chat/codex-session-metrics.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/codex-session-metrics.mjs)、[chat/usage-ledger.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/usage-ledger.mjs)、[chat/usage-ledger-corrections.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/usage-ledger-corrections.mjs)、[scripts/repair-codex-usage-attribution.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/repair-codex-usage-attribution.mjs)、[static/chat/monitoring-sessions.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/monitoring-sessions.js)、[chat/session-manager.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-manager.mjs)、[templates/chat.html](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/templates/chat.html)、[static/monitoring-live/index.html](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/monitoring-live/index.html)、[lib/monitoring-policy.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/monitoring-policy.mjs)、[scripts/monitoring-diagnose.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/monitoring-diagnose.mjs)、[lib/feishu-api-health.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/feishu-api-health.mjs)、[chat/automation-tasks.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/automation-tasks.mjs)、[chat/context-query-monitoring.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/context-query-monitoring.mjs)、[chat/context-rule-monitoring.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/context-rule-monitoring.mjs)、[chat/context-query-ledger-reader.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/context-query-ledger-reader.mjs)、[chat/usage-events.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/usage-events.mjs)、[chat/router-work-awareness.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-work-awareness.mjs)、[lib/memory-learning-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/memory-learning-command.mjs)、[docs/connector-turn-context.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/connector-turn-context.md)、[chat/prompt-review.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/prompt-review.mjs)、[chat/prompt-review-sources.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/prompt-review-sources.mjs)、[lib/prompt-review-store.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/prompt-review-store.mjs)、[chat/prompt-review-policy.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/prompt-review-policy.mjs)、[chat/prompt-review-model.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/prompt-review-model.mjs)、[scripts/prompt-review.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/prompt-review.mjs)、[chat/session-state-classifier.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-state-classifier.mjs)、[chat/session-detached-assistant.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/session-detached-assistant.mjs)、[chat/monitoring-portal.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/monitoring-portal.mjs)、[chat/router.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router.mjs)、[static/chat/settings-ui.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/settings-ui.js)、[chat/monitoring-resolution.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/monitoring-resolution.mjs)、[chat/router-monitoring-preview.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-monitoring-preview.mjs)、[static/chat/monitoring-resolve.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/monitoring-resolve.js)、[chat/feature-observation.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/feature-observation.mjs)、[chat/router-feature-observation.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-feature-observation.mjs)、[lib/feature-observation-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/feature-observation-command.mjs)、[chat/native/codex.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/native/codex.mjs)、[chat/monitoring-message-origin.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/monitoring-message-origin.mjs)、[chat/monitoring-groups.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/monitoring-groups.mjs)、[integrations/agent-monitor/supervision-partition.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/integrations/agent-monitor/supervision-partition.mjs)、[integrations/agent-monitor/contract.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/integrations/agent-monitor/contract.mjs)、[integrations/agent-monitor/README.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/integrations/agent-monitor/README.md)、[chat/knowledge-pilot.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/knowledge-pilot.mjs)、[chat/router-knowledge-pilot.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-knowledge-pilot.mjs)、[lib/knowledge-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/knowledge-command.mjs)、[chat/knowledge-retrieval.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/knowledge-retrieval.mjs)、[knowledge/hybrid-worker.py](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/knowledge/hybrid-worker.py)、[knowledge/requirements.txt](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/knowledge/requirements.txt)、[chat/disk-growth.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/disk-growth.mjs)。

Agent 命令入口：`remotelab usage-summary`、`remotelab response-time`、`remotelab feature-observation`、`remotelab knowledge`。

### 项目进展、案例与反馈

按项目、子项目查看真实案例和反馈；数量可直接点开，原话、已核修改与下一步建议分别展示。无反馈案例仍保留。

入口：监控器 → 项目进展；先选大项目，再打开子项目卡片，切换进展与下一步、案例或反馈。使用统计按需读取。

使用条件：需要实例登录和已配置的审阅材料。明确关联原事项的建议可展开确认内容，再由本人点击确认开工；使用原会话消息入口，重复请求去重。预览、保存反馈、建议本身不启动工作，执行进度仍以原事项为准。

可以这样说：“打开某个案例，查看相关反馈与实际修改，再确认接续一项尚未完成的建议。”

维护线索：[docs/project-feedback.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/project-feedback.md)、[chat/project-feedback.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/project-feedback.mjs)、[chat/project-feedback-activity.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/project-feedback-activity.mjs)、[chat/router-project-feedback-routes.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/chat/router-project-feedback-routes.mjs)、[static/chat/project-feedback.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/project-feedback.js)、[static/chat/task-center.css](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/static/chat/task-center.css)。

### 独立告警、日报来源与获授权的失败恢复

在明确配置后观察重要问题，保留告警和恢复记录，并把日常情况归入既有日报。

入口：由维护 Agent 配置现有监控 observer 与日报流程。

使用条件：页面可打开不代表告警或自动恢复已启用。恢复需额外授权与配置；发送成功也不等于故障已修复。 群发现与分层采集复用原巡检轮次，一般了解默认限量读取、不进入项目分析；获授权的人员待办扩展可复用完整消息与旧话题，按原作者、负责人和下一步生成不同视图；日报披露实际覆盖，配置不等于已完成读取。

可以这样说：“检查现有监控是否启用告警与恢复，说明范围和真实记录。”

维护线索：[docs/monitoring.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/monitoring.md)、[scripts/monitoring-alerts.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/monitoring-alerts.mjs)、[scripts/monitoring-report.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/monitoring-report.mjs)、[lib/monitoring-snapshot.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/monitoring-snapshot.mjs)、[scripts/project-inspection-plan.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/project-inspection-plan.mjs)、[scripts/check-todo-coverage.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/check-todo-coverage.mjs)、[docs/feishu-project-links.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/feishu-project-links.md)、[scripts/project-overview-collect.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/project-overview-collect.mjs)、[docs/todo-judgment.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/todo-judgment.md)、[scripts/project-todo-collect.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/project-todo-collect.mjs)、[scripts/project-todo-judge.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/scripts/project-todo-judge.mjs)。

### 个人 GitHub 工作目录与身份核对

为实际人员准备可追溯的仓库工作目录，核对 remote、分支和提交身份。

入口：向 Agent 给出仓库与当前人员；github-workspace。

使用条件：共享机器登录不能替代真实请求者身份。私有仓库与推送仍需要相应访问权。

可以这样说：“为我准备这个仓库的工作目录，先核对身份、远端和已有改动。”

维护线索：[lib/github-workspace-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/github-workspace-command.mjs)、[docs/shared-host-github-accounts.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/shared-host-github-accounts.md)。

Agent 命令入口：`remotelab github-workspace`。

### 安装、运行、升级与实例健康检查

配置宿主机和服务，启动或重启已有实例，检查配置与版本。

入口：把目标实例、机器和已有条件交给维护 Agent；现行 setup 与实例工厂说明。

使用条件：部署操作有自己的权限和验收。旧状态升级可能需要专门转换；源码提交不证明活跃服务已经加载。

可以这样说：“检查这个实例的版本和健康状态，按现行流程处理必要的升级。”

维护线索：[docs/setup.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/setup.md)、[docs/request-state-upgrade.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/request-state-upgrade.md)、[docs/instance-factory-v1.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/instance-factory-v1.md)、[cli.js](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/cli.js)。

Agent 命令入口：`remotelab setup`、`remotelab start`、`remotelab stop`、`remotelab restart`、`remotelab chat`、`remotelab upgrade-state`、`remotelab provision-host`、`remotelab bootstrap-host`、`remotelab install-profile`、`remotelab validate-profile`、`remotelab service-access`。

### 隔离的 guest 实例

在同机创建和管理拥有独立运行环境的实例，并按受控方式暴露已有服务。

入口：由部署 Agent 使用 guest-instance。

使用条件：这是实例层的运行隔离，不是同一实例内的个人会话权限。需宿主机管理权限与明确目标。

可以这样说：“先检查本机条件，再为指定用途准备独立实例。”

维护线索：[lib/guest-instance-command.mjs](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/lib/guest-instance-command.mjs)、[docs/instance-factory-v1.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/instance-factory-v1.md)、[docs/platform-skills/guest-port-expose.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/platform-skills/guest-port-expose.md)。

Agent 命令入口：`remotelab guest-instance`。

### 可选的产品跟踪与 GitHub 分诊

复用仓库中的专项脚本，将来源更新或开发故障带回既有工作流程。

入口：对应专项文档和脚本，由维护 Agent 先检查是否已经配置。

使用条件：这些是可选流程，未逐一核对本实例启用状态。旧脚本存在不证明它仍在定时运行。 RemoteLab 的 GitHub Actions CI 和 CI 自动修复已退役。

可以这样说：“检查这个仓库是否已有 GitHub 分诊流程，说明状态和授权范围。”

维护线索：[docs/remote-capability-monitor.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/remote-capability-monitor.md)、[docs/github-auto-triage.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/github-auto-triage.md)、[docs/github-ci-auto-repair.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/github-ci-auto-repair.md)、[docs/proactive-observer.md](https://github.com/Ninglo/remotelab/blob/c914b197be3e84c19cb558786d9cc78c71b06c28/docs/proactive-observer.md)。

## monitor 和 fleet

RemoteLab 监控器的总览聚合本实例账号、用量、磁盘、自动化和已登记服务；Fleet Observer 跨机器采集账号额度、去重并保留来源及历史。RemoteLab 可读取配置好的 fleet 脱敏快照，现有集成不代表所有 fleet 管理功能已迁入 RemoteLab。

Fleet Observer：它是监控数据源和独立管理入口；RemoteLab 监控总览可读取已配置的脱敏快照。本次未验收所有 Adapter 的覆盖与线上管理操作。
领域 Skill 与外部工作流：这些方法可以使用 RemoteLab 的会话、触发和交付，但领域数据和结果由原项目维护。安装的方法不等于所有实例都有设备、账号与业务权限。

## 待作者确认

- 请各模块作者补充：没有菜单的操作、命令下的重要子能力、特殊使用条件，以及本表没有覆盖的实际场景。
- 请部署维护者确认：在哪些实例启用、依赖什么账号或设备、哪些旧功能已经停用，哪些说明需要更新。
- 仓库外的个人脚本、独立网站、系统服务和领域项目没有统一登记；本次不会把扫描一个仓库称为组织全部能力盘点。
- 每项功能的作者与当前维护人尚未正式登记；需要本人或已有明确记录确认，不能从 git blame 推断责任。
- 本次仅核对有限只读运行入口，没有逐项执行业务写入、发消息、设备操作或未来自动化验收。

作者补漏输入：

```text
你参与编写或正在维护的模块／功能：
它能解决什么问题，给一个实际例子：
用户入口与启用条件，支持哪些实例：
对应源码、原文档或仓库外脚本的维护位置：
最初作者与当前维护人（分别填写，未知就保留未知）：
确认人、日期和可以核对的依据：
本清单的遗漏、错误或已经停用的条目：
```

## CLI 覆盖对照

| 主命令 | 对应功能 |
| --- | --- |
| setup | 安装、运行、升级与实例健康检查 |
| start | 安装、运行、升级与实例健康检查 |
| stop | 安装、运行、升级与实例健康检查 |
| restart | 安装、运行、升级与实例健康检查 |
| service-access | 安装、运行、升级与实例健康检查 |
| upgrade-state | 安装、运行、升级与实例健康检查 |
| provision-host | 安装、运行、升级与实例健康检查 |
| bootstrap-host | 安装、运行、升级与实例健康检查 |
| install-profile | 安装、运行、升级与实例健康检查 |
| validate-profile | 安装、运行、升级与实例健康检查 |
| guest-instance | 隔离的 guest 实例 |
| publish | 静态网页发布 |
| preview | 本地服务预览与端口暴露 |
| chat | 安装、运行、升级与实例健康检查 |
| api | 会话与执行故障定位 |
| response-time | 监控器的总览与自动化列表 |
| mail | Agent 邮箱与 Gmail |
| gmail | Agent 邮箱与 Gmail |
| github-workspace | 个人 GitHub 工作目录与身份核对 |
| connector | 绑定的连接器动作和其他消息接入 |
| feishu | 飞书文档和办公操作 |
| assistant-message | 结果文件与附件下载 |
| workboard | 任务卡、进度和验收依据 |
| project-track | 按项目维护 SOP 与待办 |
| message-replies | 个人运行中输入工具试用、飞书私聊个人设置与 Web 页面显示 |
| feature-observation | 监控器的总览与自动化列表 |
| knowledge | 监控器的总览与自动化列表 |
| input-trial | 个人运行中输入工具试用 |
| recording | 硬件讨论录音 |
| local-bridge | 会话绑定的本地助手 |
| agenda | 日历事件和订阅提醒 |
| memory | 项目、个人与公司资料接续 |
| work | 开工背景、相关工作与参考建议 |
| hr-access | HR 业务角色与授权 |
| source-read | 外部原文受控读取与本机审计 |
| trigger | 一次性自动工作 |
| schedule | 重复执行的自动化 |
| usage-summary | 监控器的总览与自动化列表 |
| session-preflight | 会话与执行故障定位 |
| quick-stats | 新会话模型默认值、Auto 与 Quick |
| session-spawn | 复制会话与分出独立工作 |
| generate-token | 人员与登录方式管理 |
| set-password | 人员与登录方式管理 |

主命令覆盖只证明这些入口已对应条目，不证明所有功能都已找到。子操作、接口、连接器回调和仓库外能力仍需确认。

## 核对范围

- 新增开工能力没有前台语义模型调用；相关工作是可核对的候选，确认送达与确认采用分开记录。实际启用版本以本实例 build-info 为准，未为验证向真实群发送测试消息。
- 2026-12-12 更新项目验收与手册归档边界；实际部署版本和实例开关需分别读取。其余功能沿用原盘点的只读接口观察，不代表全部业务操作、未来定时执行或所有实例均已验收。
- 本机 PATH 中的 CLI 帮助比本次核对的源码少了 workboard 和 recording 两项。本章以所选实例的源码 CLI 为准；使用时让 Agent 先确认自己的实例和版本。
- 作者确认尚未完成。提交作者、机器用户名或 Agent 写代码的身份，都不能直接当作这个功能的当前负责人。

内容源为 features.json；运行 node docs/architecture-atlas/render-features.mjs 生成网页与本文。
