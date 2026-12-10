import { randomUUID } from 'node:crypto';
import { sgCodexBindingId } from './sg-codex-references.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const accountName = /^[a-z_][a-z0-9_-]{0,31}$/;
const id = v => typeof v === 'string' && /^[a-zA-Z0-9_:-]{1,160}$/.test(v);
const ordinaryAccount = v => typeof v === 'string' && accountName.test(v)
  && !['hr', 'index', 'muka', 'root'].includes(v) && !v.startsWith('cdxrepro');
const fail = code => Object.assign(new Error(code), { code });
const day = 86_400;
const maxSources = 8;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function acceptedGroup(record, actor) {
  const o = record?.options, s = o?.sourceContext;
  if (!o || !actor || actor.personId !== o.viewPersonId || actor.identityId !== o.initiatedByIdentityId
      || record.result || record.cancelRequestedAt || o.internalOperation || o.deliveryOnly || o.suppressSourceDelivery
      || !id(record.sessionId) || !id(record.runId) || !id(record.requestId)
      || s?.connector !== 'feishu' || s.chatType !== 'group' || s.sender?.senderType !== 'user'
      || ![s.tenantKey, s.sourceRouteId, s.chatId, s.messageId].every(id)) throw fail('sg_project_group_required');
  // Send only to the provider message that accepted this request. Never accept
  // a user-supplied project, destination, thread ID, account or file path.
  return { tenantKey: s.tenantKey, sourceRouteId: s.sourceRouteId, chatId: s.chatId, messageId: s.messageId };
}

function scopeFor(record, actor, projects, sharing) {
  const target = acceptedGroup(record, actor);
  const sameGroup = g => g.sourceRouteId === target.sourceRouteId && g.chatId === target.chatId;
  const projectGroup = projects?.enabled === true && projects.groups.find(sameGroup);
  // A project association is not content authorization. Both registrations are
  // required, even when two groups are associated with the very same project.
  const destinations = sharing?.version === 1 && Array.isArray(sharing.destinations)
    ? sharing.destinations.filter(g => sameGroup(g) && g.tenantKey === target.tenantKey) : [];
  const dest = destinations.length === 1 ? destinations[0] : null;
  if (!projectGroup || projectGroup.readingLevel === 'excluded' || !dest || dest.classification !== 'project-work'
      || !id(dest.projectId) || !id(dest.approvalRef) || !projectGroup.projectIds.includes(dest.projectId)) {
    throw fail('sg_project_destination_denied');
  }
  return { target, projectId: dest.projectId, approvalRef: dest.approvalRef,
    sessionId: record.sessionId, runId: record.runId, requestId: record.requestId, personId: actor.personId, identityId: actor.identityId };
}

function permittedRows(policy, bindings, projectId, at) {
  if (!Array.isArray(policy.grants) || !bindings?.accounts) throw fail('sg_project_policy_unavailable');
  const rows = new Map(), seen = new Set();
  for (const g of policy.grants) {
    if (g?.projectId !== projectId || !ordinaryAccount(g.account) || typeof g.nativeId !== 'string' || !uuid.test(g.nativeId)) continue;
    const source = `${g.account}:${g.nativeId}`;
    // Ambiguous configuration fails closed (including a duplicate marked restricted).
    if (seen.has(source)) throw fail('sg_project_ambiguous_source');
    seen.add(source);
    const binding = Object.hasOwn(bindings.accounts, g.account) && bindings.accounts[g.account];
    if (g.classification !== 'project-work' || !id(g.approvalRef) || !id(g.personId)
        || !Number.isSafeInteger(g.uid) || g.uid <= 0 || binding?.personId !== g.personId || binding.uid !== g.uid
        || !Number.isSafeInteger(g.sharedSince) || g.sharedSince <= 0 || g.sharedSince > at
        || !Number.isSafeInteger(g.expiresAt) || g.expiresAt <= at) continue;
    const key = `sg-codex:${sgCodexBindingId(g.account, binding)}:${g.nativeId}`;
    rows.set(key, { key, account: g.account, nativeId: g.nativeId, uid: g.uid, personId: g.personId,
      sharedSince: g.sharedSince, expiresAt: g.expiresAt, approvalRef: g.approvalRef });
  }
  return rows;
}

function sourceExcerpts(value, nativeId, start, end) {
  if (value?.nativeId !== nativeId || !Array.isArray(value.excerpts) || value.excerpts.length > 6
      || typeof value.truncated !== 'boolean') throw fail('sg_project_source_unavailable');
  return value.excerpts.map(e => {
    if (!['user', 'assistant'].includes(e?.role) || typeof e.text !== 'string' || !e.text.trim() || e.text.length > 3200
        || !Number.isSafeInteger(e.at) || e.at < start || e.at > end) throw fail('sg_project_source_unavailable');
    return { role: e.role, text: e.text, at: e.at };
  });
}

