# Assistant messages on Web and Connectors

When a task needs investigation or tools, readers get a short opening immediately and the final conclusion when it is ready. Additional useful findings can be published with `<progress>...</progress>`. Other intermediate assistant messages stay in the Web UI's expandable process record.

For example:

```text
I will check where replies are filtered.                 → opening: shown
I am reading another implementation file.                → intermediate: folded
<progress>The first reply is being filtered out.</progress> → progress: shown
The fix is deployed and the checks passed.                → final: shown
```

The first assistant reply and explicit final messages need no tag. A simple question may have just one direct answer. `<progress>` is for a useful finding, changed direction, blocker, or required input; elapsed time alone is not a reason to publish.

Direct answers to supplementary user messages use `<reply>...</reply>`. They publish as separate text in Web and the saved Feishu conversation or topic, independently of opening and ordinary progress visibility. The Harness explicitly chooses this form for an answer, incorporated correction or unresolved point; the transport does not infer it from prose. Other progress keeps its confirmed card/message policy and manual disclosure state. Native appended inputs retain their accepted destination and acknowledgement checks, while the shared execution still owns its final result. Replies reuse the durable outbox identity and survive observer replay without duplicate delivery. Cold recovery of a stopped execution does not replay old direct replies. Code examples and hidden or non-assistant content cannot publish a reply.

Only complete progress blocks in assistant messages are recognized. Multiple blocks are joined in order, and untagged text around them is omitted from the displayed message; the original event remains in history. Tags inside Markdown code examples are literal text. `<private>` and `<hide>` content stays hidden. Reasoning and tool output cannot become public by containing this tag. Finals retain their full public text, with actual progress wrappers removed.

Web display and the Connector outbox use `lib/assistant-surface-messages.mjs` for selection. Live publication queues the opening before execution ends. In Web conversations with workboard presentation enabled, tagged progress updates one shared area: the acceptance card when present, otherwise a compact progress panel per Run. A later acceptance list upgrades that original position and Feishu message. Progress panels contain no checklist, item count or inferred work completion. Feishu sends each explicit useful progress update as a new message in its original conversation or topic, including conversations with task cards enabled. The connector’s embedded card component updates current status through its own queue; it shares the connector lifecycle and needs no separate service. This remains the global default. Each Feishu Session can explicitly select `messages` (card plus new progress messages), `card` (card-only progress), or `default` with `/progress`, or use the controls on its existing progress/task card. `/progress` queries the current setting; `/status` also shows it. The setting is shared by everyone using that Session, persists across Runs and restarts, and leaves other Sessions unchanged. Opening replies, user-input questions and final results still use the message channel. Switching back to messages starts after the current durable history head, without announcing progress generated during card-only mode. Revision checks reject stale concurrent changes, and durable action identities prevent command or callback retries from undoing a newer choice. Disabling cards restores default message delivery. Already queued messages may finish after a switch. Cards retain the current progress and a native collapsed panel of up to ten earlier progress updates; long excerpts point to the full Session history, which is never truncated. There is no automatic concurrency override. Other connectors retain their progress messages. Feishu holds final replies until execution stops; other connectors can publish phase-marked finals immediately. Receipt IDs and delivery parts are committed together in the Request record, so observer replay and restart do not enqueue the same message twice. Existing thread targets, attachment transport, final reactions, and failed-Run notices remain part of the normal delivery path. An intermediate message is never a task-completion receipt.

When restoring message publication from the earlier card-only policy, stop the instance control-plane writer, preserve active Request records, and set `progressMessageAfterSeq` on affected unfinished Feishu Requests to the last progress sequence already present in their durable Session history. Resume the control plane with the new code. This optional rollout boundary prevents previously suppressed card progress from becoming new notifications; it is not a sent-message receipt. Fresh Requests need no boundary. Terminal recovery publishes the result without replaying intermediate updates. The history and existing card IDs remain intact.

