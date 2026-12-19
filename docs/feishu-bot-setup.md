# Feishu Bot Setup Contract (Prompt-First)

This document is the rollout contract for asking an AI agent on the RemoteLab machine to wire a Feishu connector.

The human should mostly stay in one conversation with that agent, hand over the needed context in one concentrated round, and only leave the chat for explicit `[HUMAN]` console or client steps.

## Copy this prompt

```text
I want you to set up a RemoteLab-backed Feishu bot on this machine.

Follow `docs/feishu-bot-setup.md` in this repository as the setup contract.
Keep the workflow inside this chat.
Before doing work, collect every missing input in one message so I can answer once.
Do every automatable step yourself.
After my reply, continue autonomously and only stop for true `[HUMAN]` steps or final completion.
When you stop, tell me exactly what I need to click or send, and how you'll verify the next state afterward.
```

## Outcome

By the end of this flow you should have:

- one self-built Feishu app bot
- subscribed inbound events: `im.message.receive_v1` and `im.chat.member.bot.added_v1`
- one local `feishu-connector` using persistent connection
- one working private-chat validation path
- RemoteLab sessions created or reused behind the bot
- AI-generated RemoteLab attachments delivered back to the originating Feishu conversation

This rollout stays intentionally narrow at first:

- self-built app bot, not a custom group webhook bot
- same-tenant rollout first, not cross-tenant distribution
- private chat first, group support later
- persistent connection / long connection, not public webhook mode
- reply handling supports text, inbound images/rich posts, and outbound AI-generated file/image attachments

## One-round input handoff

The AI should try to confirm the whole packet below in one early exchange.

- region: `feishu-cn` for `open.feishu.cn` or `lark-global` for `open.larksuite.com`
- the first validation user is in the same Feishu tenant as the app
- which RemoteLab session tool should back the bot by default
- whether V0 should start with `all` or `whitelist`

If the app does not exist yet, the AI should tell the human in one pass which console outputs it will need back later, rather than asking for them one at a time.

## [HUMAN] steps

1. Create a self-built Feishu app.
2. Enable the app's bot capability.
3. Open the minimum IM read and send permissions needed for private chat, plus `im:resource` (获取与上传图片或文件资源).
4. Subscribe `im.message.receive_v1` and `im.chat.member.bot.added_v1` under Tenant Token-Based Subscription; use `card.action.trigger` for the group configuration controls.
5. Choose persistent connection / long connection as the inbound mode.
6. Add the first tester to app availability scope and publish or apply the current version.
7. Send the AI this handoff payload:

```text
Feishu bot setup ready.

App ID: ...
App Secret: ...
Region: Feishu CN / Lark Global
Subscribed event: im.message.receive_v1
My user is in app availability scope: yes / no
I can already search the bot in Feishu: yes / no
```

8. After the AI reports the connector is online, send a private test message to the bot.

Prefer one Feishu-console visit that covers app creation, permissions, event subscription, persistent connection mode, availability scope, and publish/apply before returning to the AI.

## Important human-side notes

- Start with same-tenant private chat; do not start with cross-tenant distribution.
- If the console warns `No connection detected`, let the AI bring the connector online first, then return and save persistent connection mode again.
- If outbound later fails with Feishu error `99991672`, enable the exact IM send permission named in the error message.
- Reply images must be no larger than 10 MB; other reply files must be no larger than 30 MB. Larger images are sent as ordinary files when they fit the 30 MB file limit. A file over 30 MB fails once, whether detected from metadata, the download stream or the final buffer. Temporary network failures during preparation still retry.
- If you want the bot to add a quick “I’m looking” reaction before the real reply lands, also enable `发送、删除消息表情回复 (im:message.reactions:write_only)`.

## AI execution contract

- ensure the RemoteLab chat server is running at `http://127.0.0.1:7690`
- front-load all missing context and expected return payloads so the human can finish the console work in as few interruptions as possible
- create `~/.config/remotelab/feishu-connector/config.json`
- run `npm run feishu:ops -- discover`, then use `npm run feishu:ops -- restart --bot <bot-id>` so the recorded config and runtime owner select the exact connector
- use `npm run feishu:check -- --watch 15` and the connector logs to validate inbound and outbound behavior
- keep the rollout inside this conversation; when a console fix is required, pause with a precise `[HUMAN]` instruction
- if V0 succeeds, optionally suggest widening availability or switching from `all` to `whitelist`

## Fast operator commands

Use the built-in ops wrapper when you need a short, repeatable troubleshooting loop instead of ad-hoc shell steps.

```bash
npm run feishu:ops -- discover
npm run feishu:ops -- list
npm run feishu:ops -- status
npm run feishu:ops -- restart
npm run feishu:ops -- backfill --count 2 --tool micro-agent --model gpt-5.4 --effort low
```

Notes:

- `status` shows the active runtime, whether the connector process is up, the latest inbound event, and recent text messages that were recorded as `silent_no_reply`
- `restart` refreshes the Bot registry, uses the exact recorded systemd unit when present, and otherwise passes the selected config to the local instance helper
- `backfill` creates a fresh reply session and drafts a catch-up reply for recent silent text messages; add `--dry-run` to inspect the target and prompt without sending
- if `backfill` fails with `Bot/User can NOT be out of the chat`, the bot is no longer in that chat, so the draft exists but Feishu will refuse delivery until the bot is added back

### Group announcement context

