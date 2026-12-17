# Native Harness input

RemoteLab forwards additional user messages to an active native Harness as soon
as its input channel is available. The Harness owns when those messages affect
model inference, tool execution, retries and subsequent turns. Receiving an
input is not a claim that an already-running model call has consumed it.

An explicitly bound Session may supply a [project reference](project-mainline.md)
on Codex input and preserve pauses on interrupt. Project evidence is checked by
`remotelab project-track checkpoint`. The driver delivers ordinary answers
independently of project progress. No project Stop hook reopens a turn.

## New private conversation versus active input

Feishu `/new` creates a blank Session using the existing atomic conversation
replacement; it does not steer a request into the old native thread or cancel
old work. The connector submits an idempotent message-derived external key and
`privateConversationStart: {messageId, at}` with the new Session. Creation accepts
that marker only for a Feishu private mainline with a valid provider message ID
and positive millisecond time. The marker persists independently of subsequent
source-context updates. Provider backfill starts after it, and indexed late
answers owned by older Sessions are excluded from new context. Existing accepted
deliveries keep their addresses. Group topics remain separate; the private
entry recommends the appropriate project group without transferring private
content. See [the private conversation entry](feishu-bot-setup.md#start-a-new-private-conversation).

Self-review status is derived from the accepted input's frozen opt-in and saved
begin/finish receipt. Final publication appends the result or an explicit missing
receipt status; silence stays silent. The status is frozen with a reserved reply
so late receipts cannot rewrite a retry. Shared-run fallback responses recompute
this footer for each recipient's own policy instead of inheriting the root
Person's setting. See [execution observation](monitoring.md#新功能持续观察).

## Supported transports

| Harness | Transport | Active input | Stop |
| --- | --- | --- | --- |
| Codex | App Server, JSON-RPC over stdio | `turn/steer`, with `expectedTurnId`; `turn/start` only after a definite no-active-turn rejection | `turn/interrupt` |
| Pi | `--mode rpc` | `prompt` with `streamingBehavior: "steer"` | `clear_queue`, then `abort` |
| Claude Code | `--input-format stream-json --output-format stream-json` | streamed user messages with UUIDs | native interrupt control request |
| Antigravity | `--input-format stream-json --output-format stream-json` | FIFO streamed user messages; acceptance is recorded at the matching `user_input` step | bounded process-signal fallback; the protocol has no in-band interrupt message |

The built-in tools select native input. Custom tools retain their existing batch
contract unless their tool record explicitly declares `"inputMode": "native"`.
An arbitrary program that only mimics a CLI's output is not automatically a
bidirectional implementation of that CLI's protocol.

Codex resumes use `thread/resume` with `excludeTurns: true`: the server restores
the full model conversation but omits the unused `thread.turns` response payload.
This does not compact history or change model, effort, instructions, steering,
or publication policy. Both `thread/start` and `thread/resume` send the native
Codex model ID, not Pi's `openai-codex/` route prefix. The shared native JSONL reader scans each incoming chunk
once and joins incomplete frame fragments only at LF (or stream end), avoiding
repeated full-frame scans on long transcripts and large tool outputs. UTF-8,
Unicode separators inside JSON strings, CRLF and final unterminated frames keep
their existing interpretation; frames are not truncated.

`tests/test-lf-line-reader.mjs` covers byte boundaries, stream failure and a
fragmented 64 MiB frame. The installed-Codex loopback test also resumes a completed
thread and verifies that earlier inputs, assistant output, model, reasoning and
instructions remain in the next model request. No real provider call is used.

Codex errors retain the native `codexErrorInfo`, `additionalDetails` and optional
public `misalignment` details in the durable spool and normalized status events,
along with thread/turn IDs and `willRetry`. Only structured
`misalignmentPolicyViolation` errors receive the behavior-review explanation;
message text alone does not classify a block. Error notices remain nonterminal
until the native turn fails, and returned continuation instructions are never
automatically submitted. See [safety-block diagnosis and handling](platform-skills/session-debug.md#codex-safety-blocks).

The HTTP endpoint remains `POST /api/sessions/:id/messages`. It durably accepts
each requestId and returns a response address. Compatible active native inputs
return `queued: false`; they are forwarded without waiting for the root task to
finish. Incompatible Harness/model/effort changes during an active native task
return HTTP 409 (`SESSION_BUSY`). Stop the task or wait for completion before
sending with the changed configuration. Internal maintenance operations and
explicit batch-only custom runtimes retain their separate sequential contract.
This includes ordinary user input arriving while the active request is an
internal operation (such as `trigger_delivery`): it returns `queued: true`, stays
visible in the Session queue, and can be removed until execution or native
handoff starts. Admission and dispatch share the request compatibility checks;
native capability alone does not mean a follow-up can join the active request.

Ordinary Web-only input and authenticated Feishu private messages in the same
Session also run sequentially when their timing overlaps. The later input
queues until the active turn finishes. Web-only output stays in the browser.
The private reply uses the original Feishu message's response ID and current
role check. Explicit answers to a pending native question still return to
the turn that asked it.

## Continuing an execution from its Feishu reply Thread

New group mainline inputs use `feishuThreadSessionVersion: 1`: the Harness opens
a bound independent thread Session through `work route` `mode:new` before
substantive work. Thread follow-ups use ordinary native input in that Session;
after completion they start its next turn. No running native execution is moved
between Sessions. Dispatch does not steer a new-version mainline input into a
pre-upgrade execution with a different frozen thread contract. Existing bound
topics continue normally. The origin-run continuation below is retained only for
legacy mainline-owned reply threads and already accepted inputs.

When an ambient mainline execution places its reply in a new Thread, the
successful delivery receipt connects subsequent Thread input to that exact
active native Run. Existing independent Thread bindings still win. The temporary
connection expires when that execution stops and cannot follow a later mainline
Run. The connector keeps the main Session prompt and the input's own Thread
reply address; source context explains that this is a continuation, not a fresh
assignment.

Only new Runs advertising `feishuThreadContinuationVersion: 1` in their saved
options participate; a server restart cannot upgrade an old detached host.
Admission validates `sourceContext.feishuContinuationRunId` against the actual
Thread receipt. A pre-admission completion re-resolves normal Thread routing.
After admission, `continuationOnly` prevents a stale addition from launching a
new Run or Codex `turn/start` after a no-active-turn rejection. It instead retains
the input with an explicit failure. Already dispatched but unacknowledged input
to a cancelled Run likewise never clears into a new execution. Ordinary fresh
inputs and normal completion-race fallback retain their existing contract.

Opening publication is once per conversation within the execution. Supplementary
answers still use `<reply>` and useful progress uses the existing progress
policy. Hidden openers do not reappear when later input selects a Thread.
The Harness remains responsible for understanding stop scope and explicit
natural permission to resume; the transport does not classify message meaning.

New ambient mainline inputs carrying `feishuReplyPlacementVersion: 1` require
an explicit inline/thread choice before visible output. They cannot join an
ordinary pre-upgrade mainline Run with a different placement contract; a
receipt-proven Thread continuation retains its existing destination. Missing
placement produces at most one structural error through the same native input
channel, with `continuationOnly` and `referenceOnly`: it cannot start a settled
turn or answer a pending human question. The publisher retains unplaced content
and never replays the blocked opening after a correction. If no choice arrives
before completion, only a delivery-failure notice is sent, while the generated
answer remains available in Session history. This does not add a semantic
reviewer or another model. See [group reply placement](feishu-bot-setup.md).
For an unplaced pending question, one failure notice links to the original Web
question controls; it neither answers that question nor selects inline placement.

## Rule recovery after native compaction

Codex standard native inputs install a process-local `SessionStart` / `compact`
hook. It restores the current immutable RemoteLab rule snapshot before the next
inference, including automatic compaction during a turn. Rule-reference reuse
requires this recovery capability; other Harnesses conservatively receive full
rules per input. An unavailable hook or unreadable selected snapshot stops
reference-only continuation with an explicit error. A rule-recovery hook stop
settles the RemoteLab Run as failed, even if Codex labels the stopped turn
completed; it must not appear as a successful empty result. This requires a Codex build
supporting native hooks (verified on 0.159.2); no persistent user configuration is
rewritten. Existing active hosts acquire it on their next Run, not by silently
changing an already accepted input. See [context delivery and validation limits](connector-turn-context.md).
## Personal Feishu input-tool trial (v1)

This optional trial is off by default. A person can ask the assistant to enable
or disable it using `remotelab message-replies input-trial on|off|status --json`.
The current accepted human Request supplies the verified identity; callers do
not supply a Person ID. Only `preferences.inflightTrial` changes, preserving
existing opening, checklist, progress and work-start preferences. This is a
Feishu trial; the setting can be managed through either authenticated surface.

New Feishu inputs capture the sender's setting. Tool use requires BOTH the
current input and the root task to have opted in for the same Person, in the
same conversation (including a receipt-proven Thread continuation of that exact
Run), and the saved personal switch to remain on. Other people do
not inherit it from a shared Session. Turning it off disables new tool use
immediately; already queued deliveries retain their existing outbox lifecycle.
A shared Session still has shared model history, so this is a capability scope,
not a private-context sandbox. Start a new task after enabling to exercise v1;
an execution accepted before opt-in keeps its original contract.

The Harness decides when these tools help; there is no extra classifier or
parallel worker. Ordinary steer admission, request IDs, uncertain-input recovery
and native reply publication are unchanged. The optional capability description
joins the stable rule-context snapshot; only the current input address is new
per input. Unknown acceptance still conservatively retains context rather than
claiming it was consumed. This does not promise zero repeated background text.

The ordinary capability prompt now contains eligibility, useful triggers,
consent/delivery boundaries and a pointer to [the operation guide](inflight-input-tools.md).
Read its relevant section before inspect/reply/stop; exact schemas below remain
available there rather than copied into every input. Ordinary native replies
need no additional lookup. This changes prompt projection only, not the captured
opt-in version, accepted-request scope, outbox deduplication or cancellation.

- `input-trial inspect --request-id <id> --json` reads this execution's accepted
  opted-in inputs, retained unanswered questions and delivery receipts. Input
  bodies are omitted unless `--include-text` is requested. It does not inject,
  resend or acknowledge input; do not poll it.
- `input-trial reply --file <json> --json` accepts
  `{sourceRequestId,replyId,requestIds,text}`. It can answer several of the
  person's inputs together through the existing source outbox. A stable replyId
  reserves the immutable packet and native-publication marker atomically with
  the delivery. An identical retry returns that receipt, including after an
  uncertain response; different content with the same ID is rejected. A missing
  history mirror is repaired on retry. This prevents duplicate enqueueing for
  the same ID, not semantically equivalent answers with different IDs. The
  Harness must not repeat the answer in a reply tag or the task's final result.
  The source's existing publication policy still applies. Ambient-group replies
  also obey the execution's explicit placement choice; a first tool reply can
  include the same hidden inline/thread prefix. An omitted choice is returned as
  a tool error, and the hidden prefix never appears in delivered text.
- `input-trial stop --request-id <id> --expected-run <runId> --json` requests
  cancellation of that exact execution. It never falls through to the next
  active run or changes participation mode. It does not stop independently
  running external jobs or guarantee immediate interruption of a tool call.

The response rule is to send useful established answers promptly. Combine
compatible questions if that helps; do not wait for a slow second query or use
a fixed debounce window. New facts that invalidate an unsent answer require a
revision. Already delivered answers require a concise correction. Superseded
native question controls are not kept alive by this trial: inspect retains the
unanswered requirement, and the Harness asks again if still needed. Silence,
continued discussion and side answers are never approvals.

Implementation: `chat/inflight-trial.mjs`, `chat/router-inflight-trial.mjs`,
`lib/inflight-trial-command.mjs`, and the existing settings, admission and
rule-context modules. Validation is included in `test:native-harness`;
`tests/test-inflight-trial.mjs` covers personal scope, mixed senders, uncertain
acceptance, outbox/history recovery, native publication deduplication, exact-run
stop and disabling. Live user experience remains a separate trial acceptance.


## Answering native questions

Codex and Claude questions appear once in the existing Web conversation and
bound chat. Web users click an option, select several checkboxes, or type a
custom answer in the original question. Feishu uses one interactive card with
option buttons and a custom-answer form; multi-select questions use a dropdown.
Replying `1`, `2`, or `3` still selects an in-range option. Custom answers are
submitted in the card form. Other ordinary text, including an out-of-range
number, continues the conversation without selecting an option. Claude
multi-select also accepts comma-separated numbers such as `1,2`. Several
questions appear in order.

The Feishu option callback authorizes the actual clicker from the authenticated
operator, tenant and configured app, then keeps that identity on the submitted
Request. Feishu needs a response within three seconds; the callback acknowledges
durable receipt. The background worker reserves the first valid answer and
updates the original card to `已收到回答` in parallel with Session submission.
This temporary view hides the controls and omits the submitted text. A failed
visual update cannot replay the answer. If submission is uncertain the card
can show `提交待确认` while retries retain the original request ID. Source delivery
owns the confirmed result, including cancellation and timeout. Both updates use
the same per-card queue so a delayed acknowledgement cannot replace that result.
A denial on this card requires callback/receipt inspection before claiming
that the person lacks a role or needs to repeat OAuth.

Web controls submit with `nativeQuestionAnswerSource: "control"`; Feishu callback
Request IDs identify the same control path. The answer stays in raw history as
`native_question_answer` and reaches the native question tool. The visible
conversation acknowledges it on the original question instead of adding a user
bubble. Typed replies remain ordinary messages. The selected option stays
visible with a filled marker and completed tint; only other options are folded.
Question surfaces use the active theme's accent, background and text colors in
every state. Completion adds a stronger tint and a check mark instead of changing
to an unrelated success color. System appearance follows the OS light/dark mode.

Ordinary questions have no automatic timeout. The original question and its
controls remain pending until the person answers, sends a continuation, or stops
the run. Opening or refreshing the conversation does not start a five-minute countdown, hide the
options or choose on the person's behalf. The detached host stays available
while waiting; the final result settles after the answer and resulting work.

When an ordinary human message is accepted by the native Harness, the host
retires the questions captured before dispatch as `superseded`. Web and Feishu
update the original card and disable its controls; waiting clears unless another
question or runtime wait remains. The original question stays in history and the
new message reaches the Harness unchanged, so the Harness decides whether it
answers the question, changes the task, or still requires clarification. No option
or authorization is inferred. Blocking tools return the answers already supplied
and leave unanswered fields empty. Async questions inject no additional answer
turn when nothing was answered; genuine answers already collected from a partial
batch still reach the Harness, with remaining questions marked unanswered. Rejected inputs preserve the pending question. A concurrent answer, a new
question, an internal reference or a duplicate receipt cannot retire a different
question. Already running detached hosts keep their loaded implementation until
their run finishes; restarting the controller does not upgrade those hosts.

The broker still supports an explicitly configured finite timeout, with the
fallback disclosed before waiting. Such a deadline updates the original
question in place and records any fallback as a system default, not a user
answer; a question without options returns unanswered. Existing questions keep
their recorded deadline. Native tool replies identify timeout defaults, so
silence cannot be mistaken for user consent. Native secret
inputs are not accepted through ordinary chat. Permission approval requests are
separate from question tools and remain denied.

Codex Plan-mode `item/tool/requestUserInput` requests receive JSON-RPC answers.
Default-mode `request_user_input_async` emits an async `agentMessage` with
structured questions; its answers are delivered as native user input, using
steering while running or a new turn after inference finishes. Claude
`AskUserQuestion` uses the stdio `can_use_tool` callback with `updatedInput.answers`.
The native host remains available until questions and their resulting work finish.
No instructions asking the model to manage these surfaces are added.

The detached host owns the deadline and `native-question.json` pointer, and
journals answers in `native-questions/`. Controller restarts preserve the waiting
question and deadline. Input receipt identity prevents a repeated reply from
answering twice; captured answers arriving after their question expires are not
forwarded as unrelated instructions. Stopping the run cancels pending questions.
These guarantees cover controller restart, not replaying tools after a native
process crash.

Web buttons and Feishu callbacks submit to the same messages endpoint with an
explicit `nativeQuestionId`. An old or ended question returns HTTP 409
(`QUESTION_EXPIRED`), never a new model task or an answer to a different question.
Authenticated Web users can answer a pending question in a group-feed Session;
ordinary Web writes to those Sessions remain blocked. Feishu callbacks check the
durable card receipt, source route, original chat, tenant and actor access policy.
Answers and timeout events remain in raw history for audit, while the transcript
projects them onto the original question. Terminal Feishu cards remove controls.
The Connector stores creation receipts and content hashes: restart/replay updates
the existing card; it cannot create a late notification when no original exists.
An uncertain creation is fenced rather than automatically sent again.

## Ownership and recovery

When returning to an existing native thread after using another Harness in
the same Session, normal prompts include a bounded excerpt of the intervening
conversation. Preferences may already name the new selection. The input's
actual runtime family and history sequence numbers determine the gap.
A fresh thread still uses the existing continuation path.

The history index starts with new turns after upgrade. It references up to 16
turns and eight additional inputs per turn. A return reads the latest 32
candidate messages within the normal continuation text budget. Additional
inputs need an acceptance receipt from that execution. The excerpt uses the
last final or ordinary unphased answer, excluding tool transcripts, hidden
assistant blocks and progress. It may omit older history and does not migrate
private provider state. Internal operations and explicit continuation opt-outs
skip this return path.

The main process owns request identity, source context, attachments, history and
reply delivery. It does not choose a tool-result boundary or inject fabricated
tool results to make steering possible.

The detached sidecar owns the native process's stdin/stdout and a private local
control socket. Losing or restarting the main process does not close this
channel or stop the Harness's active tools. On native settlement the sidecar
closes the process; the next independent run uses the existing native session
resume mechanism. This is a bidirectional connection for active work, not a
second permanent chat service.

Additional requests keep independent request/response IDs and reference the
execution through `nativeDispatchRunId`. Their input text, attachment references
and source Context are recorded before transport. Requests consumed by one
execution normally share its final result. The authorized Feishu routing pilot
uses a versioned per-input exception: each protocol-2 input saves its own topic
handoff or explicit local reply, and an unhandled additional input remains
incomplete rather than inheriting the root answer. See
[the pilot reply contract](session-work-awareness.md) and the
[human-facing experiment flow](architecture-atlas/output/routing.html). The root request atomically reserves reply
destinations, so the same conversation gets one final reply while distinct
destinations still receive their result.

Visible child delegation publishes its creation notice using the invoking Run's
saved reply destination, independently of the eventual Harness final answer.
The delegation API and CLI return `noticeDelivery` beside the child Session and
Run receipt; a notice enqueue failure must not be mistaken for a failed child
creation or retried as a new delegation. See the
[visible delegation workflow](platform-skills/session-delegate.md).

Each sidecar journals native input as `dispatching`, then `accepted` or a
definite `rejected` result. Retrying a requestId reads the receipt or joins the
original pending acknowledgement. A lost acknowledgement is never converted
into a fresh model run. If the sidecar dies with an uncertain receipt, that input
fails explicitly instead of replaying potentially side-effecting work. A definite
native rejection fails only that input and leaves the existing task running.

Cancellation stops new handoffs into the cancelling execution. Already accepted
native inputs remain part of that execution; the Harness owns interruption of
its tools. The sidecar retains bounded process termination as a fallback when
the native interrupt cannot finish.

## Completion and streamed output

Native lifecycle events determine completion. A single `turn.completed`, Pi
`agent_end`, Claude `result`, or Antigravity `result` is insufficient if the
Harness has more work.
RemoteLab does not terminalize native runs from intermediate spool status events.
This also lets native error recovery finish before RemoteLab declares failure.
For Pi, if the last completed message belongs to the user and the provider
settles with an idle queue, the run reports a missing assistant response.
A subsequent assistant message during a native retry can clear that condition.
The connector does not resubmit an acknowledged prompt to repair an empty result.

Codex preserves native item IDs, tool events and raw text deltas; the existing
transcript continues to publish finalized text items. Reasoning summaries stream
with projection state for replay deduplication. Pi retains its structured
tool/text/thinking events. Claude tracks input UUIDs and acknowledgement events;
`queued_turn_count: 0` alone does not establish that all submitted messages have
finished. Thinking projection state survives observer restarts, and cumulative
Claude cost is converted into per-result deltas. Antigravity preserves official
conversation IDs across detached runs, projects completed response and tool
steps, and derives per-turn usage from step usage instead of the protocol's
cumulative conversation totals.

The implementation uses Harness integration protocols. It does not depend on a
particular model's `async` tool flag or promise that arbitrary inference streams
can be mutated after a request has started.

## Feishu ingress

The connector already returned after main-service admission. It now dispatches
immediately on durable receipt and HTTP completion, and independent topics in
one chat no longer share an input slot. Short shared-index writes are serialized
to preserve bindings under concurrency.

The connector retains durable transport retry and same-topic ordering through
attachment preparation and HTTP admission. These protect `/mute`, model commands,
first-thread binding and exact retry payloads. They never wait for model output.
Moving raw upstream attachment ingestion into the main process would be a
separate transport architecture change; it is not required for active Harness
input. See [Feishu ingress verification](../notes/current/feishu-ingress-dispatch/verification.md).

## Verification and activation

`npm test` includes native protocol, transport, request dispatch, detached
recovery and connector regressions. The native-only gate is
`npm run test:native-harness`; Antigravity protocol coverage also runs through
`npm run test:antigravity`.

Optional real CLI tests use isolated homes, dummy credentials and loopback mock
model APIs, with the first inference held while another message is submitted:

```sh
REMOTELAB_NATIVE_CODEX_BIN=/path/to/codex \
REMOTELAB_NATIVE_PI_BIN=/path/to/pi \
REMOTELAB_NATIVE_CLAUDE_BIN=/path/to/claude \
npm run test:native-installed
```

Question handling is additionally validated against Codex CLI 0.159.2 and
Claude Code 2.1.282 with loopback model fixtures. General input validation
includes Codex CLI 0.153.4, Pi 0.85.0, Claude Code 2.1.267,
and Antigravity CLI 1.2.7 (installed and auth-gated on 2026-09-20). Tests
establish actual CLI protocol behavior against simulated model responses; they
are not production Feishu or live-model acceptance tests.
Older Claude versions can acknowledge at the replay/consumption boundary rather
than immediately; the driver still writes later inputs without waiting on that
acknowledgement. Older CLI versions in general are not certified by these tests.

Activation is an instance-specific step. Before activation,
retain the known-working checkout and a maintenance shell, advance the intended
instance to the verified main commit, restart only that instance, and check a
real follow-up while its Harness is running. Do not treat publishing the source
commit as proof of deployed behavior.

Official protocol references:

- [Codex App Server](https://developers.openai.com/codex/app-server)
- [Pi RPC](https://pi.dev/docs/latest/rpc)
- [Claude native questions](https://code.claude.com/docs/en/agent-sdk/user-input)
- [Claude streaming input](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode)
- [Antigravity headless mode](https://antigravity.google/docs/cli/headless/)

## Codex account allocation

Optional [Session account allocation](codex-session-routing.md) distributes new
Sessions across the instance’s logged-in accounts. Healthy Sessions retain account
affinity across turns and restarts. With automatic switching enabled, unavailable
bindings migrate; quota/rate-limit failures resume the saved native thread on another
eligible account after the failed provider process stops. Each subscription is tried
once per Run. Model and reasoning settings stay unchanged, and completed tool
results remain in the saved thread. No fresh-thread replay occurs after work has
been produced. Pool exhaustion ends the attempt with an explicit failure.

### 已确认的跨群转交

个人分流试点的任务转交复用原生问题。来源 Harness 展示服务端生成的完整转交预览和“确认转交／暂不转交”按钮；服务端按当前待答问题核对预览与草稿后解析本人的选择，既不相信 Agent 提供的批准字段，也不把普通追加或沉默当作确认。飞书按钮回调保留作者和点击时间，重复回调复用首次接收记录。过期或已变化草稿保持未发送，并在来源说明失败。具体范围及回传见 [工作认知与分流](session-work-awareness.md)。

Pi receives RemoteLab developer instructions through its native appended system
prompt, including the Quick prompt for Auto Sessions assigned to Pi.

New Pi requests using the OpenAI Codex provider use the existing [Codex account pool](codex-session-routing.md#pi-with-openai).

`remotelab hr-access` uses the current active accepted Run for HR policy management and personal interview feedback. The HTTP service retrieves the original sender from its request store, ignoring caller-supplied actor claims. See [HR access](platform-skills/hr-access.md) for the payload contract.
