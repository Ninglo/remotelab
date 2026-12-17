# Session 开工、相关工作与参考建议

收到新需求时，RemoteLab 记录这条输入的已核作者和项目关联，默认只提供来源与少量人员／项目指针。相关工作、必要背景和资料读取状态由 Harness 按需查询，不再每轮自动检索和注入正文。平台不另调用一个模型判断谁应该做什么，也不把相关 Session 的建议当成用户授权。

## 默认指针与按需读取

项目关联来自 `project-runtime.json` 中已经配置的来源群或明确 Session 绑定。Agent 声明的新项目标签保留为候选；标题、侧栏分组和项目负责人不能代替关联依据。项目主账、公司资料、人员档案、方法正文继续在原维护位置保存。

每条已接受的普通人类输入在所属 Session 中留下有限的需求记录。它是检索线索，尚不表示已经归类成一项任务。Agent 可以用 `remotelab work start` 登记具体目标、操作对象及候选项目，用 `work update` 登记状态、结果、成果和方法的来源。开工登记不排他，不存在先开始者占有工作、自动停工或自动分配责任。

普通输入及运行结果只更新所属 Session 的需求记录，按请求去重，保留事件审计。已迁移到[索引目录](session-catalog.md)的实例直接按 ID 写入，接收消息时跳过相关工作检索。主动查询、登记工作、关联或采纳建议仍可检索完整目录，跨会话修改只复制本次实际变更的记录。

相关检索只检查已登记的任务目标、操作对象、成果引用及已有的会话工作摘要，不扫描对话全文，也不把最后一句原始聊天当成任务。显式检索使用 Agent 给出的具体任务查询；短句“继续吧”等没有有效主题时才沿已登记的当前工作读取。明确提到一个现有会话名称中的主题也可产生候选；Agent 理解本轮目标后可用 `work context --query` 显式检索。常见语气词和跨任务高频字词不作主要线索，词语检索只产生 `candidates`，不直接出现在相关工作面板。已有摘要只证明可查工作记录，不证明成果已经验收。

面板的 `related` 最多三项，可为空：声明操作对象完全相同的工作，或当前 Harness 已核对具体重复、依赖、复用关系的来源。Harness 复用本轮理解，不新增前台模型调用；用 `work review --file` 保存关联理由和本轮读取证据，只改变本会话的参考列表，不发消息、不改变其他任务，也不批准跨 Session 建议。关联可以来自词语候选或另行查到的确切来源，不要求两边措辞相同。每项携带来源记录指纹，来源改变或本会话接受新输入后旧核对失效。推荐尚未核对时不以候选填充空位。

相关资料先说明“为什么出现”和“现在可做什么”：用一句话写出来源里的具体资料或结果，以及它能帮助当前任务的哪一步；读者可直接查看资料，无需作同步或采用确认。工作目标、结果和登记时的消息放在展开区。已登记工作从对应接受记录核对入口、作者和消息时间；旧摘要没有原始消息记录时明确标注未知，只显示当前对话入口，不把现有群绑定说成原消息来源。摘要旁的时间表示对话记录更新，不能用已读时间冒充信息更新时间。

词语候选仍可能漏掉同义表述、遗漏登记或含糊目标；当前 Harness 的核对也可能判断失误，不能声称系统能保证没有重复工作。旧对话不自动回填任务或重新调用模型；已有摘要可作检索线索，必要时沿原来源继续核对。

人员身份与项目关联分别处理。当前请求者按已核 Person／Identity 读取；引用、提及、收件涉及的其他人员也读取适用的称呼规则。来源消息保留原始身份 ID、消息 ID 及来源域；同名、昵称、参与者哈希、机器账户和 Session 创建者都不能证明作者。唯一登记的完整姓名可以识别被提及的对象，不能认证引文作者。未知身份保持未知。

称呼查询兼容旧档案和已迁移的当前记录存储，只投影人工称呼段及已确认称呼条目；候选、撤销正文与修订归档不进入称呼结果。存储与确认流程见 [个人协作记忆](memory-learning.md)。

默认上下文不读取他人的档案，也不投影称呼规则；引用他人时按需读取其已核档案或使用下方人员查询，个人偏好按适用对象和任务判断。确认过的规则直接遵守；它与跨 Session 未批准的业务建议不同。原文引句保留原作者和内容，Agent 自己新增的称呼使用现行登记名称。工作中引入新人物，可执行 `remotelab work people --query <涉及人物的文字> --json` 回读。

公司资料仍在 `reference/company.md`。Agent 判断任务需要时读取原文，或使用显式查询；就餐、地点等字样不会再触发默认上下文读取。当次明确地点、范围和约束优先；旧网页餐饮线索仍需当次核验。`memory context`、`work context` 共用按需读取模块，不另建资料主账。

显式 `memory context --query` 或 `work context --query` 可以从已登记导航和启用的项目主账中检索原文，即使新 Session 尚未绑定项目。例如“副屏”可以命中已有说明，不要求再提供一个关键词。匹配已有标题或正文起首的主题优先于同台电脑等偶然重叠；正文最多返回四段、3600字符，附原路径、章节、行号和版本。导航中的匹配 Markdown 链接最多读取六份、每份64KiB，只沿实例任务、领域和现行操作入口；不遍历人员档案、候选箱、归档或 Harness 私有记忆。启用的项目主账最多1MiB；关闭项目开工增强后不读主账。命中只是参考，不推断项目绑定、不恢复暂停事项，也不把历史配置当作实时状态。这条读取路径只用于显式查询，普通开工和续接不调用它。

读取结果区分找到、登记来源未找到、来源不可用、部分读取／预算跳过及不适用，附路径、读取范围与版本 hash。无匹配只代表已查范围无匹配。配置或档案损坏不能静默解释成没有记录；超预算的必要规则留下原位置，使用前继续读取。文件更正、撤销后，下次显式查询重新计算 hash；已进入原生线程的旧上下文仍须由 Harness 按当前版本纠正，磁盘更新本身不会擦除旧记忆。

## 网页独立新话题的背景续接

可以直接在网页新开话题，说明要讨论的目标，例如：“想讨论仿真评测的可比性，请先找已有背景和明确决定，说明这次适用的要求；先不启动评测。”不用先知道项目 ID 或手动关联群。开启项目上下文的实例会为普通网页输入提供简短的查找指引；具体是否检索、查什么、采用哪些要求，仍由当前 Harness 根据任务判断。简单、自足的问答不需要检索。没有新增分类模型，也不自动把所有简报灌入新话题。

已有明确 Session 登记、来源群和真实父链是优先的归属证据。独立网页 Session 的标题和侧栏分组不证明项目归属。Harness 用现有 `work context --query` 查询工作与原文，同时在 `projectBackground` 读取登记归属、项目名称候选和来源指针；项目名称匹配只产生候选，可能漏掉别名，也可能同时命中具身评测和真机评测。对应关系不清时保留候选，具体询问要讨论的范围，并继续不受影响的工作。

核对候选时，`remotelab work context --query '当前目标' --project <登记ID> --json` 按需读取该项目的当前简报、配置中的方法入口和适用范围内的现有方法记忆；`remotelab work directory --project <登记ID> --json` 查看该项目已接入的话题、时间和状态。这两个读取都标为 `explicit-reference-selection`，保留原来的 `confirmedProjectIds`，不修改 Session 绑定或项目配置，也不代表已经采用规则。未指定项目时，读取已有登记范围；没有登记则只提供候选。关闭项目上下文后不读简报，关闭目录后不提供目录。

简报附原路径、公开资料链接（若已登记）、版本 hash、修改时间和正文行号；最多读取48KiB的单份简报，返回正文总预算6000字符，放不下的整份保留原位置和缺口。目录沿既有 Session/work 原件生成，不扫描聊天全文。Harness 再按需要读取相关原话题、项目主账与现行规则，核对人的明确决定、更正、适用条件和冲突，说明实际采用的背景及可追溯来源。检索结果和认知中的旧状态不证明此刻正在执行。

切换项目时重新核对本轮范围，不沿用上一项目的限制；参考读取不能抹掉原登记，也不会自动把新话题绑定到候选。新内容与更正随下次读取重新取原件和版本；材料缺失、损坏、预算跳过和没有名称匹配分别说明，不能宣称已查尽。暂停、取消和历史项继续作参考，检索命中不增加权限、不恢复工作。隔离测试覆盖候选、父链、独立绑定、切换、更正及失败边界；真实网页新建输入与 Harness 的实际读取、采用行为仍须单独验证。

## 项目背景的按需读取

