# Feishu meeting discovery and observer pilot

Operator prompt: “Use this instance's own Bot to discover company meetings. Enable
automatic attendance only for the specified meeting number, human organizers and
time window. Save original transcript events and report actual admission and text
coverage. Do not start the meeting, borrow human OAuth or join other meetings.”

Supply the Bot profile, tenant, approved test meeting number, human organizer
open IDs and expiry together. The operator verifies current application scopes,
publishes the required event subscriptions and configures the existing Connector.
Only inaccessible enterprise approval or host admission is a human dependency.

The Connector registers `vc.meeting.all_meeting_started_v1` and
`vc.meeting.all_meeting_ended_v1` on its existing WebSocket. These are enterprise
discovery events, not evidence of access to private artifacts. It never opens a
competing same-app connection. A missing policy disables the feature.

Private `meeting-observer-policy.json` in the Connector storage directory:

```json
{
  "enabled": true,
  "appId": "cli_example",
  "tenantKey": "example-tenant",
  "targets": [{
    "meetingNo": "123456789",
    "ownerOpenIds": ["ou_example"],
    "notBefore": "2026-10-09T20:00:00+08:00",
    "expiresAt": "2026-10-09T20:45:00+08:00"
  }]
}
```

Discovery records and selected meeting events are saved privately under
`meeting-observer/<meeting_id>.json`. Join intentions are durable before the API
write; an ambiguous result never repeats the visible join, including after restart. Successful
event reads establish admission separately from a join request. Reads use a
durable page cursor and de-duplicate event IDs, saving speaker fields, timestamps
and original transcript items. Polling exists only while a permitted test is
active and drains available pages immediately, then checks every two seconds.
Expiry, end events or repeated failures stop collection without ending the human
meeting. A post-end API denial preserves all text already captured.

Feishu can reject entry with `120002` until the host enables AI Summary and allows
agents in the meeting's Security settings. Only this definite rejection permits
another join attempt: every two seconds, at most thirty attempts and sixty seconds,
within the authorized target window. Other rejections and ambiguous responses
stop or resume reads without repeating the join. Provider error codes, HTTP status
and diagnostic log IDs are retained without authenticated SDK request objects.

Required Bot scopes: `vc:meeting.all_meeting:readonly` for discovery and
`vc:meeting.bot.join:write` for native attendance and event reads. Check current
Feishu data conditions, app availability and host restrictions independently.
No startup log, granted scope or created calendar event proves full coverage.
Unrecorded speech, late entry, disconnected intervals and private post-meeting
artifact restrictions remain explicit acceptance boundaries. This pilot saves
original events; it does not publish company-wide summaries or silently start
all-meeting attendance.

## Post-meeting delivery to a recording group

Operator prompt: “Connect this instance's existing meeting discovery to the
specified recording group. Start with new meetings from the agreed cutoff plus
these explicitly approved acceptance samples. Fetch authorized original text,
reuse the existing recording-analysis workflow, verify actual group messages and
analysis replies, and preserve failures for recovery. Keep attendance disabled;
do not change another person's artifact sharing or execute proposed actions.”

Supply the exact Connector/Bot, tenant, destination chat, tenant document origin,
new-meeting cutoff, source-group/organizer scope and any individually approved sample
meeting IDs/source links in one handoff. An unavailable resource ACL or enterprise event subscription is
a human dependency only after checking the actual existing capability. This
worker does not request per-file access, transfer ownership or enable attendance.

The existing enterprise-ended handler checks participation before admitting a job.
Startup replays discovery files through the same admission gate; the
cutoff uses the meeting's end time, not event arrival time. The existing Connector
inbox runs one material transaction at a time, using the meeting ID as its durable
identity. A Minutes-token claim additionally prevents two meeting IDs from
publishing the same source. This is one ingestion per meeting, not a revision or
multi-segment recording synchronizer. Historical records outside the cutoff are
ignored unless named individually in `sampleMeetingIds`.

