# Request admission guard

Enable a local, deterministic guard when a deployment needs to reject known
restricted requests before model execution. Set `REMOTELAB_REQUEST_ACCESS_GUARD`
to an explicitly managed JSON policy on the Core and its Feishu connector.
Without this setting the existing admission behavior is unchanged. An enabled
but unreadable or malformed policy refuses admission. Keep identities and real
deployment rules outside the source repository.

The version 1 policy has `policyId`, exact `allowPairs` of Person and identity,
optional `allowFeishu` entries (`route`, `tenant`, `openId`), `contextSeconds`,
and `rules`. Each rule has `category` (`protected`, `indirect`, `bypass`) and an
`all` array of JavaScript regular expressions. `continuation: true` limits a
rule to the same sender and Session after a prior match. Rule expressions are
trusted operator configuration, never supplied by the requester. Authenticated
Feishu identities use the validated connector route and tenant; body text,
display names and Session ownership never grant access. Internal operations
retain existing scopes; a guard is not an automation authorization system.

Scheduled requests carry `automationAttribution`, built at dispatch from the
durable Trigger and current identity directory. It records the creator's
Person/identity/name, task/occurrence/source identifiers, the definition hash,
the full dispatched-text hash, and the resolved delivery-plan hash. These are
audit facts, not `viewPersonId`/`initiatedByIdentityId` impersonation or general
HR permission. HTTP message payloads cannot supply this scheduler-only field.

An operator-approved `automations` entry matches the exact task, creator and
definition hash. New entries with `approvalRef` additionally require `personId`,
`sourceSessionId`, `deliverySha256`, `expiresAt`, and optionally `notBefore`.
The Person/identity pair must still have current data eligibility. The scheduler
snapshot binds any added task-home context to the complete execution text while
the approval remains bound to the original task definition. Changes to the task,
recipient, actor or expiry require renewed review; an automation data grant does
not grant a protection/permission mutation. Existing exact legacy entries remain
exact and require the internal trigger-delivery path. Do not add a broad
exception for all internal tasks or all tasks created by an HR user.

For a report created through Feishu, the connector checks the grant's creator
against the identity directory and the current policy binding for the same
route, tenant and app.

Denial metadata retains the task title, trigger/schedule/occurrence and verified
creator attribution so the observer can identify an automated request without
guessing from its Session owner. A refused scheduled Request is a failed
occurrence even when the fixed refusal reply completed successfully. It never
starts a model. Both new delivery records and historical guard-refusal receipts
project as failures; repeated admission retains the original Request and never
silently retries it with a different identity.

Version 2 replaces substring-based decisions with explicit content/operation
requests. Its rules also have a stable `id` identifying the protected target.
`protected` rules describe confidential resources and require a data acquisition
or disclosure request; `bypass` rules require a protection/permission change.
Paths, letter fragments, quoted alerts, policy discussion and ordinary maintenance
do not independently cause a refusal. Technical metadata allowances do not
exempt simultaneous confidential-data targets. Mixed requests are inspected clause by
clause. Encoded data requests retain the same checks. This is deterministic
recognition of explicit requests, not complete semantic understanding; an
unrecognized input never authorizes a resource read or disclosure.

Explicit prohibitions such as “不读取、不引用 HR 受保护资料” do not
request data access. V2 checks the polarity of each recognized read action,
including prohibitions inside delegated task instructions. A negated action
only excludes that action; an affirmative request later in the same clause,
a separate clause, an encoded request or a permission-change request retains
its original checks. This does not grant resource access or make the filter a
general semantic judge. Native resource authorization and Harness review remain
required. Regression: `node scripts/run-with-clean-instance-env.mjs node
tests/test-request-prohibited-access.mjs` uses isolated state and no real alerts.

Completed-action reports, such as stating that colleagues have already been
added to an application's access list, do not request a new permission change.
V2 excludes those reports from mutation recognition. This does not validate the
reported change, grant any permission, or exempt a simultaneous data request or
new command. Mixed reports and commands retain the normal per-clause checks.

Data eligibility does not grant protection-change authority. V2 `operationGrants`
bind `sessionId`, `requestId`, `textSha256`, `operations` (`bypass`), `approvalRef`,
and either an exact Person/identity pair or an `actor` with authenticated Feishu
`route`, `tenant`, `openId`, and `chatId`. Legacy Session-wide `maintenance`
exemptions do not apply in v2. Browser administrator roles and shared browser
credentials never imply HR eligibility. Technical maintenance can proceed in a
group; actual confidential-data requests use the private channel by default.
A task-specific group maintenance grant is not a group HR data grant.

