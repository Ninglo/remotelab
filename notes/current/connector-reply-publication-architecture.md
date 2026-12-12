# Connector Reply Publication Architecture

Status: simplified after removal of reply self-check / automatic repair.

A normal Harness Run now owns one reply publication lifecycle. Publication becomes `ready` when that Run completes and result assets are published; it becomes `failed` or `cancelled` with the Run terminal state. Connectors no longer wait for a hidden reply-review or continuation Run.

Historical multi-run publication design: `notes/archive/connector-reply-publication-architecture.md`.

Current boundary: `notes/current/thin-control-plane-architecture.md` and `docs/external-message-protocol.md`.

Feishu queues a separate Session link and runtime notification at the first
interactive admission. This delivery has its own identity and does not select
reply placement. Group mainline replies contain only the final answer.
Opening and progress text remain in durable Session history. A required interactive question may still be delivered.
Thread work retains its existing publication lifecycle. The shared conversion,
live observer and terminal fallback enforce the same boundary; verification is
in `tests/test-reply-publication.mjs`.

Mainline replies retain the Request's inbound message ID through delivery
claiming and quote it using Feishu's reply API with `reply_in_thread: false`.
Text, attachments and native questions use the same target. A Thread selection
made before the first visible reply retains its normal lifecycle; the first
durably queued visible part fixes placement for later parts and terminal
recovery. Reactions do not choose that placement. Related messages may still
enter separate Requests; this transport rule is not semantic task merging.

Session metadata now owns optional external conversation bindings. Requests
snapshot either the binding or an explicit in-scope current-message destination
and commit results and outbox parts together. Native inputs consumed in one turn publish one answer.
The first Feishu receipt binds a new group publication to its root; later
output uses that topic. Browser and scheduled input share this same path.
See [Session conversations](session-conversations.md).
