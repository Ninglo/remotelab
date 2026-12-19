// Optional instance policy. Only the matching Feishu connector publishes the
// small membership snapshot; employee-site authentication is not gated here.
import { join, resolve } from 'node:path';
import { stat } from 'node:fs/promises';
import { readJson, writeJsonAtomic } from '../chat/fs-utils.mjs';
import { findPerson, getAuthReadSnapshot } from './auth-config.mjs';

const refreshMs = 5 * 60_000;
const maxAge = 3 * refreshMs;
const openId = id => typeof id === 'string' && /^ou_[a-zA-Z0-9]+$/.test(id);
function inactive({ status: s }) {
  return s?.is_frozen || s?.is_resigned || s?.is_exited || s?.is_unjoin || s?.is_activated === false;
}
let webGate = null;
export const workbenchAdmissionEnabled = () => webGate !== null;

// The employee provider may reference the same config via a bind-mounted HOME.
async function sameFile(left, right) {
  const [a, b] = await Promise.all([stat(left), stat(right)]);
  return a.isFile() && a.dev === b.dev && a.ino === b.ino;
}

export async function loadDepartmentPolicy(configDir) {
  const absent = Symbol('absent');
  const settings = await readJson(join(configDir, 'workbench-admission.json'), absent);
  if (settings === absent) return null;
  const { appId, realm, tenantKey, departmentIds, additionalOpenIds = [] } = settings || {};
  if (settings?.version !== 1 || typeof appId !== 'string' || !/^cli_[a-zA-Z0-9]+$/.test(appId)
      || typeof realm !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(realm) || typeof tenantKey !== 'string' || !tenantKey.trim()
      || !Array.isArray(departmentIds) || !departmentIds.length
      || !Array.isArray(additionalOpenIds) || !additionalOpenIds.every(openId)
      || departmentIds.some(id => typeof id !== 'string' || !/^od-[a-zA-Z0-9_-]+$/.test(id))) {
    throw Error('Invalid workbench department policy');
  }
  const folder = join(configDir, 'feishu-connectors', realm);
  const site = await readJson(join(configDir, 'site-login.json'));
  if (site?.realm !== realm || site.tenantKey !== tenantKey || site.enabled === false
      || (site.provider && site.provider !== 'feishu-device')
      || !await sameFile(site.feishuConfigPath, join(folder, 'config.json'))) {
    throw Error('Workbench policy does not match employee login provider');
  }
  const bot = await readJson(join(folder, 'config.json'));
  const access = bot?.accessPolicy;
  const path = join(folder, 'allowed-senders.json');
  const groupIds = access?.allowedGroupChatIds;
  const invalidGroups = groupIds !== undefined && (!Array.isArray(groupIds)
    || groupIds.some(id => typeof id !== 'string' || !/^oc_[a-z0-9]+$/i.test(id)));
  if (bot?.appId !== appId || (bot.botId || realm) !== realm || access?.mode !== 'whitelist'
      || access.workbenchDepartments !== true || invalidGroups || access.guestQa
      || Object.values(access.allowedSenders || {}).some(ids => ids?.length)
      || resolve(folder, access.allowedSendersPath || 'allowed-senders.json') !== resolve(path)) {
    throw Error('Workbench policy does not match Feishu admission');
  }
  return { appId, realm, tenantKey, departmentIds: [...new Set(departmentIds)].sort(),
    additionalOpenIds: [...new Set(additionalOpenIds)].sort(), path };
}

function scope({ appId, realm, tenantKey, departmentIds, additionalOpenIds = [] }) {
  const key = [appId, realm, tenantKey, departmentIds];
  // Keep existing department-only scopes stable. A change in individual grants invalidates the old snapshot.
  if (additionalOpenIds.length) key.push(additionalOpenIds);
  return JSON.stringify(key);
}

