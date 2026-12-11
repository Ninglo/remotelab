# SG Codex 与 claudemuka 正文同步与检索

> 在 SG 的 Index 实例按指定 Git 版本上线正文同步。用生产同步任务的账号、挂载视图和 HR guard 做只读覆盖审计，按预计产物核对数据盘空间。空间足够时先回填到私有目录，再切换正文快照、更新同步任务并发布 Index。用非原作者的公司成员、登记群及拒绝用例验收。

## Index 能看到什么

- 正文来自已绑定 Index 身份的普通 SG 账号，包含新旧会话。Codex 读取 `~/.codex` 和 `~/.codex-sg` 下的 `sessions`、`archived_sessions`。Claude 读取 `~/.claudemuka/sessions/projects` 下的主会话 JSONL。辅助进程以源账号 UID 读取，跳过符号链接、硬链接及非本人文件。重复线程取最新原始文件。Codex 同时间优先归档和明文。
- 正文只取 user 和 assistant 消息的文字。排除工具调用与输出、附件、内部事件、配置目录、凭据文件和识别为凭据的文字。Codex 标题按线程索引、会话元数据、首条用户消息的顺序取得。快照写入 `$REMOTELAB_CONFIG_DIR/sg-codex-content`，目录权限为 0700，文件权限为 0600。
- HR 账号和工作目录排除。同步与查询使用 `REMOTELAB_REQUEST_ACCESS_GUARD`，SG 默认文件为 `/etc/remotelab/hr-access-guard-index.json`。保护判断检查完整字段和消息，先于缩短标题和命中片段。现有 guard 的长度上限继续生效。
- 单文件落盘和解压大小上限均为 512 MiB，单行 32 MiB，单线程抽取文本 16 MiB。追加时校验已消费前缀的 SHA-256，压缩文件变化时重新读取。活跃会话尾行尚未写全时保留已完成的行并报缺口。

## 谁能查

Index 设置 `REMOTELAB_SG_CODEX_COMPANY_TENANT` 后启用 SG 默认共享。登录 Index 的公司成员可在 Web 对话里请 Index 按关键词查询，接口为 `GET /api/sessions/search?q=...`。Web 运行时按当前成员的正常权限返回 RemoteLab 原生会话。飞书私聊用 `scope=private-chat&sessionId=...`，系统根据已受理请求验证来源和发件人的公司租户。运行时的 `remotelab api` 会传入当前 Session 和请求 ID。

来自飞书群或话题的查询用 `scope=group`。系统核对已受理请求、`group-routing-pilot.json` 中登记的 Bot 路由／租户／群，以及飞书返回的当前 `external: false` 群属性。外部、未登记或无法确认属性的群没有 SG 结果。没有可核验来源的服务查询也没有 SG 结果。在 SG 默认共享模式下，`threadShares` 可留作兼容字段，不参与这项授权。个人上下文和旧标题目录保留各自的本人访问规则。未启用默认共享的实例继续使用原来的正文访问规则。

结果带来源、账号、线程 ID、更新时间和命中文字。`claudemuka` 来源给出 `claudemuka resume <UUID>`，`sg-codex` 来源给出 `codex resume <UUID>`。续聊仍由原 SG 账号在原目录进行。旧标题目录的规则见 [Session Catalog](../session-catalog.md)。

## 部署与验收

1. 以 Index UID 和现有生产 oneshot 的有效挂载视图，对候选版本运行覆盖审计。若当前 shell 的账号目录经过隔离挂载，使用系统管理器的只读审计任务。

   ```bash
   REMOTELAB_CONFIG_DIR=/home/index/.config/remotelab \
   REMOTELAB_REQUEST_ACCESS_GUARD=/etc/remotelab/hr-access-guard-index.json \
   node scripts/sg-codex-content.mjs sync --all --dry-run --json
   ```

   用 `--account <账号>` 检查单个绑定。报告含每账号、分来源的线程数，落盘原始文件总字节数 `bytesSource`，本次成功解析数 `parsed`、复用数 `skipped`、可查询数 `indexed`、投影排除数 `excluded` 及缺口 `gaps`。 `bytesText` 是净正文，`bytesParsed` 是本次解析进入的原始字节，`bytesStored` 是预计线程 JSON 字节数。磁盘预算另加清单、块开销、暂存和回退所需空间。退出码 2 表示有缺口，1 表示初始化或执行失败。报告只含定位和统计信息。

