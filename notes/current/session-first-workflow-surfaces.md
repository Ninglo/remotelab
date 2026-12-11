# Session-First Workflow Surfaces

> Status: current baseline.
> Purpose: freeze the organization model for session list / grouping / task-like workflow views so RemoteLab does not drift into parallel domain objects before they are truly needed.

---

## Core Decision

For the current RemoteLab architecture:

> `Session` is the only durable work object.

Everything the owner sees in workflow organization should be one of two things:

- canonical metadata attached to a session
- a derived UI projection over sessions

That means the current system does **not** have separate canonical objects for:

- `Task`
- `ProgressItem`
- `Group`

Those are product surfaces, not independent storage authorities.

## Current Product-Shape Rule

For the current discovery phase:

- Do not let any secondary workflow view define the main product shape while the owner interaction is still being discovered.
- Keep the active owner flow centered on the session list instead of preserving half-used planning surfaces.
- If a richer workflow view returns later, it should return as a derived projection over sessions, not as the object that justifies the workflow model.

This means retired planning surfaces were not something to refine in place during this phase. They were something to delete so the next interaction model could be designed more honestly from the session-first core.

---

## Workflow Surface Consequence

For the next product iteration:

- do not preserve retired workflow surfaces just to avoid losing familiar UI vocabulary
- do not let card/column vocabulary steer the main interaction model
- do not treat retired workflow surfaces as the central product risk during this rewrite
- do use the session-first foundation to design the owner flow again from first principles

---

## What Belongs On The Session Today

The current session-first workflow model is intentionally lightweight.

Durable session metadata may include fields such as:

- `name`
- `group`
- `description`
- `workflowState`
- `workflowPriority`
- `lastReviewedAt`
- `pinned`
- app/source association fields when relevant

Live execution state is still separate and should remain separate:

- active run lifecycle
- queued follow-ups
- rename / compaction activity

Any workflow projection should read those session-level signals. It should not invent a second durable “task status” object.

---

## What Workflow Projection Is

The remaining workflow projection is a projection over sessions.

In practical terms:

- sessions sort by latest activity descending; explicitly pinned sessions retain their separate section
- attention cues are derived from `workflowState`, `workflowPriority`, and review timestamps
- any future secondary workflow view must still point back to the underlying session
- the session list and any future workflow view are projections over the same canonical objects
- a goal-oriented group summary/detail surface is acceptable as a derived projection over grouped sessions, as long as `group` stays a facet and the projection does not become hidden durable truth

So the correct mental model is:

```text
Session list = session compact view
Any future workflow view = session workflow projection
```

Not:

```text
A workflow view = separate task system that happens to link to sessions
```

### List and Folder Views

**Default** organizes topics not in a custom folder into collapsible groups using their projected project label, falling back to the existing working-directory grouping. A project may mix Feishu and Web topics; source is shown as a badge, not a grouping key. Projects and topics within them are ordered by recent activity. Pinned and archived topics stay in separate sections. **Custom folders** starts empty and shows only folders created by the viewer, never automatic project folders. A new folder accepts selected topics or collects unfiled topics by one exact projected project label. **Organize** applies the saved rules to remaining matching topics in the current scope and never changes an existing placement, including an explicit return to Default. A topic's folder button moves it between views or folders; removing a folder clears that folder's assignments and never deletes the Sessions. Both layouts retain their source badges and filters. This browser-local preference does not move files, modify Session metadata, or grant access; Feishu group feeds and Automations retain separate layouts.

Attention signals appear as lightweight row status. Reading or selecting a Session must not change its position or its Project group's position.

---

## How To Think About `group`

`group` is currently a lightweight session metadata field.

It is useful for:

- visual grouping in the sidebar
- lightweight project/domain clustering
- helping the model generate a stable label for related work

It is **not** currently:

- a first-class parent entity
- a permissions boundary
- a durable container with its own lifecycle
- a place where independent workflow-surface logic should live

So the right current reading is:

```text
group = a session facet, not a new object
```

## Projects List Grouping Strategy

The owner-facing Projects list should optimize for work recovery, not taxonomy purity.

A Project group is the entry the owner would reasonably open next time to resume a related workstream. It should be:

- broader than a single implementation step or one chat turn
- narrower than a whole company, repo, or product area when that bucket would mix unrelated decisions
- stable enough to collect repeated sessions over time
- small enough that the sessions inside share user intent, context, files, decisions, or next actions

The failure mode to avoid is one session becoming one Project. In the current owner Chat UI sample on 2026-06-12, 20 active Chat UI sessions produced 17 groups, with 16 singleton groups. That is a clear over-splitting signal even though some individual labels are semantically accurate; the organizer should not solve it by fitting the list to a numeric quota.

Singleton Projects are acceptable only when the workstream is genuinely standalone, newly emerging but likely to recur, currently high-priority, or unrelated to every existing group. Otherwise, a narrow one-off session should be merged into the closest active Project group, with the session title and description carrying the specific subtask.

Space is one level broader: it represents a durable working-context switch, not a decorative category above a Project. Build the hierarchy bottom-up (`Session → Project → Space`). A Space containing only one Project is normally redundant and should be folded into the nearest broader Space unless it is a deliberate durable boundary expected to grow into multiple Projects.

Grouping should be allowed to rebalance previous choices. A per-session label generated at creation time is provisional because it sees incomplete global context. The session-list organizer is the canonical cleanup pass for the current sidebar: it receives the scoped active-session snapshot and may rewrite `space` and `group` across every session in that scope. It should not behave as append-only classification for one new row.