Create private `meeting-ingest-policy.json` alongside the discovery policy:

```json
{
  "enabled": true,
  "appId": "cli_example",
  "tenantKey": "example-tenant",
  "chatId": "oc_authorized_recording_group",
  "documentBaseUrl": "https://example.feishu.cn",
  "notBefore": "2026-10-15T16:50:00Z",
  "scope": {
    "mode": "source_group_or_organizer",
    "organizerOpenIds": ["ou_authorized_organizer"],
    "organizerNotBefore": "2026-10-15T16:50:00Z",
    "userOrganizerLookup": true
  },
  "userNoteLookup": true,
  "userNoteTranscript": true,
  "intake": {
    "root": "/absolute/private/recordings/intake",
    "scriptPath": "/absolute/existing/recording-analysis/scripts/intake.py"
  },
  "recovery": { "dailyRetry": true },
  "processingMode": "transcribe_archive",
  "sampleMeetingIds": ["1234567890123456789"],
  "samples": {
    "1234567890123456789": {
      "minuteUrl": "https://example.feishu.cn/minutes/obcExample",
      "noteUrl": "https://example.feishu.cn/docx/docExample",
      "sourceRefs": ["feishu:original_authorized_message"]
    }
  }
}
```

Source eligibility is required even for samples and recovery commands. In
`scope.mode: "source_group_or_organizer"`, either of these qualifies:

- The exact meeting's provider metadata supplies its originating `chat_id`, and
  the Bot-only `is_in_chat` API confirms the Bot belongs to that group.
- The provider's meeting owner (organizer) matches `scope.organizerOpenIds`.
  This uses live meeting details or the same Bot/tenant's persisted discovery
  owner, never a caller's assertion. `organizerNotBefore` bounds expansion to
  newly authorized meetings without replaying older personal meetings.

Bot attendance alone, membership of a named human in the group, the host,
participants, title, destination group and existing artifact access do not
qualify under this mode. Calendar sources can also be enabled explicitly.
If owner metadata is absent, explicit
`userOrganizerLookup: true` permits the existing profile's authorized user to
search by organizer and exact meeting time; all pages are checked for the exact
meeting ID. A host is never substituted for the organizer. Unresolved ownership
or lookup failures remain in the scope record and deny content/ACL work.

Legacy `scope.mode: "participating"` remains supported for other instances:
actual Bot attendance or source-group Bot membership qualify. Its optional
`groupMemberOpenIds` plus `userGroupLookup` checks exact human membership via the
existing user profile. These legacy extensions do not apply to the new mode.
Top-level `ownerOpenIds` remains an additional restriction, not an alternative
admission rule; use `scope.organizerOpenIds` for the union described above.

### Designated calendar sources

Operator prompt: “Add this series from its original Feishu group card to
future-only meeting intake. Require these named people to actually attend and
Index to be in the invited source chat. Do not scan personal calendars, change
sharing, replay past meetings or change existing source rules.” Provide the
source chat, provider-native calendar card message ID, exact event UID, names,
whether any or all of them must attend, or opt in to the group's actual invitation
alone, and the effective cutoff. Keep actual identifiers in the private instance policy:

```json
{
  "calendarSource": {
    "notBefore": "2026-11-25T12:30:00Z",
    "requiredParticipantOpenIds": ["ou_example1", "ou_example2", "ou_example3"],
    "participantMatch": "any",
    "targets": {
      "example-event-uid": { "chatId": "oc_example", "cardMessageId": "om_example" }
    }
  }
}
```

