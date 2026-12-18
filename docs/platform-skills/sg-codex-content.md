# SG Codex、claudemuka 与反重力正文同步与检索

> 在 SG 的 Index 实例按指定 Git 版本上线正文同步。用生产同步任务的账号与挂载视图 做只读覆盖审计，按预计产物核对数据盘空间。空间足够时先回填到私有目录，再切换正文快照、更新同步任务并发布 Index。用非原作者的公司成员、登记群及拒绝用例验收。

## Index 能看到什么

- 正文来自已绑定 Index 身份的普通 SG 账号，包含新旧会话。Codex 读取 `~/.codex` 和 `~/.codex-sg` 下的 `sessions`、`archived_sessions`。Claude 读取 `~/.claudemuka/sessions/projects` 下的主会话 JSONL。辅助进程以源账号 UID 读取，跳过符号链接、硬链接及非本人文件。重复线程取最新原始文件。Codex 同时间优先归档和明文。
- 反重力（Antigravity）读取 `~/.gemini/{antigravity,antigravity-cli,antigravity-hub}/brain/<UUID>/.system_generated/logs/transcript.jsonl`。跨目录同一 UUID 只收一次。只取用户明确输入和助手的可见回复，去掉编辑器附加信息，跳过无用户提问的子任务。Index 自己的运行记录沿用原权限。
- 只有明文日志选中的已完成用户输入、助手可见回复带有明确的正文截短标记时，辅助进程才在原绑定和源账号 UID 下只读核对同一产品的 `conversations/<UUID>.db`。无需登录云账号。只按会话和步骤读取对应消息，核对类型、完成状态、格式、两份可见文字、首尾及缺失字节数。补齐后重新执行原权限、敏感内容和隐藏段检查。完整请求之外只有编辑器附加信息截短时不计。
- 只使用已写回主库的 SQLite 数据，不改源库，不读日志外的其他步骤，不把二进制、工具结果或推理过程写入快照。库迟到、格式未知、校验不通过时保留安全片段及缺口。主库更新后再次检查。跨日按 `sourceCuts` 中的角色和消息时间统计尚未补齐的缺口，仍有缺口的会话会返回 `sourceTruncated=true`。
- 同步回执中 `sources.antigravity`、`agyIndexed` 和 `agyTruncated` 分别是发现、可检索和仍截短的会话数。`agyRecoveredMessages` 按当前快照累计已核实还原的消息，复用缓存不重计。已有会话库却缺少明文记录时检查 `agy-missing-transcript`。
- 正文只取 user 和 assistant 消息的文字。排除工具调用与输出、附件、内部事件、配置目录、凭据文件和识别为凭据的文字。Codex 标题按线程索引、会话元数据、首条用户消息的顺序取得。快照写入 `$REMOTELAB_CONFIG_DIR/sg-codex-content`，目录权限为 0700，文件权限为 0600。
- 排除服务账号和 HR 工作目录。已授权来源的标题、路径和消息正文不再按业务词表筛选。升级前复核来源绑定、公司共享范围与群登记。新同步程序会按投影版本重新核对旧索引，首次运行需预留完整解析和落盘空间。
- Codex 的未压缩归档 JSONL 默认按行流式读取，单文件上限 2 GiB。实测超过 1 GiB 的归档抽取正文仅约 2 MiB。其他源文件和解压后大小仍限 512 MiB，单行限 32 MiB，单线程抽取文本限 16 MiB。读取上限变化会重新检查此前跳过的归档。追加时校验已消费前缀的 SHA-256，压缩文件变化时重新读取。活跃会话尾行尚未写全时保留已完成的行并报缺口。

## 谁能查

Index 设置 `REMOTELAB_SG_CODEX_COMPANY_TENANT` 后启用 SG 默认共享。登录 Index 的公司成员可在 Web 对话里请 Index 按关键词查询，接口为 `GET /api/sessions/search?q=...`。Web 运行时按当前成员的正常权限返回 RemoteLab 原生会话。飞书私聊用 `scope=private-chat&sessionId=...`，系统根据已受理请求验证来源和发件人的公司租户。运行时的 `remotelab api` 会传入当前 Session 和请求 ID。

来自飞书群或话题的查询用 `scope=group`。系统核对已受理请求、`group-routing-pilot.json` 中登记的 Bot 路由／租户／群，以及飞书返回的当前 `external: false` 群属性。外部、未登记或无法确认属性的群没有 SG 结果。没有可核验来源的服务查询也没有 SG 结果。在 SG 默认共享模式下，`threadShares` 可留作兼容字段，不参与这项授权。个人上下文和旧标题目录保留各自的本人访问规则。未启用默认共享的实例继续使用原来的正文访问规则。