2. 在同一文件系统的 0700 暂存目录中用同一同步命令移除 `--dry-run` 后回填。验收快照和版本后，短暂停用现有 timer，等正在运行的 oneshot 完成，再切换快照并保留原目录供回退。同步继续通过已有 `sg-codex-directory-sync.timer` 与 `/usr/local/lib/sg-codex-directory/sync-sg-codex.mjs` 执行。核对 `SG_CODEX_CONTENT_RELEASE_ROOT` 指向新源码，且 `SG_CODEX_CLAUDEMUKA_ONLY=0`。已安装脚本与仓库一致时直接复用。更新 systemd 配置后先 `systemctl daemon-reload`，恢复 timer 并核验 `~/.local/state/sg-codex-directory/last-sync.json` 的 `content.accounts`。

3. 仅在 SG Index 装入已确认的公司飞书租户配置，按 [服务管理规范](service-access.md) 发布和重启。验证非所有者查到两种来源的正文、内部群和话题命中，以及外部群、未登记群、无来源服务和 HR 保护内容返回零条 SG 结果。维护者可用覆盖回执和 `incomplete` 跟踪大小、解析与访问校验缺口。查询逐份检查快照及清单哈希，耗时随已授权正文量增长。

回退时还原旧 Index 版本、systemd 同步配置、正文目录和登录提示。源会话继续由 SG 用户持有。

## US Claude 接入

给维护 Index 的 Agent：用同一正文同步和检索流程接入 US Claude。先拿到 US 开通回执和本人 Linux 账号 UID，再核对公司 Person 绑定与 US ED25519 主机指纹。全程使用假会话验收。仅在获准上线时切换 Index 和定时同步版本。

- 为 Index 及既有同步 oneshot 配置 `REMOTELAB_US_CLAUDE_BINDINGS`，指向独立的 root 自有绑定文件。同 SG 的 `schema:1` 结构，只登记已经核实的 US Linux 用户名、UID 和对应 `personId`。同目录预建 `assignment.lock`，用户绑定增删沿分配锁进行。
- 为同步 oneshot 配置 `REMOTELAB_US_CLAUDE_SSH_CONFIG`，指向可信 SSH 配置。配置 `Host muka-us-export`、US 地址、已登记的 ED25519 known_hosts 和现有 Index 连接身份。同步命令以 `ubuntu` 运行 US 的 `sudo -n /usr/local/sbin/muka-user export-sessions 用户名 UID`，SSH 强制核对主机密钥。
- 使用同一 `REMOTELAB_REQUEST_ACCESS_GUARD`。Index 只将正文规则经 SSH 传给 US 导出器。US 先验证开通版本固定的规则摘要，再过滤 CWD 与全文。规则为空或摘要变化时导出失败。规则更新时与 US 发布者一起更新该摘要，Index 查询继续使用当前规则。
- 以生产同步身份运行 `node scripts/us-claude-content.mjs dry-run [ACCOUNT]`，确认统计、缺口和排除情况。正式同步写入私有 `us-claude-content`，US 和 SG 使用独立快照及账号绑定。同一默认共享入口返回 `us-claude`，续聊命令为 `muka us resume UUID`。
- 验收覆盖已绑定非原作者、已登记内部群、外部群、无来源服务、HR 工作目录与合成 HR 正文、工具输出和凭据样式文本。回退时移除 US 的两项环境配置并恢复原 Index 和同步版本。US 上的原始会话由源账号保留。