Place this object under `scope` in `source_group_or_organizer` mode. The
existing source-group/organizer routes are unchanged. For a meeting without a
provider source chat, this route requires an exact registered calendar UID.
`participantMatch: "invitation"` requires only the actual group invitation and
Bot membership, not a human join or manual confirmation. `"any"` requires at
least one listed person to have joined; `"all"` (the default) requires all listed
people. `"series"` admits an explicitly approved `confirmedBinding` without a
human attendance filter while still verifying the exact confirmed occurrence,
active Bot membership and any readable invitation list. Individual `targets[uid]`
entries may override `participantMatch` and `requiredParticipantOpenIds`. A roster entry or invitation alone is not attendance. A native card in
the registered chat locates the
organizer's calendar; it does not prove an invitation. Read the exact confirmed
occurrence, not the recurring master. If the meeting only supplies the master,
resolve one matching occurrence in the meeting's own start/end window (falling
back to the series-scoped `instances` endpoint when `instance_view` returns
`191002`); reject ambiguous and cancelled occurrences. An active chat-type invitation and current
Bot membership are required. A different UID is a new registration, even if the
title is unchanged.

Calendar details and invitation lists have separate resource permissions.
A card may permit basic details while its attendee-list call returns `194001`;
the organizer calendar can return the list or deny it independently. If the
organizer or authorized operator explicitly approved an opaque series-to-chat binding, the registered
target may also specify `confirmedBinding: { organizerCalendarId, sourceRef }`
(the exact organizer calendar and original `feishu:om_…` confirmation). That
binding may locate the calendar without a card and substitutes only for a
`194001` list denial in the `any`/`all`/`series` modes, not in `invitation`
mode and not for a proven missing or removed group invitation. Keep a denial
without eligible evidence in the scope record and do not read materials.
No new user OAuth or permission write is part of this path. To roll back, remove
`scope.calendarSource`; the same gate is reapplied before pending job side effects.
Validate with read-only source decisions (including a negative control), then
read back the next real eligible delivery. A historical source probe must not
submit an intake job.

### Groups invited on the Bot's primary calendar

Operator prompt: “For meetings without an originating group or a matching
authorized organizer, collect meetings from the Bot's own calendar when an
invited group still includes the Bot. Use the current delivery group and start
at rollout.”

Set `scope.botCalendarSource.notBefore` to the desired activation time in
`source_group_or_organizer` mode. Keep the delivery chat, organizer list and
registered targets in the existing private policy. The Bot uses
`calendars/primary` to resolve its calendar ID, reads the meeting's exact
`calendar_event_id`, and uses the same occurrence check as registered targets
for recurring masters. It checks every attendee page for active chat invitations,
then verifies current Bot membership in an invited group. A personal invitation
alone produces `bot_calendar_no_invited_group`. The passing decision
`bot_calendar_invited_group` records the source group, exact occurrence ID and
meeting end time. Delivery still uses the policy's `chatId`.

Without a fallback, an event read returning `193001` is recorded as
`bot_calendar_event_not_visible` and excluded from automatic recovery. Incomplete or failed reads are recorded
as `bot_calendar_lookup_failed` and can use the existing scope recovery path.
To start all intake at rollout, also move the top-level `notBefore` to the
activation time and keep the historical sample list empty. Read-only checks of
historical source decisions bypass the time gate in memory and submit no jobs.

### Fallback for one designated primary calendar

Operator prompt: “When the Bot cannot see the calendar invitation, check this
specific primary calendar for the same meeting. Use only the invited groups to
verify the source and preserve the existing destination. Start with new
meetings at rollout and leave historical material untouched.”

Supply the owner's app-scoped open ID, the source decision, the cutoff and the
reader together. In the private scope policy, keep `botCalendarSource` enabled
and add a sibling entry:

```json
{
  "fallbackCalendarSource": {
    "ownerOpenId": "ou_example",
    "reader": "bot",
    "authorizationRef": "feishu:om_operator",
    "notBefore": "2026-12-14T12:00:00Z"
  }
}
```

This opt-in checks an exact event only when the original Bot calendar returns
`193001` (invisible), `191002` or `194001` (access denied). A complete list
without an eligible group, a cancelled event, a native source chat or an
already accepted meeting skips this route. The Bot resolves the designated
owner's primary calendar by open ID. With `reader: "bot"`, it uses its own
access throughout. A free/busy reader may locate the event and still receive
`194001` for the invitation list.

