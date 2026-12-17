import { readFile, stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { queryHrService } from './hr-policy-client.mjs';

const cache = new Map();
let runtime = null;
let refreshing;
export class HrPolicyReadUnavailable extends Error {}

// Two live reads fit inside the connector's 30s request including a 20s
// delivery wait. No cached grant, caller-supplied operation or write retry.
async function readRegistry(registry) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await queryHrService(registry, { action: 'policy_read', question: 'current policy' });
    } catch (error) {
      const transient = error.name === 'TimeoutError' || [408, 502, 503, 504].includes(error.httpStatus)
        || ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']
          .includes(error.cause?.code ?? error.code);
      if (!transient) throw error;
      if (attempt === 2) throw new HrPolicyReadUnavailable(error.message, { cause: error });
      await delay(250);
    }
  }
}

export async function loadConfiguredHrPolicy(config) {
  if (config.hrPolicyRegistry) {
    const result = await readRegistry(config.hrPolicyRegistry);
    if (result.policyVersion !== 1) throw new Error('Invalid HR policy response');
    return validateHrPolicy(result.policy);
  }
  return config.hrPolicyPath ? loadHrPolicy(config.hrPolicyPath) : null;
}
export function refreshRuntimeHrPolicy() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const configPath = process.env.REMOTELAB_HR_POLICY_CONFIG;
    if (!configPath) { runtime = null; return null; }
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    if (!config.hrPolicyRegistry && !config.hrPolicyPath) { runtime = null; return null; }
    const base = {instance:config.hrInstance, enforceAfter:config.hrEnforceAfter,
      restrictedRuntime:config.hrRestrictedRuntime === true, registry:config.hrPolicyRegistry};
    try { runtime = {...base, policy:await loadConfiguredHrPolicy(config)}; }
    catch (error) { runtime = {...base, policy:null, unavailable:true}; throw error; }
    return runtime;
  })().finally(() => { refreshing = null; });
  return refreshing;
}
export function runtimeHrPolicy() { return runtime; }

// Session/history checks are synchronous; initialise before accepting traffic.
await refreshRuntimeHrPolicy().catch(() => {});
export function validateHrPolicy(policy) {
  if (policy?.schema !== 1 || !policy.version || !policy.roles || !Array.isArray(policy.subjects))
    throw new Error('Invalid HR policy');
  const ids = new Set(), bindings = new Set();
  for (const subject of policy.subjects) {
    if (!subject.id || ids.has(subject.id) || !Array.isArray(subject.roles)
        || subject.roles.some(role => !Object.hasOwn(policy.roles, role))) throw new Error('Invalid HR subject');
    ids.add(subject.id);
    for (const binding of subject.bindings || []) {
      const key = binding.kind === 'feishu'
        ? JSON.stringify(['feishu', binding.route, binding.tenant, binding.openId])
        : JSON.stringify(['web', binding.instance, binding.personId, binding.identityId]);
      if (!['web', 'feishu'].includes(binding.kind) || bindings.has(key)
          || (binding.kind === 'feishu' ? !binding.route || !binding.tenant || !binding.openId
            : !binding.instance || !binding.personId || !binding.identityId)) throw new Error('Invalid HR binding');
      bindings.add(key);
    }
  }
  return policy;
}

export async function loadHrPolicy(path) {
  if (!path) return null;
  const info = await stat(path);
  const key = `${info.ino}:${info.mtimeMs}:${info.ctimeMs}:${info.size}`;
  const cached = cache.get(path);
  if (cached?.key === key) return structuredClone(cached.policy);
  const policy = validateHrPolicy(JSON.parse(await readFile(path, 'utf8')));
  cache.set(path, { key, policy });
  return structuredClone(policy);
}

export function resolveHrActor(policy, options = {}, instance = '') {
  if (!policy) return null;
  const source = options.sourceContext || {};
  let match;
  if (options.feishuConnectorAuthenticated === true && source.connector === 'feishu') {
    if (source.sender?.senderType !== 'user') return null;
    match = binding => binding.kind === 'feishu' && binding.route === source.sourceRouteId
      && binding.tenant === source.tenantKey && binding.openId === source.sender.openId
      && (!source.appId || !binding.appId || source.appId === binding.appId);
  } else {
    if (!options.viewPersonId || !options.initiatedByIdentityId) return null;
    const shared = (policy.sharedWeb || []).find(binding => binding.instance === instance
      && binding.personId === options.viewPersonId && binding.identityId === options.initiatedByIdentityId);
    if (shared) return { id: 'shared-web', roles: [], shared: true, active: true };
    match = binding => binding.kind === 'web' && binding.instance === instance
      && binding.personId === options.viewPersonId && binding.identityId === options.initiatedByIdentityId;
  }
  return policy.subjects.find(subject => subject.active === true && subject.bindings?.some(match)) || null;
}

export function hrScopes(policy, actor, action) {
  if (!actor?.active) return [];
  if (actor.shared) return ['jobs.read', 'sop.read'].includes(action) ? ['shared'] : [];
  if (['users.add', 'users.remove'].includes(action)) return actor.owner === true ? ['all'] : [];
  if (actor.deniedActions?.includes(action)) return [];
  let scopes = actor.scopeOverrides?.[action] ? [actor.scopeOverrides[action]] : [...new Set((actor.roles || []).flatMap(role => {
    const scope = policy.roles[role]?.[action]; return scope ? [scope] : [];
  }))];
  const readAction = action === 'hr.write' ? 'hr.read' : ['candidate.write','feedback.write'].includes(action) ? 'candidate.read' : '';
  if (readAction && actor.deniedActions?.includes(readAction)) return [];
  const ceiling = actor.scopeOverrides?.[readAction];
  if (ceiling === 'none' || action === 'hr.write' && ceiling && ceiling !== 'all') return [];
  if (action === 'candidate.write' && ceiling && ceiling !== 'all') scopes = ceiling === 'owned' && scopes.some(s=>['all','owned'].includes(s)) ? ['owned'] : [];
  return scopes.filter(scope => scope !== 'none');
}

export function authorizeHr(policy, actor, action, resource = {}) {
  return hrScopes(policy, actor, action).some(scope => scope === 'all'
    || scope === 'shared' && resource.shared === true
    || scope === 'published' && resource.published === true
    || scope === 'owned' && Boolean(actor.userId) && resource.ownerUserId === actor.userId
    || ['assigned', 'participated'].includes(scope) && resource.assignmentVerified === true
      && resource.cancelled !== true && resource.interviewerOpenIds?.includes(actor.openId)
      && (scope === 'assigned' || resource.participated === true));
}