结果带来源、账号、线程 ID、更新时间和命中文字。反重力标记为 `sg-antigravity`，本人可用 `agy --conversation <UUID>` 接续。`claudemuka` 来源给出 `claudemuka resume <UUID>`，`sg-codex` 来源给出 `codex resume <UUID>`。续聊仍由原 SG 账号在原目录进行。旧标题目录的规则见 [Session Catalog](../session-catalog.md)。

## 反重力的共享 Skill

SG 已绑定的研发账号在开通时可用 `node scripts/sg-codex-directory/seed-antigravity.mjs --account NAME` 检查入口，指定 `--apply` 补缺，批量检查用 `--all`。以目标 UID 在 `~/.gemini/config/skills/team-skill-directory/SKILL.md` 创建指向 `/etc/codex/skills/team-skill-directory/SKILL.md` 的链接，保留已有个人文件。同步任务本身只读源账号。新对话可发现共享入口，首次使用由本人在自己的终端执行 `index-ask login`。用 `index-ask context` 查知识，明确交办后才用 `index-ask delegate`。

## 部署与验收

1. 以 Index UID 和现有生产 oneshot 的有效挂载视图，对候选版本运行覆盖审计。若当前 shell 的账号目录经过隔离挂载，使用系统管理器的只读审计任务。

   ```bash
   REMOTELAB_CONFIG_DIR=/home/index/.config/remotelab \
   node scripts/sg-codex-content.mjs sync --all --dry-run --json
   ```

   用 `--account <账号>` 检查单个绑定。报告含每账号、分来源的线程数，落盘原始文件总字节数 `bytesSource`，本次成功解析数 `parsed`、复用数 `skipped`、可查询数 `indexed`、投影排除数 `excluded` 及缺口 `gaps`。 `bytesText` 是净正文，`bytesParsed` 是本次解析进入的原始字节，`bytesStored` 是预计线程 JSON 字节数。磁盘预算另加清单、块开销、暂存和回退所需空间。退出码 2 表示有缺口，1 表示初始化或执行失败。报告只含定位和统计信息。

2. 在同一文件系统的 0700 暂存目录中用同一同步命令移除 `--dry-run` 后回填。验收快照和版本后，短暂停用现有 timer，等正在运行的 oneshot 完成，再切换快照并保留原目录供回退。同步继续通过已有 `sg-codex-directory-sync.timer` 与 `/usr/local/lib/sg-codex-directory/sync-sg-codex.mjs` 执行。核对 `SG_CODEX_CONTENT_RELEASE_ROOT` 指向新源码，且 `SG_CODEX_CLAUDEMUKA_ONLY=0`。切换源码前，同步更新已安装的目录脚本并核对外部导出程序的模块依赖，避免定时任务仍导入已删除的模块。更新 systemd 配置后先 `systemctl daemon-reload`，恢复 timer 并核验 `~/.local/state/sg-codex-directory/last-sync.json` 的 `content.accounts`。

3. 仅在 SG Index 装入已确认的公司飞书租户配置，按 [服务管理规范](service-access.md) 发布和重启。验证非所有者查到两种来源的正文、内部群和话题命中，以及外部群、未登记群、无来源服务和已排除的工作目录返回零条 SG 结果。维护者可用覆盖回执和 `incomplete` 跟踪大小、解析与访问校验缺口。查询逐份检查快照及清单哈希，耗时随已授权正文量增长。

回退时还原旧 Index 版本、systemd 同步配置、正文目录和登录提示。源会话继续由 SG 用户持有。

## 共享的团队经验

在公司共享模式下，原检索接口同时查询已核对的 Data 组经验。用“相机缺帧”检查 `teamKnowledge.hits`，核对日期和适用条件。`index-ask context` 在同一份结果中给出 `source=data-team`。这些记录没有续聊入口。未启用公司共享、仅查本人、来源不明、外部群、未登记群和受限运行环境都看不到这部分内容。Index 原生会话沿用原权限。

导入服务在核验证据后原子发布 `sg-codex-content/team-knowledge.json`。文件限服务账号读取，最大 512 KiB。只含覆盖日期和经过核对的标题、适用条件、结论及检索别名。原对话、工具输出、个人路径和证据编号留在原私有目录。按北京时间 08:00 导入，留出任务已有的 30 分钟运行窗口，超期标记 `stale` 和 `incomplete`。导入失败保留旧版，文件损坏不影响其他来源。检索无命中不能证明从未讨论。