Only after the owner approves ongoing invitation checks, the operator can set
`reader: "owner"`, record that decision in `ownerAuthorizationRef` as a
`feishu:om_…` reference and set the activation cutoff to the approved time.
Multiple owners can be chained in order via `fallbackCalendarSources` (an array
of the same objects, each optionally naming an isolated `cliSlot` under
`calendar-readers/<cliSlot>` or a `lark-cli` `profile` so distinct personal
logins on the same app never overwrite one another); when an earlier calendar
cannot see the event (`193001`) or lacks attendee-list permission (`194001`),
the next configured calendar is checked, whereas a readable list with no
eligible Bot group stops immediately.
The selected profile must have calendar and event read access. Its primary
calendar ID and open ID must both match the Bot's lookup before any event
read. The code never initiates login, changes sharing or selects another
account on failure. Remove the fallback entry to stop these reads.

For recurring meetings, only the supplied series is queried for instances
overlapping the actual meeting. The final event must be confirmed, unique
and overlap the meeting. All invitation pages must be complete. The Bot
verifies its own current membership in an active invited group. Only that
combination returns `fallback_calendar_invited_group`. The decision retains the
reader, original result, exact IDs and failure stage, without agenda text or
an attendee roster. A missing event or denied read leaves membership unknown
and stops collection. Transport errors and incomplete results use the existing
recovery flow. A meeting summary or an individual's invitation alone cannot
establish a source group.

### Meeting digest delivery

Operator prompt: “Use the six-line meeting digest for this Connector's
existing destination group. Start at the rollout time, keep material and
analysis in the original intake, and render the root and final reply without
sending a test message to the group.”

Add `"deliveryFormat": "meeting_digest"` and an ISO timestamp
`"deliveryNotBefore"` to the private meeting ingestion policy. The latter
applies to meeting end time and only changes the presentation of newly sent
roots. The existing scope checks still control admission. The root displays
the actual start time in Asia/Shanghai, meeting title, native Smart Notes and
standalone verbatim Docx links, verified names from the actual attendance
snapshot and duration. Artifact tokens come from meeting or opted-in Note
metadata. A transcript document linked from the original Note is also used
when its timestamped contents can be verified. An empty field reports the
reason. The root distinguishes recording-only Minutes, verified Minutes text,
verified unified Note text, and a delivered Agent analysis. These entrances
can coexist with later native documents. Their URLs inherit existing access;
the Connector never promises group-wide access to someone else's recording.

The initial root reserves the last line while analysis runs. The Harness
writes `group-todos.json` with `{"todos":["short action"]}`, in review order,
in the existing material bundle. A completed review with no proposed actions
writes an empty array. The same durable meeting inbox processes four signals:

- A directly acquired transcript can be linked on first publication. When a
  denied Minutes export is recovered, an atomic intake registration signals
  the original root, without waiting for analysis. A route/chat/meeting/root
  match, complete stage and indexed file evidence are required. The Connector
  checks only registered `pending-transcripts` keys, rechecks them on restart,
  and removes them after durable enqueue or expiry of the 14-day tracking horizon.
- The final topic delivery receipt, not a send attempt, queues the actions
  and Agent link. The latter needs completed analysis and a provider readback
  matching the Bot, chat, root, thread and position. Replaying the receipt
  deduplicates the update without republishing the answer.
- `minutes.minute.generated_v1` and `vc.note.generated_v1` each trigger a
  scoped refresh using the meeting ID in the source. Only already admitted
  meetings qualify. Never trust an event token as a link. Both Feishu events
  require user subscriptions upstream; installing handlers on the existing
  connection neither subscribes a new user nor proves live delivery.

