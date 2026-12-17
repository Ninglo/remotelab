# External Message Protocol

This document is the canonical integration contract for any external tool that wants to use RemoteLab as a **local agent runtime**.

Use it when integrating things like:

- email intake / reply workers
- GitHub issue or PR bridges
- chat bots / IM relays
- custom local automation that wants to open a session and hand work to the active agent

The key product stance is simple:

> RemoteLab does **not** care how another system models threads, issues, emails, bots, or replies.
> The connector normalizes that source into a standard message flow.
> RemoteLab accepts the message, runs the local agent, and exposes normalized session/run/event state back out.

That means platform-specific wrapping stays outside RemoteLab.

Submit normalized user content in `text` and per-input platform metadata in
`sourceContext`; bind the external conversation on `Session.conversation` and,
when the current inbound message is the reply anchor, snapshot it in
`sourceDelivery`. RemoteLab projects
the request's metadata into the existing turn Context for both the model and
the timeline. Do not append message IDs, sender headers or transport warnings
to user text. See [Connector metadata in turn Context](connector-turn-context.md)
for the snapshot, first-turn, fork and recovery contract.

---

## 0. Connector topology classes

Before designing a connector, classify it by **protocol capability**:

- **Gateway-capable**
  - the upstream platform can support a shared ingress that receives messages for multiple RemoteLab instances and routes them
  - the same connector can still be deployed as a private single-instance ingress
- **Instance-only**
  - the upstream platform cannot support a shared multi-instance gateway
  - the connector must bind directly to one RemoteLab instance

This yields the primary product rule:

> If a connector is Gateway-capable, it can also run as a single-instance connector.
> If a connector is Instance-only, it must not be modeled as a shared gateway.

Examples in the current product model:

- **Email** — Gateway-capable
- **Feishu** — Gateway-capable
- **WeChat** — Instance-only

Deployment ownership is a separate axis:

- **Official managed** — RemoteLab operates the shared ingress/bot/service
- **User owned** — the user binds their own upstream account/app/bot and RemoteLab runs the adapter

For Gateway-capable connectors, both ownership models are possible.
For Instance-only connectors such as WeChat, the normal shape is a user-owned, instance-local connector worker that is seeded and auto-started when the instance is created and never participates in cross-instance routing.

---

## 1. What RemoteLab is responsible for

RemoteLab owns only the shared conversation/runtime layer:

- authenticate the caller
- create or reuse a session
- append a new user message into that session
- execute the selected local agent tool
- persist run state and normalized events on disk
- commit request results and source-delivery outbox records together
- expose independently claimable deliveries, leases, acknowledgements, and operator resolution over HTTP
- expose status and events over HTTP
- optionally send lightweight realtime invalidation over WebSocket

RemoteLab does **not** need to know:

- whether the source was email, GitHub, Slack, Discord, WeChat export, or something else
- how the upstream system renders threads or replies
- how the connector formats the final message for that platform
- whether the upstream source is “standard chat” or a more awkward surface like GitHub issues

If the connector can turn an upstream update into “a new user message in an existing conversation”, that is enough.

---

## 2. Canonical mapping

Every integration should reduce its own model to this mapping:

| External concept | RemoteLab concept | Notes |
|---|---|---|
| upstream thread / issue / email chain / DM | session | usually one RemoteLab session per external thread |
| one upstream inbound update | message submission | one `requestId` per update |
| upstream conversation address | `conversation` | canonical Session/context binding, scoped by connector and route |
| current inbound reply anchor | `sourceDelivery` | immutable request snapshot; may select the current message within the bound scope |
| creation event key | `externalTriggerId` | idempotent creation; retained for legacy integrations |
| upstream actor metadata | `sourceContext` | per-input context, separate from the user text and delivery address |
| local agent reply | assistant events in session history | connector decides how to render or deliver them |
| source-side follow-up | another message submission | same session, new `requestId` |

This is the main simplification:

> Even something non-chat-like, such as a GitHub issue comment, is still just a user message.

The connector can add a short preface such as actor, source, URL, or thread title when that context is genuinely needed, then pass the normalized text to RemoteLab. Prefer the thinnest possible wrapper around the real user message.

---

## Session conversation binding

The canonical creation, continuation and silence rules are maintained in
[Session conversations](../notes/current/session-conversations.md), under the
[Core domain contract](../notes/current/core-domain-contract.md). This section
defines their transport mapping. Existing bindings survive completion, runtime
changes and restart; optional feedback cannot change admission or ownership.

The authenticated API accepts `conversation: { connector, sourceRouteId, target }` on
`POST /api/sessions` and `PATCH /api/sessions/:id`. Set it to `null` to detach.
`POST /api/session-conversations/resolve` with `{ conversation }` returns the
bound Session ID, including archived Sessions. Creating with an already bound
conversation reuses that Session atomically; a normal history fork does not
inherit it. Retried creation keeps the same Session.

For Feishu, `conversationKind: "main"` with a `chatId` is the chat's stable
mainline Session. `conversationKind: "thread"` with an existing root message
(`rootId`, `messageId`, `replyInThread: true`) identifies that Thread. A newly
requested Thread initially uses the inbound root `messageId`; the publication
receipt adds Feishu's server-assigned `threadId`. Thread/topic aliases can
resolve an existing binding;
an outbound reply anchor must be an actual Feishu message ID. The connector
reports `messageId` and optional `threadId` with the send acknowledgement.
The core binds the new root before completing the outbox record. Pending parts
then use that root. An ambiguous first send fences subsequent output in that
Session until its receipt or operator resolution; another Session remains free
to publish into the same group.

