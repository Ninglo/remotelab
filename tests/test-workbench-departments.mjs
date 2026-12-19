import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, link } from 'node:fs/promises';
import { WebSocket } from 'ws';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const root = await mkdtemp(join(tmpdir(), 'workbench-admission-'));
setIsolatedTestHome(root);
process.env.REMOTELAB_CONFIG_DIR = root;
const realm = 'fixture', appId = 'cli_test', tenantKey = 'company';
const folder = join(root, 'feishu-connectors', realm);
await mkdir(folder, { recursive: true });
const configPath = join(folder, 'config.json');
const write = (file, obj) => writeFile(file, JSON.stringify(obj));
const config = { botId: realm, appId, appSecret: 'fixture', accessPolicy: { mode: 'whitelist', workbenchDepartments: true } };
const site = { realm, tenantKey, feishuConfigPath: configPath, workbenchRegistration: true };
await write(join(root, 'site-login.json'), site);
const access = await import('../lib/workbench-admission.mjs');
const connector = await import('../scripts/feishu-connector.mjs');
const auth = await import('../lib/auth.mjs');
const db = await import('../lib/auth-config.mjs');
const { requireAuth } = await import('../chat/middleware.mjs');
const { createWorkbenchSiteLogin } = await import('../chat/workbench-site-login.mjs');
const { employeeSitePerson } = await import('../chat/employee-site-auth.mjs');
const { handlePublicRoutes } = await import('../chat/router-public-routes.mjs');
const cfg = { version: 1, realm, appId, tenantKey, departmentIds: ['od-eng', 'od-support'] };
const admission = join(root, 'workbench-admission.json');
const people = ['eng', 'support', 'other', 'new'].map(name => ({
  id: `person_${name}`, handle: name, name, identities: [{ kind: 'feishu', id: `feishu_${name}`, realm, subjectId: `ou_${name}` }],
  credentials: name === 'new' ? [] : [{ type: 'token', id: `token_${name}`, token: `fixture-${name}` }],
}));
await db.updateAuthDocument(d => { d.people.push(...people); });
const oldCookie = id => auth.setCookie(auth.getOrCreateAuthenticatedSessionToken({ personId: `person_${id}` }).token).split(';')[0];
const old = oldCookie('other'), retained = oldCookie('support');
let employee, server, wss;
try {
  assert.equal(await access.loadDepartmentPolicy(root), null);
  assert.equal(access.admittedActor({ personId: 'person_other' }), true);
  await write(admission, cfg);
  for (const patch of [{ allowedSenders: { tenantKeys: [tenantKey] } }, { guestQa: { chatId: 'oc_shared', enabledAt: '2026-01-01' } }, { mode: 'all' }]) {
    await write(configPath, { ...config, accessPolicy: { ...config.accessPolicy, ...patch } });
    await assert.rejects(connector.loadConfig(configPath), /exclusive whitelist/);
  }
  await write(configPath, { ...config, accessPolicy: { ...config.accessPolicy, allowedGroupChatIds: ['*'] } });
  await assert.rejects(connector.loadConfig(configPath), /allowedGroupChatIds/);
  await assert.rejects(access.loadDepartmentPolicy(root), /does not match/);
  await write(configPath, config);
  const alias = join(root, 'provider-alias.json');
  await link(configPath, alias);
  await write(join(root, 'site-login.json'), { ...site, feishuConfigPath: alias });
  await write(admission, { ...cfg, appId: 'cli_another' });
  await assert.rejects(access.loadDepartmentPolicy(root), /does not match/);
  await write(admission, cfg);
  const policy = await access.loadDepartmentPolicy(root);
  const bot = await connector.loadConfig(configPath);
  const member = id => ({ open_id: `ou_${id}` });
  const room = openId => ({ appId, chatType: 'group', chatId: 'oc_shared', sender: { senderType: 'user', openId, tenantKey } });
  const allowed = id => connector.isAllowedByPolicy(bot.accessPolicy, room(`ou_${id}`));
  assert.equal(await allowed('eng'), false);
  let broken = false;
  const client = { contact: { v3: { user: { findByDepartment: async ({ params }) => {
    const dept = params.department_id;
    if (dept === 'od-support' && broken) return { code: 400 };
    if (dept === 'od-eng' && !params.page_token) return { code: 0, data: { has_more: true, page_token: 'next', items: [member('eng')] } };
    return { code: 0, data: { has_more: false, items: dept === 'od-support' ? [member('support'), member('eng')]
      : [member('eng2'), { ...member('other'), status: { is_frozen: true } }] } };
  } } } } };
  await access.startConnectorAdmission(root, { config: bot, appClient: client });
  const snapshot = JSON.parse(await readFile(policy.path));
  assert.deepEqual(snapshot.openIds, ['ou_eng', 'ou_eng2', 'ou_support']);
  broken = true;
  await assert.rejects(access.syncDepartmentMembers(policy, client));
  assert.deepEqual(JSON.parse(await readFile(policy.path)), snapshot);
  let now = snapshot.checkedAt;
  const gate = access.createDepartmentGate(policy, () => now);
  assert.throws(() => gate.adopt({ ...snapshot, tenantKeys: ['company'] }));
  assert.throws(() => gate.adopt({ ...snapshot, scope: 'stale' }));
  gate.adopt(snapshot);
  assert.equal(gate.allowsPerson(people[1]), true);
  assert.equal(gate.allowsPerson({ identities: [...people[0].identities, ...people[2].identities] }), false);
  assert.equal(gate.allowsPerson({ identities: [{ ...people[0].identities[0], realm: 'other' }] }), false);
  assert.equal(gate.allowsSender({ ...room('ou_eng'), sourceRouteId: 'other' }), false);
  assert.equal(gate.allowsSender({ ...room('ou_eng'), sender: { ...room('ou_eng').sender, tenantKey: 'other' } }), false);
  assert.equal(gate.allowsSender({ ...room('ou_eng'), appId: 'cli_other' }), false);
  gate.adopt({ ...snapshot, openIds: ['ou_eng'] });
  assert.equal(gate.allowsPerson(people[1]), false, 'revocation on subsequent refresh');
  now += 15 * 60_000;
  assert.equal(gate.allowsSender(room('ou_eng')), false);
  assert.equal(gate.allowsPerson(people[1]), false);
  for (const [name, yes] of [['eng', true], ['support', true], ['other', false], ['external', false]]) {
    assert.equal(await allowed(name), yes);
    assert.equal(await connector.isAllowedByPolicy(bot.accessPolicy, { ...room(`ou_${name}`), chatType: 'p2p' }), yes);
    const card = connector.withFeishuCardAccess(bot, async () => ({ toast: { type: 'success' } }));
    const result = await card({ header: { app_id: appId, tenant_key: tenantKey }, event: {
      operator: { open_id: `ou_${name}`, tenant_key: tenantKey }, context: { open_chat_id: 'oc_shared', open_message_id: 'om_choice' } } });
    assert.equal(result.toast.type, yes ? 'success' : 'error');
  }
  await access.startWorkbenchAdmission(root);
  assert.equal(access.admittedActor({ authKind: 'service' }), true);
  const login = createWorkbenchSiteLogin({ personFor: async () => employee });
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/product') {
      const person = await employeeSitePerson(req, res); res.writeHead(person ? 200 : 401); res.end(); return;
    }
    if (url.pathname === '/login') {
      await handlePublicRoutes({ req, res, pathname: url.pathname, parsedUrl: { query: {} } }); return;
    }
    if (await login(req, res, url.pathname, {})) return;
    if (await requireAuth(req, res, url.pathname)) res.end('authorized');
  });
  const { attachWebSocket } = await import('../chat/ws.mjs');
  wss = attachWebSocket(server);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const call = (path, headers, body) => fetch(origin + path, { headers: { ...headers, origin }, redirect: 'manual', method: body ? 'POST' : 'GET', body });
  for (const [name, cookie, status] of [['other', old, 403], ['support', retained, 200]]) {
    const wsStatus = await new Promise((resolve, reject) => {
      const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { headers: { cookie } });
      ws.once('error', reject);
      ws.once('unexpected-response', (_, response) => { response.resume(); resolve(response.statusCode); });
      ws.once('open', () => { ws.close(); resolve(101); });
    });
    assert.equal(wsStatus, status === 200 ? 101 : 401);
    assert.equal((await call('/api/sessions', { cookie })).status, status);
    assert.equal((await call('/api/sessions', { authorization: `Bearer fixture-${name}` })).status, status);
    assert.equal((await call('/login', {}, `type=token&token=fixture-${name}`)).status, status === 200 ? 302 : status);
    assert.equal((await call('/product', { cookie })).status, 200, 'published site still uses employee identity');
    employee = { id: `person_${name}`, auth_kind: 'feishu' };
    const res = await call('/api/auth/feishu/complete', {}, '{}');
    assert.equal(res.status, status);
    if (status === 403) assert.equal(res.headers.get('set-cookie'), null);
  }
  employee = { id: 'person_new', auth_kind: 'feishu' };
  assert.equal((await call('/api/auth/feishu/complete', {}, '{}')).status, 403);
  assert.equal(db.getAuthReadSnapshot().people.find(p => p.id === employee.id).credentials.length, 0);
  for (const additionalOpenIds of [null, 'ou_new', ['everyone'], ['ou_new', false]]) {
    await write(admission, { ...cfg, additionalOpenIds });
    await assert.rejects(access.loadDepartmentPolicy(root), /Invalid workbench/);
  }
  await write(admission, { ...cfg, additionalOpenIds: ['ou_new', 'ou_new', 'ou_eng'] });
  const extended = await access.loadDepartmentPolicy(root);
  assert.deepEqual(extended.additionalOpenIds, ['ou_eng', 'ou_new']);
  const extendedGate = access.createDepartmentGate(extended);
  assert.throws(() => extendedGate.adopt(snapshot), /Invalid workbench/);
  broken = false;
  let extra = { ...member('new'), is_agent: false, department_ids: ['od-third'] };
  client.contact.v3.user.get = async ({ path, params }) => {
    assert.equal(path.user_id, 'ou_new');
    assert.equal(params.user_id_type, 'open_id');
    if (!extra) throw Error('unavailable');
    return { code: 0, data: { user: extra } };
  };
  await access.startConnectorAdmission(root, { config: bot, appClient: client });
  const permitted = JSON.parse(await readFile(policy.path));
  extendedGate.adopt(permitted);
  assert.deepEqual(permitted.openIds, ['ou_eng', 'ou_eng2', 'ou_new', 'ou_support']);
  assert.throws(() => access.createDepartmentGate(policy).adopt(permitted), /Invalid workbench/);
  assert.equal(await allowed('new'), true);
  assert.equal(await allowed('other'), false);
  assert.equal(await connector.isAllowedByPolicy(bot.accessPolicy, { ...room('ou_new'), chatType: 'p2p' }), true);
  await access.startWorkbenchAdmission(root);
  const admins = [...db.getAuthReadSnapshot().administratorPersonIds];
  const created = await call('/api/auth/feishu/complete', {}, '{}');
  assert.equal(created.status, 200);
  assert.deepEqual(db.getAuthReadSnapshot().administratorPersonIds, admins);
  assert.equal(access.admittedActor({ personId: 'person_other' }), false);
  const session = created.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('/api/sessions', { cookie: session })).status, 200);
  for (const invalid of [{ open_id: 'ou_other' }, { is_agent: true }, { department_ids: [] },
    { status: { is_frozen: true } }, { status: { is_resigned: true } }, null]) {
    extra = invalid && { ...extra, ...invalid };
    const refreshed = await access.syncDepartmentMembers(extended, client);
    extendedGate.adopt(refreshed);
    assert.equal(extendedGate.allowsPerson(people[3]), false);
    assert.deepEqual(refreshed.openIds, snapshot.openIds);
    extra = { ...member('new'), is_agent: false, department_ids: ['od-third'] };
  }
  await access.startWorkbenchAdmission(root);
  assert.equal((await call('/api/sessions', { cookie: session })).status, 403);

  // Explicit open-group exceptions admit human messages and cards only inside
  // those exact chats, without opening DMs, other groups, doc comments or web.
  await write(configPath, { ...config, accessPolicy: { ...config.accessPolicy, allowedGroupChatIds: ['oc_openwork'] } });
  const groupPolicy = await access.loadDepartmentPolicy(root);
  assert.equal(groupPolicy?.realm, realm);
  const groupBot = await connector.loadConfig(configPath);
  const workRoom = (openId, senderTenant = 'external', overrides = {}) => ({
    appId, sourceRouteId: realm, chatType: 'group', chatId: 'oc_openwork',
    sender: { senderType: 'user', openId, tenantKey: senderTenant }, ...overrides,
  });
  assert.equal(await connector.isAllowedByPolicy(groupBot.accessPolicy, workRoom('ou_ext')), false,
    'open-group admission stays fail-closed before department gate initializes');
  await access.startConnectorAdmission(root, { config: groupBot, appClient: client });
  assert.equal(await connector.isAllowedByPolicy(groupBot.accessPolicy, workRoom('ou_ext', 'external')), true);
  assert.equal(await connector.isAllowedByPolicy(groupBot.accessPolicy, workRoom('ou_other', tenantKey)), true);
  assert.equal(await connector.isAllowedByPolicy(groupBot.accessPolicy, workRoom('ou_ext', '', { chatType: 'topic' })), true);
  assert.equal(await connector.isAllowedByPolicy(groupBot.accessPolicy, workRoom('ou_ext', 'external', { appId: 'cli_other' })), false);
  assert.equal(await connector.isAllowedByPolicy(groupBot.accessPolicy, workRoom('ou_ext', 'external', { sourceRouteId: 'other' })), false);
  assert.equal(await connector.isAllowedByPolicy(groupBot.accessPolicy, workRoom('ou_ext', 'external', { chatId: 'oc_shared' })), false);
  assert.equal(await connector.isAllowedByPolicy(groupBot.accessPolicy, workRoom('ou_ext', 'external', { chatType: 'p2p' })), false);
  assert.equal(await connector.isAllowedByPolicy(groupBot.accessPolicy, workRoom('ou_ext', 'external', { sourceKind: 'document_comment' })), false);
  assert.equal(await connector.isAllowedByPolicy(groupBot.accessPolicy, {
    ...workRoom('ou_bot', 'external'), sender: { senderType: 'app', openId: 'ou_bot', tenantKey: 'external' },
  }), false);
  const openCard = connector.withFeishuCardAccess(groupBot, async () => ({ toast: { type: 'success' } }));
  assert.equal((await openCard({ header: { app_id: appId, tenant_key: tenantKey }, event: {
    operator: { open_id: 'ou_ext', tenant_key: 'external' },
    context: { open_chat_id: 'oc_openwork', open_message_id: 'om_choice' },
  } })).toast.type, 'success');
  assert.equal((await openCard({ header: { app_id: appId, tenant_key: tenantKey }, event: {
    operator: { open_id: 'ou_ext', tenant_key: 'external' },
    context: { open_chat_id: 'oc_shared', open_message_id: 'om_choice' },
  } })).toast.type, 'error');
  await access.startWorkbenchAdmission(root);
  assert.equal((await call('/api/sessions', { cookie: old })).status, 403);
  assert.equal((await call('/api/sessions', { cookie: retained })).status, 200);
  console.log('PASS: explicit open-group exceptions stay isolated from DMs, other groups, doc comments and web workbench');
  console.log('PASS: individual directory verification, ordinary registration, exclusion and revocation');
  console.log('PASS: department union, paging, atomic refresh, stale denial, Feishu messages/cards, workbench login + existing sessions, product access');
} finally {
  wss?.close();
  server?.closeAllConnections();
  if (server) await new Promise(resolve => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
// Like test-session-access, importing the WS router loads long-lived workers.
process.exit(0);
