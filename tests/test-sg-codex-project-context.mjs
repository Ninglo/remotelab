import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createSgCodexProjectContext } from '../chat/sg-codex-project-context.mjs';
import { sgCodexBindingId } from '../chat/sg-codex-references.mjs';
import { createSessionCatalog } from '../lib/session-catalog.mjs';

const exec = promisify(execFile);
const dir = await mkdtemp(join(tmpdir(), 'sg-project-context-'));
const script = fileURLToPath(new URL('../scripts/sg-codex-project-excerpts.py', import.meta.url));
// Only the test fixture injects a history module. Match the adapter's native
// path/owner contract without relying on a production /etc install or real UID.
const testReader = `
import importlib.util, json, os, stat, sys
from pathlib import Path
script, home, native_id, start, end, native_helper = sys.argv[1:]
spec = importlib.util.spec_from_file_location('reader', script)
reader = importlib.util.module_from_spec(spec); spec.loader.exec_module(reader)
class History:
    def owned(self, path, base, directory=False):
        s = path.stat()
        if path.resolve(strict=True) != path or not path.is_relative_to(base) or s.st_uid != os.getuid() or not (stat.S_ISDIR if directory else stat.S_ISREG)(s.st_mode): raise ValueError()
        return path
    def roots_for(self, home, configured): return [self.owned(home/'.codex', home, True)]
    def canonical_rollout(self, path, root, tid): return self.owned(path, root)
history = History()
if native_helper:
    spec = importlib.util.spec_from_file_location('native_history', native_helper)
    history = importlib.util.module_from_spec(spec); spec.loader.exec_module(history)
print(json.dumps(reader.read_excerpt(history, Path(home), native_id, int(start), int(end))))
`;
const present = 1_800_000_000;
const nativeId = i => `11111111-1111-4111-a111-${String(i).padStart(12, '0')}`;
const at = x => new Date(x * 1000).toISOString();
const entry = (text, type, role = 'user', phase) => ({ type: 'response_item', timestamp: at(present - 5),
  payload: { type: 'message', role, phase, content: [{ type, text }] } });
const group = 'oc_allowed';
let record, projects, policy, bindings, events, reads, delivered, acceptedAudience, auditDown;
const initialRecord = { sessionId: 'session01', runId: 'run01', requestId: 'request01', options: {
  viewPersonId: 'person_requester', initiatedByIdentityId: 'identity_requester', sourceContext: {
    connector: 'feishu', chatType: 'group', sender: { senderType: 'user' }, sourceRouteId: 'primary',
    tenantKey: 'tenant01', chatId: group, messageId: 'om_accepted' } } };
const makeGrant = (i, account, classification = 'project-work') => ({ nativeId: nativeId(i), account, projectId: 'test-project',
  classification, approvalRef: `scope-${i}`, uid: bindings.accounts[account].uid, personId: bindings.accounts[account].personId,
  sharedSince: present - 100, expiresAt: present + 100 });
const makeProjects = () => ({ enabled: true, groups: [group, 'oc_other'].map(chatId => ({ chatId, sourceRouteId: 'primary', projectIds: ['test-project'] })) });
function reset() {
  record = structuredClone(initialRecord);
  projects = makeProjects();
  bindings = { accounts: { alice: { uid: 2001, personId: 'person_a' }, bob: { uid: 2002, personId: 'person_b' } } };
  policy = { version: 1, destinations: [{ chatId: group, sourceRouteId: 'primary', tenantKey: 'tenant01', classification: 'project-work',
    projectId: 'test-project', approvalRef: 'group-approval' }],
    grants: [makeGrant(1, 'alice'), makeGrant(2, 'bob'), makeGrant(3, 'alice', 'restricted'), makeGrant(5, 'alice'), makeGrant(6, 'alice')] };
  policy.grants[3].expiresAt = present;
  events = []; reads = []; delivered = []; acceptedAudience = true; auditDown = false;
}

