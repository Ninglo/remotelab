# SG Codex 正文同步与检索

> 在 SG 的 Index 实例部署指定 Git 版本的 SG Codex 正文同步。核对现有 oneshot 的源码目录、Index 配置目录、账号绑定和 HR guard。先做只读覆盖审计，再更新已安装的同步入口。沿现有 timer 观察首轮回执。在 Index 下次正常发布后，用本人账号和已授权的群分别查一条已知会话，并核对撤回共享后即时不可查。

## 数据与查询

- 输入来自已绑定普通账号的 `.codex` 和 `.codex-sg`。辅助进程以该账号 UID 读取 `sessions` 和 `archived_sessions`，跳过符号链接和非本人文件。相同线程 ID 的多个文件取最新文件，同时间优先归档状态，随后优先明文。
- `session_index.jsonl` 的线程名优先，其次是首条会话元数据中的标题，再其次是首条用户消息的 80 字。正文只含 user 和 assistant 消息的文本。生成物位于 `$REMOTELAB_CONFIG_DIR/sg-codex-content`，目录权限为 0700，线程 JSON 和状态文件权限为 0600。归档、压缩和截断后的新版本以当前扫描结果为准。
- 单个 rollout 的落盘大小和解压大小都限制为 512 MiB。每行限制为 32 MiB，每线程抽取文本限制为 16 MiB。追加时验证已消费前缀的 SHA-256，只解析偏移之后的 JSONL。压缩文件变化时整份重读。尾行还没写全时保留完整行并报告缺口。
- 已知 HR 账号和 HR 工作目录被排除。采集和搜索使用 Index 已配置的 `REMOTELAB_REQUEST_ACCESS_GUARD`，SG 默认路径为 `/etc/remotelab/hr-access-guard-index.json`。保护判定针对原始文本或完整消息，先于截短。现行文本 guard 可能拒绝过长消息。查询出现源读取、解析、校验或访问策略故障时，`incomplete: true` 表示存在覆盖缺口。

`GET /api/sessions/search?q=...` 的 `sessions` 可以包含 `source: "sg-codex"`。返回线程标题、账号、更新时间、命中的正文片段以及该账号使用的 `codex resume <id>`。登录后的全局搜索遵循现有本人／管理员范围。Web 运行时只带入当前会话创建者的历史。私聊继续使用 `scope=private-chat`，兼容读取 `codexReferences` 的既有调用方。

飞书运行时使用 `scope=group`，系统从已认证的运行来源查找群和话题。正文共享须同时满足：

1. 同一 Bot 路由、租户和群已在 Index 的 `group-routing-pilot.json` 登记。
2. 该线程的现绑定账号在既有 `/var/lib/sg-codex-directory/bindings.json` 条目下记录了具体授权。例如 `"threadShares": {"0194af61-0000-7000-8000-000000000001": [{"sourceRouteId": "bot-example", "tenantKey": "tenant-example", "chatId": "chat-example"}]}`。

沿现有绑定维护流程记录或撤销线程所有者授权，在 `assignment.lock` 下原子替换配置。账户接续或归属变化时重新核验授权。查询每次核对绑定、群登记及共享范围，移除授权后无需等同步。配置为空时群检索没有 SG 命中。

## 部署与验收

1. 在干净的现行发布版本具备本提交后，以 Index UID 运行覆盖审计。先确认该配置对应目标实例和既有生产 guard。

   ```bash
   REMOTELAB_CONFIG_DIR=/home/index/.config/remotelab \
   REMOTELAB_REQUEST_ACCESS_GUARD=/etc/remotelab/hr-access-guard-index.json \
   node scripts/sg-codex-content.mjs sync --all --dry-run --json
   ```

   用 `--account <账号>` 可限定单个绑定账号。报告的 `parsed` 是本次解析并通过投影的线程数，`skipped` 是本次复用的未变化条目，`bytesText` 含可用的复用快照，`bytesParsed` 只计进入 JSONL 解析的字节。退出码 0 表示本次无缺口，2 表示有缺口，1 表示命令或同步初始化失败。报告不含正文。

2. 将仓库的 `scripts/sg-codex-directory/sync-sg-codex.mjs` 原子安装到 `/usr/local/lib/sg-codex-directory/sync-sg-codex.mjs`，保持 root 所有、0644。已有的 `assignment-lease.mjs` 和 `import-bound-refs.mjs` 与仓库副本一致时可直接复用。oneshot 从现有 `INDEX_CATALOG_RELEASE_ROOT` 导入新的抽取模块。该路径应指向已部署此提交的源码，跟随现行发布流程切换。

   ```bash
   sudo install -o root -g root -m 0644 scripts/sg-codex-directory/sync-sg-codex.mjs /usr/local/lib/sg-codex-directory/sync-sg-codex.mjs.next
   sudo mv -T /usr/local/lib/sg-codex-directory/sync-sg-codex.mjs.next /usr/local/lib/sg-codex-directory/sync-sg-codex.mjs
   ```

3. 让已有 `sg-codex-directory-sync.timer` 触发下一次同步。现有 systemd 单元、timer 和 ExecStart 均可沿用。检查 `~/.local/state/sg-codex-directory/last-sync.json` 中的 `content.accounts`。用第二次回执核对未变化文件的 `skipped` 和追加文件的 `bytesParsed`。Index 的 HTTP 查询入口在下一次正常载入新代码后生效。

搜索时只打开当前访问范围内的线程快照，并使用状态清单的哈希校验。当前查询逐份扫描授权快照，成本随授权范围内文本量增长。维护者可以用覆盖报告监测缺口，用 API 查询延迟判断是否需要专门的正文索引。