Missing native links still enter a separate fallback job before analysis,
with at most twelve attempts in the original two-hour window. Timeout stops
polling, not later signals. The text-message edit window is tenant-defined,
not the card or tracking limit. Put known Minutes on the initial root. If Feishu
returns `230075` (expired) or `230072` (edit count exhausted), persist the
reason in the source bundle and stop editing that message across signals and
restarts. Never post a duplicate. The fallback resumes after restart and never
erases a working alternative. No new consumer is needed.

Each update rechecks meeting scope, reads only that Bot-owned original, and
changes only the recovered fields, preserving published links and actions. A
readback is required to mark each link or action update verified. Timeout,
permission denial, unified Note without a standalone transcript, and write
failure remain distinguishable. The supplement does not resend the root,
re-export Minutes, change sharing, scan historical meetings or create tasks.
`status --meeting-id <id>` displays its separate `digestJobs` results. Use
`repair-digest --meeting-id <id>` for a specifically authorized existing root;
optionally pass `--reply-id <om_...>` for a verified final analysis reply in
that exact topic. This reuses existing evidence and saved actions without
replaying transcription or analysis. The output contains one final topic post with the
existing analysis and inline native images. Other attachments link to the
original RemoteLab assets through the configured public address. Publication errors, including a
Feishu size limit, remain visible in delivery state. An uncertain root create
without a message ID stops for inspection to avoid attaching to another
meeting's identically worded digest. Manual uploads retain their own workflow.

### Scope receipts

`meeting-ingest/scope/<meetingId>.json` records the decision and evidence. The
same check precedes material reads, visible delivery and permission/analysis
admission, including old queued jobs with cached text. Revoked jobs become
`scope_excluded`; restoration of an already-started ownership transfer must still
finish. Discovery metadata remains separate from collection. Human/automatic
audio uploads retain their existing intake policy and are not changed by this
meeting policy. Do not open a competing worker or WebSocket.

The material reader uses the existing Bot identity to resolve the meeting's
recording URL and related artifact tokens. It exports speaker/timestamp text
from readable Minutes. It can also fetch the related original Docx transcript,
or follow the explicit “文字记录” link in a readable note. Known note links from
an authorized source can be supplied as sample/recovery hints. It does not scan
other groups or borrow another person's OAuth, and does not treat an AI summary
as an original transcript. Unified-note originals require the explicit user transcript option described below. A private Minutes file may deny access even when the
linked Docx transcript is readable. Public note discovery from personal
notification messages is not provided by this worker; an empty artifacts API
response therefore remains a coverage gap unless an authorized source supplies
the note link. No capability claim extends to all company-private materials.

When this instance already has an authorized user identity in the same CLI
profile, `userNoteLookup: true` explicitly enables one additional metadata path:
Bot meeting details (`query_mode=0`) provide `note_id`, then the user-only
`note +detail` resolves the note and standalone transcript tokens. This can work
when `query_mode=1` returns an empty object. It does not log in, request new
permissions, switch profiles or change resource ACLs. Normal transcript/Docx reads and group delivery still use the Bot. `source.json.noteLookup` records the separate
metadata identity and note ID; default behavior remains Bot-only. For a verified unified Note, `userNoteTranscript: true` additionally permits
`note +transcript` under that same existing authorized user identity. The CLI
fetches all pages into a fresh file; failure or missing timestamped text does not
publish a partial result. `source.json.transcriptIdentity` identifies the actual
reader. This option does not transfer ownership or obtain new user authorization. Check the existing profile's actual authorization
before enabling this option. Do not retry an old failure if its material has
already been manually posted and analysed in the target group; retain that
manual receipt separately rather than claiming automatic success or reposting it.

