# Feishu action choice and message presentation

## Choose the useful result from the user's goal

Decide during the normal task turn what the user needs to receive or use. The
user need not name a Feishu API, card, calendar, or task. Choose an office
action from the intended outcome and choose a display form from how the result
will be read. A resource action and a display form can be used together: a
calendar event is the commitment; a card can make its status easy to scan.
Create only the resources the request authorizes, and do not duplicate the
same answer across surfaces.

| User's actual need | Suitable action or display |
| --- | --- |
| Understand an answer, reasoning, comparison, or open-ended discussion | Reply normally; the bound Connector publishes rich-text `post`, or a mixed Markdown/native-table card for supported GFM tables. |
| Scan a compact status, decision, warning, or next action with a few stable fields | Consider a fixed status card even without an explicit card request. Use it when the header and concise body make the result materially easier to act on. |
| Put a real time commitment on a calendar | For a Bot-owned event, use `calendar.create` after resolving the calendar, time zone, start, and end; read back the event. For attendees or invitations use `lark-calendar`. A proposed time alone is a reply, not an event. |
| Assign or track a concrete follow-up | Use `task.create` with the intended owner and due date when known; read back the task. A discussion of possible next steps is a reply. |
| Maintain structured records or a reusable data source | Use the matching Base action and verify fields and permissions; use a view, form, or dashboard only when the user needs that interaction. |
| Preserve a long-lived, editable explanation | Use the document workflow and `feishu-doc-writing` component choices. |
| Feishu document comment | Reply in concise plain text; the comment API does not render Markdown. |
| Button, form, or other interactive card | Use the `lark-im` card workflow only when its callback handler and permissions are in place; a static status card does not provide this interaction. |

The fixed `card.send` action constructs card JSON in code from the selected
title, body, status, recipient, and stable key. It sends a separate message;
keep any companion reply brief and avoid repeating the card body. Bound Session
replies containing supported Markdown tables automatically become native table
cards within durable source delivery; other replies remain rich-text posts.
A card cannot stand in
for an actual calendar event, task, or Base record. `card.send` targets a user
or chat, not the source thread; do not move a thread result into the top-level
chat. Use the thread-aware `lark-im` workflow only when that placement and its
Bot permissions have been verified.