Codex and Pi with OpenAI Responses message phases use the same Feishu opening, progress, and final-reply rules. Feishu queues the Session link and accepted Harness, model and reasoning effort separately on the first interactive input. This notice is independent of opening visibility and has its own receipt. The model opening and final answer carry no automatic Session footer. Pi reads the phase from the completed RPC message, not from unclassified text blocks. For adapters or providers without message phases, Web can show a first reply before tool execution as an opening. Feishu publication waits for the terminal answer unless the Harness explicitly marks progress: a phase-less direct answer cannot safely be classified as an opening while execution continues. Existing stored history is projected on read rather than rewritten. An updated per-turn prompt teaches the format to both fresh and resumed Harness threads.

Verification: `tests/test-assistant-surface-messages.mjs`, `tests/test-session-display-events.mjs`, and `tests/test-reply-publication.mjs`. The integration fixture holds execution while the connector sends the entry to a simulated Feishu endpoint. It then releases the answer and checks for duplicate deliveries.

Progress stream footers distinguish execution from delivery. A completed external
Run starts with “最终答复尚未确认送达”; the matching final answer's durable receipts
can change it to sending, cancelled, failed or delivered. Progress/opening
receipts cannot establish final delivery. Delivered requires every declared
content/attachment part and its provider receipt. Later answers in the same Run
use their own receipts. Cold card refresh coalesces obsolete transport transitions
into the latest receipt while retaining progress and acceptance history.
Web-only Runs without external delivery show execution state alone.

## Shared Feishu message labels (trial)

Feishu assistant replies receive a deterministic prefix in the durable outbox: `【进展】` while the current execution is running, and `【交付】` once it has stopped, including terminal fallback publication and replies fanned out to another destination. The backend supplies this state; message text and model-chosen phase do not select a label. An early final answer is held for terminal publication so a running execution cannot announce `【交付】`. The trial applies to all readers, with no personal setting. Original history, Web message text, other connectors, manually queued notices, reactions, and attachment-only deliveries retain their existing behavior.

Ordinary progress and delivery use these two labels; direct answers to supplementary messages use `【回复】` while execution continues. No label instructions are needed in the model prompt. The previous `【待你确认】` exception is removed; legacy leading prefixes are normalized to the actual execution state. `【交付】` means this execution stopped, not that the user's task succeeded. Labels do not publish hidden commentary or justify additional messages.

## Personal card types

Confirmed personal settings offer card plus text updates, latest-only cards, or cards with full progress history. Every enabled card type displays the latest progress. Full-history cards keep a compact latest preview outside the collapsed detail and retain complete records on in-card pages; the last accepted show/hide and page choice survives subsequent updates. The Settings preview follows the same layout. This does not change the saved personal selection or turn ordinary progress into separate messages.

Disclosure callbacks retain one route worker as the provider writer. The worker prioritizes clicks over queued refreshes and repaints its acknowledged snapshot without another history request. Actual latency still includes authorization/state persistence and Feishu network updates; a successful click receipt alone does not prove the client has repainted.

## When an acceptance checklist is useful

Enabling checklists permits their use; it does not require a card for each request. Default to direct execution and a final reply. Create a card when the user explicitly requests one, or when at least two distinct outcomes benefit from separate progress and acceptance. Complexity, uncertainty, duration and tool use alone are insufficient.

A document and its source checks are one delivery. A feature change with testing and deployment is also one delivery. Keep those steps inside the work instead of turning them into separate checklist items. Continue the original card for the same outcomes; supplementary questions, corrections and revisions do not create a new card. Useful progress can still be delivered without an acceptance checklist.

The compact shared criteria live in `lib/workboard-context.mjs`; exact card/update parameters remain discoverable through `workboard --help`. Compression preserves evidence-based acceptance, reuse of the same card and the separate final reply. `chat/message-reply-settings.mjs` projects whether the current Person permits new checklists. The criteria apply to all enabled people when the updated service prepares subsequent inputs. Personal opt-outs and accepted in-flight inputs retain their existing boundaries. The dated context-injection compression snapshot records its earlier source revision; this section describes the current creation policy.