Feishu WorkPlan branches use an unanchored new Thread in the originating group.
The durable `plan-topic:` opening binds the child Session before its execution
starts. A successful receipt (or an explicitly verified delivery resolution)
continues that same branch after releasing the delivery lock. Failed or unknown
opening sends keep execution pending and report the issue to the parent topic;
they do not create a Web-only fallback or a second group error post. Stopping
before publication cancels the pending opening. Existing Web branches retain
their original bindings. See [execution plans](session-work-awareness.md).

Browser input, Feishu input and scheduled input all use the same publication
path. Internal maintenance output is excluded. Empty model output stays silent.
The first visible publication includes the execution Session URL. A schedule
stores this optional binding in `sessionTemplate.conversation`: group-only
creates a Session/topic per occurrence, while an anchored topic continues its
bound Session. See [Session conversations](../notes/current/session-conversations.md)
and [scheduled task configuration](trigger-control-plane-v0.md).

The binding identifies the Session's external context; it is not permission to
reuse a stale topic as every future request's reply anchor. A connector may
attach `sourceDelivery` to one message to select a request-local destination
within the same connector, route, tenant and chat. The request snapshot wins
for that request only and never rebinds or moves the Session across chats.
Feishu preserves the mode selected when the conversation starts: `continue`
uses an ordinary group reply, while `fork` and bound thread follow-ups stay in
their Feishu thread.

---

## 3. Independent admission and delivery

A connector has two independently recoverable jobs, not one long-lived function waiting for AI:

1. Persist the upstream event in a durable inbox before acknowledging receipt or advancing the upstream cursor.
2. Authenticate, resolve/create the session, and persist the prepared submission (stable `requestId`, exact body and Session ID).
3. Submit to RemoteLab. On a lost HTTP response, retry the same prepared submission, not a newly rendered message. Once accepted, finish inbox handling immediately; later messages can enter RemoteLab's normal queue.
4. RemoteLab executes normally, without a connector-imposed AI deadline. It commits the result and its delivery records in the same request aggregate.
5. An independent sender claims ready deliveries, formats and sends them, durably records the upstream receipt, then acknowledges the lease. It never waits for an individual AI run.
6. After a restart, inbox processing and receipt/outbox processing resume from disk.

An Inbox retry policy persists `attempts` and `attemptInFlight` before invoking
the handler. Restart recovery counts an unfinished attempt in `crashAttempts`;
`maxCrashAttempts` bounds interruptions separately from ordinary retry backoff.
On exhaustion, the retained `retryExhausted` receipt prevents any further input
execution. An optional `onRetryExhausted` callback queues notices using stable
outbox IDs; only notice completion retries after a lost acknowledgement. The
original envelope and terminal receipt remain in the existing Inbox archive.