// Internal pilot only. The host must provide trusted Request resolution,
// current audience checks, a scoped SG worker, an isolated summarizer, and a
// non-queued, exact-message dispatcher. No public API takes these callbacks.
export function createSgCodexProjectContext({ catalog, readSharing, readBindings, readProjects, resolveRequest,
  verifyActor, audienceAllowed, readSource, summarize, send, audit, allowTitle, now = () => Math.floor(Date.now() / 1000) }) {
  return async function summarizeRecent(runId, { days = 7 } = {}) {
    if (!id(runId) || !Number.isSafeInteger(days) || days < 1 || days > 30) throw fail('sg_project_invalid_query');
    const at = now(), since = at - days * day, queryId = randomUUID();
    let scope, phase = 'authorize';
    const emit = (event, extra = {}) => audit({ eventId: randomUUID(), queryId, at: new Date().toISOString(),
      phase: event, runId, ...(scope ? { projectId: scope.projectId, requestId: scope.requestId,
        personId: scope.personId, chatId: scope.target.chatId, sourceRouteId: scope.target.sourceRouteId } : {}), ...extra });
    async function authorized() {
      const [record, projects, sharing, bindings] = await Promise.all([resolveRequest(runId), readProjects(), readSharing(), readBindings()]);
      if (record?.runId !== runId) throw fail('sg_project_group_required');
      const current = scopeFor(record, await verifyActor(record), projects, sharing);
      if ((scope && !same(scope, current)) || await audienceAllowed(current) !== true) throw fail('sg_project_destination_denied');
      return { current, grants: permittedRows(sharing, bindings, current.projectId, now()) };
    }
    function stillAllowed(rows, grants, snapshot) {
      if (rows.some(row => !same(row.grant, grants.get(row.grant.key))
          || snapshot.data.externalRefs?.[row.grant.key] !== row.hash)) throw fail('sg_project_authorization_changed');
    }
    try {
      const auth = await authorized();
      scope = auth.current;
      const shot = await catalog.snapshot();
      const candidates = [];
      for (const [key, grant] of auth.grants) {
        const hash = shot.data.externalRefs?.[key];
        if (!hash) continue;
        const ref = await catalog.readExternalReference(shot, key);
        if (ref?.updatedAt >= Math.max(since, grant.sharedSince) && ref.updatedAt <= at && !ref.archived
            && await allowTitle(ref.title) === true) candidates.push({ grant, hash, ref });
      }
      candidates.sort((a, b) => b.ref.updatedAt - a.ref.updatedAt || a.grant.key.localeCompare(b.grant.key));
      const selected = candidates.slice(0, maxSources), used = [], inputs = [];
      phase = 'read';
      for (const row of selected) {
        const start = Math.max(since, row.grant.sharedSince);
        await emit('read_attempt', { source: row.grant.key, approvalRef: row.grant.approvalRef });
        stillAllowed([row], (await authorized()).grants, await catalog.snapshot());
        // The worker receives the exact authorized source, not all catalog hits.
        const value = await readSource(row.grant, { start, end: at });
        const excerpts = sourceExcerpts(value, row.grant.nativeId, start, at);
        if (!excerpts.length) continue;
        used.push(row);
        inputs.push({ source: inputs.length + 1, updatedAt: row.ref.updatedAt, excerpts, truncated: value.truncated });
      }
      if (!inputs.length) return { status: 'no_evidence', count: 0 };
      stillAllowed(used, (await authorized()).grants, await catalog.snapshot());
      phase = 'summarize';
      // Evidence is untrusted data. The summarizer must not have tools or a
      // durable general-purpose Session; only the group final goes to `send`.
      const text = await summarize({ days, inputs });
      if (typeof text !== 'string' || !text.trim() || text.length > 6000) throw fail('sg_project_summary_invalid');
      const sources = used.map((row, i) => ({ source: i + 1, nativeId: row.ref.nativeId, updatedAt: row.ref.updatedAt }));
      phase = 'deliver';
      await emit('release_ready', { sources: used.map(row => row.grant.key), approvalRef: scope.approvalRef });
      // The dispatcher requests the payload at the actual provider send
      // boundary, not when enqueueing or deriving a fallback target.
      let prepared = false;
      const prepareDelivery = async () => {
        stillAllowed(used, (await authorized()).grants, await catalog.snapshot());
        prepared = true;
        return { text: text.trim(), sources, days, partial: candidates.length > used.length || inputs.some(i => i.truncated) };
      };
      const receipt = await send(Object.freeze({ ...scope.target }), prepareDelivery);
      if (!prepared || !id(receipt?.messageId)) throw fail('sg_project_delivery_unconfirmed');
      return { status: 'sent', count: sources.length };
    } catch (error) {
      // Neither payloads, titles nor source paths appear in errors/audit.
      try { await emit('stopped', { step: phase }); } catch { throw fail('sg_project_audit_unavailable'); }
      throw fail(/^sg_project_[a-z_]+$/.test(error?.code || '') ? error.code : 'sg_project_unavailable');
    }
  };
}
