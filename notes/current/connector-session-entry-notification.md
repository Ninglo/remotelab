# Early connector session entry

The session URL is available as soon as the first input is accepted. Waiting for
the model to finish prevents the user from following that first task's progress.

For connectors using the shared durable outbox, admission now commits a separate
`session_entry` delivery with the first accepted user request. It is immediately
claimable by the normal sender, independently of model execution. No synthetic
assistant message is added to history. A normal completed or failed reply is
appended later with a different delivery ID; the early notification and its send
receipt remain intact.

The request store serializes first-user admission and reserves a persistent lookup
address. Concurrent messages, lost HTTP responses, archival and restart cannot
turn a later input into another entry notification. Existing sessions with user
history, internal operations, visitors and browser sessions are excluded. Existing
outbox lease/receipt rules still apply, including explicit handling of ambiguous
external sends rather than claiming end-to-end exactly-once delivery.

Feishu sends one creation receipt with the accepted Harness, model, reasoning
effort and public Session link. The receipt does not consume the model opening
or appear in answer receipts. Private `/new` supplies it before the first
question. Passive listening, document comments, meeting digests and scheduled
executions do not create an extra chat message. Email keeps its combined
result and other adapters retain their existing delivery policies.

Validation: the publication scenario holds a fake model until explicitly released,
sends and acknowledges the entry while the result is still null, replays admission,
then verifies the final reply has no footer. Request-store scenarios verify
concurrent admission, durable receipts, stable part IDs and archive/restart.

Rollout depends on the pending request-state migration described in
`connector-request-recovery.md`; restarting a legacy production config directly
against this mainline is not a safe rollout.
