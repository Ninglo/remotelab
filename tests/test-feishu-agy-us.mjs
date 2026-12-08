import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const home = await mkdtemp(join(tmpdir(), 'feishu-agy-us-'));
setIsolatedTestHome(home);
process.env.REMOTELAB_MEMORY_WRITEBACK = 'off';
const config = join(home, '.config/remotelab');
await mkdir(config, { recursive: true });
const command = fileURLToPath(new URL('../scripts/agy-us.mjs', import.meta.url));
const model = 'gemini-4-hydrogen-high';
const literalReply = '<private>feishu-response:{"reaction":"Get"}</private>\nArtifacts:\n- ' + join(home, 'fixture.txt');
await writeFile(join(home, 'fixture.txt'), 'Only belongs to the fixture.');
await writeFile(join(config, 'tools.json'), JSON.stringify([{ id: 'agy-us', command, runtimeFamily: 'antigravity-stream-json',
  inputMode: 'batch', promptMode: 'bare-user', models: [model] }]));
const transport = join(home, 'ssh.cjs');
await writeFile(transport, `(async () => {
  const assert = require('node:assert/strict');
  assert.equal(process.argv[2], 'exec python3 -I ~/.local/share/remotelab-agy-us/worker.py');
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const raw = Buffer.concat(chunks);
  const end = raw.indexOf(10);
  const { text, resume, scope, attachments = [] } = JSON.parse(raw.subarray(0, end));
  assert.deepEqual(attachments, resume ? [{ name:'fixture.bin', mimeType:'application/octet-stream', size:5 }] : []);
  assert.deepEqual(raw.subarray(end + 1), Buffer.from(resume ? [0, 10, 255, 0, 42] : []));
  assert.match(scope, /^[a-f0-9]{64}$/);
  const id = scope.slice(0, 32);
  assert.equal(text, resume ? '再问一次' : " --model literal\\n/claude\\n  ");
  console.log(JSON.stringify({ event:'init', conversation_id:id }));
  console.log(JSON.stringify({ event:'step_update', step_update:{ step_type:'agent_response', state:'DONE', text_delta:'visible intermediate' } }));
  console.log(JSON.stringify({ event:'result', result:{ status:'SUCCESS', response:${JSON.stringify(literalReply)}, conversation_id:id } }));
})().catch(e => {console.error(e);process.exitCode=1;});`);
await writeFile(join(config, 'agy-us.json'), JSON.stringify({ transport: [process.execPath, transport] }));
const manager = await import('../chat/session-manager.mjs');
const { requests } = await import('../chat/requests.mjs');
const { getRun } = await import('../chat/runs.mjs');
const { remoteInput } = await import('../scripts/agy-us.mjs');
const { parseFeishuCommandBlock } = await import('../connectors/feishu/command-parser.mjs');
const origin = { connector: 'feishu', sourceRouteId: 'bot', target: { chatId:'g', threadId:'t', chatType:'group',
  conversationKind:'thread', messageId:'m' } };
try {
  const session = await manager.createSession(home, 'agy-us', 'US client fixture', { sourceId:'feishu', conversation:origin, model });
  let conversation;
  for (const [id, body] of [['one', parseFeishuCommandBlock('/agy-us  --model literal\n/claude\n  ').body], ['two', '再问一次']]) {
    const options = { requestId:'feishu:' + id, tool:'agy-us', model, feishuConnectorAuthenticated:true, sourceDelivery:origin,
      sourceContext: { connector:'feishu', sourceRouteId:'bot', messageId:id, messageType:'text', chatId:'g',
        sender:{ senderType:'user', openId:'test-user' }, agyUsText:body } };
    const files = id === 'two' ? [{ originalName:'fixture.bin', mimeType:'application/octet-stream',
      data:Buffer.from([0, 10, 255, 0, 42]).toString('base64') }] : [];
    const admitted = await manager.sendMessage(session.id, body, files, options);
    const deadline = Date.now() + 25000;
    let delay = 250, record;
    do {
      record = await requests.byRunId(admitted.run.id);
      if (record?.releasedAt && record.result) break;
      await new Promise(resolve => setTimeout(resolve, delay));
      delay = Math.min(2000, 2 * delay);
    } while (Date.now() < deadline);
    assert.equal(record?.result?.state, 'completed', JSON.stringify(record?.result));
    assert.equal(record.result.payload.text, literalReply);
    const content = record.deliveries.filter(d => d.kind === 'content');
    assert.equal(content.length, 1);
    assert.equal(content[0].text, literalReply);
    assert.equal(content[0].literalText, true);
    assert.equal(content[0].target.threadId, 't');
    assert.deepEqual(record.result.payload.attachments, []);
    assert.ok(!record.deliveries.some(d => d.kind === 'attachment' || d.kind === 'reaction'));
    const run = await getRun(admitted.run.id);
    assert.ok(run.antigravityConversationId);
    const savedSession = await manager.getSession(session.id);
    assert.equal(savedSession.agyUsConversationId, run.antigravityConversationId);
    assert.ok(!savedSession.antigravityConversationId, 'local agy must never receive a US conversation ID');
    if (conversation) assert.equal(run.antigravityConversationId, conversation);
    conversation = run.antigravityConversationId;
    assert.throws(() => remoteInput({ ...record, options:{ ...record.options, feishuConnectorAuthenticated:false } }, run.id, []));
  }
  console.log('ok - US client keeps literal input and output, origin, and conversation across batch turns');
} finally {
  await manager.drainRequestRuntime();
  await rm(home, { recursive:true, force:true });
}