New group topics/threads automatically read their group's announcement using
Bot scope `im:chat.announcement:read`. Bound discussion/work chats both use the
discussion chat announcement as their shared project context. Text and links are captured per topic;
subsequent replies reuse that snapshot and omit it from the model input after
confirmed Harness receipt. New topics read later edits. Empty, unreadable,
truncated and non-text content are marked explicitly. No announcement is edited.
See [topic announcement context](connector-turn-context.md#feishu-topic-announcements-2026-10-12)
for limits, legacy support, retries and existing-topic rollout behavior.

### Harness-side Feishu CLI access

RemoteLab does not expose document or Wiki reads as connector tools. The four
former commands (`document_get`, `wiki_node_get`, `wiki_children_list`, and
`wiki_tree_list`) and their local capability server are not part of the product
surface.

The harness uses fixed `remotelab feishu` actions for recurring office work;
each action invokes the package-provided `lark-cli` with Bot identity, compact
output, and readback where supported. Other authorized operations use
`lark-cli` directly through normal shell tools. RemoteLab, the Feishu connector,
and every harness launched for the Bot run inside the same instance runtime cell:
one OS user, one home directory, one
environment contract, and one instance-owned lark-cli config directory. The
connector initializes that config from its existing Bot credentials at startup;
the App Secret is never copied into a prompt.

RemoteLab does not pin the CLI to Bot identity or reset the owner's default.
The harness can inspect authorized identities and follow the CLI's
version-matched workflow before using any Feishu capability:

```bash
lark-cli profile list
lark-cli auth status --json --verify
remotelab feishu list
remotelab feishu calendar.list --profile <bot-profile>
lark-cli skills read lark-doc
lark-cli docs +fetch --doc <docx-or-wiki-url>
```

These fixed actions are reusable recipes, not an API proxy or a handwritten
permission bridge. `lark-cli` talks
to Feishu directly with the selected Bot or user identity's actual authorization, so adding Base,
Doc write, Sheets, Drive, or another supported capability does not require a
new RemoteLab connector tool. The real security boundary is the instance's OS
user and filesystem sandbox; sibling Bot instances do not share profiles.
User access requires a user to authorize the app; receiving a message from that
person does not supply their user token. A user login belongs to the instance,
not automatically to each sender in a group. For legacy deployments explicitly
authorized to remove the former Bot-only policy, use the CLI's
`config strict-mode off --global` and `config default-as auto` in that instance.
Connector startup preserves these choices rather than reapplying restrictions.

### Multiple Bot discovery and targeted maintenance

Keep each Bot in its own config and state directory. The legacy default remains:

```text
~/.config/remotelab/feishu-connector/config.json
```

Additional Bots are discovered from:

```text
~/.config/remotelab/feishu-connectors/<bot-id>/config.json
```

Run discovery after adding a Bot. It records the Bot ID, config path, state
directory, and current process or systemd owner in
`~/.config/remotelab/feishu-bots.json`. The registry contains only an App ID
fingerprint, never the App Secret.

```bash
npm run feishu:ops -- discover --json
npm run feishu:ops -- status --bot bot-b
npm run feishu:ops -- restart --bot bot-b
```

For a config outside the standard directories, register it explicitly once:

```bash
npm run feishu:ops -- discover --config /srv/remotelab/bot-b/config.json
```

Before every Bot-targeted `status` or `restart`, discovery refreshes the
registry. A systemd-managed Bot is restarted through its exact recorded unit.
A macOS launchd-managed Bot is restarted through its exact LaunchAgent label,
with the legacy unload/load path retained as a fallback.
A directly managed Bot is restarted through its exact config path and
`storageDir`. If more than one runtime owner matches a config, restart fails
closed as ambiguous instead of choosing a process.

With no `--bot` or `--config`, the legacy `default` Bot is preferred. If no
valid Bot named `default` exists and exactly one valid Bot is discovered, that
single Bot is selected automatically. Multiple valid Bots still require an
explicit selector.

## Config contract

```json
{
  "appId": "cli_xxx",
  "appSecret": "replace-with-real-secret",
  "region": "feishu-cn",
  "loggerLevel": "info",
  "chatBaseUrl": "http://127.0.0.1:7690",
  "sessionTool": "codex",
  "systemPrompt": "You are the operations Bot. Prioritize operations context and workflows relevant to this Bot.",
  "accessPolicy": {
    "mode": "all"
  },
  "responsePolicy": {
    "group": "mention_only"
  }
}
```

Notes:

- use `feishu-cn` for `open.feishu.cn`
- use `lark-global` for `open.larksuite.com`
- omit `sessionFolder` to use the operator's home directory by default
- `groupMainlineRuntimeSelection` optionally pins the initial runtime for new
  group mainline Sessions, for example `{ "tool": "codex", "model": "gpt-6.1-sol",
  "effort": "xhigh", "thinking": false }`. Private chats and topic Sessions
  retain their existing defaults. Omit it or set it to `null` to inherit the
  connector default. Existing Sessions keep their saved runtime; update them
  through `PATCH /api/sessions/:id`. Explicit model commands take precedence.
  Restart the owning connector after changing this instance-local config.
- `systemPrompt` is the Bot's lightweight profile. The matching Session stores
  it and passes it into the harness when the Session context is initialized;
  use it to name the Bot's role, activate relevant context, and guide behavior
- a Bot prompt is an attention/context boundary; the instance runtime cell is
  the host security and capability boundary
- the connector initializes the instance-owned `lark-cli` app credentials
  without overriding identity policy or defaults; RemoteLab makes the packaged
  binary and that same config visible to harness processes
- `botId` / `sourceRouteId` remains transport addressing so replies, Topics and
  deferred results return through the Bot that owns the originating conversation
- accepted group inputs show temporary THINKING through the durable outbox;
  settlement clears it, independently of optional social reactions. Observed-only
  or blocked messages do not start processing feedback. Private-chat receipts
  keep their existing behavior. Set `groups[chatId].processingReactions: false`
  to disable automatic processing indicators for that group and its topics
- the connector forwards mostly the rendered user message plus mention-token hints, not a large blob of transport metadata
- `accessPolicy.mode` defaults to `all`; use `whitelist` when only selected senders may use the Bot

#### Department admission

Ask the agent: “Use this instance's Feishu directory departments for both Bot tasks and the web workbench. Verify the exact app, company, departments, existing accounts and administrator coverage before cutover. Keep employee websites and Session ownership unchanged.” Provide the target instance, exact departments and any individual employees who should also have ordinary access. Verify each person against the same Feishu company and app. This mode uses direct department members and explicitly selected directory identities.

- Verify `contact.v3.user.findByDepartment` with the connector's app identity, including pagination and directory visibility. Use the same app and realm as the Feishu device provider in `site-login.json`. Back up the old connector policy and sender file privately.
- In the instance config directory set `workbench-admission.json` to `{"version":1,"appId":"cli_example","realm":"example","tenantKey":"company","departmentIds":["od-example"]}` with verified values. In `feishu-connectors/<realm>/config.json`, use `"accessPolicy":{"mode":"whitelist","workbenchDepartments":true}`. Do not combine this with tenant, guest or inline sender exceptions.
- To admit all human members of specific Feishu groups (such as a mixed internal/external work group) while keeping department admission everywhere else, add exact Feishu chat IDs to `accessPolicy.allowedGroupChatIds` in `feishu-connectors/<realm>/config.json` and restart that connector. Human messages, topics and group card actions inside those exact chats pass admission regardless of sender tenant or department, while private chats, other groups, document comments and the web workbench remain restricted to the department snapshot and `additionalOpenIds`.
- For an approved employee outside those departments, add their verified app-scoped ID to the optional `additionalOpenIds` array in `workbench-admission.json`. Verify `contact.v3.user.get` first. Each refresh requires a matching human directory entry with a department and excludes any reported inactive status. A failed lookup excludes only that individual. Removing an ID revokes the individual grant. An employee who belongs to a selected department still qualifies through that department. Both paths use ordinary workbench permissions.
- The connector owns its `allowed-senders.json` snapshot. Stage a complete snapshot with `syncDepartmentMembers` in `lib/workbench-admission.mjs`, verify counts, and restart the core and that connector together. Verify both membership counts, connector readiness and the [web login boundary](employee-site-login.md). Changing the departments or individual grants requires another coordinated restart. To revert, restore the previous policy and sender file together and restart both services.
- The connector refreshes the department union every five minutes; the web service normally reads it within five seconds. Only a complete refresh replaces the snapshot. A failed refresh retries after 30 seconds. Without a matching snapshot less than 15 minutes old, human workbench and Bot admission close, not fall back to company-wide access. This does not revoke employee login or connector service authentication.

#### Other whitelist modes

To keep a Bot usable in external groups while admitting only your company's
members, set `accessPolicy.mode` to `whitelist` and put only the company's
verified tenant key in `allowed-senders.json`:

```json
{
  "openIds": [],
  "userIds": [],
  "unionIds": [],
  "tenantKeys": ["your_company_tenant_key"]
}
```

An existing whitelist file takes precedence over `accessPolicy.allowedSenders`.
Changing the mode requires restarting the owning connector; subsequent whitelist
file changes take effect on the next check. Tenant admission requires a human
sender ID and the sender's own authenticated tenant key. The event/header tenant
and the group's tenant are never substitutes. Unknown sender tenants are denied,
including event types that do not supply one, unless an exact sender ID has been
explicitly allowed. All card callbacks pass admission before any handler runs;
tenant allowlists use `operator.tenant_key`, never the callback header. Existing
role policies and individual-ID allowances retain their separate rules.

For a group whose members should all use the normal Bot workflow, set
`accessPolicy.allowedGroupChatIds` to the exact Feishu chat IDs under
`mode: "whitelist"` and restart the owning connector. Human messages, topic
follow-ups and card actions in those chats use the existing workflows and their
resource and participation rules. The connector uses the authenticated Feishu
chat ID from the event or callback. Private chats and other groups still use
sender admission. This setting grants no web login or protected-resource access.
Replies sent to an external group are visible to its members.

For one verified external group you can opt into **guest text Q&A** with
`accessPolicy.guestQa: { "chatId": "oc_...", "enabledAt": "<ISO-8601 UTC timestamp>" }`
under `mode: "whitelist"`, then restart the owning Connector. An isolated Q&A
group must be distinct from `allowedGroupChatIds`. A previously non-admitted
human must explicitly @ the Bot in that exact group on each new question in the
legacy/default `guest_mention` mode. To give everyone in this group the same
entry point, set `guestQa.mode` to `all_members` and `enabledAt` to the new
cutover time. In that mode, both company and external members can ask directly
without @, and the model can decline to interrupt messages not meant as questions
or requests. The group uses this route in place of the general executor for
incoming messages; employee tools and commands remain available on separately
authorized surfaces.

Only that message's text and whether it mentions the Bot or another participant
go to the tool-free model: no files, lookups, chat history, installation context,
or ability to take actions. The Bot replies with plain text in the original
thread. This does not admit guests to Sessions, other groups, private chats,
cards, commands, or document comments. Remove `guestQa` and restart to revoke
future use. Verify with real external and company members (both without @ in
`all_members` mode); check that private chat and other groups remain blocked
for guests. `tests/test-feishu-guest-qa.mjs` covers synthetic boundaries.

`accessPolicy` decides who may use the Bot. Newly added groups default to active
participation (`defaultGroupParticipation: "active"`): the main Session receives
discussion and decides when a useful contribution is needed. The Bot-added event
automatically creates/reuses that group's main Session and publishes a pinned
configuration card. The first admitted message is a fallback when that event is
unavailable. Existing mute, pause, card suppression, explicit `mention_only` and disabled
participation controls are preserved. Legacy `responseMode: "all"` groups use
the same three-state controller as other active groups. Set `defaultGroupParticipation` to
`"mention_only"` for a connector whose new groups should require invitations, or
set an individual group's `responseMode: "mention_only"`. Connector-wide legacy
`responsePolicy.group` remains accepted for compatibility; the new setting controls
the default. Self and peer-Bot guards apply in every mode. Explicitly passive
groups filter uninvited messages before attachment handling or model submission.
Outside strict per-message mode an accepted topic binding permits later follow-ups in that topic.
Other groups, tenants and Bots never inherit it.

Only the managed group top-notice card is continuously maintained. A background
refresh first compares displayed content and controls; unchanged data never
causes an age read, patch or replacement. Real changes update the current card;
if it is beyond the provider's 14-day window or rejected with `230031`, the
pinned card may be replaced and its top-notice binding updated. There is no
13-day renewal trigger. Suppressed or superseded bindings stay inactive.
Conversation participation cards are updated only during their current
interaction; they are never renewed by age or restored as live dashboards.
Unknown replacement sends stay pending across restart. See
[group card presentation](feishu-project-links.md) for binding evidence and
provider readback limitations.

### Require a direct mention on every group message

Ask the operator to require a direct mention for the chosen Bot and chat, preserve
other chats, and verify a fresh topic, a follow-up after a mention, and a direct
mention. Supply the exact group and Bot identity. Set only that chat's
`groups[chatId].responseMode` to `"mention_required"` and reload its connector.
Remove any prompt that asks the model to stay silent. The setting conflicts with
`participationMode`, active `proactivity` and `groupFeed`.

| Per-chat mode | Ordinary group | Native topic group |
| --- | --- | --- |
| `all` | Existing participation rules | Human inputs admitted by default |
| `mention_only` | Invite once, then continue in that thread | Legacy default admission |
| `mention_required` | Direct mention on each message | Direct mention on each message |

The strict mode checks the current event's structured Bot identifiers before
model submission, reaction selection and attachment handling. It covers new
topics, existing threads and slash commands. Plain names, quotes, mentions of
other people and @all do not qualify. Skipped discussion is excluded from automatic
history loading and linked-chat context. The connector can still store transport
receipts. A new mention can continue the same Session. Private chats, sender
access checks, self/peer-Bot guards, card actions, already admitted work and
outbound notifications keep their existing rules.

Each invited Thread creates or continues its own Session, scoped by Bot, tenant, chat
and topic. The Session answers directed requests and relevant supplements;
human-to-human chatter may remain silent,
including forwarded messages, unless explicitly told to stay silent or paused.
An accepted binding preserves Session continuity across connector restarts and
admits later unmentioned human follow-ups unless the chat requires a mention every time. Quoting a message outside a Thread does not
create topic identity; it follows the group's mainline admission policy.
Private messages are always admitted immediately after access control.
The response filter runs before commands, reactions, attachments and AI submission,
including stored-message replay. Mention matching uses the Bot's API identity.
Session fallback never bypasses sender access control or Bot loop protection.
An explicit topic mute applies independently of the group mainline.
Session-start routing
can be overridden per group with `groups` below.

### Harness and model commands

New Standard Sessions start from Auto unless the connector or a command pins a
runtime. In a Feishu group, an existing conversation that inherited a Codex
Auto tier keeps that tier. A model or Effort change to the tier takes effect
when the next turn starts, without rerouting the conversation. Manually chosen
models, experiment assignments, and in-flight turns are unchanged. New entry
messages show the model of their own run; previously sent messages are not
rewritten.
Task commands use one primary reply action, optional modifiers, then task text.
The short mobile-friendly form is `/thread task text`. Put `--harness`,
`--model`, and `--effort` before the task text when needed. The connector also
accepts the multi-line command block, with or without a blank line before the
task text. It parses the complete command shape first, rejects unknown,
duplicate, or conflicting commands, and only then applies it. A slash command
mentioned in ordinary prose is never executed.

Examples:

```text
/thread --harness codex --model gpt-5.6 --effort high 请分析这个问题并给出修复方案。
```

Multi-line form:

```text
/thread
/harness codex
/model gpt-5.6
/effort high

请分析这个问题并给出修复方案。
```

Inside an existing task thread or private conversation, use these commands:

For Antigravity, use the model name from `/model` and set its thinking level
with `/effort`. An existing model ID that includes a thinking level, such as
`gemini-4-hydrogen-high`, still selects that level.

| Command | Behavior |
| --- | --- |
| `/status` | Show the Harness, model and effort in the current scope. |
| `/log` or `/log <question>` | Continue the Session bound to this topic or chat. The model checks the Run that preceded `/log`, verifies its LangSmith status through read-only APIs, and answers the question with the relevant viewing steps. |
| `/harness` or `/harness <id>` | List available Harnesses or change the current Session. |
| `/model` or `/model <id>` | List the current Harness's models or change the current Session. |
| `/effort` or `/effort <level>` | List supported reasoning levels or change the current Session. |
| `/tier` or `/tier <sota\|quality\|balanced\|economy>` | List or change the current Session's model tier. |
| `/mute` | Stop automatic responses in the current topic or chat; explicit mentions still wake the Bot once. |
| `/unmute` | Restore the original response behavior in that topic or chat. |
| `/help` | Show these commands and the task-command format. |

`/log` resolves the current conversation binding, then freezes the prior Run
before submitting a normal model turn in that same Session. The text after
`/log`, including subsequent lines, is passed to the model as the user's
question. A bare `/log` supplies a default question.
The model verifies the trace through the authenticated, read-only
`GET /api/sessions/{id}/langsmith?format=json&runId={priorRunId}` endpoint and
explains the relevant viewing or debugging steps. If that Run is not mapped
into LangSmith, the response must distinguish a Session-level trace from a
Run-specific link. `/log` does not create another Session or publish a trace.
An unbound topic receives a short error instead of creating a Session.

`GET /api/sessions/{id}/latest-run` returns the current active Run or the
last user turn's Run ID without returning message bodies. The connector calls
it before admitting `/log`, so the diagnostic target cannot become the new
`/log` Run. The earlier historical Session search API remains available to
the model for questions that explicitly ask about historical Sessions.

The authenticated `GET /api/sessions/search?q=...` endpoint uses the instance's
normal shared Session access. Internal helper Sessions, hidden blocks, reasoning
and tool output are excluded. A disposable index under
`CONFIG_DIR/cache/session-log-search/` stores term counts, matching event positions and event cursors;
subsequent searches index only new events. `REMOTELAB_SESSION_SEARCH_CACHE_MIB`
sets the estimated memory budget for decoded indexes (64 MiB by default).
Ranking retains only the terms needed by the current query. The first search on a large history
may need a retry while the index builds. Missing/corrupt indexes are rebuilt;
unreadable histories are reported as incomplete results. Existing LangSmith
snapshot links retain their normal LangSmith access requirements.

For an on-demand lookup within the current private chat, use
`GET /api/sessions/search?scope=private-chat&sessionId=<current-session>&q=<URL-encoded-keywords>`.
The server derives the Bot route, tenant and private chat from the Session's
binding or retained original source. It selects that scope before indexing;
archived and unbound older conversations remain searchable. A missing or
non-private source returns an error rather than falling back to instance-wide
search. The filter does not change the instance's shared Session access model.
Results include up to three Sessions and three matching message excerpts per
Session, timestamps, event sequence numbers, and `eventPath` references. Read an
`eventPath` through `remotelab api GET` for the original message. This path does
not query LangSmith or fetch the provider's complete chat archive. It covers
visible user/assistant messages already recorded in RemoteLab, including long
externalized bodies; hidden blocks, reasoning and tool output are excluded.
`searchedSessionCount` reports the scope size and `incomplete` reports unreadable
histories or matching originals. The index persists across restarts and subsequent
queries read new events and selected originals, without rescanning old tool logs.

On SG Index, the same search endpoint can also return shared SG Claude and Codex text.
The separate [SG content policy](platform-skills/sg-codex-content.md) covers company
private chats and registered internal groups and topics.

Chat results use the instance's `/api/sessions/{id}/langsmith` browser entry.
The authenticated `?format=json` variant returns the exact current trace URL,
browser entry and status for read-only clients without following the redirect.
With `runId`, it also reports `runMatched`, so a root-trace fallback is not
mistaken for a link to the requested Run.
An unauthenticated GET opens RemoteLab's username/password login page, retaining
the destination (including `runId`) through failed and successful login attempts.
After RemoteLab login, the entry redirects to the verified LangSmith URL.
LangSmith still requires its own account with project access. This does not
publish the trace or grant new permissions. Other unauthenticated API requests
continue to return JSON 401 responses. Search API clients receive both the raw
`langsmithUrl` and the login-aware `langsmithEntryUrl`.

`langsmith-case-link.json` can optionally name a `historyStateDir` alongside
`stateDir` and `backfillStateDir`. Each directory is an instance-local basename
containing `state.json` for the configured `projectId`. Historical imports use
the same `sessions[id].latestSnapshot` shape as backfills, with
`kind: "historical_import"`; API clients can label those links explicitly. Publish a
snapshot into this index only after verifying the uploaded content. Preserve
original execution dates inside historical imports and distinguish import time
from execution time. A bad source does not suppress a valid link from another
configured source.

The snapshot URL must select its exact root run, using LangSmith's returned
`/r/{rootId}` or `/trace/{traceId}/run/{rootId}` address. Project overview URLs
and mismatched trace IDs are rejected. Run-specific entries support both URL
forms and retain provider query parameters such as `trace_id` and `start_time`.
An optional `workspaceId` also rejects links into an old workspace. When moving
the collector to another account or project, migrate and verify historical
traces too, then update `projectId`, `workspaceId` and all three state directories
together. A project with the same name does not imply the same traces exist in it.

`/inline` and `/thread` select reply topology; they do not copy or fork old
context. In an ordinary chat group, `/inline` uses the chat's long-lived main
Session and `/thread` creates a blank Session for a new Thread. A topic-mode
group is already a Thread surface, so it supports `/thread` but not `/inline`.
Inside an existing Thread, `/thread` is a harmless explicit restatement of the
fixed topology.

`/quick` is an independent execution-profile choice. It creates a Session with
the fixed Quick runtime at the location selected by the chat topology and
`replyPolicy`: ordinary groups may be inline or threaded, while topic-mode
groups always remain threaded. A new topic may therefore start with `/quick`
without conflicting with its Thread identity. An already-bound Standard
Session cannot be converted in place; start a new topic for a new Quick Session.

To compare answers in a Feishu topic group, start a new topic with one message.

```text
/compare 如果每周只保留一次项目同步，你会选哪个时间，为什么？
```

The original topic keeps the normal group default for a separate synthesis and
ordinary discussion. Three new topics use the same profiles as `/sota` (GPT),
`/claude` (Opus) and `/agy-c` (Gemini Carbon). Each receives the original
question and the same attachments. Text after `/compare`, including subsequent
slash commands, stays in the question. The main topic links to each answer.
Each new topic links back. Reply in any of the four topics to continue there.

The first synthesis is automatic. After further discussion, the original
requester can send `/summary` alone in the main topic. It collects new completed
Feishu exchanges without rerunning the three models. If there are none, the bot
says so. A failed synthesis can be retried with the same command.

Use this for independent answers and proposals. The models use separate
histories and working directories but may share authorized resources. All four
topics are visible to the group. This requires the updated core and connector,
an ordinary topic group with permission to post, and access to all three
shortcuts. It does not run in private chat, proactive feeds, or role-restricted
delivery mode. A missing topic receipt prevents that branch from starting.
A failed branch is marked missing in the synthesis.

Use `/sota 深入分析这个问题` to run a task with the configured SOTA tier
(default: Codex, GPT-6.3 Astra, `xhigh`). It follows the same reply placement as
`/quick`: a new conversation creates a Standard Session with the SOTA runtime;
an existing Standard Session switches to SOTA before the task is submitted.
Following messages keep that selection. An existing Quick Session has a fixed
runtime, so start a new topic to use SOTA. `/sota` requires task text and cannot
be combined with other task or runtime commands. The existing `/tier sota`
command still changes an existing Session without submitting a task.

Use `/claude 处理这个任务` to run with Claude Code, pinned to Opus 5.5
(`claude-opus-5-5`) and `high` effort. It uses the same reply placement and
Standard Session behavior as `/sota`; following messages in that Session keep
the Claude selection. It requires task text, cannot be combined with other task
or runtime commands, and cannot change an existing Quick Session. Unavailable
Claude/model selections report an error before changing the Session or starting
the task. Inbox retries reuse the saved runtime selection.

Use `/agy-h <task>`, `/agy-c <task>`, or `/agy-n <task>` for standard Antigravity on
SG. They select Gemini Hydrogen XHigh, Carbon High, or Neon XHigh respectively.
All three use the SG host CLI login for the task and follow-ups, including when a
personal login is bound. The Gemini branch of `/compare` follows `/agy-c`.
In ordinary conversations, Antigravity plans, executes, verifies and replies in
the same conversation. This includes follow-ups in existing topics. No extra
command is needed to keep the work with Antigravity.
A paused, removed or missing host login stops the request. Use `/status` to check
the selection. Use `/harness antigravity` to switch back to personal-first
[account selection](personal-antigravity.md#sg-shared-login-for-feishu).
A different login starts a new native conversation in the same topic.

Use `/agy-us hello zhangyu! calculate 1+1` to send the text after the first
separator directly to the separate US Antigravity CLI. The selected Standard
Session keeps this client for follow-ups. Native conversation history is scoped
to the original sender, bot, chat and Session. Separate topics start fresh.
Send text, screenshots or files in the command or in a follow-up. The connector
uses the same session attachment store as Claude and forwards the current
message's files over the US transport. When a resource download fails, the bot
asks for the attachment again before submitting the turn. The run records
the US input digest, conversation ID and public CLI events. Feishu returns the
final Gemini response to the originating conversation. US failures appear on that
request. See [instance setup](#configure-us-antigravity) to enable the command.

To route both Claude shortcuts to a third-party Claude Code endpoint, ask the
operator's agent to register a separate tool ID in the instance's `tools.json`
with `runtimeFamily: claude-stream-json`, `inputMode: native`, the executable
`scripts/claude-topic-provider.mjs`, and the two pinned models with `high`
reasoning. Put `baseUrl` (HTTPS) and `authToken` in the instance's private
`provider-runtime-homes/claude-topic-pilot/profile.json` (mode 0600; directory
name retained for existing Claude sessions), not in Bot settings or chat.
Set `claudeShortcutHarness` to the tool ID in the Bot's config and restart the
connector. Set up [source sharing](model-source-sharing.md) before rollout;
only senders authorized for the source can select or run it, including in an
existing Standard Session. `/claude <task>` selects
Opus 5.5 and `/claude-x <task>` selects Fable 5.2, both at `high`. Selecting an
external model sends the task and its relevant conversation context to that
provider. Claude Code uses its normal tools and permissions; the provider
credentials and native sessions remain separate from the built-in Claude Code
login. Without `claudeShortcutHarness`, `/claude` uses the built-in tool and
`/claude-x` reports that no provider is configured.

Use `/claude fast <task>` to ask Claude to execute and check the work directly
for this request. The equivalent spellings `/claude-fast` and `/claudefast`
accept the same task body. This keeps the normal Claude model, effort and access
checks. It sets a request flag, never a permanent direct-mode preference.
Use `/claude -- fast ...` for literal text beginning with the word fast.
The Core rejects Session delegation from direct Runs. Instructions also tell
Claude to avoid native subagents and external worker CLIs. This does not sandbox
the shell. Device procedures, existing safeguards and authorization still apply.

To enable plan-led execution for Claude Code, ask the operator to set
`REMOTELAB_PLANNED_CODEX_EXECUTION=1` on the selected Core, reload the Core
and check the next new Run's `executionRole`. For ordinary new and resumed
conversations, Claude Code gets `planner` unless explicitly in direct mode.
Local Antigravity runs directly in its own conversation without an injected
execution-role restriction in Feishu or Web. The Core still rejects new
delegation from older Antigravity planners that may still be running during an
upgrade, while previously accepted children can still return results.
The separate US transport, maintenance, automations and existing work plans
are outside this policy. This setting takes precedence over the older Claude
handoff setting for eligible turns. Unset it and reload to disable the policy.

The Claude parent decides the plan, constraints and acceptance checks. Simple questions
stay with the parent. Live robot operation stays with Claude. For other execution,
the parent passes the chosen approach, targets, evidence, scope and acceptance
checks to an internal Codex child. The Core selects the product default Codex
model at High for that executor only. Ordinary Codex conversations, visible
delegation and direct Claude runs keep their existing runtime selections.

The executor is instructed to inspect only what the assigned steps and checks
require, fix implementation errors within the plan, then stop after verification.
A change of strategy goes back to the planner with evidence. The Core blocks
further Session delegation. Tool scope is guided by instructions and existing
authorization and safety controls still apply.

The parent normally waits for the child result in the CLI. If an accepted wait
fails, the diagnostic identifies the existing run. Inspect it before retrying.
If the parent already ended successfully and a child finished later, the Core
can schedule one review after all linked children finish. It uses the original
initiator and delivery target. Cancellation, a changed conversation, an archived
Session or a newer user turn prevents an automatic return. The review only checks
results and reports unresolved decisions. It cannot create new child Sessions.
Inspect parent and child request records for the linkage and review receipt.

To make the older Claude-to-Codex handoff the default for an instance, ask its operator to
set `REMOTELAB_CLAUDE_CODEX_TASK_HANDOFF=1` in the Core service environment and
reload the Core through its registered service manager. On each new Run launch,
including a resumed Session, this appends developer instructions for all
`claude-stream-json` tools and models. It covers Feishu private chats, groups
and topics, Web, delegated Sessions below the existing delegation depth limit,
and Trigger or Schedule executions that actually select Claude. Internal
maintenance and already-launched Runs keep their existing prompts.

With the instance setting unset or off, `claudeCodexTaskHandoff: true` in the
selected provider's private `tools.json` entry retains the limited experiment
for the two pinned models on foreground, non-delegated Runs. Remove the entry
flag as well to turn off this experiment. A rich post can place images before
its Claude shortcut. Claude scopes real work, calls an internal Codex child through
`session-spawn --tool codex --internal --wait --json`, reviews the evidence,
and answers in the original conversation. Simple clarifications and receipt
lookups can be handled directly.

Operators can run `node scripts/review-claude-codex.mjs --days 7` in the
instance environment or add `--run <parent-run-id>` for one Run. The local
report groups enrolled Runs by launch date in Beijing and verified initiating
Person. A native follow-up in the same Run shares that row. The report joins
server-recorded delegation links to child runtime state and native thread IDs.
A completed child establishes a Codex execution. Check the parent and child
traces to judge the work assigned, its outcome and Claude's review. Parent tool
counts include coordination. Missing links, direct CLI invocations and missing
telemetry cannot establish a qualifying handoff. The report uses workflow-tagged
runtime events, contains IDs and tool counts, and excludes prompt and reply
text. Trial thresholds, participants and provider billing are managed separately.

Claude Code and Codex in the same RemoteLab instance share one memory: the
RemoteLab memory directory, reached through `~/AGENTS.md` and the shared memory
pointers (bootstrap, projects, tasks and system memory) plus the verified
Person/project context. Neither keeps a private native memory: the Claude
launcher sets `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` (operators also set
`"autoMemoryEnabled": false` in each Claude config dir's `settings.json`), and
the machine Codex `config.toml`, linked into every account home, sets
`[memories] use_memories = false` and `generate_memories = false`. Existing
`~/.codex/memories` files are history only. Switching Harnesses changes only
the Harness and model; conversation continuity uses RemoteLab's Session
continuation context, not the other provider's native thread.

Only `/inline` and `/thread` accept `--harness <id>`, `--model <id>`, and
`--effort <level>` before the task text. Use a standalone `--` before task text
that itself starts with `--`.
The removed `/fork`, `/continue`, `/f`, and `/c` forms are ordinary text, not aliases.

### Group proactivity pilot

For approved pilot groups, set `groups.<chatId>.proactivity` to a fresh epoch
string. Bot-2 reads this field at intake and before sending. Set it to
`false` to return to the group's previous intake and reply policy. Use a new
epoch on every re-enable so a queued reply from an earlier window expires
even if the connector did not observe the intervening disable.

Use `/mute` to stop automatic participation on the current main timeline or
thread. The connector keeps receiving events, skips ordinary model turns,
and checks mute again before sending. Direct Bot mentions and explicit
commands remain available. `/unmute` admits new inputs in that scope.
Drafts and delayed ordinary messages from before the resume stay suppressed.

When open, the continuing group-feed Session receives ordinary human messages.
Its reply address follows the original chat or thread. Direct mentions keep
their processing indicator. When asked to summarize a discussion or record a
task, check for relevant updates just before delivery. Keep proposals distinct
from agreed decisions.

The Harness defaults to silence during exchanges between people. It may
offer one short, checked fact or a test that distinguishes competing
explanations and affects the next decision. The prompt asks for one focused
read-only lookup at most and one contribution per discussion, with exceptions
for new corrections or blockers. These are judgment guidelines. The context
shows each source message ID separately from its parent and reports recent
candidate delivery states so discarded drafts stay out of the shared history.

To try a different participation style on one approved group's main timeline,
set `groups.<chatId>.proactivityStyle` to `"colleague"` alongside its pilot
epoch. The connector loads the style at startup. Use a fresh epoch on a style
change and restart the target connector. Omit the style and rotate the epoch
again to restore the default pilot guidance. Changing the style alone never
enables the pilot or clears a mute.

This variant asks the Harness to anticipate a useful question, check one
relevant source and allow one further lookup only for an independent gap.
Keep the one finding that helps the reader, including the conditions that
matter, and put it in ordinary conversation. These are prompt guidelines.
Direct mentions, thread replies, other groups and the send checks below
keep their existing behavior.

The connector sends only a committed final candidate. It checks that the
source still exists, drops candidates when a newer human
message appears in the same discussion, and expires candidates after 10
minutes. A durable reservation limits proactive messages to five per group
per Shanghai calendar day, including writes with an uncertain outcome. Bot
mentions do not consume this quota.

Pilot mode retires participation status cards while enabled. Move the group
introduction and project links to the existing announcement. Preserve all
existing blocks. Verify the managed card before clearing its top notice and
keep the original message and announcement backup. A clear request to stop
proactive replies for the day leaves intake and direct mentions available.
Negative feedback can be recorded without changing the quota.

To check a rollout, ask the agent to replay a past exchange offline with
outbound delivery stubbed. Keep the original mute command in one run and
omit it in a second run. Inspect the pilot marker on admitted inputs and
compare generated candidates with those surviving the send checks. Verify
that a direct request still gets an answer and a cancelled draft is never
quoted as something the group saw.

Inspect the Request's ingress, intake, context readiness, final text timestamp
and delivery receipt to measure the 10 s, 30 s and 5 s stage budgets. Provider
start and delivery latency also depend on execution capacity and Feishu
availability. Receipt deduplication considers the latest 80 relevant inputs and delivered
content records within 24 hours. Tool traffic no longer consumes this window.
Missing acceptance evidence can repeat context. Original messages stay intact.

### Start a new private conversation

New private conversations and on-demand history retrieval are standard product
features for every authorized private-chat user of a deployed Bot. They have no
per-Person trial list or opt-in switch and do not depend on the personal-settings
or personal-memory pilots. All users share the same behavior: start a fresh
context without automatically injecting old content, retain old work, and search
recorded history within the current Bot/tenant/private chat when needed.

Private mainline messages normally continue the Session bound to that Bot and
chat; a completed task does not automatically create a new context. `/new`, or
the exact private-chat menu text `新对话` / `开启新对话` / `New conversation`, creates
a blank Session and atomically moves the private-chat binding to it. The command
must stand alone; the next message supplies the new question. Discussing the
feature in a sentence does not activate it. In a group, `/new` only points the
user to an appropriate project-group topic.

The creation receipt immediately includes the new Session's saved model,
reasoning effort, Harness and direct Session link, using the instance's public
URL. It does not wait for the first question or a model run. Runtime selection
uses the same configured default as other new Feishu Sessions; a retried command
reports the existing Session's actual selection even if defaults have changed.

The old Session, work records, evidence and accepted jobs remain intact. Their
saved delivery destinations still apply; the command neither stops nor
duplicates them. The new Session has its own `privateConversationStart` marker:
provider history is fetched only after that command, and indexed replies from
older Sessions are excluded even if an old job finishes later. Native thread
IDs and old transcripts are not copied. Explicitly required references can
still be retrieved, and current identity/preferences/capability pointers remain
available. Unknown message ownership is not a private-memory access guarantee.

History ownership checks read the connector message index once per batch and
reuse that snapshot for all messages. This keeps startup replay memory from
growing with the number of Bot replies in a private conversation; later batches
read the current index, including newly recorded replies.

Private-chat runtime context carries only a short pointer to the scoped history
search above. It does not run a search or attach old excerpts/continuation
summaries automatically. When the new question refers to earlier discussion,
the Harness can search this same private chat and follow the original-message
references. Historical decisions remain reference material; retrieval does not
restart old tasks or expand the current authorization.

Creation reuses the existing atomic `replaceConversation` contract and a command
message-derived idempotency key. Repeated delivery cannot create extra Sessions
or reclaim a conversation after a newer `/new`. Different Bots, people/chats and
group topics keep separate bindings. Ordinary private chat remains available;
project work can still be started in the appropriate project group.

Expose `新对话` as a standard floating-menu send-message action for the Bot's
existing authorized audience, alongside its other shortcuts; no per-user menu
rollout is needed. The Index Bot uses the fifth item after settings/help/reports.
Configure and publish each intended application after deploying the handler;
preserve existing menu IDs, scopes, callbacks and availability. Deploying the
backend does not publish another Bot's menu or update another instance. Online
menu readback and an actual human client click are separate verification levels.

Two frequent commands have explicit stable aliases. Aliases resolve to the
canonical name before validation and execution:

| Command | Alias |
| --- | --- |
| `/model` | `/m` |
| `/quick` | `/q` |

Aliases are opt-in rather than generated from the first letter, keeping the
command surface small and avoiding collisions. A path such as `/f/data` or
`/m/checkpoints/model.bin` remains ordinary task text; only an exact command or
alias followed by whitespace or end-of-line is parsed.

Selecting any runtime option updates the complete Harness/model/effort snapshot
for subsequent Feishu messages in that Session. Selecting a different Harness
uses its own default model and effort; selecting a different model uses that
model's default effort. Invalid choices leave the current configuration intact.
Lists and `/status` are read-only. In a group with mention-only responses, mention
the Bot unless it has already joined the current thread.

Command-only blocks execute directly without creating a task. Mute and unmute
also add a non-publishing feedback turn when a Session already exists.
New Standard Sessions always start from Auto. Runtime setters change an
existing Session when one is bound, or apply to the one task in the same
command block. The next new Session starts from Auto again. Peer Bots cannot
invoke these control commands.

When a connector creates a new Session, its selected Harness/model/effort is
written as part of Session creation and sent with the first prompt. Auto is used
when no Session-local override was supplied. There is no
separate "set effort, then send the task" step. Running and already queued
Requests retain the selection frozen at admission. The Inbox saves a setter's
exact plan before applying it, so retries keep the admitted Session snapshot.

### Mute a discussion

In chats configured with `mention_required`, address commands to the Bot with a direct mention.
Send `/mute` in a task thread to stop ordinary discussion messages from starting
AI turns, including in native topic groups. Explicit conversation mute takes
precedence over their default all-message admission. The Connector drops these
messages before processing reactions, attachment downloads, Session creation
and model submission. It still records
normal transport receipts. Existing running or queued tasks continue and can
deliver their results.

An explicit mention of this Bot wakes it for that input only; the conversation
stays muted afterwards. Local settings commands remain usable under the usual
access/mention rules. `/unmute`
restores normal response routing and never replays skipped discussion. `/status`
shows the mute setting. If several Bots share a thread, address a settings
command as `@Bot /mute` to select one; other Bots ignore that addressed command.

Mute defaults to off and is persisted in the Connector's `conversation-settings`
store, keyed by Bot route, tenant, chat and topic identity. It does not require an
AI Session. Sibling topics and other Bots retain their own settings. On a group
main timeline `/mute` affects that timeline only; individual topics remain
separate. In a private chat it affects that private conversation. Peer Bots
cannot change these settings, and their explicitly mentioned handoffs retain
the existing durable loop limits.

Adding Feishu's `SHHH` ("[嘘]") reaction to a reply sent by this Bot also
mutes the reply's own main timeline or Thread. The Connector checks its outbound
message index before acting, so reacting to another sender's message has no
effect. The operator must pass the same sender access policy as message input.
The reaction itself produces no chat message. Removing it does not unmute;
`/unmute` does. A mute or unmute command, and a
`SHHH` reaction on a Bot reply, are also fed to the existing Session as
non-publishing feedback so it can reconsider its preceding participation.
The `/mute` setting still takes effect even when no Session exists.

For groups with `reactionFeedback: true`, other human reactions on this Bot's
replies are recorded as non-publishing feedback in the existing Session. A
reaction on someone else's message is ignored. These signals do not change
mute state or automatically become lasting instructions. Social reactions are optional.
Neither `quickReactions` nor legacy `feishuOutcomeRequired` adds an EatingFood fallback.
THINKING separately indicates an accepted input being processed: admission queues
its start, and completion, silence, failure or cancellation queues its removal.
Both edges use the durable outbox; restart preserves cleanup and Jev cannot clear
an ongoing indicator. A silent decision may leave no text or social reaction.
`groups[chatId].processingReactions: false` disables new THINKING lifecycles
without changing optional social reactions or reply admission. The delivery
worker also suppresses starts queued before this setting changed; existing
finished cleanup remains valid. Omission preserves the group's existing behavior.

The main model uses the same hidden response decision as text publication:
`<private>feishu-response:{"reaction":"THANKS"}</private>`. Omission retains
existing feedback; `"reaction":null` explicitly withdraws this Bot's reaction.
The outbox records the withdrawal at main-model stage 2 before cleanup, so late
stage-1 Jev feedback cannot recreate it, including after restart. Only reaction
IDs created by this Bot are removed. Unknown provider outcomes keep the existing
reconciliation behavior.

`groupReactionCandidates` selects the default supported reaction IDs for this Bot’s groups, including newly connected groups. `groups[chatId].reactionCandidates` can override that selection for an individual group. Private chats do not inherit the group selection.
The same set appears in the main-model prompt, filters Jev's choices and is
checked again before provider delivery. `[]` disables additions but permits
withdrawal. Omission retains the existing protocol catalog; it does not install
a new group policy automatically. The confirmed 2026-10-16 selection is exported
as `FEISHU_CONFIRMED_REACTION_CANDIDATES` for explicit deployment configuration:

```json
["THUMBSUP", "OK", "SOB", "TOASTED", "JOYFUL", "PROUD", "EatingFood", "Typing", "OneSecond", "THANKS", "Yes", "No", "YouAreTheBest", "OnIt"]
```

The labels, in order, are 赞、OK、流泪、衰、愉快、得意、吃饭、敲键盘、稍等、谢谢、Yes、No、送你小红花、在做了.
Source: human input `om_x100b622ba72c5ca4cd1ac80b92073aa` in parent Session
`6552263e397cac937fea3a099fa70b94`; duplicate 赞 was removed. IDs and images were
checked against the [official Feishu emoji reference](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message-reaction/emojis-introduce.md)
on 2026-10-16. `SOB` is 流泪; `CRY` (hands over mouth), `TEARS` and `LOL` are
different images. `YouAreTheBest` is the hand offering a red flower, not `ROSE`
or `PRAISE`; `THANKS` is folded hands, not `ThanksFace`. The official public
[Messenger bundle](https://sf1-scmcdn-cn.feishucdn.com/obj/feishu-static/ee/web-client/p/static/js/lark.951a2f3f.js)
also pairs 流泪 and SOB through resource 6, 衰 and TOASTED through 13, 得意 and
PROUD through 41. Jev receives only the social subset of the configured set;
EatingFood, Typing, OneSecond, Yes, No and OnIt require main-model evidence.
Both stages may choose no reaction; the main model may explicitly withdraw it.
The preset does not modify any instance's actual configuration.

Ambient group Sessions use the same light timeline instructions whether or not
`groupFeed` is enabled in ChatUI. In active mode, a message addressed to another person may receive a useful
evidence-based contribution. The model assesses added value, evidence, duplication
and interruption cost and records a brief `participationReason` in its hidden
decision; this does not accept or start the other person’s assigned task. If a Session nevertheless uses tools and completes
without a visible final answer, RemoteLab posts an incomplete-work notice with
the Session link, even if the final contained only a reaction directive. Earlier
commentary is not treated as a completed answer, and the notice does not claim
the task succeeded. The reaction delivery has a durable receipt and ordered
claim, but the reaction create call has no message-send-style idempotency UUID: an unknown
provider outcome requires reconciliation before deliberate retry.
In an explicitly enabled group, admitted human messages on the main timeline
reach a Session. Topic conversations use the same participation judgment, with their existing
conversation and task context. The personal parallel-work opt-in controls proposed independent branches. Automatic
work routing is withdrawn for new inputs; text participation, reaction choice, explicit
handoffs and response publication keep their existing contracts. An explicit @ mention normally asks for a text reply;
the model includes `OnIt` before a normal answer. A message asking for only a
reaction receives no visible text after the reaction is added.

Legacy embedded configurations can explicitly enable `jevReactions` with
`quickReactions`, `participationMode: "ambient"` and `groupFeed`; modern controlled
groups receive these defaults through `effectiveFeishuGroup`. Each admitted human message is appended once to its bound
group Session. Active inputs go directly through Request admission; an asynchronous
feedback job reads that immutable Request with `acceptedRequestId`. It does not
submit another observation input or resolve the Session a second time. Queued
and archived Requests remain readable, without adding another history event.
The main Harness receives the input without waiting for feedback context,
the fast reaction model, reaction persistence or the reaction provider. It decides whether to reply, where the
reply belongs and whether authorized work needs a separate Session.

TypeSafe Jev (`jev-1.13.0`, `POST /v1/systemone`) receives a bounded recent Session window (at most 20 messages and 5,000
characters) and two social-reaction questions in one API call: whether a reaction
is appropriate, and which emoji fits. The yes/no reaction probability must reach
0.8; the chosen social emoji must reach 0.2. This keeps uncertain participation
silent without requiring one of many similar emoji to monopolize 80% of the
probability. An explicit no-reaction decision, low support, malformed response
and provider failure are recorded separately. The observation record retains
the selected choice, both probabilities, model and latency for diagnosis. It cannot classify
participation, invitations, mode changes, work placement or handoff. It cannot
answer factual questions with Yes/No or claim work is underway or complete.
Its optional Get only acknowledges receipt. Weak support, missing credentials,
timeout and provider failure produce no reaction, never a fallback work signal.
No project report is loaded into this call; `dailyReportMemory` is retained as
compatible configuration but no longer feeds the reaction model. See the
[retired report input](feishu-daily-report-memory.md).

Main-Session responses use one decision containing reply placement, optional reaction,
answered input IDs and, for deliberate silence, a reason. Native final answers and
`work reply` use the same parser and durable response publisher. Reaction controls
are read before display cleanup; combined replies retain the selected reaction.
Text follows the selected topic, while the reaction targets the owner input's
original message. Retries recover the same decision and outbox rather than sending
another answer. Quick Jev feedback remains a separate optional stage-1 receipt;
the main model's stage-2 decision takes precedence.

Unified controlled groups and topics enable this optional Jev path by default.
Set top-level `jevReactions: false` in the connector config and restart that
connector to disable Jev for all its current and future groups and topics,
including groups with explicit `jevReactions: true`. This switch leaves message
admission, participation modes and optional main-model reactions unchanged.
Omitting the top-level switch or setting it to `true` restores the existing
per-group policy; group-level `jevReactions: false` still disables that group.
Listening and paused controls gate
Jev before any classification, just as they gate substantive participation. Supply the TypeSafe key through
`TYPESAFE_API_KEY`, or `TYPESAFE_KEY_FILE` (default: `<config-dir>/typesafe.env`,
containing `TYPESAFE_API_KEY=...`). No OpenAI API credential or Codex login is used
for this fast call. The timeout is 1,600 ms; failures do not call a slower model.

The main Session receives the message in parallel and owns the complete response,
including participation, reply placement, continuation of existing work and the
final reaction choice. It chooses inline versus Thread for the whole discussion
before the first visible opening, including earlier related messages, likely
questions, confirmation and review returns. Several short supplements can make
one discussion. Open a new work topic when the human requests it or the work needs
independent durable context and continuation. Tool use, message length and duration
alone do not require splitting. The canonical rules are
[Session conversations](../notes/current/session-conversations.md).
Each newly opened Thread has its own Session, just like a topic in a
topic group. Before substantive work or the first visible reply, the Harness uses
the existing `work route` `mode:new` command to reserve that Session and admit the
original request with necessary context. The thread Session produces the answer;
the group mainline does not repeat it. Existing topics continue their bound Session,
including after a completed turn or restart. Existing replies, accepted handoffs
and ongoing work are reused, not answered or started twice. Opening the current
message's thread does not enable routing to another existing Session.

Newly admitted ambient-group inputs carry `feishuReplyPlacementVersion: 1` and
`feishuThreadSessionVersion: 1`. A new Thread requires the creation operation above;
the display marker alone cannot create it. Inside a bound thread, or for an inline
mainline answer, the Harness supplies its response decision before visible text:

```text
<private>feishu-response:{"replyMode":"thread"}</private>
```

For a final covering related accepted inputs, include their actual IDs and an
optional reaction in that same decision, followed by the answer:

```text
<private>feishu-response:{"replyMode":"thread","requestIds":["feishu:original","feishu:supplement"],"reaction":"Get"}</private>
The answer to the original question and its supplement.
```

`requestIds` defaults to the root input for a single-input answer. In the existing
per-input mainline trial, terminal publication validates that all listed inputs
belong to the same accepted execution and group, then reserves content, placement,
reaction and coverage together. It does not require a later bookkeeping tool call.
An unrelated, transferred or already answered input cannot be claimed. Omitting an
input never means it was answered. Existing topics and already chosen destinations
remain authoritative; reactions and deliberate silence do not choose a location.
When a user adds a message during a run, the model sees the IDs of earlier accepted inputs still awaiting a reply in the same conversation. Already answered, handed-off and reference-only messages are excluded. The list is a reminder and cannot claim or resend a reply.

Old `feishu-reply` and `feishu-reaction` prefixes are parsed by compatibility
adapters, without replaying historical deliveries or changing group activation.

Missing placement retains the substantive reply instead of silently publishing
it inline. A still-running native execution receives at most one structural
protocol error, with continuation-only/reference-only protection: it cannot
restart a settled Run or answer a pending human question. No second model judges
content or chooses the location. If the execution ends without a choice, the
answer remains in Session history and the source receives a delivery-failure
notice. New-protocol inputs with a pending question receive one failure notice and a Session entry so the
human can use the original Web question controls. That notice does not select
inline placement. Old accepted inputs keep their original contract; new inputs
cannot join an incompatible old mainline execution. A suppressed unplaced
opening is not replayed after the choice is corrected.

For an immediate answer while work continues, `work reply` accepts the same
`text`, `requestIds`, `replyMode`, `reaction` and `noTextReason` fields. It is an
alternate entrance to the response publisher, not a second acknowledgement step.
Never send the same answer through both the tool and a native final. An opening
or progress receipt does not prevent a combined answer. In-flight `<reply>`
messages and native questions likewise leave the final answer available; they
do not reserve terminal input coverage as `work reply` does. Content, reaction and
input coverage recover from the original durable reservation after interruption.
Attachments follow the same selected location. A no-text decision records its
reason without creating a status paragraph. Invalid fields or input ownership
retain the answer in history and an explicit error; no model guesses its coverage.
Missing coverage remains incomplete internally; it does not authorize a transport-generated group reply. In particular, an empty final in a human-to-human discussion must not trigger a missing-bookkeeping acknowledgement for a steered input. Explicit no-text decisions record successful handling; an unmarked omission does not. The Harness still judges whether the answer actually addresses each input.

Confirmed sync returns retain the source execution's selected destination;
late callbacks do not select a new location. Their cards show a short original
excerpt and work-topic link, with the full review, tables and unresolved questions
in a closed detail panel. Feishu forbids native tables inside that panel, so
each row retains all cells with their column labels as readable text. Ordinary
unfolded replies keep native tables. This is a deterministic display contract, independent
of personal opening/progress choices and without a summary model. Failures are
visible outside the panel. If the card cannot preserve the content or is explicitly
rejected, delivery uses a complete Markdown file rather than flattening the review
into the mainline. Timeouts retain the existing uncertain-delivery fence.

Native sync confirmation updates the original question card with one readable
outcome; successful confirmation no longer creates a separate status post. The
Harness receives that system receipt separately from the preserved human choice
and must not repeat acceptance in a final. New substantive final answers, required
questions and failures still publish normally. Protocol IDs remain in durable
records; confirmation button labels and ordinary result bodies omit them.

During input preparation the connector reads its local durable outcome receipt
once and supplies a bounded snapshot to the main Session. Applied, not-recorded
and unavailable are distinct; not-recorded does not prove Jev chose silence, and
the snapshot can become stale. This read never waits for Jev or delays admission
on a feedback failure. The main Session retains a suitable existing reaction or
chooses its own when feedback is missing or unsuitable. For a directed request
it answers or work it undertakes, its instructions require a fitting final
reaction; discussion needing no reaction can deliberately omit one. This is a
Harness responsibility, not another classifier or an output-blocking gate.

Set `reaction` in the final response decision to express that choice. The old
`<private><feishu-reaction emoji="THANKS"/></private>` prefix remains compatible.
Confirming the same emoji reuses the Bot receipt without another provider create;
a changed choice replaces only its own recorded outcome after the new reaction
succeeds. The main choice takes precedence over late quick feedback, including
when it keeps the same emoji. Retries preserve the receipt. There is no automatic
emoji fallback for an omitted directive, no extra acknowledgement paragraph, and
no second task start on Jev completion or failure. Status or factual reactions
require evidence, and a reaction alone cannot replace a result after doing work.
Missing credentials produce no reaction and do not invoke another provider.
The deadline remains 1,600 ms; verify real latency and Chinese examples before
claiming the provider is usable on an instance. The request has one named
`choice` question with social emoji values and `none`; a selected emoji needs
at least 0.8 probability. Refusals and malformed or unsupported answers are
ignored. See the [official Decisions contract](https://developers.openai.com/api/docs/guides/decisions).

The reaction runs independently. A successful selection is saved under the
source message and sent through the existing durable source-delivery outbox.
It does not add temporary THINKING or ask the main model for another reaction.
A failure is logged without retrying the admitted task. If the connector exits
before selection is persisted/queued, this optional reaction can be absent;
the main task does not wait for its recovery. Concurrent processing in the
same process shares a reaction job; persisted decisions and outbox identity
prevent replay from choosing a second outcome. Historical decisions retain
their records, but their workMode, participation and binary-answer fields no
longer determine new admission or placement. A submission already durably
prepared before upgrade keeps its original Session and delivery target;
reusing a mainline observation must not omit the worker Session user event.

Topics retain ordinary topic replies. Commands, explicit mute/pause state,
access controls and Bot handoff limits retain their own admission paths.
Disable top-level `jevReactions` for the whole connector, or its group-level
setting for one group, to keep only optional main-model reaction decisions.
No mandatory receipt or final reaction is restored. Neither path uses a small
model to choose work placement.

All observed messages remain in the Session. The
group-feed nightly review preserves incremental provenance and current work
summary. A later work turn also uses the bounded Feishu conversation window
(at most 100 messages, 24 hours, 4-hour activity gap, and 48,000 characters).
The activity gap includes the time since the latest prior message. Topics use
their own latest 100 messages and the text budget, without a day/gap cutoff.
Group turns do not fetch full history or create overflow pages to read; older
material is retrieved only when needed. Private conversation paging is separate.
The existing Session compactor can shorten a long Harness context when its
token threshold is reached; it does not delete raw events. Automatic rotation
or deletion of old group Sessions is not enabled by this pilot. Before adding
either, define a measured trigger, carry-forward summary, and readback check
for unresolved decisions and tasks.

For reaction mute, the Feishu app must subscribe to
`im.message.reaction.created_v1` ("新增消息表情回复") and publish that app
version. The existing group-message read permission is required by Feishu for
the event. Connector registration alone does not enable platform delivery.

### Reply placement, Session topology, and one-shot Bot handoffs

Every chat has one long-lived main Session. A reply thread opened by that
Session can retain its originating execution; explicit independent work creates
a separate Session. A message already inside a thread reuses its recorded owner;
reply settings and commands cannot move it back to the mainline or split it.
The inbound message ID is only a delivery address and is never part of mainline
Session identity.

Groups use `participationMode: "active" | "paused"`; `ambient` remains a
compatibility alias for active participation. `defaultGroupParticipation`
accepts these modes and legacy `mention_only`. Listening is retired: old
`listening` settings and explicit saved states are read as paused, with no
observation-only ingestion or attachment download. An explicit Bot mention invites the Bot into that discussion without resuming
the whole group. The invited thread then continues normally, including after
turn completion or connector restart.

| Existing setting | Upgrade behavior |
| --- | --- |
| `responseMode: "all"` with active connector default | Ordinary groups use the active controller; native topic groups use normal conversation/steer |
| Explicit `responseMode: "mention_only"` without a participation mode | Preserve invitation-only admission for new conversations |
| `participationControls: false` | Preserve the disabled mainline control boundary; thread mentions and continuation still work |
| Explicit stored listening/paused state, or conversation mute | Preserve the scope's opt-out as paused; no observation intake |
| Thread state inherited from its group (`modeOverride: false`) | Keep independent thread execution state; group pause defaults to quiet until this discussion is explicitly invited |
| Suppressed/withdrawn status card | Retain suppression |

Modern controlled groups and topics use optional asynchronous Jev social feedback
by default. Connector-level or group-level `jevReactions: false` opts out; missing credentials
produce no reaction and never delay main-model admission. Legacy quick/group flags
no longer require a reaction or select content/work placement. The old ambient
alias is normalized by the connector's default policy; test/embedded configurations
without that default keep their explicit compatibility settings.

In ordinary groups, participation has two separate scopes: the group's default
and an invitation to a specific discussion. Pausing the group makes both mainline
messages and uninvited threads quiet. A prior Session binding or an automatically
opened thread is not an invitation. An explicit Bot mention joins the current
thread; subsequent human messages in that discussion continue without another
mention. A mainline invitation also carries into the thread opened by its reply,
using the accepted source and the provider's actual thread receipt. It does not
resume unrelated mainline messages or sibling threads.

Discussion invitations are durable and tied to the latest group/topic pause.
Completion and restart preserve them; a renewed pause ends previous invitations.
An explicit topic resume also invites participation in that topic. Reception,
model context and feedback use this same discussion state. Native topic-group
admission remains separate. Group cards describe default reception; mentioning
the Bot does not create a participation card.

Threads retain independent execution and delivery revisions: group pause does
not revoke already accepted thread replies, including a discussion invited after
its own topic mute. A topic stop still fences its old
results, and an old delivery acknowledgement cannot undo that stop or re-invite
a discussion after a newer group pause. Topic identity determines ownership;
cancellation matches that conversation's Requests rather than unrelated work in
a shared Session.

Native topic groups and ordinary groups have different participation rules.
Unless the group requires a mention on each message, human inputs in a native topic group enter their topic Session by default and
receive replies through normal Harness conversation/steer. No Jev participation
decision or participation status card gates these messages. Explicit `/mute` still
blocks ordinary input in its conversation scope; a mention of this Bot or a task
command wakes it once without clearing mute, and `/unmute` restores normal
admission. Self/bot-loop protection remains. An ordinary group's thread is not
a native topic group;
provider chat metadata determines this distinction, including restored records
and project-card discovery. A legacy delivery target marked `chatMode: thread`
only identifies reply placement; it does not establish a native topic group.
The Chat API `chat_type` means private/public group visibility; `chat_mode`
identifies group/topic/p2p. Metadata enrichment must not turn a private group
into a private conversation or bypass source-message quote replies.

For ordinary groups, the shared response policy has three decisions: the main Session decides whether
its contribution is useful, combines pending questions/corrections into one answer
when helpful, and explicitly creates a topic for independently continued work.
Existing topics keep their Session through corrections, added work and completion.
Local mainline answers quote the source message inline. Simple answers contain only the answer body. Mainline openings
and progress are suppressed even when personal display preferences enable them;
questions remain reachable. The inline final has no phase heading. Jev's
optional preliminary social feedback never gates that decision. Several matters
may share one answer; separate input IDs do not require separate messages or a
batching delay. The explicit input list has no fixed eight-message ceiling;
publication still verifies every input's accepted execution and reply ownership.
This policy is maintained once in `lib/feishu-response-decision.mjs`; surface
prompts describe the timeline/topic and optional Jev capability instead of adding
another participation or placement policy. Native topic prompts omit the redundant
topic-surface paragraph; reaction retention/withdrawal is specified once in the
response protocol. To check model behavior as well as transport, run the opt-in
`tests/test-feishu-response-live.mjs` smoke: it uses the installed Codex against
synthetic conversations, saves outputs for review, and never contacts Feishu.
The deterministic `test-feishu-response-runtime.mjs` separately covers native
steer, one combined delivery, and per-input settlement with a fixture model.

Already accepted legacy ambient inputs may have opened a topic through only the
`feishu-response` placement marker. New inputs use the independent-Session
creation contract above; a placement marker cannot create or transfer work.
Legacy delivered topic surfaces retain the originating
Session and Run as durable provenance. The first lookup also indexes pre-upgrade
archived delivered receipts once, so completed phase-one topics keep their origin. Follow-ups steer only that execution or
subsequent executions of the same topic; unrelated work in the Session cannot
absorb them. Completion before admission or before definite native acceptance
queues the supplement in the original Session and topic, retaining native
conversation context. Accepted/uncertain inputs are never replayed; cancellation
keeps unaccepted additions stopped. Older run-only continuation packets retain
their fail-closed behavior. Existing independent topic bindings take precedence.

A mainline reply/quote of a recorded outbound topic message can reuse that exact
binding. Conflicting references, unknown messages and prose/title similarity do
not choose a destination. Creating another execution Session or transferring work
to another group still uses the existing authorization workflow.

For ordinary groups using `participationControls: true`, the pinned status card shows
active or paused reception, the main Session link, its saved model and
effort, and native model/effort/prompt editing forms. Group prompts are stored
durably in `group-configuration`, with version, actor and the last 20 revisions.
They apply to subsequent inputs and new topics in that group; already accepted
Runs retain their snapshots. Model and effort controls use the existing runtime
command validation and Session persistence, and only change the main Session.
The card also exposes the main Session's current saved instructions; group
announcement context remains the native announcement. The optional Session link
is not needed to manage configuration. Without an absolute public base URL, the
card marks the external link as unconfigured while its controls remain usable.
Stale edits refresh the card instead of
overwriting a newer selection. Errors appear on the same card. Use the refresh
button after external Web edits; admitted messages and local runtime commands
also update the original card. Forms contain at most 16 prompt inputs of 1,000
characters each; longer existing prompts are shown in full without a truncating
edit form. Set that exact group's
`participationStatusCard: false` to hide the card while keeping participation
and text controls. This also suppresses publication on restart and mode changes;
withdraw the existing message and its top notice separately when requested.
Restart refreshes only existing managed group top-notice cards; it never
creates a missing card or repaints historical thread cards from remembered
conversation state, even when finishing a pending mode change.
Startup loads local group prompts before reception and checks each incoming
message against durable local participation settings. Participation cards,
project cards and workboard views recover in the
background after starting the Feishu connection. Slow or failed card requests
do not delay message reception. Admitted messages and text mode controls also
release intake after saving their state, without waiting for card publication.
Recovery checks the current control revision before completing an old stop or
cleanup, so a delayed restore cannot undo a newer resume.
Native topic records are excluded from restoration, including pending old pause
operations. An already managed group card from before conversion to native topic
mode still refreshes its group configuration, without reviving participation
controls or the old main Session. Native groups without a card remain unchanged.

The opt-in `projectCards: true` setting extends this same card to groups explicitly
registered in the instance project runtime, including ordinary work and mention-only
groups. Native topic groups are excluded. Their response policy remains unchanged, and participation buttons appear
only where that control is already enabled. Each group reuses its main Session;
the card adds the shared project document, concise skills and a paginated topic
board. Native Session invalidations and registered-source file notifications
refresh the card; per-card publication is serialized to avoid duplicate creates.
See [project group cards and opening briefs](feishu-project-links.md#project-group-agent-cards-and-opening-briefs)
for the shared brief contract. A linked brief's substantive content change also
refreshes its date on the existing managed card; date-only changes do not.
Document synchronization is independent of card availability, so a missing or
suppressed card cannot prevent the project knowledge from being updated. The
Harness receives the brief pointer and reads its body on demand. See that guide
for scope, registration, feedback and acceptance boundaries.

In ordinary groups, `/mute` pauses only the current mainline or thread. Muted
ordinary messages do not enter the Session or download attachments. `/unmute`
restores reception from that point; skipped messages are not replayed. The
removed listening commands and buttons no longer select a third state. Old
prepared observation packets are retired without ingestion or a model call.

Already accepted single-invitation replies remain deliverable when paused
reception changes to active. The delivery boundary advances on a stop, so a
later mute/resume cannot revive revoked replies. Each thread keeps its own
boundary across connector restarts. A reply routed from a mainline to a new
thread retains its original input's boundary, while later thread inputs use
their independent boundary.

Pausing a controlled conversation cancels its ongoing work and removes its
retained THINKING reactions. Cleanup treats missing messages or reactions
(231003 / 231011) as already removed; permission and transport failures retain
the receipt. Startup restores scopes separately; a failed cancellation, cleanup
or card refresh does not stop other conversations. Invitations do not create
or refresh status cards.

Definite input rejections retain their error and enqueue one failure notice in
the original conversation. A notification retry never replays rejected work.
Normal admission accepts delivered ambient-topic provenance, so an original
mainline binding does not reject its own follow-ups.
Replies to scheduled result topics also reuse their recorded Bot/chat/root
binding when optional topology or tenant metadata was not supplied by the task.
Known conflicting identifiers and explicit private/mainline bindings remain
rejected. Binding failures have a specific notice and retained reason; permanent
failures no longer ask the user to retry an unchanged input.
An expired legacy run-only reference retains its original preparation for repair;
it cannot silently create another Session. Normal origin-backed topic follow-ups
continue after completion. Mainline/private/topic lookup uses the same canonical
resolver; joining a group or changing display/group-feed settings never replaces
an existing binding. New group work, explicitly requested forks and scheduled
occurrences still use their documented creation paths.

With a public instance URL, the first accepted user message in a new interactive
chat or topic queues a separate notification containing the Session link,
Harness, model and reasoning effort. It goes to the original chat or topic
before model output is required. Turning off opening text leaves this notice
enabled. A later question, retry or restart does not repeat it. The private
`/new` receipt already serves this purpose. Passive listening and feedback
remain silent. Existing Sessions receive no backfill. Message suppression
cancels the matching unsent lease without recording a provider send.

```json
{
  "responsePolicy": { "group": "mention_only" },
  "replyPolicy": {
    "group": "thread",
    "private": "inline",
    "chats": { "oc_example_shared_mainline": "inline" }
  },
  "groups": {
    "oc_example_recordings": {
      "responseMode": "all",
      "replyMode": "thread",
      "systemPrompt": "Process incoming recordings and discuss the results in this conversation."
    }
  }
}
```

`replyPolicy.group` defaults to `thread`; `replyPolicy.private` defaults to
`inline`. `replyPolicy.chats[chatId]` and `groups[chatId].replyMode` override the
default with `inline` or `thread`. `groups[chatId]` also supports
`responseMode` (`all`/`mention_only`/`mention_required`), optional `systemPrompt`, and the
exact-chat `participationMode: "active" | "paused"` setting
(`"ambient"` remains a compatibility alias). New ordinary group mainlines use
`defaultGroupParticipation` (active by default when no legacy global mention-only policy is explicitly configured). An existing explicit `responsePolicy.group: "mention_only"` remains mention-only unless the operator selects the new default; explicit per-group policies take
precedence. A bound topic continues without another mention unless `mention_required` applies. The
group prompt is appended to global instructions and applied to existing Sessions
on their next input, while already accepted Runs retain their instruction snapshots.

Precedence is: topic-group or existing-Thread topology → explicit `/inline` or
`/thread` → exact chat-ID override → chat-type default. `/thread` starts a blank
Thread Session from an ordinary mainline and is idempotent inside a Thread; it
never copies the main Session history. `/inline` submits to the stable main
Session and is rejected in topic-mode groups or existing Threads. `/quick`
selects only the execution profile after that placement is resolved. Private
chats use the same model, although actual Thread publication still depends on
Feishu supporting Threads in that chat type.
`sessionPolicy`, `sessionMode`, `/fork`, and `/continue` are intentionally not
supported and fail configuration validation or remain ordinary message text.

### Temporary Franka Demo check-in

Operator handoff: “Enable `/demo` for this exact internal Feishu topic group until the Demo ends. Supply its chat ID, the verified sender tenant key, a private absolute state directory, the HTTPS employee desk URL, and the end time. Verify existing admission still applies and do not enable device operations.”

Set the optional connector configuration `demoCheckin` with `chatId`, `tenantKey`, `directory`, `deskUrl` and ISO `endsAt`. It is off when omitted and expires automatically. In the configured topic group, a standalone `hello`/`你好` at the start of a new topic, `/demo`, and `/demo <task>` register that topic once through ordinary authenticated intake. A plain greeting in an existing thread does not register it. The first reply welcomes the visitor and asks what they want to try; a later explicit registration returns the same round without another welcome. The durable record contains the opaque round ID, date, topic link and first triggering message ID (the latter is not projected to the desk), never task text or sender details. The separate operator desk must authorize reads of that directory; this connector adds no HTTP route or device behavior. Other groups and ordinary text retain existing routing. Optionally set `workflowEntry` to an absolute local project CLI path. In this mode the first check-in uses the normal authenticated topic Session submission, and registered follow-ups carry the same round ID and a project state-read instruction. Explicit duplicate check-ins only return the existing receipt. The connector does not dispatch devices; ordinary Q&A is not a stage transition. With optional `choiceCards: true` and `workflowEntry`, only registered topic finals at a selectable stage use the native Feishu Card 2.0 surface in place of the text final. The project state is read locally from the configured module. The warmup card stays open as the operator submits the left- and right-arm steps, and each accepted step is marked on the original card. The card asks the operator to test both arms on the device panel, then reset and release before choosing Complete Test. Complete Test closes the card, as does Skip in rounds that allow skipping warmup. Guided retest omits Skip. Fixed task and subsequent stage cards accept a single choice. Every choice submits an attributed ordinary input to the bound Session. The facilitator checks actual device receipts before advancing the stage. Readback, stable card identity, actual callback actor, group and tenant checks, stale revision rejection and submission replay prevent accidental duplicate or cross-round selection. Agent replies during an open stage keep the existing card. `tests/test-feishu-demo-stage-cards.mjs` covers the mocked delivery and callback path; a real human click is still required for live acceptance. Keep access and expiry boundaries unchanged. Verify duplicate enrollment, regular conversation, and topic URL using `tests/test-feishu-demo-checkin.mjs`, `tests/test-feishu-connector.mjs` and an actual human command in the target test group.

- A mainline task follows the configured reply mode. `thread` creates a blank
  Thread Session; `inline` reuses the chat's main Session.
- Human follow-ups in a bound Thread always reuse that Session. A leading Bot
  mention may precede `/inline` or `/thread` on the mainline. Mentioning either
  command in ordinary prose does not execute it.
- Other Bots (`app` / `bot` senders) may hand off a task only with an explicit
  mention of this Bot, even under `group: all`. Self messages remain ignored.
  Sender access control still applies; a mention does not bypass the whitelist.
  Admitted Bot messages use the same session and reply-location routing as human
  messages. Bot identity never forces a Thread reply; only the shared reply
  routing rules do so.
  **Feishu-console prerequisite:** enable and publish
  `im:message.group_at_msg.include_bot:readonly` (receive user/Bot mentions).
  The broader `im:message.group_msg.include_bot:read` also delivers Bot events,
  but is not needed just for handoffs. Ordinary `group_at_msg` / `group_msg`
  permissions only deliver user messages; changing local filtering cannot fix
  a missing upstream permission. See [Feishu's receive-event contract](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive).
- All peer Bots share **one admission per Session/thread**, not one per sender.
  Once used, later Bot events in that thread are silently ignored, including
  reply-mode and command-usage requests; humans can continue normally. The same
  bound Session cannot regain its allowance through another thread alias.
- Admission is reserved durably before reactions or AI submission. Retries of
  the same upstream event retain their reservation and use the existing request
  ID; connector restarts and human messages do not reset a thread's allowance.
  Source/root/parent messages, delivered replies, and returned thread IDs all
  retain the consumed quota in `storageDir/bot-handoffs/`. Preserve this directory
  with Inbox and delivery receipts during backup/migration; do not clear it to retry.

For an instance whose peer Bots are intentionally repeated task triggers, set
`"botHandoffPolicy": "unlimited"` in its connector config. The default is
`"once_per_session"`. This setting changes only the admission quota: self-message,
explicit-mention and sender-access checks still apply, as does normal session
routing. Existing quota records are retained, including when the default is
restored. Use the default for Bots that can reply to one another.

The default bounds Bot interaction within a Session/thread, not unrelated new top-level
messages. Verify a real peer-Bot mention after enabling the permission; local
admission tests alone do not prove platform event delivery.

### Markdown rendering

Body emoji follow the user's requested tone; transport preserves Unicode emoji
(including joined sequences) and bracketed prose. Plain prose lines containing
known Feishu aliases such as `[在做了]` / `[OnIt]` and `[吃饭]` / `[EatingFood]`
use native `emotion` nodes alongside text. Code, links, mentions and formatted
Markdown retain their original rendering; unrecognized aliases remain literal.
These body elements are separate from message reactions and never add a reaction.


Chat replies longer than 5,000 characters after hidden-content cleanup
are sent as one `完整答复.md` file in the original chat or thread, preserving the
complete visible Markdown instead of appending `[truncated]`. Replies whose
serialized message content exceeds the conservative 28KB budget also use a file.
The file replaces the text message under the same durable delivery ID, UUID and
receipt; no extra summary message is sent. Upload failures use the existing safe
retry path, while ambiguous message sends remain fenced against automatic resend.
Restart recovery replays a saved receipt without uploading or sending again.
Each Bot uses one claim loop and dispatches each eligible delivery without
waiting for other topics. Core leases keep ordered parts of the same topic
together. Saved receipts are acknowledged separately from claiming, and
ambiguous sends still use the existing no-resend policy.
Short replies retain the rendering below. Delivery notices and document comments
keep their existing behavior. Already-delivered historical messages are not resent.

In the recruiting private chat, a collaborator whose access is limited to shared
jobs and procedures receives short usage help for greetings and general questions.
Explicit jobs and SOP inquiries use the scoped read-only lookup, as do
recruiting form declarations made by a collaborator with catalog access only.

The model can emit ordinary Markdown. Replies with supported top-level GFM
tables automatically become one JSON 2.0 card: Markdown prose and native table
components retain their original order. The card fills the available width;
up to four columns share that width according to their content, while wider
tables use readable pixel widths and horizontal scrolling. Rows use automatic
height (up to 999px), with ten rows per page; every row is retained. Feishu may
clip very long cells, whose full content can be inspected in the client.
Automatic row height requires Feishu 7.33 or newer.

The converter reuses the shipped GFM parser, excludes code examples, and keeps
cell formatting, links, alignment, known mentions, code and formula images.
Thread replies and normal chat messages use the same renderer and existing
delivery UUID/receipt path; no additional model call, prompt or Skill is needed.
Ordinary replies still use `post` / `md`, retaining adjacent Markdown blocks.
Known mentions use `user_id` in posts and `id` in cards.

Replies outside supported card limits (five tables, fifty columns, a conservative
28KB payload budget), reference-style link definitions, and unsupported post
elements retain the original rich-text post. An explicit card-construction
rejection (230099) falls back to that post. Uncertain sends and rate limits do
not cause a second send. Delivery notices and document comments are unchanged.

See the [official message content contract](https://open.feishu.cn/document/server-docs/im-v1/message-content-description/create_json).
See also the [native table contract](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/content-components/table).
Some Markdown styles require a recent Feishu client. Use blank lines around
tables. Nested tables remain Markdown rather than becoming native table components.

### Formula rendering

Feishu replies support standard LaTeX delimiters: `\(...\)` or `$...$` for
inline math, and `\[...\]` or `$$...$$` for display math. Chat replies default
to text and never automatically upload formula images. The connector validates
with MathJax, then converts supported notation to readable Unicode: scripts and
symbols remain text, fractions use `(numerator)/(denominator)`, and roots use
`√(expression)`. Inline formulas stay in their paragraph; display formulas keep
a separate text paragraph. Layouts that cannot be converted without losing
content, such as matrices, retain their complete LaTeX source. This is readable
chat text, not native LaTeX typesetting: the current message content contract
does not define a formula component. Feishu documents have a separate native
formula capability.

The image helper remains available for explicitly requested image output via
`renderFormulaImages: true`. Its 2x canvas uses at least 640 pixels of width to
avoid enlarging a tightly cropped glyph in clients; total size is bounded to
1600 × 1200 pixels. Rendering or upload failures preserve the complete source.

### Inbox retry limits

Connector JSON reads use the common state helper: only a missing file returns
a default. Invalid JSON and other read failures stop the write path. Startup
cleans recognized atomic temporary files in the connector's direct state
directory only when the file owner matches and the recorded process has exited.
It does not scan historical directories or remove live-process temporary files.

The ingress Inbox persists an attempt before handling an input. An unfinished
attempt after restart counts as a process interruption; two interruptions stop
automatic replay. Ordinary retryable errors use the shared Feishu backoff and
five-attempt budget. Permanent admission failures keep their existing notice path.

When a local message POST times out, the connector reads the durable Request by
Session and request ID, and checks again before retrying a timed-out submission.
For ordinary messages without attachments, an authenticated
match on the original source context, text and delivery plan confirms admission.
The connector records `admissionRecovered` and continues normal receipt handling.
Execution and reply delivery still have independent outcomes. Remote destinations,
comparisons, unmatched or absent records retain the existing retry policy.
See `tests/test-feishu-admission-timeout.mjs`.

Exhausted inputs retain the original envelope and `retryExhausted` receipt in
`storageDir/inbox/archive`. Each original conversation gets its own notice.
For prepared message submission timeouts the monitoring destination receives
one alert per route and tenant across chats and senders. A new incident can alert
after three quiet hours. Further occurrences extend that interval across restarts.
A lost enqueue acknowledgement reuses the original delivery key and sample message ID.
Other failures retain their own notification scopes. Suppressed alerts are recorded
in each input receipt. The existing durable outbox handles both kinds of notice.

For a shared submission timeout under investigation, an operator can call
`setSubmissionTimeoutPause(storageDir + '/inbox-alerts', route, entry, { reason, requestId })`
from `connectors/feishu/inbox-failure-alerts.mjs` with a retained exhausted input.
This silences only the monitoring copy of matching prepared message timeouts
on that route and tenant across chats and senders. Each matching failure extends
the pause until three quiet hours have elapsed. Pass `null` for early resumption.
The original conversation still receives its notice. Interruptions and other
errors keep their existing alert policy. See `tests/test-feishu-inbox-failure-alerts.mjs`.

After repairing the cause, an operator may replay the retained input with a new
explicit event ID; do not remove the original receipt or reset its attempt count.

## Success state

When the core and connector restart together, startup workers share one
login attempt per connector. A recovering core (HTTP 503), refused connection
or reset connection triggers backoff starting at 250 ms and capped at 2 s
within the existing 30 s login timeout. The retry covers the login GET only.
Credential errors surface immediately. Check both the Feishu connection and,
when known senders exist, the identity reconciliation log after startup.

- the connector log contains `persistent connection ready`
- the tester can search the bot and open a private chat
- an inbound message reaches RemoteLab
- RemoteLab creates or reuses the matching session
- the bot sends a reply back into Feishu
- AI-generated Attached files arrive as native Feishu image/file messages in the same private chat, group, or topic thread

## After V0

- widen the same-tenant availability scope
- validate searchability for another coworker
- add group support only after private chat is stable
- treat cross-tenant distribution as a later marketplace or distributable-app phase

## Related internal docs

If you need deeper implementation or rollout context after the setup is working:

- `notes/feishu-bot-connector.md`
- `notes/feishu-bot-operator-checklist.md`
- `notes/feishu-bot-setup-lessons.md`
- `docs/external-message-protocol.md`

### Optional personal settings pilot

For interactive controls, the connector checks the card's original chat/message
and authorizes the callback's operator, tenant and configured app. The stored
delivery target alone is not a caller identity. If a known member sees an
unauthorized-card toast, inspect the callback path and durable receipt before
changing the role list or asking for OAuth again; see
[the external message protocol](external-message-protocol.md).

Configure `personalSettings.openIds` only for the explicitly invited testers, and
an optional credential-free HTTPS `personalSettings.webUrl`. The existing
`card.action.trigger` subscription handles these private cards as well. A normal
accepted private message produces one welcome. Subscribe to
`im.chat.access_event.bot_p2p_chat_entered_v1` to welcome an invited user on first
entry as well; both paths share persistent deduplication. `/settings`, “我的设置”
and “个人设置” send a fresh card at the bottom without model execution; “使用说明”
opens its help section. Configure native floating menus with these two message
labels (v7 ability `menu_content_type: 4`, localized names and display strategy
`3`), preserving other app settings. Publish and read back the online version;
configuration success alone is not client acceptance. New entrants do not opt
into conversational personal memory. This is a private per-Person surface, not group
participation control. See [personal settings](feishu-web-settings.md#飞书私聊个人设置卡2026-10-16小范围试用)
for identity checks, delivery recovery and separate live acceptance.

### Independent personal memory review cards

The explicitly enrolled `reviewCardPersonIds` trial in `learning-policy.json` uses the same connector/outbox and `card.action.trigger` callback. New personal memories and foreground proposals can show keep/edit/discard controls in the originating conversation. These callbacks mutate only the versioned memory; they never submit user input or a native question to the original task. Enable only for the person who requested it, with personal learning enabled. See [memory learning](memory-learning.md#独立记忆卡片试点飞书) for privacy deferral, identity/version checks, retry behavior and rollout limits.

### 消息索引存储

运行环境要求 Node.js 24+。消息索引由共用 SQLite worker 按 key 读写，启用 WAL；调用方仍传入原 `messageIndexPath`，实际数据库位于该路径加 `.sqlite`。首次启动流式导入旧 JSON，核对数量与样本后将 JSON 改名为 `.readonly-backup`，权限设为只读并长期保留。迁移错误阻断启动，不创建空索引继续工作。部署时先停止旧版索引写入进程，再启动新版本；不要同时运行旧 JSON 写入器和 SQLite 写入器。

内存验收位于存储边界：`tests/test-connector-index-memory.mjs` 在 64 MB 堆限制下运行，可传入线上索引的只读副本；测试只在临时目录迁移和回放。删除原有私聊调用方批量查询与 96 MB 专项绕行测试。


### 事件日志与永久归档

部署此存储布局时，让 Agent 先停止目标 connector，使用同一配置运行 `node scripts/feishu-connector.mjs --config <path> --migrate-state`，核对日志保留条数、会议历史与未完成数量，再启动 connector 并验证连接。该维护入口持有现有 PID 锁，运行后退出，不开第二条长连接。中断后重跑；未经迁移的旧布局拒绝启动。

事件按 UTC 日写入 `events.YYYY-MM-DD.jsonl`，旧日志迁移分片带 `.legacy`，运行中保留 30 天。启动只读当天、前一天，快速参与限最近两小时；显式消息回放可查保留的 30 天。日志迁移流式写入并同步保留分片，确认源文件没有并发变化后才移除旧日志。无日期或破损行保存在当天分片作为原始证据。

普通消息 inbox 的归档保留 90 天，由现有归档路径运行中清理；会议 inbox 不启用该删除策略。会议材料、投递回执与已读回执永久保留原存储位置，启动仅恢复 active 未完成工作，不扫描历史归档。会议历史按 ID 的恢复仍沿现有会议 retry 入口。保留期限和各目录责任见 [工程原则](engineering-principles.md#c-保留期限与启动开销原则-4)。

### Reply keys and directory lookups

The connector keeps message keys within 50 characters. Longer keys use a
stable digest of the whole input. A directory visibility denial (41050) or a
missing scope leaves the sender profile unverified. Neither error proves
message delivery failed. A new lookup can still verify updated access.

### Attachment timeouts

Each reply part has its own delivery receipt. A local timeout during attachment
download or upload, before the message API is called, returns only that part to
the bounded delivery queue. The original text and completed files stay delivered.
After message submission starts, a timeout without a receipt leaves the outcome
unknown. Check the conversation before resending. Local abort codes 20 and 23
do not indicate a Feishu rejection.

## Role-restricted application queries

`accessPolicy.mode: "roles"` replaces the flat whitelist for an instance that
needs a separate interviewer query capability. Configure `roles.appId`,
`roles.tenantKey`, exact non-overlapping `hrOpenIds`, `interviewerOpenIds`,
and optional `collaboratorOpenIds` (defaults to an empty list),
an HTTPS `endpoint`, and an absolute `credentialsPath`. The private credentials
JSON contains `apiKey` and `signingKey`; neither belongs in the repository.
No role is inferred from names, user text, tenant-wide admission or old Sessions.

HR and explicitly allowlisted non-HR collaborators retain the normal executor,
control callbacks, document comments and response delivery. Collaborators have a
separate `collaborator` role: executor admission does not identify someone as HR
or grant HR-specific application access. Keep application data permissions and
business responsibilities separate from this transport allowlist.

For a live private message from a full HR member, the connector starts a
single `Get` receipt after checking the current HR policy. Directory lookup
and recruiting workflow routing can continue in parallel with the receipt.
This acknowledges receipt only. Both direct workflow replies and model
turns keep their authorization checks. The model path skips its later
private THINKING reaction. Group feedback and restricted roles are unchanged.

Interviewers use only their own private
text or rich-text messages and the signed read-only endpoint. Natural wording,
multiline questions and followups use `chat`; the legacy list, explicit ID and
`提问 姓名或ID | 问题` forms remain compatible. The backend selects only from
the sender's authorized roster and may return a closed `nextQuery` (`answer` or
`resume`, candidate UUIDs and the unchanged original question). The connector
signs that second request to the same endpoint; redirects and arbitrary tools,
URLs or identities are never accepted. Deploy the backend protocol first.
Other identities are rejected. No interviewer message, command, retry or document
comment is submitted to the general executor. Copied list numbers are ignored;
rich text supplies only the provider-normalized message text to the same bounded
parser. It does not add attachment access or change sender authorization.
Document binding polls admit only
exact HR or collaborator provider subjects. Old unrestricted pending deliveries to other users
are cancelled; restricted replies recheck assignments immediately before sending.
Backend errors receive a fixed unavailable message without candidate data or an
OAuth request; they never fall back to a general Session.

`interview-conversations` stores per-message query snapshots and the latest
candidate IDs/question per app, tenant, sender and private chat. Context expires
after 24 hours and never grants access. Delivery replay uses the saved resolved
query and cannot overwrite a newer conversation's context. The backend must
reauthorize every selection, including cached answers and context IDs.

The connector durably binds each authenticated event to its response ID, Session
and destination before submitting or enqueueing it. The generic outbox stores
normalized addresses and drops sender/query metadata; those fields must not be
read back as authority. At delivery, the connector loads its own record and
rechecks the current role. Restricted replies use the outbox's `outbound` Session
sentinel and requery from the saved event, never from queued answer text.
Missing or mismatched records fail closed. To support older control planes,
local policy rejection is recorded as a definite failure before cancellation.

The endpoint must verify the gateway credential and HMAC over `JSON.stringify`
of the request body, then validate timestamp, app, tenant and sender and filter
records before returning data. The connector sends no HR history or files.
The response is `{text,candidateIds?}` or `{nextQuery}` (optionally wrapped in
`data`). `{reply:false}` suppresses an unrelated query without publishing text.
An explicit silent rejection at delivery cancels the reply. A backend failure
replaces it with the fixed unavailable message, never stale output.
Backend assignment, field selection,
audit and revocation rules remain the application's responsibility.

Run `node scripts/run-with-clean-instance-env.mjs node tests/test-feishu-restricted-access.mjs`
and `node scripts/run-with-clean-instance-env.mjs node tests/test-feishu-role-delivery.mjs`
and the normal connector regressions. Stage the backend and policy together;
verify unauthorized, stale, forged and unassigned queries before restarting the
bot. A staged configuration is not evidence that the running connector loaded it.

### Restricted recruiting workflow

A roles policy may configure `roles.recruitingWorkflowCommand` as a fixed absolute
executable plus fixed arguments. Authenticated private `recruiting_intern` events
(text/post and file resources) are sent as a versioned JSON stdin packet to that
business executor after sender and channel validation. Interviewers retain the read-only
query path; neither role enters the general RemoteLab executor. The business
executor must enforce current membership, candidate ownership, a closed operation
schema, original-message idempotency, bounded attempts and durable step receipts.
It may return `{handled:false}` to retain the existing scoped query behavior.

At publication the connector passes `mode:receipt` (`readOnly:true`); the executor
must recheck current authorization and return the saved result without executing
writes again. The durable role-delivery context retains normalized attachment
metadata for the original file event. The fixed command comes only from operator
configuration, never from a message or a model result. Timeout/error replies do
not imply rollback; the business receipt owns recovery of any completed steps.

### Full-HR attachment intake

`roles.hrRecruitingWorkflow: true` opts verified `hrOpenIds` into the same fixed
`recruitingWorkflowCommand` for private-chat attachments and their follow-up
instructions. The default is false. The executor must return `handled:false`
for unrelated HR work, retaining the normal Session path. It must check active
business membership and candidate scope, preserve the authenticated source
message for download, and keep durable operation receipts. Collaborators,
interviewers and groups never enter this HR path. Existing intern restrictions
are unchanged.

Handled replies are marked in the connector's trusted delivery context. Before
publication the connector invokes the executor in receipt-only mode; delivery
retries cannot repeat candidate/calendar writes. An execution failure cannot
fall through to a second model execution on the same input.

### Pool B reset-card approvals

Pool B `reset-credit` requests use the group connector as the human approval boundary. The connector accepts `批准 Reset <request-id>` or `拒绝 Reset <request-id>` only from the requesting person in the same chat and topic, then records the idempotent execution receipt. See [Pool B 重置卡审批](pool-b-reset-approval.md).

For a configured HR service, `accessPolicy.roles.hrPolicy` replaces the connector role lists with the current authoritative business policy. Existing app/tenant validation remains. This does not alter Feishu app availability or OAuth; verify those separately when onboarding a person. See [HR access](platform-skills/hr-access.md).

The persisted inbox refreshes that policy before deciding whether to admit each
input. A policy read failure keeps the original envelope pending under the inbox's
bounded retry policy. A successful read applies current revocations immediately.
Recovery from a failed read therefore happens before an authorization rejection
can complete and archive the input.

When a transient [policy read](platform-skills/hr-access.md) still fails before
publication, the delivery queue records that attempt and checks access again on
the next attempt (five delivery attempts maximum). A denial still blocks sending.
The delivery notice for a recruiting reply contains only status information.
It never repeats the business answer when the original outcome is uncertain.

### Fixed interview scorecard callbacks

A role-governed HR connector can register `accessPolicy.roles.scorecardWorkflowCommand`
(an absolute executable plus fixed arguments). Use the existing connector subscription
for `card.action.trigger`; do not launch another WebSocket consumer. The `pretrain_`
form-button namespace enters a narrow business lane, not a RemoteLab Session or general
agent. App/tenant/operator and callback shape are verified before durable inbox admission.
Admission uses the initialized policy snapshot to stay within the callback deadline;
execution refreshes authoritative policy before invoking the registered handler.
The handler must bind operator/chat/message to the original scorecard receipt and recheck
assignment at the signed business API. A scorecard can let the interviewer select the
question that was asked. The business handler verifies the question choice and ties
subsequent rating and submit actions to it. Question choice and rating update the draft.
Final Submit owns the idempotent write. Other card handlers retain their existing access gate.

This reuses the connector inbox ordering, crash/retry bounds and 90-day input archive.
The business module owns draft and submission receipts; no card data is placed into
ordinary conversation history or passed to a model. Enable only after validating the
business handler, its current permissions, and private test-card delivery.


### Configure US Antigravity

Use an existing approved US shared Antigravity login and its pinned SSH transport.
Install `scripts/agy-us-worker.py` as `~/.local/share/remotelab-agy-us/worker.py` on
that Linux host. The worker uses the signed-in `~/.local/bin/agy` and util-linux
`setpriv` with Landlock support. It runs Gemini 4 Hydrogen High in a separate
profile per origin. The native client can read files uploaded in that scope. The model must be available
to that US account. Keep credentials on the US machine.

In the instance config directory, set `agy-us.json` to an object with a
`transport` argument array for an absolute executable and its fixed arguments
that connect to the verified US host, for example
`{"transport":["/usr/bin/ssh","-T","-o","BatchMode=yes","-o","StrictHostKeyChecking=yes","approved-agy-us"]}`.
Append this entry to the instance's existing `tools.json`, using the absolute
installed script path.

```json
{"id":"agy-us","name":"US Antigravity","command":"/path/to/remotelab/scripts/agy-us.mjs","runtimeFamily":"antigravity-stream-json","inputMode":"batch","promptMode":"bare-user","models":["gemini-4-hydrogen-high"]}
```

The executable verifies the authenticated Feishu request and streams a one-line JSON header
and the exact attachment bytes to the fixed worker over stdin. The worker stores
content-addressed, read-only inputs alongside that sender’s conversation profile. Keep the source's existing sharing scope. The
worker replays the receipt for a duplicate completed input. An interrupted input
with uncertain execution returns an error. Verify two consecutive turns against
the same native conversation ID. To deactivate, remove only this tool entry.