export async function syncDepartmentMembers(policy, client, now = Date.now) {
  const members = new Set(), checkedAt = now();
  for (const department_id of policy.departmentIds) {
    const cursors = new Set();
    let cursor;
    do {
      const result = await client.contact.v3.user.findByDepartment({ params: {
        department_id, department_id_type: 'open_department_id', user_id_type: 'open_id',
        page_size: 50, ...(cursor ? { page_token: cursor } : {}),
      } });
      const data = result?.data;
      if (result?.code !== 0 || typeof data?.has_more !== 'boolean' || !Array.isArray(data.items)) {
        throw Error('Incomplete Feishu department response');
      }
      for (const user of data.items) {
        if (!openId(user?.open_id)) throw Error('Missing department member identity');
        if (inactive(user)) continue;
        members.add(user.open_id);
      }
      if (!data.has_more) break;
      cursor = data.page_token;
      if (typeof cursor !== 'string' || !cursor || cursors.has(cursor)) throw Error('Invalid department pagination');
      cursors.add(cursor);
    } while (cursor);
  }
  for (const id of policy.additionalOpenIds || []) {
    if (members.has(id)) continue;
    // Fail closed for a missing individual without blocking department refreshes.
    try {
      const result = await client.contact.v3.user.get({
        path: { user_id: id }, params: { user_id_type: 'open_id', department_id_type: 'open_department_id' },
      });
      const user = result?.data?.user;
      if (result?.code !== 0 || user?.open_id !== id || user.is_agent !== false
          || !Array.isArray(user.department_ids) || !user.department_ids.length || inactive(user)) {
        console.warn('[workbench-admission] additional identity not eligible or unverified');
        continue;
      }
      members.add(id);
    } catch {
      console.warn('[workbench-admission] additional directory lookup failed; identity excluded');
    }
  }
  const snapshot = { scope: scope(policy), checkedAt, openIds: [...members].sort(), tenantKeys: [], userIds: [], unionIds: [] };
  if (now() - checkedAt >= maxAge) throw Error('Department refresh timed out');
  await writeJsonAtomic(policy.path, snapshot, { mode: 0o600 });
  return snapshot;
}

export function createDepartmentGate(policy, now = Date.now) {
  let members = new Set(), expires = 0, latest = -1;
  function adopt(snapshot) {
    if (snapshot?.scope !== scope(policy) || !Number.isSafeInteger(snapshot.checkedAt)
        || snapshot.checkedAt < latest || snapshot.checkedAt > now()
        || !Array.isArray(snapshot.openIds) || !snapshot.openIds.every(openId)
        || ['userIds', 'tenantKeys', 'unionIds'].some(field => !Array.isArray(snapshot[field]) || snapshot[field].length)) {
      throw Error('Invalid workbench membership snapshot');
    }
    members = new Set(snapshot.openIds);
    latest = snapshot.checkedAt;
    expires = latest + maxAge;
  }
  const has = id => now() < expires && members.has(id);
  const matchesRoute = summary => (!summary?.appId || summary.appId === policy.appId)
    && (!summary?.sourceRouteId || summary.sourceRouteId === policy.realm);
  return {
    adopt,
    matchesRoute,
    allowsSender: summary => matchesRoute(summary)
      && summary?.sender?.senderType === 'user'
      && (!summary.sender.tenantKey || summary.sender.tenantKey === policy.tenantKey)
      && has(summary.sender.openId),
    allowsPerson(person) {
      const ids = person?.identities?.filter(i => i.kind === 'feishu' && i.realm === policy.realm) || [];
      return ids.length === 1 && has(ids[0].subjectId);
    },
    count: () => now() < expires ? members.size : 0,
  };
}

// Never fall back to the tenant, a group or a stale inline list on failure.
async function start(policy, gate, client) {
  let failed = false;
  const tick = async () => {
    try {
      gate.adopt(client ? await syncDepartmentMembers(policy, client) : await readJson(policy.path));
      if (client || failed) console.info(`[workbench-admission] refreshed ${gate.count()} members`);
      failed = false;
    } catch {
      if (!failed) console.error('[workbench-admission] refresh failed; last complete snapshot valid for at most 15 minutes');
      failed = true;
    }
    setTimeout(tick, failed ? 30_000 : client ? refreshMs : 5_000).unref();
  };
  if (client) {
    try { gate.adopt(await readJson(policy.path)); } catch { /* closed until a full successful sync */ }
  }
  await tick();
  console.info(`[workbench-admission] ${client ? 'connector' : 'web'}: ${gate.count()} members`);
}

export async function startConnectorAdmission(configDir, runtime) {
  const { config, appClient } = runtime;
  if (!config.accessPolicy.workbenchDepartments) return;
  const policy = await loadDepartmentPolicy(configDir);
  if (!policy || !appClient || config.sourceRouteId !== policy.realm || config.appId !== policy.appId
      || resolve(config.accessPolicy.allowedSendersPath) !== resolve(policy.path)) throw Error('Missing or mismatched workbench policy');
  const gate = createDepartmentGate(policy);
  config.accessPolicy.departmentGate = gate;
  await start(policy, gate, appClient);
}

export async function startWorkbenchAdmission(configDir) {
  const policy = await loadDepartmentPolicy(configDir);
  if (!policy) return;
  webGate = createDepartmentGate(policy);
  await start(policy, webGate);
}

export function admittedPerson(person) {
  return !webGate || webGate.allowsPerson(person);
}

export function admittedActor(actor) {
  return !webGate || actor?.authKind === 'service'
    || Boolean(actor?.personId && admittedPerson(findPerson(getAuthReadSnapshot(), actor.personId)));
}