For a Session whose reply destination is a Feishu chat or thread, source
delivery automatically converts the final text or Markdown answer to a `post`,
or one JSON 2.0 card when it contains supported top-level GFM tables. Text and
native tables stay in order in the same message; no separate card send is needed.
Tables use content-based column widths, automatic row height and pagination.
See [rendering limits and fallback](../feishu-bot-setup.md#markdown-rendering).
The connector's local code handles Markdown, known mentions, code blocks, and
math; formulas may be rendered locally and uploaded as images. Delivery
notices use plain `text`. This conversion and the fixed office actions make no
second model request: the model's choice of action and content belongs to the
normal task turn, and the post-answer adaptation consumes no additional model
tokens. Do not run a separate model pass merely to restyle a finished answer.

This guide is discoverable through the platform skill index for Feishu message
and office tasks. Loading it supports the in-turn choice of action and display;
automatic reply formatting runs without loading this guide.

For common office work, run the shipped `remotelab feishu` actions. Each action is a
fixed `lark-cli` recipe: the Harness chooses an action and supplies data; it does
not rebuild the API call or card JSON on every turn. Every action forces Bot
identity. Specify the intended Bot profile explicitly.

```bash
remotelab feishu list
remotelab feishu contact.get --profile bot-2 --user-id <known-open-id>
remotelab feishu calendar.list --profile bot-2
remotelab feishu task.list --profile bot-2 --limit 10
```

The result is compact JSON. `message.send`, `card.send`, `reaction.add`,
`calendar.create`, and `task.create`
automatically read back the created resource and return `confirmed`.
They never retry a write after a failed readback. Use `--dry-run` to preview the
actual CLI request without sending it. Reuse the same `--key` when retrying the
*same* message/card/task request; use a new key for a new request.

## Fixed workflows

| Need | Action | Required data |
| --- | --- | --- |
| Known person | `contact.get` | `--user-id` |
| Text message | `message.send` | `--user-id` or `--chat-id`, `--text`, `--key` |
| Message readback | `message.get` | `--message-id` |
| Static status card | `card.send` | recipient, `--title`, `--body`, `--key`; optional `--status info|success|warning|error` |
| Emoji reaction | `reaction.add`, `reaction.list` | `--message-id`; add also needs `--emoji` |
| Bot calendar | `calendar.list`, `calendar.get`, `calendar.create` | create needs `--calendar-id`, `--summary`, `--start`, `--end` with timezone, `--key` |
| Bot task | `task.list`, `task.get`, `task.create` | create needs `--summary`, `--key`; optional due, assignee, tasklist |
| Base records | `base.records`, `base.upsert` | Base token, table ID; reads select 1–5 `--field` values; writes provide `--fields-json` and exactly one of `--create` or `--record-id` |

```bash
remotelab feishu card.send --profile bot-2 --user-id <known-open-id> \
  --title 'Daily status' --body 'Ready' --status success --key <stable-request-key>
remotelab feishu reaction.add --profile bot-2 --message-id <message-id> --emoji SMILE
remotelab feishu calendar.create --profile bot-2 --calendar-id <bot-calendar-id> \
  --summary 'Review' --start '2026-10-01T09:00:00+08:00' \
  --end '2026-10-01T09:30:00+08:00' --key <stable-request-key> --dry-run
remotelab feishu base.records --profile bot-2 --base-token <base-token> \
  --table-id <table-id> --field Name --field Status --limit 10
```

The card action uses a stored status-card template. Its caller passes text and
status, not card JSON. Button callbacks are a separate `card.action.trigger`
workflow: the current Connector handles its own discussion handoff cards, and
an arbitrary new button needs an explicit handler and Feishu callback setup.
A successful static card send does not establish that its buttons work.

Native Harness questions have a built-in Connector handler: the original
interactive question card accepts option buttons or a custom-answer form, then
updates in place on answer, timeout or cancellation. It never sends another
timeout reminder. Pending questions use an orange header labelled `请选择 · 单选`,
`请选择 · 多选`, or `请填写答案`, with a short instruction for submitting. Short
single-choice buttons share rows of two; long labels use full rows, and each
explanation stays with its option. Optional custom input stays collapsed and
uses a full-width input and a primary `提交答案` button; multi-select has its own
`提交选择` button. After reserving an answer, the connector changes the original
card to blue `已收到回答` and hides the controls while confirmation is pending.
An uncertain submission shows `提交待确认`. A definite rejection restores the
controls if the question is still open. Only a confirmed answer changes the
header to green `已回答` and shows the answer, with the original question
behind an expander. Native sync
confirmation shows its readable processing outcome on that same card, without
another success-status message. The raw choice and protocol ID remain in durable
records, while button labels omit the ID. Review results return in a detail card
with an original-work link and closed full-content panel; failures stay visible.
Required questions and substantive final answers remain separate. Timeout
fallback uses blue `已采用默认` (or `超时未答` without options), while cancelled
or ended questions use grey. Closed questions have no active answer controls.
These controls and the Demo stage buttons reuse the existing `card.action.trigger`
subscription. Their callback validates the original card and actor and durably
records the click before replying “已收到，处理中”; that receipt does not mean the
answer or stage choice has been applied. Session admission and card updates do
not hold the three-second response window. Repeated clicks do not submit twice,
and a competing choice cannot replace an already reserved one. The background
worker rechecks eligibility, retries with bounded attempts, and reports a
terminal failure in the original conversation. Once a Demo choice is admitted,
retries of the original-card update never resubmit the choice. Static cards and
unrelated interaction handlers are unchanged.

Ordinary messages and forwarded references continue as task supplements while a
question is open. Only a valid numbered shortcut sent after the question opened
can answer it without a question ID. Use the card's custom-answer form for free
text; it binds the answer to that question. The Connector's Auto runtime snapshot
does not switch the active Harness when it delivers a supplement.

`base.upsert` takes a field map as task data, not generated API code. Use the
Base field list to confirm writable names and select options before writing;
`--create` explicitly creates a new record and must not be blindly repeated.
Calendar creation has an idempotency key and no automatic retry after readback.

## When no fixed action fits

Read `lark-cli skills read lark-shared` for the selected instance's profile,
then **one** matching domain skill. Prefer a `+shortcut`, then a typed command;
use `lark-cli api` only if the installed CLI has no matching command. Keep Bot
identity explicit with `--as bot`; do not switch to a person's token to fill a
Bot permission gap. Use `--jq`, bounded pages and field projection for compact
results. A known `open_id` is readable as Bot; the installed
`contact +search-user` keyword search is user-only.

| Other need | Domain skill |
| --- | --- |
| Group/thread management, interactive card actions | `lark-im` |
| Free/busy, rooms, complex calendar rules | `lark-calendar` |
| Task lists, comments, reminders | `lark-task` |
| Base fields, views, forms, dashboards | `lark-base` |
| Sheets, Drive, Docx, Wiki | `lark-sheets`, `lark-drive`, `lark-doc`, `lark-wiki` |
| Meetings, Minutes, approvals, OKRs | `lark-vc`, `lark-minutes`, `lark-approval`, `lark-okr` |

For long Feishu document writing, use the installed `long-form-output` and
`feishu-doc-writing` skills before `lark-doc`. A Feishu discussion thread and a
RemoteLab Session are different objects; Session handoff uses
`remotelab session-spawn --guide`.

The Feishu Connector transports events and replies. General Feishu office APIs
run through the instance's `lark-cli`; an empty `remotelab connector list` does
not mean Bot office APIs are unavailable. On failure, check profile, Bot scope,
contact visibility, resource ACL and returned API code separately. For a missing
Bot application scope use
[`feishu-auth-request`](../../skills/feishu-auth-request/SKILL.md). Do not print
App Secrets or tokens.

### Personal user authorization guard

Operator prompt: “Protect this person's existing Feishu OAuth configuration at
the normal CLI launcher. Bind it to their authenticated Feishu identity and only
the named conversations. Keep access on demand; do not start background reading.”
Use the original accepted request, exact Person, Bot route, tenant, user open ID,
app/profile, and confirmed conversation/peer IDs. Keep real identities and grants
in instance configuration, outside Git. This is separate from administrator roles.

`lib/lark-personal-guard.mjs` runs before the official CLI in
`scripts/lark-cli.mjs`. Personal configurations under
`<instanceRoot>/config/lark-cli-personal/` require a
`remotelab-personal-guard.json`; a missing, unreadable or malformed policy refuses
execution. A policy marker in another selected config directory also opts in.
Symlinks are resolved. Ordinary shared Bot/profile configurations are unchanged.

Version 1 requires `enabled`, `mode: "manual"`, `personId`, `profile`, `appId`,
`owner: {route, tenant, openId}`, `conversations: [{chatId, peerOpenId}]`,
`disclosure`, and `sourceRequestId`. Optional ISO `notBefore` and `expiresAt`
bound business calls; the ending instant is excluded. The requester must match
the original active durable Request's verified connector identity and Person,
and the Request must belong to the current Run. The latest human input in the
Session is checked too, so another person's in-flight supplement does not inherit
the root author's permission. Missing state and completed/stale requests refuse
access. No name, Session ownership, administrator role or caller-written author
label grants permission. This initial guard supports direct Feishu requests;
background/Trigger/Schedule and other source types remain unimplemented.

Only explicit `--profile` and `--as user` business calls are accepted: text-only
`im +messages-send` to a configured peer/chat, with an idempotency key and an
automatically appended disclosure; and `api GET /open-apis/im/v1/messages` with
inline JSON constrained to a configured chat. Individual arbitrary-message reads,
cross-chat searches, attachments, other writes and alternate raw API operations
are refused. Use the scoped history query to read back a sent message. Owner
`auth status` and local `auth logout` remain available outside the business time
window. Logout clears local login state; it is not provider-side revocation.
The guard does not decide whether message prose is a progress update or whether
the human authorized that particular content; the Harness still owns that check.

This adds no subscription, timer or model call. A future temporary reply window
must be separately authorized and implemented. Validate with
`node scripts/run-with-clean-instance-env.mjs node tests/test-lark-personal-guard.mjs`
and an authorized sender's `--dry-run`; do not send a test to real recipients
without an explicit request. Tool errors and receipts remain in normal history.

**Boundary:** this is a guard on the normal launcher, not credential isolation.
A same-OS-user process can bypass the launcher, copy configuration, alter readable
request identifiers or state, or invoke the vendor binary directly; root/sudo can
also bypass it. Protecting against those paths requires an independent credential
service and execution isolation. Do not claim account-wide or all-channel security,
and do not use this basic guard as evidence that unattended delegated sending is safe.

### Foldable work process

Existing progress-card buttons also produce usage observations without saving personal defaults. Read signals, per-user click counts, collection coverage and the authenticated analysis endpoint are documented in [Feishu card engagement](../feishu-card-engagement.md). A read receipt is a signal, not proof that someone read the content carefully.

In Feishu conversations with progress cards enabled, ordinary progress updates the original card. Latest and previous progress share one 工作过程 panel that the reader can expand or collapse directly, as in Web. The executing Harness chooses the initial expansion from the task: use `assistant-message --progress-mode expanded|collapsed --compact --json`, optionally with the initial checklist. Start expanded when showing the work path is useful, collapsed for a routine result. Required decisions, exceptional risks, questions and final results retain separate notifications; they are not expansion criteria. No personal habit or extra model call is involved. `/progress expanded|collapsed` is an optional explicit override for this Run. Older messages/card/default commands remain accepted as expansion aliases. Without a progress card, useful progress still sends messages.


An ended progress stream shows execution and final-reply delivery separately.
It reports sending, cancelled, failed, unconfirmed or delivered from the final
answer's durable receipts, including all declared text/file parts. A completed
Run or an earlier progress receipt cannot claim that the final answer arrived.

### Bot-created document comment routing

Create Bot docx documents through the instance `lark-cli` launcher so their creation
receipt records the current Session. On older running Harnesses or shells that
replace PATH, invoke `node "$REMOTELAB_PROJECT_ROOT/scripts/lark-cli.mjs"` with the
same CLI arguments. Keep normal JSON output. Unless the user explicitly specifies
another target, inherit `REMOTELAB_SESSION_ID`; an explicit alternative uses
`REMOTELAB_DOCUMENT_SESSION_ID=<session-id>` and an explicitly unbound document uses
`REMOTELAB_DOCUMENT_SESSION_ID=none`. Do not add a scheduled scanner or an extra
manual comment reply. The existing connector only acts on a comment or reply
that explicitly @mentions this Bot and sends the final answer to that thread. See [document comment routing](../feishu-document-bindings.md)
for supported receipts, direct SDK registration, explicit bindings and failures.

### Recruiting intern role

`accessPolicy.roles.recruitingInternOpenIds` is separate from HR, collaborators, and interviewers. The lists must not overlap. A provider-authenticated intern may use the private restricted candidate query route; commands, callbacks and general RemoteLab execution remain unavailable. The backend maps the signed app/tenant/open ID to a website recruiting identity and checks current candidate responsibility before reading any material. Website admission alone does not enable assistant access.

Outbound replies retain their original authenticated sender and exact private target. They re-query the backend at delivery, so reassignment or removal of the role prevents stale candidate content from being sent. Interns do not receive arbitrary attachments or generic outbox messages. Calendar OAuth is a separate per-person connection; never substitute another person's token.

## Review several proposals in one Feishu conversation

Ask the agent to review related findings together, post the evidence in one thread,
and offer separate selections and one approval of all pending changes. Include
the intended group, original authorized requester and outcome checks. The report
producer owns analysis, delivery, topic binding and result verification. A
decision only submits the selected proposals to that same Session. Approvers
can open the thread to change the plan before approving it.

The optional review-batch handler uses the existing choice inbox. It is inactive
without a per-connector `review-batches/policy.json` in the connector storage
directory with appId, sourceRouteId, tenantKey, chatId and owner (open ID).
Use `reviewKey` on the complete plan, including owner, resolved thread and root
message, sessionId, version and expiresAt. Save the immutable
`<key>.plan.json`, activate that key with `current.json` and render with
`buildReviewCard` only after verifying the original message and Session binding.
The card leads with the plain-language summary. Expand the panel above the
approval controls for each action, its scope, dependencies, verification and
outcome. The header shows progress even when collapsed. The thread retains the
analysis and discussion. For a reviewer-authorized wording edit on a live card, the producer may keep a
revision-specific `<key>.display.json` with `key`, a plain `summary` and
`handledIds` for work completed separately. Verify the original owner, thread,
delivery, and separate work evidence first. Keep the original plan intact.
Preserve every remaining ID. Never remove a pending prerequisite. Refreshes
retain the summary and exclude those IDs from selections and stale clicks.
Prior decisions and results stay visible. Store the edit receipt with the
producer. Changes to the proposed actions require a new revision.

The active key is scoped to this producer. A replacement invalidates older
controls. Only the connector writes `<key>.decisions.json`. Each request has
a stable ID across provider retries. Overlapping selections are rejected and
prerequisites must be included or previously verified. The producer records
per-item status and evidence in `<key>.outcomes.json` and refreshes the card.
Retain these small records under the producer's retention policy. Removing the
policy disables new clicks without removing receipts or cancelling admitted work.
Test with `node scripts/run-with-clean-instance-env.mjs node tests/test-feishu-review-batches.mjs`.