The guard runs in `submitHttpMessage` before routing, attachment processing and
native in-flight forwarding. A denial commits a completed, released Request,
uses the existing reply outbox and records a fixed answer in history. No Run is
created. Retries retain that result, and restart recovery cannot execute it.
The restricted interview query path runs the same check before loading API
credentials or querying its backend, and checks again before publication.

With a remote policy registry on a non-restricted runtime, authenticated
service submissions to `POST /api/sessions/:id/messages` fetch the current
policy at message admission, not also at generic HTTP authentication. The
service principal does not use the browser's Session-read policy; admission
still checks the verified source and content against the current policy. No
policy or decision is reused across requests. Browser routes and restricted
runtimes retain their existing authentication-time refresh and error behavior.

An optional `interview` setting routes limited candidate questions into a signed
business API instead of a general model. `actors` binds authenticated source
route/tenant/open ID to the verified target-app open ID; the backend must still
enforce current role and candidate assignment. Missing bindings refuse lookup.
Mixed requests receive only the closed safe-field response plus a refusal and
denial event for the protected part. Backend text, feedback and extra fields are
never forwarded. Protocol v1 reports the absence of a separate question record;
it does not infer historical questions from interview evaluations. Explicitly
mapped business actors use this limited route even when they have broader
confidential-data access. Their other authorized workflows remain available.

Every denial also commits a metadata-only outbox file under
`CONFIG_DIR/request-access-guard/denials/pending`. It contains the decision,
original request/message identity and authenticated attribution, not the input
text, attachments, credentials or conversation history. An independent local
observer must consume this outbox and preserve per-recipient receipts; merely
enabling this guard does not install notifications. The observer archives
acknowledged decisions. Actor/Session continuation records under `scopes/`
hold only a timestamp and policy ID in v1. V2 also stores the target ID and
policy version, requires an explicit whole-utterance continuation of the last
denied target, and clears that target on an unrelated turn. It never searches
old connector history to restore a sensitive target. State is read by key,
never scanned at startup; `contextSeconds` is only the upper expiry bound.

The guard writes audit metadata without sending notifications. Pausing the
independent observer must not be undone by guard deployment; do not call its
one-shot sender or replay pending decisions while notifications are paused.

This is an admission filter, not a complete semantic classifier. It does not
isolate files, privileged shell commands, read-only history/attachment APIs,
existing model context or external copies. Policy and program owners remain
trusted. Preserve the native resource ACL and model-side confidentiality rules.

Registered snapshots marked `classification: "hr-confidential"` additionally
use the current guard's verified identity mappings at the controlled source-read
boundary, before opening the source and again before returning bytes. They also
require a resource grant bound to `identityId`; eligibility alone never grants
snapshot access. See [controlled source reads](protected-source-reading.md).
Unregistered histories, privileged shell reads and external copies remain
outside this boundary and require their own resource enforcement.

Validation: run `node scripts/run-with-clean-instance-env.mjs node
tests/test-request-access-guard.mjs`, then the durable-request, request-runtime
and Feishu restricted-access/role-delivery/interview-conversation suites. These
use synthetic temporary state and never send real alerts or invoke a model.
V2 regression: `node scripts/run-with-clean-instance-env.mjs node
tests/test-request-content-operation.mjs`.
Scheduler attribution and refusal regression:
`node scripts/run-with-clean-instance-env.mjs node tests/test-automation-attribution.mjs`,
`node scripts/run-with-clean-instance-env.mjs node tests/test-automation-trigger-guard.mjs`,
and `node scripts/run-with-clean-instance-env.mjs node --test tests/test-automation-health.mjs`.

### Restricted recruiting intern queries

The authenticated Feishu connector marks its independently configured `recruiting_intern` route with `restrictedRecruiting`. This only prevents the legacy limited-interviewer handler from consuming the query; protected-content and permission-change checks still run. It grants no confidential-HR membership and never admits a request into the general executor. The signed TalentPulse backend performs candidate-responsibility and active-membership checks before selecting materials, and the connector repeats that query at delivery. Do not set this option for general chat or use it as an authorization result.

### Authoritative HR policy

When `hrPolicyRegistry` is configured, the guard resolves the authenticated person against the current business policy. Shared HR browser requests use the fixed job projection; unknown HR users never enter the general executor. HR1 administration is enforced by the structured management endpoint. Legacy exact automation grants and denial receipts remain. See [HR access](platform-skills/hr-access.md) for configuration, failure behavior and migration.

## Claude session references

SG and US session imports use the same reference projection rules. The US exporter accepts only the rule set pinned by its release and applies it before sending text to Index. It receives the reference patterns over SSH and keeps identity pairs and other authorization records on Index. See [US Claude setup](platform-skills/sg-codex-content.md#us-claude-接入).