`meeting-ingest/materials/<meetingId>/source.json` records provenance, actual read
identity, provider errors and log IDs, original links, text length and hash. It
preserves the original text in a private file. An empty or unavailable transcript
never produces a success message in the group. Generation retries are bounded to
12 attempts with persisted due times (1, 2, 4, 8, then up to 15 minutes between
attempts, with a durable two-hour material deadline). This accommodates observed production
recording generation taking over forty minutes. Network retries start at 250 ms,
then 500 ms, 1 s, 2 s, up to 5 s; application/ACL denial stops the immediate attempt with recoverable evidence. Restart does not replenish an attempt budget.

When `intake.root` and `intake.scriptPath` point to the instance's existing
recording-analysis registry, the worker registers eligible meetings before
material collection and updates them through failure, transcript acquisition and
Request admission. Stable source IDs are `feishu-meeting:<meetingId>`; downstream
Harness work updates this same entry rather than registering a second Minutes
source. The existing registry owns file hashing, locking, versions and readback.
Producer updates preserve consumer analysis, gaps and consumption receipts,
including an explicit re-read/merge after a version conflict. Partial collection
and failed transcription remain discoverable; Request admission never marks
analysis or consumption complete. A successfully exported original transcript is
saved locally; this worker does not download meeting audio.

For `recovery.dailyRetry: true`, the instance's existing daily review may run
`retry-pending` before reading the index. It queues eligible archived material
failures through the same Connector mailbox, at most once per UTC date/meeting,
and rechecks current scope. It does not replay pre-cutoff meetings, resend
unknown deliveries, or re-admit already submitted analysis/permission work.
It also retries unresolved scope metadata saved before inbox admission (lookup
errors or a missing organizer), and jobs stopped for those unresolved reasons.
These candidates come only from matching app/tenant observer records within the
configured cutoff. Verified exclusions and identity mismatches are not retried.
A group-membership lookup failure does not suppress an independently verified
authorized organizer. No transcript, ACL change or group message is permitted
until the Connector's fresh scope check succeeds. `retry-pending --dry-run`
reports candidates without creating commands or receipts; other actions reject
`--dry-run` rather than silently executing a write.
Each recovery retains its finite two-hour attempt budget. No extra timer or
second daily consumer is created. Configure the existing daily review to read
pending/failed entries and their original Request, retain unresolved reasons,
and read available full transcripts even when analysis is still pending.

Before sending, the worker persists its intention and a stable provider UUID.
After success it reads the real message back and checks the destination and
original message content. Legacy notices have a visible source marker and can
recover an ambiguous send by bounded history reads (up to 500 messages).
Digest roots verify the returned message ID, Bot sender and content. A missing
readback becomes `delivery_unknown`. Successful recovery reuses the same
message and thread. Definite provider rejection is recorded separately.

Only after message readback does the worker submit to the existing Connector
Session/Request path. The original group's current prompt is reused, with an
explicit processing instruction and private source-file pointers. Submission
is persisted before HTTP admission and retries reuse the same Request. The Bot
is the source actor; neither the meeting owner nor a human approver is invented.
`analysis_accepted` means the Request was admitted, not that the analysis or its
Feishu delivery finished. Verify the Session response and source-delivery receipt
and read the actual reply in the original meeting thread before claiming full
acceptance. No transcript document is recreated or audio uploaded.

`processingMode: "transcribe_archive"` separates intake from analysis. Readable
text and authorized permission recovery both submit only source preservation,
complete transcription, intake registration and a short archive receipt. The
Harness leaves `analysis: pending` and does not produce summaries, candidate
memories/actions or schedule later analysis. A human's subsequent request can
use the saved original text. `archive_accepted` records admission only, with a
separate `archive` Request receipt; verify actual files and index before calling
the archive complete. Omit the mode (or use `analyze`) to preserve a legacy
instance's automatic summary workflow. Permission recovery still restores
original ownership immediately, before any later processing.

For an explicitly authorized instance, `permissionRecovery` may opt a denied
**identified Minutes recording** into the existing Harness execution path:

```json
{
  "permissionRecovery": {
    "enabled": true,
    "instructionsPath": "/absolute/private/path/recording-permission-workflow.md",
    "authorizationRefs": ["actual-human-request-id"]
  }
}
```