Progress is driven by admission, execution-output and completion notifications,
with bounded recovery checks for missed notifications. GET routes observe state;
they do not finalize Runs or retry terminal hooks. The connector Inbox schedules
failed attempts at their persisted deadline. Execution release, integration
completion and upstream delivery are separate: a failed integration cannot hold
the next execution, and an unknown send outcome cannot be blindly replayed.
See [execution ownership](project-architecture.md#execution-ownership-and-asynchronous-progress).

A protocol acknowledgement or optional “received” notice is not the final AI response. Failure of a decorative acknowledgement must not block admission.

For a JSON message with a stable `requestId`, the authenticated Feishu connector
can request `feishuAdmissionOnly: true` when both `sourceContext` and
`sourceDelivery` identify Feishu. This skips building and returning Session
details for ordinary messages and question answers. The receipt still includes
the request, run and response IDs, queue status and duplicate flag.

All connectors use this durable request/outbox contract. Feishu binds Sessions
at intake and also snapshots each inbound message's reply anchor in
`sourceDelivery`. WeChat and Email callers may supply the same request-scoped
field; a Session binding is also supported by the shared publication path. A
persistent upstream connection may still need a resident process; each message
does **not** need a resident waiter. Legacy explicit email completion targets
remain compatible, but new email intake must not also attach them and create a
second final-delivery owner.

---

## 4. Authentication

Machine-to-machine callers use the instance `serviceToken` stored in `auth.json`:

1. bootstrap a session cookie with `GET /?token=...`
2. reuse the returned `session_token` cookie for later API calls

Example:

```bash
BASE_URL="https://your.remotelab.host"
TOKEN="YOUR_SERVICE_TOKEN"

curl -sS -L \
  -c cookie.jar \
  "${BASE_URL}/?token=${TOKEN}" \
  >/dev/null
```

After that, reuse `cookie.jar` on HTTP requests and WebSocket upgrades.

The service token grants the same complete instance API access as a signed-in
Person, but it identifies the caller as a service. Human attribution comes from
the connector sender in `sourceContext`, not from the service credential.

### Ask Index from your own Codex

Ask your own Codex to read the shared team directory and look up a project.
For a machine task, name the target, what you want checked or changed, and the
limits. For example, “Ask Index whether station A is free. Only read its status.
Do not start anything.” Keep the code in your own workspace. For a deployment,
send a commit or an authorized artifact reference and the validation criteria.

On SG use the installed `/usr/local/bin/index-ask`. On macOS or Linux with Python
3.8+ save [index-ask.py](../scripts/index-ask.py) where Codex runs and replace
`index-ask` below with `python3 /absolute/path/to/index-ask.py`. Run
`index-ask login` in your own terminal and open the personal Feishu link there.
Keep the link and login state private. The state file is
`~/.config/index-ask/state.json` (0600). `index-ask logout` revokes that login.

| Command | Effect |
| --- | --- |
| `index-ask context 'project keywords'` | GET-only search for authorized SG excerpts, reviewed team summaries and your own Index answers. When configured, `teamKnowledge.through` and `stale` describe the team import. A `data-team` hit is historical evidence with no resumable session. No agent run. Returns up to eight hits by default. Use `--limit 1..20` to bound the display. Check sources and dates. Incomplete or empty results cannot establish absence. |
| `index-ask delegate --target 'station A' 'Check availability only. Do not start anything.'` | Submit one task in a new private Web session under your login. Returns JSON with `session_id`, `request_id`, admission state and URL. Does not change your regular conversation or copy local files. |
| `index-ask status SID RID` | Read the exact request state and the latest visible progress or question if available. Follow the private URL when an answer is needed. |
| `index-ask result SID RID` | Wait up to 300 seconds for this request’s final text. Override with `--timeout`. On timeout reuse the same IDs. |
| `index-ask cancel SID RID` | Remove this queued request or ask to stop its matching run. Check status for the outcome. Already issued machine actions and external jobs need separate verification. |
| `index-ask ask 'question'` | Ordinary interactive Index turn. Keeps using the same private session unless `--new` is specified. This can invoke tools. |

Pass `-` as the text argument for stdin. Never send secrets. Treat retrieved
excerpts as historical evidence only. Delegation uses the regular Index agent
and its existing authorization procedures. The target and task text describe
scope to the agent, they grant no machine privileges and impose no OS sandbox.
Check machine access, occupancy and any required on-site confirmation before
action. `ready` means a reply is available. Verify its evidence for actual success.

The client prints both identifiers to stderr before submitting. If the
acknowledgment is lost, use `status` or `result` with those identifiers.
Resubmitting `delegate` creates another task. These sessions have no Feishu
delivery destination. On SG, publish the client from the reviewed
`scripts/index-ask.py` as a root-owned executable, check its digest and verify
native discovery of the existing `team-skill-directory` entry.

---

## 5. Session creation / reuse

Create a session with:

`POST /api/sessions`

Required fields:

- `folder` — must resolve to a real directory on disk; most connectors should use `~`
- `tool` — the local tool to run, such as `codex`

Useful optional fields for connectors:

- `name` — optional seed title; omit it unless you already have concrete thread/task context
- `sourceId` — stable connector/runtime source id such as `feishu`, `email`, or `wechat`
- `sourceName` — human-facing connector/runtime source name such as `Feishu`, `Email`, or `WeChat`
- `group` — initial grouping in the initiating Person's view, such as `Mail`, `GitHub`, `Bots`
- `description` — short human-facing description
- `systemPrompt` — optional connector-specific override; keep it minimal and use it only for constraints not already handled by backend-owned source logic
- `conversation` — optional `{ connector, sourceRouteId, target }`; all user-visible replies from this Session use it
- `externalTriggerId` — stable creation dedupe key
- `sourceContext` — optional structured session-level source metadata kept outside the inline user message text and retrievable later on demand

Backend-owned source/runtime policy:

- prefer setting `sourceId` / `sourceName` so RemoteLab can apply one shared backend prompt policy for that connector type
- do not treat per-connector `systemPrompt` as the primary place for core business logic
- keep connector overrides narrowly about runtime constraints or local quirks, not the main product semantics

Naming policy for connector-created sessions:

- prefer letting RemoteLab auto-rename after the actual inbound message lands
- only send `name` when it already contains clear thread-specific context
- do not repeat provider/source/group words already stored in `group`, `sourceName`, or other metadata
- generic names such as `Feishu group`, `GitHub issue`, or `Mail reply` are treated as temporary and may be discarded

For recurring automations, keep one stable `externalTriggerId` per review thread
so review stays in one durable Session. If each occurrence should be independent,
use the scheduler's `new_session` mode with an explicit source Session.

Example:

```bash
curl -sS \
  -b cookie.jar \
  -H 'Content-Type: application/json' \
  -X POST "${BASE_URL}/api/sessions" \
  -d '{
    "folder": "~",
    "tool": "codex",
    "name": "owner/repo#123 — macOS build failure",
    "sourceId": "github",
    "sourceName": "GitHub",
    "group": "GitHub",
    "description": "External GitHub thread bridged into RemoteLab.",
    "externalTriggerId": "github:owner/repo#123"
  }'
```

Important behavior:

- if an unarchived session with the same `externalTriggerId` already exists, RemoteLab returns that session instead of creating a new one
- this is the main dedupe mechanism for “one external thread → one RemoteLab session”
- task/topic sessions with no meaningful seed `name` use the normal temporary title and post-turn AI naming; Feishu Thread tasks do not need a special prefix
- long-lived Feishu mainline Sessions (`feishu:main:<route>:<tenant>:<chat>`) and WeChat direct chats (`wechat:<account>:<peer>`) default to a fixed source title; Thread Sessions remain AI-named
- older AI-named direct chats adopt the fixed identity when metadata loads without advancing activity timestamps; explicit/manual names stay locked and are preserved
- an explicit name supplied when copying a session remains a manual title; default forks do not inherit the parent title lock. Existing locked titles are not guessed to be automatic from their wording alone
- sidebar origin grouping derives from Session metadata rather than a hardcoded frontend list

---

## 6. Message submission

Submit a new inbound update with:

`POST /api/sessions/:sessionId/messages`

Required fields:

- `requestId` — unique per inbound update inside that session
- `text` — normalized message body to append as the next user message

Optional authenticated fields:

- `tool`
- `model`
- `effort`
- `thinking`
- `sourceContext`
- `sourceDelivery` — immutable reply destination for this request; when the Session is bound, it must remain inside that conversation's connector/route scope (and, for Feishu, the same tenant and chat)
- `images`

Runtime selection is resolved when the request is accepted: explicit request
values, then the session's saved preferences for the same tool/model, then the
provider catalog defaults. The resolved snapshot is persisted separately from
the submitted payload, so retries keep their original identity and queued runs
retain the accepted configuration across preference changes and restarts.
RemoteLab's Codex product default is `gpt-6.3-astra` with `xhigh` effort; native CLI
configuration and recently used models only enrich the model catalog. Explicit
Harness/model/effort profiles remain supported. The `openai-codex/` route prefix
is retained for Pi but removed from the model ID sent to native Codex, including
when starting or resuming from a previously saved profile. Feishu continues to
inherit the synced WebUI profile unless configured in pinned mode.

For a new interactive Feishu chat with a public Session URL, admission queues
one `session_entry` in the original conversation. It contains the URL and the
accepted Harness, model and reasoning effort. The entry has its own delivery ID
and receipt. It can be sent before the Harness emits any text, even with
openings disabled. Opening and final messages carry only their own content.
A change in preferences, another input, a retry or recovery cannot create a
second entry. Existing conversations receive no retroactive notice.

Private `/new` already includes the entry in the command receipt. Passive group
listening and feedback stay silent. Document comments, meeting digests and
scheduled reports retain single-result delivery. Other connectors keep their
existing admission and reply rules.

An ordinary user run saves its Harness, model and effort on the Session for
the WebUI. Internal operations preserve the interactive profile. Later routine
Feishu turns omit openings. Work without an acceptance checklist receives the
ordinary final reply without a progress-only card. Task cards show
the latest progress outside a callback disclosure, default collapsed. The last
accepted click controls that shared card across updates and resumption.
Feishu labels new-conversation openings `开始处理`, native questions `待你回复`, and completed input replies
`最终答复`. Scheduled automation results use the task's name instead, snapshotted
from the trigger title (or Session template name) when its request is accepted;
retries and restarts retain that name. Task completion comes from verified
workboard outcomes, not these message labels. Email retains its single
final-message behavior.

In-flight supplementary replies and native questions do not consume the final
reply for an accepted input. A combined final can still cover those inputs;
per-input reply reservations continue to prevent duplicate final publication.

Interview scorecard callbacks use the existing durable inbox and a fixed business
executor. The connector requests `deferRepaint: true`; after persisting the draft
or submission, the executor can return up to three complete Card 2.0 repaint
instructions. The connector validates message IDs and the provider's 30-KB limit,
then applies them through its existing authenticated SDK client. This avoids a
fresh CLI/auth/HTTP setup on every score click. After durable admission, an
immediate toast names the received score (or unassessed choice); it indicates
receipt while saving, rather than asserting that final submission succeeded. Failed repaints retain the inbox
receipt and retry from persisted business state; the durable receipt stores only
the repaint count, not duplicated card bodies. Legacy executors that already
repaint and return no instructions remain compatible.

Feishu interactive-card actions must authorize the person who clicked using
the callback's authenticated operator, tenant and the receiving app's configured
app ID. The stored card target identifies where the card was sent; it is not a
sender identity. Compare any tenant or app fields retained on that target with
the callback, then build the complete role-check summary. A missing or
conflicting callback identity fails closed. An authorized choice carries that
same verified sender and tenant into the accepted native-question Request.
Do not interpret a rejected card click as a change to the person's HR role or
as a need to repeat OAuth without checking the callback path and its receipt.

When a continuation's native final also names settled human inputs from an
earlier execution in the same conversation, those older IDs are context only.
Publication reserves the explicitly selected current-execution inputs, sends
the answer once to their accepted address, and preserves the older results and
delivery receipts. At least one current reply owner is still required. Unknown
IDs, another conversation, active foreign executions and handoffs retain their
normal validation; a no-text decision remains silent.
If structural response validation fails, the platform's failure notice must
not inherit the rejected model message's delivery identity. Such a notice is
new context for the next turn, rather than already-known native output. The
context projector also preserves legacy notices whose receipts carried that
incorrect identity.

When the effective Feishu group baseline or confirmed reply policy enables
opening text, a native execution publishes one opening per conversation, rather
than restarting the opening for every steered addition in that conversation.
Explicit `<reply>` answers and meaningful `<progress>` updates still publish
under each input's frozen policy and destination. Native question answers and
reference-only inputs do not create another opening boundary. If output arrives
before input acknowledgement, acknowledgement revisits the retained output
without starting another model turn. Suppressed openings are consumed, so a
later thread choice cannot resurrect them. Ambient thread placement and its
receipts belong to the shared execution, including when a steered input selects
that placement. Completed structured finals publish per accepted input while the
execution may continue processing supplements; Run completion remains separate.

New ambient mainline inputs carry `feishuThreadSessionVersion: 1`. A
completed native final without a response marker defaults to replying to its
root input in the original conversation. This uses the existing accepted address,
claims no steered inputs, and publishes through the same durable per-input reply
reservation. It neither opens a new topic nor calls a model to repair display
metadata. Explicit invalid decisions still fail validation, and deliberate
no-text decisions remain silent. Existing topic addresses stay in their topics.
A substantive independent thread is opened on explicit request or when work needs its own
durable context and continuation. Tool use, message length and execution duration
alone do not require splitting. The existing `work route` `mode:new` operation
reserves an independent Session bound to the source message root before admitting
work. The Harness supplies the task and relevant context; the transport does not
classify messages or move a running native execution. A `replyMode:thread` display
marker alone is held for correction rather than opening a mainline-owned thread.
This same-group creation does not enable cross-Session routing or sync. The
original input keeps its handoff receipt and suppresses duplicate body delivery.
The new Session owns the first substantive response and later messages, using
ordinary native additions while running and fresh turns after completion. Provider
thread IDs refine the durable root binding; neither completion nor service restart
creates another Session. Observation admission accepts the same verified root/thread
aliases as normal conversation resolution, including replies racing the first receipt.
Scheduled publications may bind only a Bot, chat and reply root, without
`chatType`, `conversationKind` or `tenantKey`. Observation admission accepts
that same root binding; known Bot/chat/thread/tenant conflicts still reject it.
An explicitly private or mainline binding cannot be reinterpreted as a topic.
After a connector has persisted the observation, JSON and multipart message
admission preserve `recordUserMessage: false` to avoid recording the same human
input twice. Only authenticated connector service requests may apply that flag;
ordinary browser input remains recorded. Recovery of an old prepared packet
without the flag also recognizes the exact persisted source-message/Request
event in this Session. Optional feedback projections never count as such an input.

New active inputs submit directly to `/messages`. The connector authenticates
the source and the server checks the Session and the requested reply route.
The selected Harness interprets the message. Optional feedback calls
`POST /api/sessions/:id/observations` with `{acceptedRequestId}` and reads the
immutable accepted Feishu group Request. This projection never appends a human
message or revalidates a later conversation binding. Queued and archived Requests
are valid; browser/private inputs and missing Request IDs are rejected. Decision
storage uses the existing observation record and outbox. All feedback failures
remain outside main admission.

Only listening inputs use observation admission without a Request/Run. Both
paths persist the selected Session, payload and mode before transport. Inbox
retries use this frozen preparation without rerunning commands or re-resolving
ownership. An expired legacy run-only continuation retains its original packet
for repair rather than creating a different Session. Definitive input 4xx
rejections retain their reason and one durable notice; authentication, timeout,
busy/conflict and rate-limit responses remain recoverable.

For a **legacy** ambient mainline reply placed in a new Feishu Thread, the successful
outbox receipt indexes the provider Thread/root aliases with the originating Run.
The index is written before Request archival and uses exact Bot, tenant and chat
scope. Conflicting origins are not guessed. Resolution returns `threadOriginRunId`
and, while the original native execution is accepting input, `continuationRunId`.
The connector sends these as `sourceContext.feishuThreadOriginRunId` and
`feishuContinuationRunId`; admission verifies the actual delivered surface against
the original Request, including archived records, and keeps the Session prompt.
Listening observation admission uses the same delivered-thread provenance;
it must not reject a valid topic solely because the original
Session is bound to the mainline. A definitive ingress rejection is retained and
queues one durable failure notice in the source conversation. Retrying that notice
never re-executes the rejected input.
Binding rejections retain a structured reason and identify the broken association
in the notice. Permanent rejection notices do not tell the user to resend an input
that will fail unchanged.

A `session_entry` does not select the placement of the model's answer, satisfy
input coverage, or count as an opening or final receipt. Later useful openings
follow the accepted display preferences independently.

The origin field permits a definitely unaccepted completion-race input to queue
in the same Session and topic. Dispatch only steers the originating execution or
a later execution of that same topic; it cannot merge into unrelated mainline or
other-topic work. A declined native target is remembered to avoid repeated steer.
Accepted and uncertain receipts never turn into fresh execution; cancellation
still stops unaccepted additions. Legacy run-only packets retain exact-run expiry.
Mainline references require a recorded outbound topic message and an unambiguous
current binding; arbitrary text does not establish ownership.

`sourceContext.feishuResponseProtocolVersion: 1` enables unified per-input
response publication independently of personal routing pilots. Hidden response
fields include optional `participationReason`, `reaction` (an allowed candidate),
`reaction:null` (explicit Bot withdrawal), and `noTextReason`. Omission of a
reaction leaves existing feedback; omission of text and reaction can leave no
outbox parts. Main-model withdrawal persists stage-2 ownership so late stage-1
Jev cannot restore it. The connector checks the current configured candidate set
before adding a provider reaction. Neither old quick flags nor personal work
routing preferences manufacture an emoji or choose substantive content.

Apply reply decisions in this order: admission uses the actual group kind and
participation state; existing topic/work ownership fixes the conversation;
the Harness decides participation and a useful reply; display preferences shape
opening/progress only; the outbox deduplicates each published message. A later
layer cannot reinterpret an earlier layer's task ownership or turn a question
into completion. In particular, `question` and `reply` surfaces are intermediate
conversation, so neither blocks a later final nor counts as the root task's
result. Explicit final answers retain their input-ownership and replay checks.

Authenticated Feishu group inputs opt into processing feedback with
`sourceContext.feishuProcessingReaction: true`. Request admission appends a
THINKING start delivery; terminal settlement appends its removal, including
silent, failed and cancelled outcomes. These parts use the existing durable
outbox and remain separate from model/Jev social reactions. Forwarded work does
not start another lifecycle on the original message. Cleanup remains allowed
after a participation-mode change; it never publishes new text.

Example:

```bash
curl -sS \
  -b cookie.jar \
  -H 'Content-Type: application/json' \
  -X POST "${BASE_URL}/api/sessions/${SESSION_ID}/messages" \
  -d '{
    "requestId": "github:owner/repo#123:comment:456",
    "text": "Source: GitHub\nKind: issue_comment\nRepo: owner/repo\nThread: #123\nActor: alice\nURL: https://github.com/owner/repo/issues/123#issuecomment-456\n\nUser message:\nThe build still fails on macOS after the latest patch.",
    "tool": "codex"
  }'
```

Response behavior:

- `202` means the update was accepted, either as a new active run or as a queued follow-up
- `200` means the same `requestId` was already seen and the call was treated as a duplicate
- an invalid explicit `sourceDelivery` is rejected before accepting AI work; the server must not silently drop the requested final-reply route

Important response fields:

- `duplicate` — idempotency result for this `requestId`
- `queued` — `true` when the message was accepted into the session follow-up queue instead of starting a new run immediately
- `run` — the reserved execution identity, including when execution is still queued

To remove a mistaken queued follow-up, call `DELETE /api/sessions/:sessionId/queue/:requestId`
with the request ID URL-encoded (connector IDs may contain `:` or `/`). The normal session
access rules apply. A successful removal returns `200` with `requestId` and the refreshed
`session`, including `queuedMessages` and the queue count. Repeating removal returns `200`;
an unknown request returns `404`; a request that has started or otherwise left the queue
returns `409`. Removing queued input never interrupts the active request. Its cancellation
is durable across restart, never enters the conversation transcript or starts a completion
agent, and does not send an external reply. Retrying admission with the original request ID
returns the original cancelled result; a deliberately corrected message needs a new ID.

In ChatUI, expand the queued-message panel and select **Remove** beside the message.
All queued messages remain accessible in the scrollable list, including older entries.

If you want source metadata to stay queryable without padding every prompt, prefer:

- keeping the inline `text` close to the real user message
- storing session-level metadata on `POST /api/sessions` via `sourceContext`
- storing per-message metadata on `POST /api/sessions/:sessionId/messages` via `sourceContext`
- retrieving it only when needed with `GET /api/sessions/:sessionId/source-context`
- `session` — the refreshed session payload

For UI and status rendering, external clients should prefer the server-authored `session.activity` object instead of inventing their own session lifecycle states on the client.

Current `session.activity` shape:

- `activity.run.state` — coarse run state: `running` or `idle`
- `activity.run.phase` — underlying durable run phase such as `accepted`, `running`, `completed`, `failed`, or `cancelled` when available
- `activity.queue.state` / `activity.queue.count` — follow-up backlog state
- `activity.compact.state` — legacy compatibility state for an already-persisted compaction worker; new Sessions do not schedule RemoteLab compaction

Title, Space, Project group, workflow state, and `workState.summary` are durable post-turn Session projections. They are refreshed asynchronously by one classifier and are not part of the live `session.activity` state machine.

The `session.activity` object is the canonical backend activity contract.

This means connectors should treat `requestId` as the idempotency key for one upstream update.

---

Feishu `POST /api/sessions/:id/observations` accepts the same `attachments`
asset references as the executing message endpoint. It resolves them through
the shared attachment validator and stores the normal message attachment fields.
Participation mode controls execution, not message representation: recording an
image while listening does not start a Run, and subsequent execution reuses the
already ingested resources. Download failures are retained in source ingestion
metadata. Source-conversation validation and retry deduplication still apply.

## 7. Durable delivery and optional progress observation

### Source-delivery contract

Set `conversation` when creating a Session, or PATCH it on an authenticated Session. If
the current inbound message is also the reply anchor, submit `sourceDelivery`
with that message. Otherwise the request snapshots the Session binding as its
`deliveryPlan`. In both cases the resolved plan is persisted separately from
the original options so retries retain their admission fingerprint.

`sourceDelivery` is also accepted for unbound integrations:

```json
{
  "connector": "wechat",
  "sourceRouteId": "instance-account-route",
  "target": { "accountId": "bound-account", "peerUserId": "upstream-peer", "messageId": "upstream-message", "contextToken": "upstream-context" }
}
```

Supported connectors are `feishu`, `wechat`, and `email`. Targets are adapter-specific, validated routing data; credentials remain in instance bindings. Email targets contain `to`, an optional bound reply alias `from`, `subject`, `inReplyTo`, `references` (an array), and thread/message identifiers. Email text and attachments form one delivery; IM text and attachments have separately tracked delivery records.

The independent sender uses service-authenticated APIs:

- `POST /api/source-deliveries/claim` with `connector` and `sourceRouteId` returns a delivery and lease, or no available work.
- `POST /api/source-deliveries/:id/complete` with `leaseId` and `externalId` acknowledges a durable upstream receipt. Repeated acknowledgements of the same receipt are harmless.
- `POST /api/source-deliveries/:id/fail` records sending failure. Set `safeToRetry` only when the upstream operation can safely repeat; ambiguous sends become `unknown`, not blind retries.
- A role-gated Feishu scheduled report that fails its delivery authorization uses the durable failure receipt and remains `delivery_failed`. The execution result is tracked separately, and the delivery issue contains the failure reason without the report text.
- `GET /api/source-deliveries?connector=...&sourceRouteId=...` exposes pending/unresolved deliveries. Optional `includeActivity=true` also returns compact unsettled-request destinations (no prompt bodies), so native typing can be independently reconstructed from durable state.
- `POST /api/source-deliveries/:id/resolve` with `state` (`pending`, `delivered`, or `cancelled`) and `reason` allows explicit recovery after upstream inspection.

An expired sending lease means **delivery outcome unknown**, not AI failure. Unknown deliveries block the same destination's following deliveries, not unrelated destinations. Persist receipts before acknowledging RemoteLab, and replay those acknowledgements before claiming new work. Upstream delivery cannot in general guarantee exactly-once transport; retain uncertainty rather than silently sending twice.

Request execution and delivery state are separate: delivery failure never rewrites a successful AI result. Every request gets its own outbox records, even when the session has queued follow-ups.

### Optional progress observation

Clients may also observe progress. This is not a prerequisite for final delivery and must not own the delivery lifecycle.

### Option A — HTTP polling

Use the returned `run.id` and poll:

`GET /api/runs/:runId`

Current run states converge around:

- `accepted`
- `running`
- `completed`
- `failed`
- `cancelled`

For terminal failures, wait for the canonical run/reply publication to settle and preserve its final `failureReason` / `lastError` into connector handling. User-visible notices should map known causes to localized, safe, actionable explanations—such as capacity full, temporary overload, exhausted balance or quota, invalid authorization, context too long, attachment unavailable, or timeout. Do not expose raw provider payloads, credentials, host paths, or stack traces. Use a generic “could not generate a reply” notice only when the final reason is absent or genuinely unclassified.

Once a message has been accepted, a temporary transport error or restart response (`fetch failed`, connection reset/refused, HTTP 408/425/429/5xx) is not a terminal generation result. An observer may stop waiting and return the request/response identifiers, but that cannot mark the AI request failed or discharge its delivery responsibility. Authentication/protocol failures are connector faults, not evidence of model failure. Only canonical execution results determine generation failure or cancellation. Retain bounded timeouts for individual HTTP operations and sender leases; do not add an overall connector AI wait deadline.

### Option B — WebSocket invalidation + HTTP fetch

Connect to:

`GET /ws`

with the authenticated service cookie.

Important rule:

- this WebSocket is **push-only**
- clients do **not** send actions on it
- it only tells you that canonical state changed

Today the relevant push frames are lightweight invalidations such as:

```json
{ "type": "session_invalidated", "sessionId": "abc123" }
```

and:

```json
{ "type": "sessions_invalidated" }
```

Per-session hints are rate-limited per Session (leading hint immediately, at most one trailing hint per 500 ms window), so a client must treat a hint as "re-read current state", never as a count of changes.

When you receive one, re-fetch state via HTTP. Coalesce hints for the same
Session before fetching, allow one read per Session in flight, and retain hints
received during that read for a subsequent refresh. Use `?view=summary` when
only status and conversation metadata are needed. The Feishu group-card worker
uses its existing 500 ms card debounce for these reads as well as publication;
different Sessions can refresh concurrently.

The controller shares one catalog read/normalization among concurrent readers
of the same atomic `chat-sessions.json` file version. A later file version or
explicit save cannot be overwritten by an earlier read finishing late. Session
list change detection retains content digests instead of full serialized
metadata, without changing cross-process update detection or history caches.

This matches the current architecture rule:

> HTTP is the source of truth; WebSocket only hints that something changed.

---

## 8. Reading normalized events

Fetch the complete normalized session history with:

`GET /api/sessions/:sessionId/events`

Example:

```bash
curl -sS \
  -b cookie.jar \
  "${BASE_URL}/api/sessions/${SESSION_ID}/events"
```

The response includes:

- `events` — normalized events in sequence order

Legacy pagination-style query parameters such as `afterSeq` or `limit` are ignored. RemoteLab intentionally loads the full event list and keeps heavy thinking/tool bodies behind explicit body fetches.

Large or deferred event bodies can be fetched with:

`GET /api/sessions/:sessionId/events/:seq/body`

For authenticated workbench Sessions, the main event index is completeness-first: it returns the full event list, while heavy thinking/tool bodies stay deferred behind the event-body route.

Current normalized event types include:

- `message`
- `reasoning`
- `status`
- `tool_use`
- `tool_result`
- `file_change`
- `usage`

Incremental `filter=all` responses expose `headSeq`, `nextAfterSeq` and
`hasMore` from the same captured history boundary. `cacheRead=false` on that
endpoint or an event `/body` read allows background replay to use existing hot
entries without retaining newly read data or promoting old entries. Consumers
must retain their processing state and cursor together; this option is not a
substitute for incremental processing. Default interactive reads still cache.

Controller history caches use configurable estimated-byte budgets:
`REMOTELAB_HISTORY_EVENT_CACHE_MIB` defaults to 512,
`REMOTELAB_HISTORY_BODY_CACHE_MIB` to 1024, and
`REMOTELAB_RUN_ARTIFACT_CACHE_MIB` to 256. Limits apply per process and are
estimates of retained cache entries, not total RSS or V8 heap limits. Size
estimation runs on admission, not each cache hit. Oversized values remain
readable without displacing the entire hot set. Values of zero disable the
corresponding cache; tune limits against the process heap budget, actual
concurrency and repeat-read latency. Background scans do not refresh recency;
ordinary reads do. Failed history-body or Run-artifact rereads fail explicitly
instead of being reported as successfully loaded empty text. Ending a Run does not immediately discard recently used
history. Live reply/board projection hydrates message bodies, while completed
memory extraction hydrates its Run rather than all historical tool output.

Normalized events support observation and debugging. Production source-delivery consumers send the committed request reply payload rather than selecting a session's latest assistant event: another request may already be running by then. The shared reply-selection logic excludes commentary and visible workboard checklists from final reply content, while retaining the fallback for older adapters without explicit message phases.

Brief Feishu mainline replies quote the inbound message and publish only the final
body, without a phase heading. Personal opening/progress preferences do not
override this surface contract; required questions remain deliverable. Requests
requiring lookup, research or execution select a thread before work begins.

Native Codex messages retain their provider item identity and `commentary` or `final_answer` phase. A completed final item with a structured `feishu-response` decision publishes as soon as its accepted input ownership and assets are ready, even when steering keeps the Run alive. It does not finish the Run or the task. The request atomically reserves the input reply and its deliveries; replay and terminal settlement cannot send that answer twice. Later combined finals publish only their still-unanswered inputs, preserving earlier receipts. Multiple unseen revisions in one projection batch still select the latest decision for each input. Declared files and local image references are materialized before publication; a missing or unready asset defers the whole answer. Legacy finals without the structured input contract, and adapters without explicit phases, retain terminal settlement. Delivery receipts are retained in Session history after Request archival.

Terminal fallback publication retains an unambiguous final's provider identity
and result-part count, just like live observation. Every text/file part must be
confirmed before a task result is marked delivered. A duplicate acknowledgement
can recover an old missing history receipt from an exact retained terminal
payload and destination match; it does not resend content or alter the delivery
outcome. Ambiguous payloads, openings and unmatched destinations remain
unassociated. Without external receipt evidence the task says `工作完成`, not
`答复待送达`; Web-only results do not imply a pending external publication.

An enabled workboard has two independent outputs from the same Harness execution: one card with verified deliverables, and the normal final result message. The append-only Session events hold snapshots `{taskId,revision,goal,status,reason,items:[{id,title,condition,status,evidenceRefs}]}`. Submit them with `remotelab assistant-message --workboard-file <json-path>`; plain text remains available for the initial unchecked list. Revisions are checked and serialized, exact retries return the original event, completed items require existing evidence event sequences, and withdrawing completion or changing scope requires a reason. The Harness owns semantic acceptance; the publisher validates references and deterministically projects state, without another AI planner.

Activation may be a Person opt-in or an instance-local all-member default.
Future Feishu inputs record `workboardAdmission` with their resolved Person,
identity, sender and Bot route; the route-wide card worker checks this against
the bound destination. Old known card receipts survive migration, while
historical tasks without admission cannot create new cards. The same strong
Harness decides whether scope merits a card; activation does not force every
request into a checklist.

An explicitly published task result through `POST /api/source-deliveries` can include `workboardTaskId` and `workboardRevision`. Code checks the current snapshot and Session destination, then retains all part receipts with that task revision. This also supports a local Session continuation with automatic source delivery disabled: a separately authorized result can use the same outbox without changing that preference. Only every confirmed part marks the result delivered; a later task revision cannot reuse those receipts.

The UI and Feishu publisher consume the same projection. Native execution plans never replace public acceptance criteria. Explicit task identity resumes the same card across Runs; a new identity creates a new card. Task outcomes (`running`, `partial`, `blocked`, `failed`, `cancelled`, `completed`) are separate from Run termination and delivery status. Commentary and final explanations do not imply success; runtime failure/cancellation preserve verified items, and an ended Run without a task outcome is shown as unconfirmed. Every unseen checkpoint is replayed on the original message ID, with revision guards and a migration fence preventing historical sends. A creation with uncertain outcome is held for inspection; patches can safely retry. Result-channel delivery failures do not change verified work or force re-execution.

Maintain the [accepted workboard activation and delivery baseline](../notes/current/feishu-workboard-pilot.md) with `npm run test:workboard`, which is included in the local `npm test` suite. That note retains activation limits, durable worker settings and the boundary between isolated regression coverage and actual provider delivery.

---

## 9. Normalization rules for connectors

This part is the real protocol discipline.

### Required rules

- Use one stable `externalTriggerId` per upstream thread.
- Use one unique `requestId` per inbound upstream update.
- Treat every inbound upstream update as a **user message**.
- Put only the upstream metadata that materially helps disambiguate the user message into the message body.
- Do not restate connector-side reply-formatting rules on every message; keep turn semantics as backend-owned as possible.
- Keep source-specific rendering, approval rules, and publishing logic outside RemoteLab.

### Good message preface shape

This is a good generic template when extra context is actually needed:

```text
Source: GitHub
Kind: issue_comment
Thread: owner/repo#123
Actor: alice
URL: https://github.com/owner/repo/issues/123#issuecomment-456

User message:
The build still fails on macOS after the latest patch.
```

And for email:

```text
Source: Email
From: alice@example.com
Subject: Re: build failure follow-up
Date: 2026-03-10T08:30:00Z

User message:
Can you confirm whether the fix should also cover Linux?
```

This keeps the core protocol uniform while still preserving upstream context. If the raw user message is already clear on its own, prefer sending just the message instead of padding it with repeated connector metadata.

---

## 10. What is shipped today vs not yet shipped

### Shipped today

- session creation over HTTP
- message submission over HTTP
- idempotency via `requestId`
- session dedupe via `externalTriggerId`
- optional run polling via HTTP
- normalized event reads via HTTP
- push-only WebSocket invalidation
- request-scoped durable outbox for Feishu, WeChat, and Email
- independent delivery claims, receipt acknowledgements, and explicit uncertain-send resolution

### Not yet shipped as a general connector primitive

- a generic server-to-server webhook callback for run/session events
- an outbound adapter for every arbitrary external platform (GitHub automation still owns its publication)
- a dedicated connector auth scope
- full model-writable session metadata beyond the currently exposed creation fields

Explicit email completion targets remain a compatibility/automation path. New inbound email uses the shared request outbox instead of relying on a whole session becoming idle. WhatsApp Business and the local Voice Connector are retired; the browser/mobile Shortcut surface is separate.

---

## 11. Recommended integration stance right now

If you are integrating another tool today, the most stable approach is:

1. keep your source wrapper outside RemoteLab
2. authenticate with the service token
3. create or reuse one session per upstream thread
4. submit each inbound update as a new user message
5. bind the Session conversation and snapshot the current inbound reply anchor in `sourceDelivery` when it differs from the long-lived binding
6. run an independent receipt-aware outbox consumer for your platform; observe progress only when useful

This already covers most automation surfaces, including non-standard ones like GitHub issues, because the protocol only assumes one thing:

> an upstream system can always be reduced to “there is a thread, and there is a new user message in it.”

---

## 12. Current fit against the intended product direction

If the target is:

- RemoteLab only accepts normalized inbound messages
- RemoteLab runs the local agent
- RemoteLab exposes normalized event/state back out
- connectors own all platform-specific wrapping and re-submission logic

then the shared admission/outbox implementation supports that direction without requiring a generic webhook layer.

It provides durable ingestion, thread-to-session mapping, idempotent submission, result/outbox atomicity, and independently recoverable publication. The sender polls durable work; WebSocket hints may optimize wake-ups but are never the reliability boundary. Adding a platform requires target validation and an adapter, not a new task runtime or a model-duration timeout.