This also means Project compression is allowed without introducing a Project object. If several older groups become fragments of one better workstream topic, the organizer can choose a clearer shared Project name and patch every included session to that `group`. The durable data remains session metadata; the compression is a scoped maintenance pass over those sessions.

Rebalancing should use the whole scoped snapshot:

- title, description, current Space and Project, workflow state, priority, source, folder, and recency
- the full current hierarchy and obvious near-duplicate or one-off fragments
- source scope, so Chat UI sorting does not get polluted by Feishu/Bot/Automation audit sessions unless that source filter was explicitly selected

If the metadata is insufficient for an important merge/split decision, the organizer may inspect a small number of ambiguous session details. It should not do broad archaeology before every sort; the normal path is global metadata first, targeted detail reads only for high-impact ambiguity.

Default granularity rules:

- First cluster Sessions into Projects by shared goal, context, materials, decisions, and likely next actions.
- Merge sessions when they are slices of the same user-facing workstream, even if their immediate titles mention different features.
- Split sessions when they have different outcomes, lifecycles, owners, source/audit behavior, or would make the group harder to resume.
- Only after Projects are coherent, cluster them into the smallest stable set of broad Spaces.
- Reuse and merge before creating labels; preserve specificity in Session titles and descriptions.
- Prefer a readable sidebar over a perfectly semantic hierarchy.

Sessions sort by their latest event time, falling back to metadata update time and creation time for empty Sessions. Running and idle Sessions use the same timestamp rule. Project groups and Spaces sort by the most recent activity among their Sessions, newest first. Unread/review state, workflow priority, running state and legacy `sidebarOrder` values never override chronology. Equal timestamps use deterministic identity/label tie breakers. The organizer changes grouping labels only; manual pins retain their separate section.

### Drift-Triggered Sort List

Do not run a full Sort List rebalance after every new session. That would make the sidebar feel unstable and would spend model work on noise.

Use three levels instead:

1. **Local repair** during single-session labeling.
   - Prefer a plausible existing Space and Project for the new session.
   - Never create a new Space from one Session; use `Loose` if no existing Space clearly fits.
   - Create a new Project only inside an existing Space when the workstream is clearly durable and no current Project fits.
   - Let the title and description carry subtask specificity.
   - Do not rewrite older sessions from this path.

2. **Sort recommended** when deterministic health metrics show drift.
   - This can update the button, badge, or subtle status text.
   - Metrics decide whether to invoke sorting; they are not semantic quotas passed to the organizer.
   - It should be driven by cheap `groupSummary` metrics, not by an LLM deciding to invoke itself.
   - Good first thresholds: at least 8 scoped sessions, actual group count above `targetProjectCount * 1.5`, at least 4 singleton groups, or singleton ratio at or above 0.45.

3. **Autonomous Sort List** only for severe drift and with cooldowns.
   - Scope must be explicit, usually Chat UI.
   - No organizer run already in flight.
   - Do not run more than once per source scope per day by default.
   - Require a severe signal such as group count above `targetProjectCount * 2`, at least 6 singleton groups, or singleton ratio at or above 0.6.
   - Run only after the current user-facing turn reaches a terminal state, not while the user is typing or while many foreground sessions are running.
   - The run may patch only `space` and `group` on scoped non-archived sessions.

The important separation is:

```text
deterministic drift detector decides whether sorting is warranted
AI organizer decides how to merge, rename and split grouping labels once invoked
```

This keeps the self-healing loop strict enough to avoid constant churn while still allowing the Projects list to recover when fragmentation becomes obvious.

---

## How To Think About `task`

People can absolutely talk about “tasks” in product language.

But under the current architecture, a “task” should usually collapse into one of these:

- the session itself when the work is one durable thread
- the session title / description when the work only needs labeling
- `workflowState` / `workflowPriority` when the work only needs lightweight workflow organization
- future cross-session structure only when one real unit of work outgrows a single session

So unless something has its own identity and lifecycle independent from a session, do **not** persist it as a separate task object.

---

## Architectural Rules

When adding workflow-management features, prefer these rules in order:

1. Attach durable presentation/workflow metadata to `Session` first.
2. Derive list/filter/secondary workflow views from sessions second.
3. Only introduce a new object if session metadata can no longer express the product honestly.

Three hard constraints should hold:

1. A workflow view must not own truth that the session does not.
2. The frontend must not silently invent a second authoritative workflow model.
3. The backend must not maintain a separate task-style store unless the product intentionally grows a new canonical object.

---

## When A Second Layer Becomes Legitimate

It is reasonable that RemoteLab may eventually need something above sessions.

But that should happen only when the product has a real need for a cross-session work object, for example when one unit of work needs:

- multiple sessions over time
- a stable identity independent from any single session
- its own summary / status / archival semantics
- cross-session notes, attachments, or checkpoints
- navigation that should survive session splits, forks, or rewrites

If that day comes, the right move is:

```text
Workstream/Case/Project (new object)
  -> many Sessions
    -> many Runs
```

Not:

```text
A task-like workflow artifact becomes the hidden real object
and Session becomes a chat attachment hanging off it
```

In other words: if RemoteLab grows a second layer, it should be an explicit parent above sessions, not a shadow workflow artifact beside sessions.

---

## Practical Product Guidance

For current feature work, these defaults should hold:

- if the owner wants a richer workflow view later, improve session metadata and derivation first
- if the owner wants better recall after many delegated conversations, improve session naming / grouping / descriptions / summaries first
- if the owner wants easier attention management, improve workflow projection first
- if a proposal needs its own object, ask whether it truly survives beyond any one session

This keeps RemoteLab aligned with its core product identity:

> durable AI work is centered on sessions, and workflow organization is built around them rather than replacing them.
