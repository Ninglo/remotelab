import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const home = await mkdtemp(join(tmpdir(), 'sg-codex-references-'));
setIsolatedTestHome(home);
const config = join(home, '.config/remotelab');
await mkdir(config, { recursive: true });
const identity = (id, person) => ({ id, kind: 'feishu', realm: 'fixture', subjectId: person });
await writeFile(join(config, 'auth.json'), JSON.stringify({ version: 2, primaryPersonId: 'admin',
  administratorPersonIds: ['admin'], serviceToken: 'synthetic-test-service', people: [
    { id: 'admin', name: 'Admin', credentials: [], identities: [identity('id-admin', 'admin')] },
    { id: 'alice', name: 'Alice', credentials: [], identities: [identity('id-alice', 'alice')] },
    { id: 'bob', name: 'Bob', credentials: [], identities: [identity('id-bob', 'bob')] },
  ] }));
try {
  const { loadAuthDocument } = await import('../lib/auth-config.mjs');
  await loadAuthDocument({ persistMigration: false });
  const { createSessionCatalog } = await import('../lib/session-catalog.mjs');
  const { createSgCodexReferences, sgCodexBindingId } = await import('../chat/sg-codex-references.mjs');
  const { createSessionLogSearch } = await import('../chat/session-log-search.mjs');

  const catalogFile = join(home, 'chat-sessions.json');
  const catalog = createSessionCatalog(catalogFile);
  await writeFile(catalogFile, JSON.stringify({ schema: 'session-catalog-v1', revision: 1, order: [], records: {} }));
  await mkdir(`${catalogFile}.records`, { recursive: true });
  await catalog.enableReferences();
  const bindings = { accounts: { alice: { uid: 2001, personId: 'alice' }, bob: { uid: 2002, personId: 'bob' },
    stray: { uid: 2003, personId: null } } };
  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
  for (const [account, id, title] of [['alice', ids[0], '紫色按钮 部署'], ['bob', ids[1], '紫色按钮 Bob'], ['stray', ids[2], '紫色按钮 unbound']]) {
    await catalog.writeExternalReference(`sg-codex:${sgCodexBindingId(account, bindings.accounts[account])}:${id}`,
      { source: 'sg-codex', nativeId: id, title, updatedAt: 1764460000, archived: false }, null);
  }
  const bindingsFile = join(home, 'bindings.json');
  await writeFile(bindingsFile, JSON.stringify(bindings));
  const allow = async () => title => !title.includes('受限');
  const refs = createSgCodexReferences({ catalogFile, bindingsFile, contentFilter: allow, trustBindings: async () => true });

  assert.deepEqual((await refs({ personId: 'alice', identityId: 'id-alice' })).map(r => r.id), [ids[0]]);
  assert.deepEqual(await refs({ personId: 'admin', identityId: 'id-admin' }), [], 'administrators get no other owner entries');
  assert.deepEqual(await refs({ personId: 'alice', authKind: 'service' }), []);
  const untrusted = createSgCodexReferences({ catalogFile, bindingsFile, trustBindings: async () => false });
  assert.deepEqual(await untrusted({ personId: 'alice' }), [], 'a replaceable binding file grants nothing');

  const historyDir = join(home, 'history'), indexDir = join(home, 'index');
  const chat = '9'.repeat(32), group = '8'.repeat(32);
  const target = { chatType: 'p2p', chatId: 'private-a', tenantKey: 'tenant-a', conversationKind: 'main' };
  const sessions = [
    { id: chat, name: 'Alice chat', creatorIdentityId: 'id-alice', conversation: { connector: 'feishu', sourceRouteId: 'bot-a', target } },
    { id: group, name: 'Group', creatorIdentityId: 'id-alice', sourceContext: { connector: 'feishu', sourceRouteId: 'bot-a', chatType: 'group', chatId: 'g', tenantKey: 'tenant-a' } },
  ];
  for (const id of [chat, group]) {
    await mkdir(join(historyDir, id, 'events'), { recursive: true });
    await writeFile(join(historyDir, id, 'meta.json'), JSON.stringify({ latestSeq: 0 }));
  }
  const search = createSessionLogSearch({ historyDir, indexDir, list: async () => sessions, codexReferences: refs,
    sessionHref: id => `https://remote.example/?session=${id}` });
  const scope = { scope: 'private-chat', sessionId: chat };
  const own = await search('紫色按钮', { ...scope, authSession: { personId: 'alice', identityId: 'id-alice' } });
  assert.deepEqual(own.codexReferences.map(r => [r.id, r.resume]), [[ids[0], `codex resume ${ids[0]}`]]);
  const runtime = await search('紫色按钮', { ...scope, authSession: { authKind: 'service', personId: 'admin' }, sourceSessionId: chat });
  assert.deepEqual(runtime.codexReferences.map(r => r.id), [ids[0]], 'the private-chat runtime sees its owner entries');
  for (const authSession of [{ personId: 'admin', identityId: 'id-admin' }, { authKind: 'service', personId: 'admin' }]) {
    assert.deepEqual((await search('紫色按钮', { ...scope, authSession })).codexReferences, [],
      'an administrator or an unrelated service caller sees no Codex titles');
  }
  assert.equal((await search('紫色按钮', { authSession: { personId: 'admin', identityId: 'id-admin' } })).codexReferences, undefined,
    'administrator-wide search never includes Codex references');
  await assert.rejects(search('紫色按钮', { scope: 'private-chat', sessionId: group, authSession: { personId: 'alice' } }), { statusCode: 400 });
  const personal = await search('紫色按钮', { scope: 'personal-context', sessionId: chat, authSession: { personId: 'bob', identityId: 'id-bob' } });
  assert.deepEqual(personal.codexReferences.map(r => r.id), [ids[1]]);

  const failing = createSessionLogSearch({ historyDir, indexDir, list: async () => sessions,
    codexReferences: async () => { throw new Error('broken'); } });
  const broken = await failing('紫色按钮', { ...scope, authSession: { personId: 'alice' } });
  assert.deepEqual([broken.codexReferences, broken.incomplete], [[], true]);
  console.log('sg codex references ok');
} finally {
  await rm(home, { recursive: true, force: true });
}