自动输入携带项目简报的路径、URL和内容hash；开始实质项目工作前读取相关全文。原件、评论和维护流程保持原位，hash变化会刷新指针，不能把收到指针当作已读正文。执行安排只常驻判断与授权边界，具体参数操作前读 `work --help`；登记群用 `work discover` 按需查询。详见[上下文投射与压缩](connector-turn-context.md#compact-background-projection-2026-10-16)。

## 隐藏的项目工作目录

项目归属尚未登记、但已明确要共用话题目录的群，可在实例配置添加 `directoryGroups: [{id, name, sourceRouteId, chatIds}]`。成员必须是当前配置中已有且非 excluded 的群，每个群只能出现在一个目录分组中。它只为没有项目绑定的输入补充目录，不建立项目归属、不继承认知正文、不改变阅读层级、群响应或暂停状态。原有项目目录优先；网页子会话沿真实父链继承，其他群输入和显式 Session 绑定不能借父链跨入。目录直接读取服务端 Session/work 记录，每次准备输入重新生成；不依赖 Mac、增强客户端、原生群编号关联或可见看板。不包含尚未进入本实例的纯人类讨论。空目录表示当前无已接入记录，不等于群里没有话题。

可向 Agent 交办：“按已有项目登记，让同一项目的讨论群、干活群和网页子会话共用隐藏工作目录；随认知文档提供给模型，核对时间和状态，保持现有转交授权。”Agent 先核实实例 `project-runtime.json` 的 `projects`、`groups` 和 `sessionBindings`，再启用 `directoryEnabled: true`；同时需要 `enabled`、`contextEnabled`。未配置时关闭。不要根据群名补造归属，也不要求每个项目恰好有两个群。

目录读取现有 Session、工作记录和运行状态，不另建业务主账，不向群里发卡片。明确登记的群共用项目目录；网页子会话沿 `delegatedFromSessionId` 的真实父子关系取得目录和认知文档。子会话有独立项目登记时使用自己的登记，不继承另一项目。没有确认归属的会话不按标题、人物或相似内容自动绑定。目录提供检索候选，Harness 读取原件后判断归属与接续；它不启用个人分流试验、不扩大跨群权限，也不自动恢复旧工作。

条目包含工作目标、来源会话与父子关系、可打开的入口、创建时间、最近 Session 输入时间、工作记录更新时间和当前状态。最近输入可能来自交接或自动化，不能等同于新的人类授权；工具日志不刷新这些时间。运行中、近七天、历史项分层排列，七天仅影响检索优先级。完成、暂停、取消和归档项按历史参考处理；空闲不等于完成，缺失状态或时间明确保留未知。

普通输入只提供当前话题、父话题、未结束的明确执行计划分支，以及仍有当前工作的直接子话题；同一未结束计划的兄弟分支也保留。分支已完成但主计划尚待验收时仍可找到，已审阅结束或取消的旧计划不自动带入。不再因为同项目、近期活跃就补满16项；新主线没有本地工作条目时，只提供检索入口。普通投影只读取这些关联话题的状态元数据，不逐个读取同项目所有话题状态，更不读取讨论正文。原来的最多16项／16,000字符上限保留，只对明确关联项生效；超出时记录 `omittedLinkCount`。

自动投射保留ID、名称、目标、状态、优先级、父子／项目关系及适用的计划标识。版本只依据实际投射的关联内容及关联项省略数变化；其他话题的数量、目标、状态、时间或链接变化不令当前目录重发。目录沿独立 `project_work_directory` 槽位复用和压缩恢复。项目认知文档独立更新，工具事件不主动唤起模型或广播目录更新。

疑似其他工作的补充可运行 `remotelab work directory --query '具体目标' --json`，有确切路径或业务对象时加 `--object <path/id>`，指定登记项目仍使用 `--project <id>`。查询复用现有工作记录匹配器，在同一登记范围内查工作目标、对象、结果和标题元数据，最多返回10个话题候选，只为命中项读取当前状态。已完成和归档项仍可命中；无工作记录的标题也保留检索入口，历史命中通过 `matchedWork` 标明当时目标和状态，不能拿当前会话目标替换它。短英文专名可按稀有标题词命中，通用流程词不据此升级为专名。显式目录查询不从当前无关任务继承操作对象，不额外读正文、绑定项目或自动分流。

未匹配时明确返回 `no-match-in-stored-metadata` 和覆盖数量，只能说明已存元数据没有匹配，不能宣称没有原工作。中文通用词作为切词边界，例如“处理进展”不再跨词产生“理进”这样的伪线索；没有具体对象的通用查询不会据此推荐话题。必要时细化目标／对象，或沿完整目录和原件补查；弱匹配始终是待核候选，不作为采用或转交依据。现有材料够用时不例行查询。

实际转交前沿查询命中的候选核对原任务、当前状态、时间、来源和授权，再沿现有工具交接；有实质歧义时只问具体缺项，保留当前目标并继续独立工作。`remotelab work directory --json` 仍提供完整目录，只有需要扩展查找或核对覆盖时读取，不要求每次先读全目录。API 为 `GET /api/work-awareness/directory`，通过当前 `runId` 或 `sessionId` 定位范围；可带 `query`、`object` 和原有 `project`。未列出不代表不存在；来源故障不能当成空目录。父会话汇总仍须核对跨分支补充是否实际处理，不以“记下了”替代投递回执。

关闭 `directoryEnabled` 可停止后续输入的目录投影和子会话认知文档继承，已有群绑定、工作记录及可见看板保留。测试覆盖项目范围、父子继承、时间与状态、版本变化、关闭和压缩恢复；这些检查不代替真实对话中 Harness 是否正确选择并完成转交的行为验收。

## 运行中出现相关信息

双方的重叠提示来自同一批公开可查的 Session 记录，不按开始时间判定谁有权继续。面板给各方查看来源和核对的机会；模型可据当前目标、实际进展和增量价值起草参考建议。没有有用增量时无需发送。不会为了每次输入启动一个语义监听 Agent，也不会把普通新消息广播到所有 Session。

涉及另一 Session 的建议先保存草稿，完整写明来源、内容、可能影响及可核对的事件证据。来源 Session 中，人检查草稿后发送：

面向读者的说明先回答三件事：发现了什么，为什么会影响接收方的工作，需要人决定或做什么。`explanation` 的 `summary`、`relevance`、`nextAction` 各写一句短而完整的人话；函数名、测试日志、版本和技术边界保留在 `content` 中供展开核对。超过 240 字符的正文必须附简明说明。不要把 AI 整理的建议写成某个人的原话。

界面从接受的原需求记录读取来源入口、具体对话、作者及消息发送／接收时间，分别显示建议整理时间；不知道的入口与时间保留未核实状态，不以 Session 最新发言人补齐。`sourceRefs` 可引用至多八条确切的 `sessionId`／`requestId`，用来标明另一群或对话的原消息。链接显示对话名称并在新页打开。来源侧显示是否同步，接收侧显示是否采用；已变化的旧建议保留可读记录，隐藏过期确认动作。

资料与协作建议在标题和条目中明确区分。建议先讲发现、为什么与你有关、现在要做什么，再显示来源、目标和时间。同步确认在来源对话完成，采用确认在接收对话完成，新开工作对话明确写“新开对话”。已同步、已采用、已拒绝和已过期的记录按当前状态说明下一步，不继续显示草稿阶段的发送请求；原建议的下一步仍在展开区保留。按钮只把确认文字放入输入框，不自动发送，也不覆盖已有草稿。

```text
确认协作建议 suggestion_<id> 发布
```

这一步批准送达参考。目标正在运行且原生输入可用时，参考携带明确的“尚未批准修改当前任务”标记进入该 Harness；其他情况留在可查收件记录中。不新开模型运行，不唤醒归档 Session，不替人回答正在等待的问题。完成竞态下的参考不能重新启动 Codex turn。送达是独立的输入地址，并按该地址去重。

接收方决定采用时，需要另一条明确人类输入：

```text
确认协作建议 suggestion_<id> 执行
```

拒绝时使用 `拒绝协作建议 suggestion_<id>`。没有回答不等于同意；继续原授权工作。草稿、发布、提交到运行、原生接收、确认采用、实际执行及成果验收是不同状态。工作完成报告保留证据，不由 Run 结束自动认定业务完成。已确认采用也不表示已经执行。目标收到新的普通输入，或相关工作版本发生变化，旧建议必须重新核对。

分流草稿可携带 `routing.mode`（`new-session` 或 `existing-session`）、具体 task、folder 和 name。创建草稿不实际创建或迁移 Session。人确认具体目的地及任务后，Harness 按现有 Session 创建／发送工具执行，再回收来源、目的地和结果证据。发给已有 Session 的参考发布与在其内改任务仍分别确认；新 Session 没有跨会话发布，直接在来源 Session 用“执行”确认草稿中的完整分流内容。此模块不替代现行业务授权或已有固定流程。

## Agent 使用入口

### 按当前缺项查询

先使用本轮已接受的项目背景、目录与原讨论。服务可增量替换、去重并在压缩后恢复这些上下文；不假设每轮都有全部块，也不固定重新读取已经提供且未变化的来源。

- `work context --query '具体目标或能力/对象' --focus work --json`：只查相关工作，返回匹配的当前工作与候选，保留目标、状态、版本和来源；每项只带最新结果短摘，长摘明确标记截短。不附当前全部输入、八轮旧结果、人物和项目背景。
- `work context --query '目标' --focus project --project <登记ID> --json`：只补指定项目原背景及来源，不查工作与人物。指定项目仍是参考选择，不绑定会话。
- 不传 `--focus` 或传 `all` 保留完整视图，供确需整体工作状态和背景的查询；前端原读接口保持兼容。

已有工作检索同时查看登记目标、对象、最新结果和会话累积摘要；不因有一条旧工作登记就屏蔽累积摘要。归档来源保留为参考。一般关键词匹配的分数乘以 0.4，显式查询完整会话标题或声明完全相同的对象时不降权。候选仍须满足原有的匹配条件和数量限制。词匹配只提供线索，不自动决定关联或恢复旧任务。候选不足时按能力、入口、对象补查，必要时扩展项目；没有命中不等于能力不存在。

### 可选交付前自检

本人可交办：“为我开启／关闭交付前自检，保留其他设置。”个人入口在飞书私聊“我的设置”与网页“设置 → 消息”。Agent 在本人已接受的运行中使用 `remotelab message-replies self-review on|off|status --json`；复用原个人设置身份验证、版本冲突与来源审计，不用共享 CLI 账号代替当前发起人。群入口在现有“群设置”卡的“交付前自检 · 本群”，沿原群设置的操作人、卡片及版本校验保存。

个人设置跟随已核实的 Person；群设置绑定 Bot 路由、租户和 chat，仅在该群复杂任务的执行话题中适用，群主线不启用。两者任一开启，只表示允许在符合范围的工作话题中执行自检：群关闭时仍尊重本人开启；本人关闭时已开启的群仍适用。私聊、其他群、其他 Bot、后台任务不会继承群选择。所有群默认关闭，没有全局迁移或按群自动启用。群策略以 `groupDeliverySelfReviewPolicy` 独立冻结，不影响个人回复格式、进展显示及分流。

未配置以及既有配置缺少 `selfReview` 时都为关闭，不执行迁移写入。开启后，新工作接纳时读取 `chat/prompt-assets/experiments/delivery-self-review/v3.md`，将版本、正文、哈希与 Person／策略 ID 冻结到 `messageReplyPolicy.deliverySelfReview`。同一人的运行中接续、排队和重试保留快照；换人按本人设置取值；运行结束后的新输入读取最新选择。旧客户端不传此字段时保留已有选择。未开启不读取规则、不增加审查模型调用；简短的 OFF 状态防止沿用历史开启规则，基本诚实与必要验证照常生效。

稳定槽位 `delivery_self_review` 复用正常提示投影、去重和压缩后恢复，语义判断及修复仍由当前 Harness 执行。开关没有额外审查服务、完成拦截器、自动重启或递归续跑。它不能保证模型一定发现所有问题。规则要求从原交办提炼验收条件，核对实际工具结果与产物，区分接收／执行／生成／交付，识别空内容、占位与假数据，核查链接访问条件和附件交付方式。发现缺项在现有授权内修复并针对缺项重验一次，真实阻塞如实报告；普通补充和停止语义不变。

正常检查通过、不适用、无记录及回执状态异常均不显示尾注，但保留原记录及原因。只有自检发现问题后额外推进了工作，或推进受阻时，才显示一行、不超过 15 字的短注；任务完成和回执格式变化不能充作自检发现。完整触发原因、实际检查与修复、后续安排及用户动作沿原回执保存；影响交付的缺项和必须由用户处理的事项在正文讲清一次，不重复五栏说明。缺记录时表示无法确认，不猜测未触发原因。状态本身不启动续跑，也不能把 Agent 可自行处理的工作转交给用户。字段和兼容旧回执的规则见 [执行回执说明](monitoring.md#新功能持续观察)。

历史依据为 `8172ab91` 的可见回合检查、`ceefdb5d^:chat/session-reply-self-check.mjs` 中的 `attachment_delivery` 与 `resultRunId` 支持，以及反馈日志 2026-06-15“附件已交付却被误判未完成”、2026-06-02“续跑把先前回答折叠”。本版复用可见交付作为证据的设计，不恢复旧版默认隐藏审查、遇到不确定就继续跑和自动补答。原始附件可通过既有 `/api/sessions/:id/events?filter=visible` 读取；网页可下载、连接器排队、外部实际送达分别确认，未知回执不能触发盲目重发。

2026-10-29 起，新接纳工作使用 v3：群主线即使个人或群开关开启，也不注入自检正文或回执命令，不采集自检观察、不接受 begin/finish、不显示自检尾注。复杂任务已经进入实际执行的工作话题，才由当前 Harness 按任务与成果决定是否触发。普通讨论、短问答、状态查询和简单可逆操作不触发；不能按字数、耗时、工具调用或存在话题机械判定，不另调模型分类或为自检建卡、开话题。未触发不登记“不适用”；执行本身必要的事实核查和测试照常进行。个人和群的选择仍保留在接纳快照，转入真实工作话题时继续可用。旧 v1/v2 话题工作保留原快照；群主线的关闭条件同时覆盖历史开启状态。

验证入口：`tests/test-delivery-self-review.mjs` 覆盖默认、身份、开启／关闭、规则快照、各 Harness 提示及真实文件的附件投影；`tests/test-native-harness-integration.mjs` 覆盖持续运行、不同人、中途切换、重试、停止和单次投递；私聊卡和有限 Web 设置接口沿原回归。`REMOTELAB_LIVE_SELF_REVIEW=1 node tests/test-delivery-self-review-live.mjs` 使用真实本机 Codex、隔离任务文件与本地 HTTP 文件，记录实际结果、时间和 tokens，不修改生产个人设置或向飞书发测试消息。该小样本用于功能验收，不能推出稳定成功率或固定开销。实测样本与耗时见[验证记录](../notes/current/delivery-self-review-validation.md)。

开启自检后，当前 Harness 在核对前后记录开始与完成回执；发送端仅为额外补做或推进受阻附短注，常规通过及记录状态保持静默。回执记录不依赖限时观察配置，不增加审查模型；原输入未开启则不生成标志。

可选的[功能持续观察](monitoring.md#新功能持续观察)另需实例显式配置，默认不存在。接纳输入、原生接收、开始自检、提交带证据引用的结果分别计数。观察使用同一 Harness 的 begin/finish 回执和 provider 累计计数差，不新增判定模型，不拦截最终交付；未回报与无计量保留为缺口。普通讨论和短问答不为“不适用”生成回执。观察窗口结束不关闭用户的功能选择。

### 个人试用：开工严格检查

可让自己的 Agent 执行：“在消息回复里为我开启／关闭开工严格检查，保留其他回复设置。”
设置页的“消息回复机制”提供独立开关，默认关闭；保存后跟随已核 Person 的 Web、飞书私聊、群和话题新工作。聊天中明确要求切换时，Agent 使用 `remotelab message-replies strict-start on|off|status --json`；服务从当前运行的已接受人类 Request 核对本人，不以 CLI 的共享账号或调用方传入的 Person 为作者。切换带版本检查和请求来源审计，也接入现有设置使用统计。

多人可以在同一运行中补充消息，但不能共享个人开关和回复展示偏好。其他人的新消息按其本人配置取快照；同一人的接续、已接受请求的重试保留原快照。无法核对发起人时不继承前一个人的个人设置。

开启后，新请求接入层核验当前发起人与本人开关，再读取独立版本文件 `chat/prompt-assets/experiments/work-start/v1.md`、`v2.md`、`v3.md` 或 `v4.md`。规则正文不放公共 AGENTS.md，也不逐人复制。既有无版本设置仍绑定 v1，不原位改变 v1。v2按当前缺项选择查询并复用已接受上下文；v3进一步只前置触发条件、适用边界及入口，必要时沿不可变的v2文件读取对应操作细则，条件未变不重读。本人明确授权调整规则后，可用 `remotelab message-replies strict-start on --rule-version v3 --json` 保存，仅影响该人后续新工作。选择v4或回选旧版使用同一命令；开关及版本选择保留其他展示选择，不改写已接受快照，不迁移其他人，不另建版本UI。

v4是“已存信息主动调用”个人试验，覆盖理解目标、选择做法、遇阻和收到纠正时的按需读取，目的在于对齐理解、复用成果和减少人工补充。它替换现有规则正文，复用主Harness、当前项目／话题线索、窄工作检索和原文入口；不新增自动预取、语义索引、前置审查模型或逐任务评审报告。代码提供版本不等于启用，只有本人明确选择的后续新请求使用v4。验收时从已有Request／Run、工具、usage和交付记录核对是否主动采用关键资料、是否减少纠正与返工，以及未来任务的输入和交付时间变化；同时包含无需补背景的任务。正文大小只是静态预算，不等于实际计费token或整体提速。真实任务效果尚需观察，不能由隔离测试代替；扩大范围需另行明确决定。

v5增加个人范围的按需异步检索。本人可交办：“只为我开启异步资料检索试验，保留其他设置。”通过原 `message-replies strict-start on --rule-version v5` 个人入口启用；用v4回退为原同步按需调用，或关闭strict-start。默认和其他Person均不改变。主Harness判断可并行找资料时调用 `work retrieve --query <问题> --context <目标及已知信息> --json`，原任务继续；关键依赖仍直接检索。运行中补充须用 `--source-request <实际接受的输入ID>`，服务端从该输入核对本人身份及当前v5开关，后台任务不能递归启动。

后台复用内部Session、Run及完成事件，继承发起运行的模型和推理配置。只带检索问题和必要上下文，不复制主会话全文或个人规则；只读任务约束由Harness执行，并非新增权限沙箱。它沿现有工具、目录和原文逐轮追索，先过滤候选再读取正文片段，提示在本地去掉历史规则注入、避免整份目录和会话输出；约3000字的单次片段目标是读取提示，不是强制token上限。核实一条有用发现就通过 `work retrieve --report <JSON> --json` 返回，无需等全部检索结束。每包最多3条，最终JSON只补尚未报告的内容；空结果、过程说明和错误不注入。命中通过原生reference-only输入补给原Run，不回答人的问题、不扩大授权、不新开主任务。新的人类输入、原运行结束/取消、本人关闭试验或超出回传期限时，只保留记录；原任务完成会沿现有取消通路停止尚在运行的检索。相同输入与查询包去重，重试复用原子会话。

`--report` 仅供该检索的登记子Run调用，来源、目标和身份从已保存的任务关系取得，调用方不能指定另一个接收任务。报告格式为 `{"findings":[{"text":"已核实的发现","source":"原件来源","whyUseful":"对当前任务的作用"}]}`，字段上限分别为900、600、300字。每条按正文和来源生成稳定投递ID；分批重叠、并发重试和最终汇总不会重复投递同一条。逐条回执沿原生输入日志恢复，未知结果不能换ID重发。子任务后来失败或最终返回空数组，仍保留此前已投递资料及回执。主任务收到资料不代表采用，也不产生分流授权。

同一报告接口可携带 `phase: "work-check" | "supplement"` 与 `phaseStatus: "started" | "completed"` 记录阶段开始和结束，允许空findings；阶段记录不注入主任务。先报开始再报结束，重复上报保留原时间。后台默认只执行补充资料阶段；work-check记录接口不自动开启重复开工识别、弹窗或转交。原有人工确认边界保持。阶段用时是Harness实际报告的墙钟时间，未报完成保留未完成，不能由子Run退出推算成功。

`work retrieve --file <JSON> --json` 可传query、context、object、sourceRequestId及durationMs（默认120000，可设1000—600000）；durationMs是结果回传有效期及模型工作预算提示，不是强制执行超时。`{"action":"status"}`按需读取当前输入的任务状态，不要求轮询。检索记录在原Request的contextRetrievals，包含子Run、总耗时、phases、firstFindingMs（首次上报相对入队时间）、firstAcceptedMs（首次确认接收相对入队时间）及逐条deliveries。原会话追加context-retrieval-phase、context-retrieval-finding和context-retrieval-finished事件，可沿现有事件通道实时读取，无新增轮询器。摘要delivery=accepted表示至少一条已接收，uncertainCount保留其他未知回执；完整结果看逐条deliveries。子Run沿已有usage记录计费，阶段墙钟时间不能当阶段token分摊。是否被采用及是否改善最终交付仍须结合主任务证据评估。比较主任务加后台的总输入、交付耗时及返工，并包含未命中和中途失败；异步并不保证节约token。验证入口：`tests/test-async-context-retrieval.mjs`和`tests/test-strict-start-check.mjs`。

实际规则版本、正文、SHA-256、个人配置 ID、发起人与原请求／Session 来源冻结在 `messageReplyPolicy.strictStartRule` 中，再由每轮 `strict_start_check` 槽位投影。相同发起人的运行中接续和重试保留原快照；换人发起的新请求按其本人设置捕获，不改写原工作的归属。关闭、未配置、身份未知或不匹配时不读取或注入正文。规则缺失、版本未知或快照校验不符时保留正常回复设置并说明规则不可用，不借用其他版本或前一人的正文。

v3/v4把逐输入的原始来源单独放在动态 `strict_start_origin` 槽位；稳定规则仍保留本人、个人配置、版本、正文与哈希。仅消息编号变化不再令相同规则失效；原请求的完整来源仍在已接受快照中，转交和授权判断仍查真实输入。旧v1/v2保持原投影，不追溯改写。

没有规则快照的旧工作不自动迁移；接续时保留原始已接受记录，按需查询原规则证据，不静默采用当前版本。本次不重建历史会话、不按人拆分执行。关闭或换人时明确替换当前规则，但无法从共享模型历史中删除已看过的正文；因此这里保证后端选择、加载与来源记录，不宣称模型记忆的硬隔离。

回滚只需关闭“开工严格检查”并保存，或在原对话明确要求 Agent 关闭。首条文字、清单和进展选择保留；新工作恢复普通开工，已经接受的工作保持原设置快照。此开关不代表频道看板、宠物入口或双群自动协作已交付。

```sh
remotelab work context --query '当前目标' --json
remotelab work start --goal '具体工作目标' --object '文件路径或业务对象 ID' --project '候选项目 ID' --json
remotelab work people --query '引用完整姓名所指人员的建议' --json
remotelab work suggest --file suggestion.json --json
remotelab work explain --file explanation.json --json
remotelab work review --file review.json --json
remotelab work update --file update.json --json
```

默认使用当前 `REMOTELAB_SESSION_ID` 和 `REMOTELAB_RUN_ID`。写操作归属接受该 Run 的已核人类 Request；请求体不能替换作者。证据序号须存在于来源 Session。CLI 不能批准自己的建议；批准只由原聊天输入办理。`expectedVersion` 防止覆盖另一条更新。

更新示例：

```json
{"workId":"work_...","expectedVersion":1,"status":"completed","result":"完成了具体修改及验证","evidenceRefs":[123],"artifacts":["成果路径或链接"],"methods":["已核方法入口"]}
```

建议示例：

```json
{"targetSessionId":"...","purpose":"overlap","explanation":{"summary":"另一边取消开头消息时，最终答复可能发回群主线。","relevance":"接收方正在改回复样式，也会影响同一条回复的位置。","nextAction":"先核对接收方最新实现；如果风险仍在，再确认同步这条发现。"},"content":"具体代码与隔离测试依据","impact":"仅同步给对应工作对话作参考","evidenceRefs":[123]}
```

给已有建议补上简明说明使用 `work explain`：提供 `suggestionId`、`expectedVersion`、`explanation`、当前 Session 的读取证据 `evidenceRefs` 及可选 `sourceRefs`。该入口仅为当前已核请求者所属的建议增加有作者、时间和请求来源的说明，保留原文、整理时间、发送与采用状态；不会发送参考、改变任务或让过期建议重新有效。源记录和当前读取会话分别留痕。

`GET /api/work-awareness` 将未核对的 `candidates` 与可展示的 `related` 分开，并提供记录和共同背景；`includeBackground=false` 供面板只读工作索引，避免重复加载背景。`/people` 提供涉及人物的必要规则；`/start`、`/update`、`/suggest`、`/review` 是有限写入口，没有批准 API。`review.json` 包含 `items`（至多三项，各含 `sessionId`、`workId`、检索返回的 `fingerprint`、`relation` 和具体 `reason`）及本轮 `evidenceRefs`；`relation` 为 `overlap`、`dependency` 或 `reuse`。空 `items` 是有效结果。

## 代价、恢复与验证边界

没有新增前台模型调用。默认上下文只读取必要配置与指针，不等待工作或记忆检索；显式查询采用有限本地异步 I/O，独立来源并发读取。后台学习继续复用已有轮后评审。工作查询基于温热的 Session 元数据，查询代价仍随已登记记录数量增加。每 Session 最多 64 项工作、64 项建议、最近 8 条输入及每工作最近 8 条结果。人员每次最多读 8 份、每份最多 2 MiB（与受管理档案的存储读取限制一致），命名投影仍约 3500 字符；编码历史只供解析，不进入投影。公司文件最多 32 KiB、相关章节约 1800 字符；这些预算适用于显式查询，默认输入不携带相关工作投影。预算按完整条目削减，未投影的重要来源有提示。公司适用判断和词匹配是有限启发式，不是全语义检索。

记录以 Session 的 `workAwareness` 为唯一持久状态，`work_event` 为审计来源；查询和面板是派生视图，项目主账仍保持原位置。元数据更新在现有串行变更机制中完成，不另建跨实例锁或占工租约。审计追加失败返回 `auditError`，不能靠重发改变已提交的决定。发布已存而未留原生收据时，以收件记录为准，不盲目重试。部署前启动的旧 detached Harness 保持其原运行版本；没有声明防护协议的旧运行只接收可查的参考记录，不注入原生输入。新轮从当前源码构建上下文。

隔离测试覆盖同时开工与双向检索、草稿／送达／采用边界、版本冲突、结果回收、多人引用的姓名与适用范围、普通问法与公司背景、更正／损坏／缺失／超预算、UI 仅填人类草稿、原生输入去重与问题保护。原生测试使用可控模拟 Harness，可以证明传输和状态保护，不能代替真实模型在全部语言情境下都遵守规则。正式效果还要观察实际回答、漏检、误报、读取延迟和上下文开销；不通过向真实群发测试消息来验收。

## 个人并行试用与明确交接

并行使用独立个人选择 `parallelWork` 和接受输入时保存的 `parallelWorkPolicy`。它仅判断当前已授权目标中有哪些可以独立推进的分工；不注入主动误发识别或自动分流指引。新输入的 `messageRoutingPolicy` 固定为 `none`。主线另开回复话题、已有话题接续和有明确人类指令的 `work route handoff` 保留原入口、身份与登记范围检查。

实例沿用 `<CONFIG_DIR>/group-routing-pilot.json` 中已经登记的 route／tenant／chat 和个人范围，不修改这个文件来扩群。个人还须开启 `parallelWork`，两层条件都满足才启用；新用户仍默认关闭。旧个人 `routing=experimental` 只作为原并行选择的只读兼容，显式保存的 `parallelWork=false` 优先，不批量重写配置、不恢复自动分流。已接受请求保留快照，旧运行和已批准的转交可完成或停止；新输入不会继承另一人的开关。

```json
{"version":2,"enabled":true,"trialId":"personal-execution-v2","personIds":["person_example"],"crossGroupSync":true,"groups":[{"sourceRouteId":"bot-route","tenantKey":"tenant","chatId":"chat","folder":"/absolute/workspace","activatedAt":"2026-10-15T00:00:00.000Z"}]}
```

设置入口：Web“设置 → 消息设置 → 多项工作并行”、飞书私聊“我的设置”及登记群配置卡。`remotelab message-replies parallel-work status|on|off --json` 按当前接受的人类请求核对本人，保留其他回复选择，作用于保存后接受的新输入。旧 `routing` 设置操作仅兼容为并行开关，返回的 `routing` 始终为 `none`；不能用旧卡或旧客户端重新开启自动分流。

并行关闭后，普通输入继续当前话题，已存在计划的停止、补充、回答和结果回收不依赖新开关。明确交接的传输代码与回执仍保留，方便后续独立修订分流，而不影响正在运行的任务。是否部署、本人是否开启、真实分支是否交付分别核验。

### 讨论转开工确认卡

可交给当前 Harness 的请求：

> 当前讨论已形成具体工作。仅在主动参与模式下判断是否值得提开工卡；使用已登记的项目关系确定干活群，展示目标、已定方案与范围、来源、未决项、目标群和验收。由人在原生问题卡选择移交后才创建工作话题。其他选择继续留在原讨论。

本入口不依赖个人分流试点或群名，不启用通用新话题自动分流。主模型结合讨论判断是否提议；平台不另调用分类模型。连接器配置的 `projectLinks` 已有 `projectId`、`discussionChatId`、`workChatId` 和显示名称，开工复用这份明确关系，不接受工具请求指定任意目标群。连接器配置从当前实例标准目录或 `feishu-bots.json` 已登记路径读取；缺失、重名或没有对应关系时明确报不可用，不猜目标。不需要开启旧 `handoffCards` 或个人 `group-routing-pilot`。

`remotelab work kickoff --file <JSON绝对路径> --json` 使用当前 Run；追加输入带实际 `sourceRequestId`。提议包为：

```json
{
  "action": "propose",
  "goal": "要完成的具体目标",
  "plan": "已定方案、执行范围和约束",
  "sources": "可核对的原讨论与资料来源",
  "unresolved": "尚未解决的问题；没有则写无",
  "acceptance": "怎样判定交付可用"
}
```

返回的 `question.title` 和 `question.options` 必须完整交给 Harness 原生提问工具（不要重写或截短预览），现有飞书原生问题卡负责显示与回调。三个选择是“移交干活群并开工”“继续讨论”“暂不开展”。工具调用只能提出草稿或恢复已批准工作，不能批准。仅原提议输入的已核本人对完整预览的后续原生回答能批准；无回复、表情、Agent 自己调用 API、其他人点击、已过期或被新版替换的卡片都不会开工。没有实质变化的同一方案不会重复提卡；继续讨论或暂不开展后再次提交同包仍返回原决定。

提议、确认、待发送话题出队、执行启动分别读取现有参与状态。来源话题和目标群须为 `active`；`listening` 的单次邀请不能提开工卡。保存参与状态 epoch，期间切换后即使恢复 active 旧确认也不恢复，新方案需要重新展示。状态文件由参与控制器维护，开工模块只读，不新增第二份状态。

人确认后，`workAwareness.kickoffs` 保留原预览和人类输入，现有 `executionPlans` 承接一个工作分支。先创建对应干活群的独立 Session，再经持久 outbox 发布真正的话题；收到实际消息回执、绑定目标 Session 后才提交任务。原讨论收到实际话题入口，分支成果沿原计划回到原讨论验收。话题发送失败或结果未知时保持未启动，不能退回网页执行或重新创建；先核原投递回执，用现有投递恢复操作恢复同一投递。`{ "action":"resume", "proposalId":"kickoff_…" }` 只补做已有批准的创建/受理；重启会恢复已批准但尚未创建计划的情况。已切换模式的旧方案不能借 resume 复活。

维护与集成：`chat/work-kickoff.mjs` 提供提议、完整问题绑定、确认和恢复；`chat/session-manager.mjs` 在服务器读取原生待答问题后派生决定，不信任请求体的批准字段；`chat/work-execution-plans.mjs` 复用已有创建、回执启动、分支结果与主话题回收。已登记讨论群的主模型提示明确调用上述入口并原样展示问题（仅主动参与时提议），不能把既有 `work plan start` 或 `route new` 当成本功能的确认替代。

隔离验收：`tests/test-work-kickoff.mjs` 覆盖三选项、去重、其他人、旧卡、模式变化、未登记、未知/失败回执和恢复；`tests/test-work-kickoff-runtime.mjs` 用假 Harness 与假飞书提供方串起真实原生问题、卡片回调、服务器受理、实际回执绑定和子任务执行。均使用 `run-with-clean-instance-env.mjs`，不向真实群发测试消息。真实模型的提议时机和部署后的真人卡片交互仍需主话题验收。

### 飞书同题比较

在话题群新建一帖，例如 `/compare 这份方案最可能在哪一步失败？`。发起帖保留默认模型。机器人按 `/sota`、`/claude`、`/agy-c` 的配置各建一个话题。进入任一话题即可续聊，换话题不会清空其余记录。首次总结自动回到发起帖。继续讨论后，发起人可在原帖单独发 `/summary`。

- 这条命令只授权本题的三路独立作答和汇总。校验原群、发言人、原帖与消息身份，按原消息去重。三个分支分别取得飞书回执后才启动，各自保存原题、同一组附件引用和对话历史。回答时不自动注入其他分支、跨群近期消息或主话题的讨论。各自有独立工作目录，仍可能读取共同授权的资料。
- 主话题收齐终态后提交一次总结，标明未成功的分支。话题投递失败或结果不明时不盲目重发。普通追问只交给所在话题，后续汇总只收对应话题中已完成的飞书问答，排除私有标记和单独的网页输入。
- `/summary` 固定本次要汇总的新增问答。只有成功后才标记已处理，汇总期间新完成的问答留给下次。没有新增内容时沿用原总结。总结失败可重试，不重跑三路模型。

### 分工、人的选择与主话题回收

`work plan --file <JSON> --json` 复用原 Session 的 `workAwareness.executionPlans`，不另建项目主账。写包的 sourceRequestId 必须指向本次执行实际接受的人类输入。`work context` 返回计划、分支、运行/排队/等待状态及 pendingQuestion。

| action | 数据与行为 |
| --- | --- |
| record | understanding、intent、where、approach、reason，记录有实质影响的归属和执行取舍；闲聊不用逐条记录 |
| propose | goal、context、reason、branches；每条含 id/name/task/writeScope/dependsOn，1–4条并按依赖排序，不允许环。context保留原结论、来源、限制、验收要求。只建草稿，不创建Session |
| approve | planId、expectedVersion、selected、approval。先展示完整方案，异步征询选择；必须对应草稿之后同一人的新输入。代码核作者、后续输入、版本和依赖；Harness负责核对具体同意及最新工作进度，不能靠沉默、无关输入或自己的话批准，也不能重复启动原话题已做或正在做的内容 |
| start | 与propose相同，另含authorization；一项明确交办可直接启动，多项需executionMode:"parallel-sessions"，authorization说明当前人类指令已明确要求这些具体任务并行。原始输入留存，Harness核语义；不能把Agent自拟分工或转发引用当授权 |
| continue | planId、expectedVersion、selected、text；人的明确后续交办接续已结束但未停止的分支，复用原子Session、保留上轮结果并重新汇总。不能恢复停止分支或打断正在运行的父汇总 |
| amend／stop | planId、expectedVersion、selected、text；只向选定分支传达本次人的补充或停止。运行中的补充用amend；已结束分支的明确后续交办用continue。取消请求发出不等于停止完成 |
| answer | planId、branchId、questionId、text；先核当前待答问题，转交人的原答案，不能替人做授权决定 |
| resume | planId；恢复同一计划未完成的提交，不能恢复已取消计划 |

本试用中的多项任务“并行”指独立RemoteLab子Session：每条都有可打开的工作入口和持续上下文，主话题负责汇总。原生子代理、并发工具调用或同一会话分段处理不能代替这种交付。人已明确交办具体各项并要求并行时，使用start创建对应子Session并报告实际链接，不再询问同一授权；Agent额外建议的拆分才走propose/approve。引用他人的旧指令不自动构成当前开工授权。

默认在原话题直接完成已授权的工作，不因部分可独立执行而要求人选分工。只有分工会实质改变交付或沟通入口、且需要本人选择时才提出分支方案；不等待选择即可继续原任务。普通追问、纠正和同一结果的连续步骤均沿原话题接续。现有来源、授权及跨话题约束不变。

并行方案要说明各分支的任务、依赖、修改范围及主话题汇总责任。同文件写入应串行或隔离工作区。Agent额外建议的并行是可选优化：保存草稿并使用异步原生提问后，立即在原话题按不分流的默认方式推进已授权工作；没有异步工具时保留建议，不调用阻塞式工具等待可选决定。不设置等待窗口，不从未回复推断同意，不创建未批准的分支Session。默认继续原任务不需要另建串行方案。

人可以选全部、部分、串行或不拆。迟到的确认先核最新进度，仅移交仍适用、尚未执行的部分；正在执行的部分先完成或明确交接，避免两处重复执行。失效草稿用stop撤销，范围变化则按剩余工作重提方案；原任务完成后无需再拆。明确选择分支Session串行时，先改成带依赖的新方案。创建位置由工作关系决定，propose/start 的 `branchSurface` 默认 `web-silent`：后台子工作仅创建网页Session，飞书保持原主话题作为唯一沟通入口，子工作的问题和结果回主话题。人要求另开独立沟通话题时明确使用 `feishu-thread`，在当前群新建话题并关联执行Session，等真实投递回执绑定后启动；该模式的问题留在分支话题，不再向父话题重复提问。方案context和展示须说明入口，Harness结合上下文理解“开session”，不能仅凭来源为飞书就选话题。已保存计划保持原surface；没有该字段的旧后台计划继续静默执行。当前WorkPlan仍只接受试点飞书人类输入。主话题继续协调、验收和汇总，不复制完整聊天。创建Session和提交请求使用稳定标识，重试不重复开工。停止在会话创建或开场排队期间到达时，迟到的创建结果不得继续开场或启动分支；尚未发送的开场取消。执行可能先于启动回执结束；迟到回执只补运行标识，不把分支或汇总的终态退回运行中。平台版本检查不能替代Harness对原话题实际进度的核对。

独立根分支并行，依赖方等前置返回可用结果再开始；失败、取消和空结果阻断对应依赖，其他分支继续。结束后主话题排队一次核验汇总，仅核对已有成果、证据、冲突和缺口，再通过原回复地址交付；模型执行结束不等于业务验收。整个计划停止后不再唤起主话题。停止会取消该分支已接受的执行请求，不碰无关运行；外部训练或设备作业仍须用业务工具核对，不能从Agent停止推断外部作业停止。

分支问题经持久出站队列回到主话题，注明分支；主话题读取pendingQuestion后转交对应答案。结果与等待状态来自请求和原生运行记录；启动恢复复用原计划与回执，不另建轮询任务。

飞书分支先把话题原帖写入持久出站队列，实际送达并绑定到子 Session 后才启动执行；待投递、失败或送达不明时保留原分支，不能静默改成网页执行。回执驱动继续执行，启动恢复复用同一投递，不新增轮询任务。受理通知返回原话题，优先给实际飞书话题链接；飞书只返回消息 ID 时明确链接暂缺，不伪造话题 ID，也不用网页链接替代。同次就绪的分支合并通知，后续就绪的分支再补入口。分支中的追问沿话题绑定回到同一 Session；已创建的历史网页分支不自动迁移。回执批次先保存再投递，重启或重试不重复发送；仅有草稿、未选分支和未启动依赖不会显示成已经创建。投递入队仍需连接器实际送达，不能当作业务完成。通用session-spawn的可见创建通知也沿调用Run保存的回复地址回传；Web调用和隐藏子会话不会因旧群绑定而向飞书发通知。

维护入口：`chat/parallel-work-policy.mjs` 单独核对并行快照并构建上下文；`chat/work-execution-prompt.mjs` 生成给当前试点请求的 Harness／Agent 读取的分工指引；`chat/work-execution-plans.mjs` 保存计划并执行分支创建、依赖与回传；`chat/source-deliveries.mjs` 以投递回执触发话题绑定后的接续。它们是内部提示与执行机制，不是给群成员阅读的计划文档。渠道要求需同时更新提示、实现和测试。

验证入口：`tests/test-work-execution-plans.mjs` 覆盖个人/群范围、跨群确认、草稿、部分选择、依赖、失败、空结果、补充、提问、停止和恢复；`tests/test-group-routing-runtime.mjs` 通过真实受理与隔离假执行器验证子任务完成、主话题核验和原地址出站。话题投递回执、原帖绑定、失败不启动、重复回执与停止后不启动由隔离测试覆盖。隔离回归不证明真实模型理解所有语言情境；真人试用继续看漏接、误开工、耗时、重复解释和人工跟进负担，不以转接次数代替效果。

### 原 v1 单群试点历史兼容（新输入不再启用）

`<CONFIG_DIR>/group-routing-pilot.json` 是实例本地开关，不随代码默认开启：

```json
{"version":1,"enabled":true,"groups":[{"sourceRouteId":"bot-route","tenantKey":"tenant","chatId":"chat","folder":"/absolute/workspace","activatedAt":"2026-10-08T00:00:00.000Z"}]}
```

三个身份字段必须同时匹配。启用时间以前的消息保留原路径；未知时间的历史重放不进入试点。仅新增的人类飞书输入可用，自动任务、其他群、其他 Bot 和 Web 入口不获得此权限。关闭 `enabled` 停止新增分流和确认，已经接受的工作按其原话题继续，已确认复核的回传保留。不要删除 Request、Session、投递回执或重放旧群消息。

试点把消息接收、事项归属、执行位置、回复位置与展示分别保存。运行中的群主线可接收兼容的人类原生追加，每条输入保留作者、消息地址和自己的处理回执；共用执行不意味着同一业务任务或共用最终正文。主线 Harness 尽快确定去向，核对作者、授权和目标状态后把深入业务检查交到工作话题，不先做完整研究再分流。工作话题也可接收原生补充。Jev 仅异步选择社交表情，工作位置由主线 Harness 判断，不再由 Jev 同时新开话题或判断参与控制。人工静音、暂停、状态卡和明确命令仍独立生效。关闭开头展示不会清除已经选定的回复位置。

Harness 用 `remotelab work route --file packet.json --json`：

- `mode: new`：`task`、`reason`、可选 `name`。先校验并预留话题，再提交原作者输入；重试复用目的地。
- `mode: continue`：还需 `targetSessionId`。原文和附件进入原工作话题，主线不再重复答复。可选 `requestIds` 只能来自同一次正在执行的群输入；已经有可见正文的输入不可静默搬走。
- `mode: handoff`：登记范围内的任务转交，需要 `targetSessionId`、`task`、`reason` 和可选 `requestIds`，接受现行 `thread` 和历史 `topic` 话题。原文和附件取自来源 Session 内同一已核作者的已接受输入；允许明确转交已经答过的内容。人已在本次指令中明确指定内容和目标时，加入 `authorization:{sourceRequestId,quote}`，引用该条实际接受的人类输入及其原话，直接受理，不重复询问。Harness 判断这句话是否真的授权该内容和去向；服务端校验作者、当前输入、原话、登记范围及幂等，Agent 布尔值不能批准。只有疑似误发、目标不明或由 Agent 提议时省略 authorization，返回 `preview`、`question` 和确认／拒绝字符串；把完整 question 原样交原生提问工具，由本人后续选择。自动分流开关关闭不阻止创建这种待确认草稿或执行显式转交，但不改变 new/continue/sync 的开关和权限。目标收到原作者交办并在该话题答复，接收回执和处理结果回到来源；受理不等于完成。
- `mode: sync`：还需 `targetSessionId`。`task` 是具体新信息及需要复核的问题，`reason` 解释影响。只保存草稿，先向人说明目标、内容和边界。人在来源对话输入返回的 `确认同步 sync_...` 才提交；`拒绝同步 sync_...` 拒绝。没有 Agent 批准命令。

每条普通输入由当前 Harness 对照目标与操作对象判断关系；补充、纠正、追问和明确改目标继续原任务。明显属于独立工作时先保留来源，不把它混进当前修改；只暂停受歧义影响的步骤，不新增模型分类或常驻扫描。复用已注入的小目录，不读取其他群聊天。`work discover --query <具体事项>`（`GET /api/work-awareness/discover`）按已有工作摘要查询最多三个 thread/topic 候选，排除群主线和内部 Session，只为命中项读取历史元数据，返回群归属、时间、当前状态、匹配的旧工作状态、入口及 handoff 参数。transfer 为 `explicit-instruction-or-confirmed-draft` 或 `unavailable-archived`，observation 报告查询耗时、历史元数据读取数和零正文扫描；旧工作完成后又有输入时，不能把旧完成标记当成当前话题状态。未命中不证明工作不存在，归档或已结束项默认只是历史参考；目标是否仍适合承接由 Harness 阅读必要原文判断。发现目录不会扩大试点范围。

确认按钮的数字选择由服务端按当前待答问题解析，保留真实作者、选择和时间；不信任 Agent 提交的批准布尔值。原生确认和直接输入完整确认字符串使用同一校验及去重入口。`handoff` 保留不可变原文集合、原作者、原 source context、附件、授权指令和来源投递地址，重试复用同一目标 Request；已有本人确认但受理或回执失败时，用 `{mode:"handoff",proposalId}` 恢复同一包，不重新询问同一授权；该入口拒绝未批准草稿和任何内容／目的地修改。显式指令路径同样复用上述恢复入口；同一指令重试也不会重复发送。已知受理失败释放来源占用，受理结果未知先读回目标 Request。proposal 的 approvedAt/submittedAt、lastError、receiptError 保留阶段时间和失败原因。跨群投递使用目标群地址，不继承来源群参与状态。目标有其他执行时排队，不代答该执行的问题。`work context` 中 `admissionDeliveryState`、`returnDeliveryState` 分别表示接收回执和结果回传的投递状态，队列受理不等于送达或业务完成。

原生追加工具沿用根 Run 的环境时，`sourceRequestId` 必须选取该执行中实际接受的输入；不能借其他 Session 或未进入当前执行的输入授权分流。

主线回复统一使用一份回复决定：正文、可选表情、回复位置、覆盖的输入，以及明确不发正文时的理由。主模型在最终答复前写 `<private>feishu-response:{"replyMode":"thread","requestIds":["实际原输入ID","实际补充ID"],"reaction":"Get"}</private>`，随后给正文；只有原输入时可省略 requestIds。现行话题绑定协议中，完整原生 final 若漏写整个标记，默认只回答根输入并回到原会话位置，不自动覆盖补充消息、不新开话题，也不为补标记再调模型；显式无效决定仍报错，明确静默仍保持静默。原生最终答复和输入处理记录一起提交，不再另调工具登记“已经回答”。开场只需选择 replyMode，后续沿已选位置回复。选择话题不授权另开执行或跨群转交。

跨轮接续时，原生 final 若同时列出同一会话内已结束的旧人类输入和本轮输入，旧输入只作上下文，本轮输入承担答复登记；正文沿原地址发送一次，旧结果与回执保留。仍须明确覆盖至少一条本轮输入；未知消息、其他会话、仍在执行的另一轮和已转交输入继续校验，不自动补发历史答复。

需要在执行中立即回答独立问题时，可用 `remotelab work reply --file reply.json --json`，字段为 `{sourceRequestId,text,requestIds?,replyMode?,reaction?,noTextReason?}`。它调用同一回复实现，不是第二次回执；同一答复只能选一个入口。相关补充共用一答，独立问题分别答；表情贴在该答复所归属的原消息上，正文留在已选话题。没有正文时保留理由和可选表情，不另发状态说明。开场和进展不阻止后续合并答复。

回复发布前验证所列输入确属同一执行和群，保留各自作者，拒绝已经移交、已由另一答复覆盖或不存在的输入。提问卡的真实人类回答是原任务的澄清上下文，不单独占用最终答复；原生最终答复列入这种编号时，先核验同一执行、群和问题受理回执，再从答复归属中排除，未知或跨执行编号仍拒绝。转交已经受理后，只有无正文、无附件、无表情的静默收尾可直接保留转交结果，不再报本地回复冲突。带结构化回复决定的完整原生 final 在对应输入与附件就绪后立即进入投递，不等待运行中的补问或后续工具调用结束，也不据此将整个任务标为完成。同一批尚未发布的多个最终答复由较晚答复取得重叠输入的归属；已经发布的答复保留原回执，后续合并答复只覆盖仍未回答的输入。较早答复保留它明确回答的其余输入，运行级输出索引不占用其他输入的回复位置。整份决定先持久保存，再恢复各输入记录及唯一出站消息；重启不重复发，也不凭正文猜测输入归属。实际是否回答完整仍由 Harness 判断。未列入的追加不会自动套用根输入的答案；遗漏处理继续在内部记录为未完成，不自动向群发送“未保存分流或独立回复”的程序回执，也不把模型的空答复解释成所有输入都已处理。原协议和既有投递不重放，非试点对话保持已有回复归属，群模式与个人分流范围不因本次重构扩大。

逐条回复契约在接收时保存为 `routingPilotMainlineProtocol: 2`。升级前已经接受的输入/运行沿用原契约，新输入不会 steer 进没有此契约的旧主线运行；重试保留原快照，不重放历史消息。

`sync` 的确认只授权该信息的有限复核和结果回传。目标复核排在当前工作之后，不插入活跃执行、不代答原问题、不自动修改原任务或执行新业务操作。排队期间目标任务改变会终止过期复核并回报来源。成功复核后，目标话题展示已确认的信息、来源及复核结论，并把结果写回来源投递队列；失败或过期只回报来源，不在目标公告采纳。`work context` 中 `routing` 提供来源、目的地、草稿及回传状态：`submitted` 表示已接受，`return-queued` 表示结果已进入发送队列，`targetDeliveryState` 与 `returnDeliveryState` 分别跟踪目标展示与来源回传，`delivered` 才证明对应送达；三者均不等于业务采纳。

同步回传沿用来源工作执行已经选定的回复位置，原生确认回调不会把话题改回群主线；人在已有话题确认时保留该话题。复核结果卡默认收起完整正文、表格和未决问题，首屏显示原结论摘录及原工作入口；失败原因在折叠区外可见，已经取得的部分依据与未答问题仍完整保留在详情中。展示摘录不决定工作归属，也不删减正文。无法完整表示或明确被飞书拒绝的详情卡转为完整 Markdown 文件，不回退成主线长文；发送结果未知时保留原去重保护。

飞书折叠面板不支持原生表格，因此折叠区内按行展示表格，每格保留列名和完整内容；普通展开答复仍使用原生表格。原生同步确认只更新原问题卡，不再另外发送成功状态正文；按钮与已回答内容不展示内部同步编号。Harness 收到系统处理回执后不再重复发送仅确认受理的 final，复核完成由系统回传一次。必答问题、新的实质答复及失败仍分别展示。重复确认、控制服务重启或回传入队后丢失回执，均复用原接受记录和出站内容，不重新贴全文；已经送达的历史消息不会自动批量修改。以上不改变个人开场、清单及进展设置。

原工作入口在已有飞书话题 ID 时直达该话题；只有消息 root ID 时使用可访问的 Session 入口，不把消息 ID 拼成无效的话题链接。

该试点不增加前置语义分类模型。主线接收和目标执行各有自己的必要调用；明确接续不等待后台相关工作检索，跨话题复核异步排队。实际响应速度仍需用真实输入的接收、分流、目标接受、首次回复送达时间测量，不能用本地回放耗时替代。

验证入口：`tests/test-confirmed-handoff.mjs` 验证有界发现、拒绝／过期草稿、真实原生数字确认及交接回传；`tests/test-group-routing.mjs` 检查归属、范围、拒绝、重复确认、过期和恢复；`tests/test-group-routing-runtime.mjs` 使用隔离假 Harness 验证接受、执行、完成钩子和回传队列。既有飞书回复、原生追加、参与状态和任务卡测试覆盖兼容性。真实群只由获准试测的人发送测试内容。

For explicitly selected recurring work, the [automation home](task-center-v1.md#stable-automation-home-explicit-opt-in) is a stable task-context branch with source/task links and durable definition revisions. It records source lineage but does not inherit the source transcript, model context or agreements; older full-history homes can be explicitly replaced while retaining their history. Individual execution Sessions point back to that home. Reading status does not send a message to the worker or queue behind its active Run. Discussion references supplied with an adjustment are retained as reported provenance, not verified authorization.

新输入的 `routing=none` 限制自动转交工作 Session，不限制主模型在群主线首个可见回复前选择话题回复。话题回复标记不会自行创建独立工作 Session；已有可见投递继续锁定原位置。另开或接续工作 Session 仍遵循本条输入的授权与分流策略，表情不参与这两项选择。

### Parallel work availability and settings

Parallel suggestions are on by default for verified members in registered Feishu groups. A v2 scope with `personalOptIn: true` admits every verified member without a participant allowlist or enrollment step; route, tenant, group and activation checks still apply. An explicit personal `parallelWork: false` disables suggestions for subsequent inputs, while accepted work retains its snapshot. Other personal features, including self-review and memory learning, are not enrolled by this default.

The Web and personal Feishu settings show “多项工作并行” without a trial label. Shared group cards no longer expose the parallel trial section, participant roster or enrollment buttons. Existing cards are updated through their normal patch path; old signed callbacks remain compatible with the personal preference. The runtime prompt carries the collaboration instructions and current plans, without trial labels or enrollment identifiers. Explicitly requested branches start directly; Agent-suggested splits still require the person's choice. Background branches return to the original topic, and a separate Feishu topic is created only when requested.

## 群内交付审阅与反馈回传

对 Agent 说明：“把这份成果发到指定群请大家审阅，把与这次成果相关的反馈带回当前工作。”发送前应明确目标群、实际正文和反馈范围；尚未获得这三项授权时先展示具体内容请人确认。普通分享、旧群消息、同项目标签不会自动建立审阅关系。

| 用途 | 谁继续负责工作 | 群主 Session 的作用 |
| --- | --- | --- |
| 误发任务转交 `handoff` | 本人明确指定或确认的目标话题 | 已有明确交办直接交接；疑似误发先确认 |
| 参考同步 `sync` | 两边保持各自工作 | 对已批准的信息复核影响 |
| 并行子任务 `plan` | 主话题验收，子 Session 承担明确分工 | 汇总分支结果 |
| 交付审阅 `delivery` | 发出成果的原工作 | 阅读、解释、讨论，选择相关反馈回传 |

群主不是被绕过的收件箱。已知事实可直接回答，意见含糊时先讨论，缺陷、修改意见、验收结论或需要原上下文解决的问题应及时回传。可以一边在群里解释，一边回传；无须机械三选一，也不要求每条发言都回复。回传保留各人的原文、作者、附件、群内已答内容和未解决事项，不要求人再次去原工作喊“读一下群”。

实现复用 Session 元数据、消息 outbox、Request 队列与完成回执。`work delivery --file <JSON> --json` 有三个操作：

- `publish`：`key`、`chatId`、`text`、`scope`、`authorization`。Harness 核对当前真实人类指令确已授权发送和反馈回传；`authorization` 记录依据，不是新的批准按钮。服务端从当前输入固定原工作、作者、Bot 和租户，只能向已登记群发送。相同输入与 `key` 重试复用原正文及发送队列，修改内容会拒绝。初版发送文本（可包含成果链接），不隐式复制附件或整段私有上下文。实际发送回执中的消息 ID 才建立可用的反馈入口；未知或失败状态不宣称已送达。回执晚于成员反馈写入时，取得真实消息回执后仍可接收该发布建立以来的相关反馈，不把回执写入时间误当成发送时间。
- `feedback`：`originSessionId`、`reviewId`、实际 `messageId`、`requestIds`、`reason`、`handled`、`unresolved`。只收本次执行实际接受的该群人类消息，最多八条，支持多位作者。语义关联由当前 Harness 判断并说明依据，工具验证消息来源和已发送的审阅关系；不能把任意群消息自动归入。群主仍保留本地答复责任。重复或交叠输入不会再次开工；丢失受理回执时重试同一包，原工作按既有队列接收，不拿反馈回答正在等待的人类确认。
- `close`：原发布人从原工作提交 `reviewId`、`expectedVersion`、`reason`。关闭后不收新反馈，也不启动尚未准备的反馈处理；已经运行的处理不被冒称为取消。需要停止正在执行的工作仍走原停止入口。

原工作收到反馈后结合已有上下文处理，只继续既有授权内的工作；暂停或停止的任务不因反馈恢复，新增要求或冲突决定交有权人判断。同一发布下的原始消息即使从不同群 Session 再次回传也会去重。结果回原工作入口；不会自动再次发到审阅群，也不会自动另开工作或转移群绑定。群主下一次处理消息时能读到反馈处理状态，但不自动获得原工作回复的正文；处理结束不等于反馈验收通过。是否再向群里解释、需要哪些可公开内容，由群主结合授权判断。没有后台群监听器、定时扫群或新增分类模型；现有群参与设置仍决定哪些输入交给 Harness。每群最多保留八项打开的审阅，更多成果应先结束旧审阅。

`work context` 的 `deliveryReviews` 可读发送、反馈受理、处理结果及关闭状态；自动上下文只带关联元数据和摘要。普通工具已发出的旧消息暂不自动补绑定，需要明确来源与新的授权后再处理，不能把未知来源猜成原工作。隔离测试 `tests/test-delivery-review.mjs` 覆盖实际回执、归属不变、多作者与附件、重复/丢失回执、关闭及原生确认隔离；真实群发送及自然反馈效果单独验收，不由模拟测试替代。

默认主动参与的连接器配置与开工接口共用同一默认值；显式旁听、暂停和禁用设置仍保留。参与模式变化阻止尚未启动的开工，但不取消已完成工作的主话题结果回收。回复位置由主会话判断：简短交流可原地回复，复杂事项或需要持续跟进的讨论用话题，已有话题继续原话题。话题回复不需要转交任务的确认；另建执行会话、跨群转交仍走各自授权流程。

## Personal parallel text presentation trial

A verified person can ask: “Try explicit main/branch progress headings for my new parallel tasks for seven days, then restore the original presentation and review the results.” Use `remotelab message-replies parallel-display on --days 7 --json`; `status` reads the exact window and `off` stops new presentation immediately. The current-run API resolves the accepted human identity. It does not accept another person's ID, change parallel enrollment or alter other reply preferences. The small trial setting and its source/audit live under that person's existing preferences.

Only newly created WorkPlans for the opted-in author capture `displayTrial`. Current WorkPlan admission remains limited to the registered Feishu groups; this trial does not add Web or private-chat plan creation. Background Web children and requested Feishu child topics inherit their actual plan/branch identity. Existing plans, other people in the same group and ordinary work retain their previous presentation. Branch numbers follow the saved plan order, including when a later branch finishes first; concurrent plans include their task names when needed.

The Harness receives `主对话进展` / `分支 N｜名称进展` instructions for progress and corresponding result headings. Admission notices, forwarded questions and topic delivery failures use deterministic labels. Parent review receives the fixed branch mapping and keeps “branch result available” separate from overall acceptance. This is a text-format trial: no new progress relay, card, periodic message, extra model or scheduling policy is introduced; existing progress tags, card disclosure, destinations and delivery deduplication remain authoritative. Model-written progress is evaluated in natural use, not certified by template tests.

New contexts and automatic notices check the wall-clock expiry and current setting. Already accepted model turns retain their input snapshot and may finish using their accepted format; previously delivered text is never rewritten. A later re-enable has a new revision and does not enroll old plans. Disabling the display does not cancel any business work or suppress its results.

For the bounded review, reuse WorkPlan `displayTrial`, existing Request/history and actual delivery receipts. Count eligible plans and branches, inspect main/branch attribution, duplicate notices and mistaken whole-task completion, and link the person's corrections to the original task. Report absent natural samples explicitly. Schedule one end-of-window continuation in the original topic when requested; do not add a periodic watcher or silently renew the trial.

Validation: `tests/test-parallel-display-trial.mjs` and `tests/test-work-execution-plans.mjs` cover identity isolation, preservation of unrelated settings, expiry/off, fixed labels, original routing, duplicate question replay and review mapping using isolated stores.
