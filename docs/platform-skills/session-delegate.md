# Visible RemoteLab delegation

Use when handing an independent task to another executor whose progress and
result the user should be able to open in RemoteLab. The calling Harness keeps
its native task interpretation and decides whether delegation is useful.

## Channel choice

This low-level `session-spawn` command creates a Web child; it does not create
or bind a Feishu topic. Apply the current-channel rule before choosing it.
For a Feishu request to open a separate conversation, use the existing group
thread workflow; the enabled personal WorkPlan trial creates a child topic in
the current group and returns its actual Feishu entry. Use Web delegation when
the request originates on the Web or explicitly calls for a Web child. A Web
link is not evidence that a Feishu topic was created. See
[execution plans](../session-work-awareness.md).

## Shared workflow

1. For independent delegated work, use RemoteLab `session-spawn` instead of a
   Harness-native subagent or a detached provider CLI. Native subagents do not
   create user-visible RemoteLab sessions. Simple work can stay in this session.
2. Give `--task` one focused objective. When the child needs facts that do not
   belong in the objective, pass one bounded context block with `--context` or
   `--context-file`. The child does not inherit the parent's full transcript;
   do not dump it into context or send credentials. Put constraints, expected
   output and verification requirements in the task only when they matter.
   Concurrent writers must have separate files or an agreed write scope. Write
   the handoff in the user's current conversational language; do not switch to
   English merely because an internal template, Skill, or technical source is
   written in English. Keep exact identifiers and code terms unchanged.
3. Create the task using the instance-local command below. Default delegation is
   visible and returns after admission; omit `--wait`, `--internal` and
   `--final-only` for this workflow.
4. Only after a successful receipt containing `sessionId`, `runId` and
   `sessionUrl`, ensure the user receives a short task description and the exact
   link. Visible delegation now forwards its existing creation notice to the
   invoking Run's saved connector destination, as well as Web history. Do not
   repeat that notice in a separate reply; continue with coordination or results.
   Web-only and internal delegation do not send to an old connector binding.
   `noticeDelivery` reports the queued receipt or its failure. If enqueue failed,
   give the returned task and link in the normal reply; do not create another child.
   `state: accepted` means submitted, not that work is already running or done.
   The user opens the link to inspect progress, provide follow-ups and read results.
5. The child completes its task in its own session. Do not promise an automatic
   completion callback to the parent conversation: this workflow does not register
   one. Do not keep a parent model alive just to poll for this manual handoff.

```sh
remotelab session-spawn --task "<self-contained task>" --name "<short task name>" --json
```

For a longer handoff, write a UTF-8 file with a file-writing tool and use:

```sh
remotelab session-spawn --task-file /absolute/path/to/handoff.md --name "<short task name>" --json
```

If task and background are maintained separately:

```sh
remotelab session-spawn --task "<focused objective>" --context-file /absolute/path/to/context.md --name "<short task name>" --json
```

This is deliberately a two-part contract—task plus optional context—not a new
workflow schema. The context is clipped before prompt assembly and remains an
explicit caller choice instead of an automatic transcript copy.

If the command is unavailable in PATH, use
`node "$REMOTELAB_PROJECT_ROOT/cli.js" session-spawn ...` with the same arguments.
`remotelab session-spawn --guide` prints this installed document without creating
a task or requiring authentication.

## Runtime and source scope

- A handoff child appears under **Chat UI** in the Session origin filter, including
  when its parent is a Feishu conversation. It has no inherited external topic or
  reply target; open its `sessionUrl` to continue the work.
- The command uses `REMOTELAB_SESSION_ID`, `REMOTELAB_RUN_ID` and
  `REMOTELAB_CHAT_BASE_URL` from the invoking runner. Do not replace the instance
  address with a machine-wide default.
- The child inherits the invoking run's resolved Harness/model/effort snapshot.
  `--tool <id>` deliberately selects another Harness, resolving that Harness's
  defaults when it differs. The child has its own native context and resume IDs.
- If explicitly selecting a different source via `--source-session`, the CLI
  does not reuse the current run ID. `--source-run` can explicitly identify a run
  belonging to that source. Invalid source/run pairs fail before child creation.
- The server supplies `sessionUrl` using its own public URL. A relative URL means
  this instance has no public URL configured; do not invent a remotely reachable
  URL or expose an owner token. Explain that the user must open that session in
  their existing RemoteLab UI.
- A child receives a focused handoff and no recursive delegation discovery;
  existing server depth/rate limits remain in force.
- RemoteLab localizes the fixed handoff wrapper from the latest source-user
  message, falling back to the task text. It does not translate the task body,
  so the calling Agent remains responsible for drafting that body in the user's
  conversational language.

## Failure and compatibility

- If the command fails, report failure. If a network failure leaves the outcome
  uncertain, inspect the source session before repeating creation; there is no
  automatic retry guarantee for the delegation endpoint.
- Codex, Claude Code, Pi and custom Harnesses using RemoteLab's normal prompt
  path receive the same command contract. The Harness needs command execution.
  Native Skill discovery is optional; no per-provider Skill installation is
  required. Custom `bare-user` prompt mode opts out of automatic discovery.
- This workflow is a prompt-level convention, not a sandbox that disables native
  subagent tools. Record bypasses as trial feedback rather than claiming they
  are impossible.
- Explicit synchronous/internal orchestration remains available via `--wait`
  and `--internal --final-only`, but is separate from visible manual delegation.

An instance can enable [plan-led execution](../feishu-bot-setup.md) for Claude
Code. With that policy, local Antigravity handles ordinary tasks and follow-ups
directly. Do not spawn a child for these turns. The Core rejects delegation.
For Claude plans, the private Codex executor uses High reasoning.
The planner supplies the chosen steps, targets, evidence and acceptance checks.
The executor verifies those steps and returns any decision to the planner
without exploring alternatives. If the waiting command disconnects after
admission, use its run ID to inspect the original execution. Do not resubmit it
on a timeout. A late result can trigger one review in an unchanged originating
conversation. A direct Claude request such as /claude fast cannot delegate.

## Trial feedback

Use real work. Observe how often delegation helps, difficulty finding/reopening
links, inspecting progress, adding instructions, and bringing results back to
the parent. Do not manufacture extra tasks or add automatic progress callbacks
merely to demonstrate this capability.