try {
  reset();
  const path = join(dir, 'catalog.json');
  await writeFile(path, '[]');
  const catalog = createSessionCatalog(path);
  await catalog.migrate();
  await catalog.enableReferences();
  for (const [i, owner] of [[1, 'alice'], [2, 'bob'], [3, 'alice'], [4, 'bob'], [5, 'alice'], [6, 'alice']]) {
    const nid = nativeId(i), key = `sg-codex:${sgCodexBindingId(owner, bindings.accounts[owner])}:${nid}`;
    await catalog.writeExternalReference(key, { source: 'sg-codex', nativeId: nid, title: `Test title ${i}`,
      updatedAt: present - (i === 6 ? 7 * 86400 + 1 : i), archived: false }, null);
    const folder = join(dir, owner, '.codex', 'sessions');
    await mkdir(folder, { recursive: true });
    const mixed = [
      { type: 'session_meta', payload: { id: nid, source: 'appServer' } },
      { ...entry('old text', 'input_text'), timestamp: at(present - 101) },
      entry(`discussion ${i}`, 'input_text'),
      entry(`internal ${i}`, 'output_text', 'assistant', 'commentary'),
      { type: 'response_item', payload: { type: 'function_call_output', output: 'tool-secret' } },
      entry(`decision ${i}`, 'output_text', 'assistant', 'final_answer'),
    ];
    // A partial last line must not be read as content.
    await writeFile(join(folder, `rollout-fixture-${nid}.jsonl`), mixed.map(x => JSON.stringify(x)).join('\n') + '\n' + JSON.stringify(entry('unfinished text', 'input_text')));
  }
  const deps = {
    catalog, readProjects: async () => projects, readSharing: async () => policy, readBindings: async () => bindings,
    resolveRequest: async () => record, verifyActor: async () => ({ personId: 'person_requester', identityId: 'identity_requester' }),
    audienceAllowed: async () => acceptedAudience, allowTitle: async () => true, now: () => present,
    audit: async e => { if (auditDown) throw Error('cannot write audit'); events.push(e); },
    readSource: async (row, window) => {
      reads.push(row.nativeId);
      const { stdout } = await exec('python3', ['-B', '-c', testReader, script, join(dir, row.account), row.nativeId,
        window.start, window.end, process.env.SG_CODEX_TEST_HISTORY_HELPER || '']);
      return JSON.parse(stdout);
    },
    summarize: async ({ inputs }) => {
      assert.deepEqual(inputs.map(i => i.excerpts.map(e => e.text)), [['discussion 1', 'decision 1'], ['discussion 2', 'decision 2']]);
      return '讨论了两项，确认了两项。来源：[1] [2]';
    },
    send: async (target, prepare) => {
      delivered.push({ target, output: await prepare() });
      return { messageId: 'om_fixture_reply' };
    },
  };
  const run = async override => createSgCodexProjectContext({ ...deps, ...override })('run01');
  assert.deepEqual(await run(), { status: 'sent', count: 2 });
  assert.deepEqual(reads, [nativeId(1), nativeId(2)]);
  assert.deepEqual(delivered[0].target, { tenantKey: 'tenant01', sourceRouteId: 'primary', chatId: group, messageId: 'om_accepted' });
  assert.deepEqual(delivered[0].output.sources.map(s => s.nativeId), reads);
  assert.equal(delivered[0].output.partial, true);
  assert.deepEqual(events.map(e => e.phase), ['read_attempt', 'read_attempt', 'release_ready']);
  assert.doesNotMatch(JSON.stringify(events), /discussion|decision|Test title|rollout/);

  reset(); record.options.sourceContext.chatId = 'oc_other';
  await assert.rejects(run(), { code: 'sg_project_destination_denied' });
  assert.deepEqual(reads, []);
  reset(); record.options.sourceContext.tenantKey = 'tenant_other';
  await assert.rejects(run(), { code: 'sg_project_destination_denied' });
  assert.deepEqual(reads, []);
  reset(); projects.groups[0].readingLevel = 'excluded';
  await assert.rejects(run(), { code: 'sg_project_destination_denied' });
  assert.deepEqual(reads, []);
  reset(); record.options.sourceContext.chatType = 'p2p';
  await assert.rejects(run(), { code: 'sg_project_group_required' });
  assert.deepEqual(reads, []);
  reset(); record.result = {};
  await assert.rejects(run(), { code: 'sg_project_group_required' });
  assert.deepEqual(reads, []);
  reset();
  await assert.rejects(run({ verifyActor: async () => ({ personId: 'person_other', identityId: 'identity_requester' }) }), { code: 'sg_project_group_required' });
  assert.deepEqual(reads, []);
  reset(); acceptedAudience = false;
  await assert.rejects(run(), { code: 'sg_project_destination_denied' });
  assert.deepEqual(reads, []);
  reset(); policy.grants.push({ ...policy.grants[0], classification: 'restricted' });
  await assert.rejects(run(), { code: 'sg_project_ambiguous_source' });
  assert.deepEqual(reads, []);
  reset(); bindings.accounts.alice.personId = 'person_reassigned';
  assert.deepEqual(await run({ summarize: async () => 'Only Bob.' }), { status: 'sent', count: 1 });
  assert.deepEqual(reads, [nativeId(2)]);
  reset(); policy.grants = [];
  assert.deepEqual(await run(), { status: 'no_evidence', count: 0 });
  assert.deepEqual(reads, []);
  assert.deepEqual(delivered, []);

  reset();
  await assert.rejects(run({ readSource: async () => ({ nativeId: nativeId(99), excerpts: [], truncated: false }) }), { code: 'sg_project_source_unavailable' });
  assert.deepEqual(delivered, []);
  reset();
  await assert.rejects(run({ readSource: async (...args) => {
    const result = await deps.readSource(...args);
    policy.grants = policy.grants.filter(g => g.account !== 'alice');
    return result;
  } }), { code: 'sg_project_authorization_changed' });
  assert.deepEqual(delivered, []);
  reset();
  await assert.rejects(run({ send: async (target, prepare) => {
    acceptedAudience = false;
    delivered.push({ target, output: await prepare() });
  } }), { code: 'sg_project_destination_denied' });
  assert.deepEqual(delivered, []);
  reset();
  await assert.rejects(run({ send: async () => ({ messageId: 'om_not_prepared' }) }), { code: 'sg_project_delivery_unconfirmed' });
  assert.deepEqual(delivered, []);
  reset(); auditDown = true;
  await assert.rejects(run(), { code: 'sg_project_audit_unavailable' });
  assert.deepEqual(reads, []);
  assert.deepEqual(delivered, []);
  console.log('SG project context: two synthetic accounts, scoped excerpts, group checks, binding change, revocation, and audit failure passed.');
} finally {
  await rm(dir, { recursive: true, force: true });
}