This applies only after participation has passed. Recovery instructions must
recheck the current scope before new access/ACL/publication work; an already
started ownership restoration must still finish if scope is later revoked.
Keep the original ownership policy, exact notification wording, restoration and
failure recovery steps in that private file. An enabled flag without both the
instruction path and human authority references does not activate recovery.
The Connector sends a truthful processing notice, verifies it, and admits one
Request into that same recording-group thread. The Harness reads the instructions,
notifies the original owner before changes, performs the authorized grant and
restoration, checks actual access, then delivers the transcript analysis and verified
participant information. The Connector itself never silently transfers ownership.
`permission_recovery_accepted` means only that this work was admitted; its actual
permission, restoration and delivery results remain in that Request's evidence.
Duplicate events/restarts reuse the same job and message. A denied API without a
known Minutes URL does not create a group notice. Recovery disabled in policy
stops pending jobs before a new send/admission. Requests already admitted must be
stopped via the normal Session controls.

For future-only activation, set `notBefore` to the human-agreed cutoff and clear
historical `sampleMeetingIds`/`samples`. This flow covers the existing enterprise
meeting-ended discovery, including observed calls; it does not claim that arbitrary
personal audio uploads generate an enterprise meeting event. Do not open a second
same-app WebSocket to add event coverage.

Inspect or recover through the existing Connector's private mailbox:

```bash
node scripts/feishu-meeting-ingest.mjs status --storage-dir <connector-state>
node scripts/feishu-meeting-ingest.mjs retry-pending --storage-dir <connector-state>
node scripts/feishu-meeting-ingest.mjs retry --storage-dir <connector-state> \
  --meeting-id <id> --note-url <authorized-note-url> --source-ref <original-source>
```

The retry command prints a command receipt path. A native filesystem notification
wakes the existing consumer; pending commands also recover at startup. It does
not run a second worker. Retries reset the finite read budget, preserve send
intentions and immutable Request payloads, and cannot resend an accepted job.
Do not clear dedup claims or edit send intentions to force a retry. If a send is
unknown, inspect the actual destination first; a retry only rechecks that same
message. A new root message requires separate reconciliation if no receipt can
be established.

To pause, set only `meeting-ingest-policy.json`'s `enabled` to `false`. The worker
rechecks policy before material work, visible sending and analysis admission;
an already in-flight provider operation may finish. Existing analysis Requests
have their normal independent cancellation controls. Discovery stays enabled and
attendance stays stopped. Re-enable and retry selected retained jobs; restarting
with a later cutoff excludes newly accumulated meetings, so recovery never needs
a blanket historical replay.

Acceptance checks: authorized sample source and actual transcript; real root
message and final analysis reply; repeated end events and restart without another
root; delayed generation and permanent denial; ambiguous send readback; a later
new meeting through the real event subscription. Synthetic subsequent events in
isolated tests prove the handler path, not live provider subscription coverage.
Record a still-pending natural meeting separately from a passed replay test.


### Permanent history and bounded restart recovery

Meeting discovery, captured text, ingestion evidence and receipts are retained permanently in their existing paths. `meeting-observer/active/` holds only recovery markers; a marker precedes the state write and is removed after the existing ingestion handoff or attendance work completes. `endDeliveredAt` prevents completed handoffs being repeated on restart. Startup reads these unfinished meetings and the existing ingestion inbox's active jobs, never all historical meeting files.

For the legacy layout, stop the connector and run its existing entry with `--config <path> --migrate-state`. This one-time maintenance operation scans historical discovery and hands it to the existing policy-checked ingestion admission, without starting another consumer or opening a second connection. The layout receipt is written only after migration completes. An interrupted migration remains retryable; original meeting data stays in place. Later policy changes do not automatically replay old meetings: use the existing explicit ID-based retry commands for retained material.
