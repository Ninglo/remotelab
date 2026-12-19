import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeDurableJson, readRecord } from '../lib/durable-records.mjs';
import { reviewKey, buildReviewCard, readReview } from '../connectors/feishu/review-batches.mjs';
import { feishuChoiceNamespace, acceptFeishuChoiceAction, processFeishuChoiceAction } from '../connectors/feishu/choice-card-actions.mjs';

const storageDir = await mkdtemp(join(tmpdir(), 'review-test-'));
const root = join(storageDir, 'review-batches');
const save = (name, data) => writeDurableJson(join(root, name + '.json'), data);
const policy = { appId: 'cli_demo', sourceRouteId: 'demo', owner: 'ou_1', tenantKey: 't', chatId: 'oc_1' };
const plan = { date: '2026-11-30', title: '待处理', version: 1, messageId: 'om_123', threadId: 'omt_123',
  chatId: policy.chatId, owner: policy.owner, sessionId: 'session1', summary: 'A B C', expiresAt: new Date(Date.now()+60000).toISOString(),
  items: ['1','2','3'].map(id => ({ id, title: 'Issue ' + id, fact: 'evidence', change: 'action' + id,
    scope: 'local', check: 'verify', requires: id === '2' ? ['1'] : [] })) };
const key = reviewKey(plan);
const submissions = [], patches = [], entries = [], notices = [];
let bound = plan.sessionId, permit = true, failPatch = true;
const runtime = { config: { storageDir, ...policy }, appClient: { im: { v1: { message: {
  patch: async ({path, data}) => {
    assert.equal(path.message_id, plan.messageId);
    if (failPatch) throw Error('simulated network loss');
    patches.push(JSON.parse(data.content));
    return {code: 0};
  },
} } } } };
const authorize = () => permit;
const deps = { authorize,
  request: async (path, {body}) => {
    assert.equal(path, '/api/session-conversations/resolve');
    assert.equal(body.conversation.target.threadId, plan.threadId);
    return { response: {ok: true}, json: { sessionId: bound } };
  },
  submit: async (source, prepared) => {
    assert.equal(source.sender.openId, policy.owner);
    assert.equal(prepared.sessionId, plan.sessionId);
    assert.equal(prepared.payload.sourceDelivery.target.rootId, plan.messageId);
    submissions.push(prepared.payload);
    return {requestId: prepared.payload.requestId, sessionId: plan.sessionId};
  },
  notify: async (_, text) => { notices.push(text); return {deliveryId: 'notice'}; },
};
const accept = action => acceptFeishuChoiceAction(runtime, action, {authorize, inbox: {
  accept: async (id, entry) => { entries.push({...entry,key:id}); return {key:id}; },
} });
const run = entry => processFeishuChoiceAction(runtime, entry, async patch => Object.assign(entry, patch), deps);
const event = action => ({ header: {app_id: policy.appId, tenant_key: 't',event_id: 'e'+entries.length},
  event: { operator: {open_id: policy.owner, tenant_key: 't'}, token: 'DO_NOT_STORE',
    context: {open_chat_id: plan.chatId, open_message_id: plan.messageId}, action } });
const pick = ids => event({ name:'approve_'+key, form_value: { ['pick_'+key]: ids } });
try {
  await save('policy', policy);
  await save('current', { key });
  await save(key+'.plan', plan);
  const render = async () => buildReviewCard(await readReview(root,key)).body.elements;
  const [brief, details] = await render();
  assert.equal(brief.text.content, plan.summary);
  assert.equal(details.tag, 'collapsible_panel');
  assert.equal(details.expanded, false);
  assert.equal(details.elements.length, plan.items.length);
  for (const [index, item] of plan.items.entries()) {
    const entry = details.elements[index];
    assert.equal(entry.text.tag, 'plain_text');
    for (const key of ['title', 'fact', 'change', 'scope', 'check']) assert(entry.text.content.includes(item[key]));
  }
  assert.match(details.elements[1].text.content, /需先完成第 1 项/);
  assert.equal(buildReviewCard({ plan:{...plan,items:[]}, decisions:[], outcomes:{} }).body.elements.length, 2);
  const all = event({value:(await render()).at(-1).behaviors[0].value});
  assert.equal(feishuChoiceNamespace(all), 'review-batch');
  assert.equal(feishuChoiceNamespace(pick(['1'])), 'review-batch');
  assert.equal(feishuChoiceNamespace(event({form_value:{choices:['1']}})), '');
  for (const evil of [e=>e.operator.open_id='ou_x',e=>e.context.open_chat_id='oc_x',e=>e.context.open_message_id='om_x',
    e=>e.operator.tenant_key='other', e=>e.app_id='other']) {
    const bad = structuredClone(all);evil(bad.event);
    assert.equal((await accept(bad)).toast.type,'error');
  }
  for(const ids of [[],['2'],['4'],['1','1'],[1]]) assert.equal((await accept(pick(ids))).toast.type,'error');
  assert.equal(entries.length,0);
  const display = { key, summary: '已处理一项', handledIds: ['3'] };
  await save(key+'.display', display);
  const reduced = await render();
  assert.equal(reduced[0].text.content,display.summary);
  assert.equal(reduced[1].elements.length,2);
  assert.deepEqual(reduced.at(-1).behaviors[0].value.ids,['1','2']);
  assert.deepEqual(reduced.find(el=>el.tag==='form').elements[0].options.map(o=>o.value),['1','2']);
  assert.equal((await accept(all)).toast.type,'error');
  assert.equal((await accept(pick(['3']))).toast.type,'error');
  assert.equal(entries.length,0);
  assert.equal(reviewKey((await readReview(root,key)).plan),key);
  for (const handledIds of [['1'], ['bogus'], ['2','2']]) {
    await save(key+'.display',{...display,handledIds});
    await assert.rejects(render(),/Invalid review presentation/);
  }
  await rm(join(root,key+'.display.json'));
  assert.equal((await accept(pick(['3']))).toast.type,'info');
  assert.doesNotMatch(JSON.stringify(entries),/DO_NOT_STORE/);
  permit=false;assert((await run(entries[0])).blocked);permit=true;
  bound='other';await run(entries[0]);assert.equal(submissions.length,0);bound=plan.sessionId;
  await accept(pick(['3']));
  await assert.rejects(run(entries[1]),/simulated/);
  assert(entries[1].choiceBusinessAccepted);
  failPatch=false;
  await run(entries[1]);
  assert.equal(submissions.length,1);
  assert.match(submissions[0].text,/action3/);assert.doesNotMatch(submissions[0].text,/action[12]/);
  assert.equal((await accept(pick(['3']))).toast.type,'success');
  assert.equal((await accept(all)).toast.type,'error');
  const rest=event({value:patches.at(-1).body.elements.at(-1).behaviors[0].value});
  assert.deepEqual(rest.event.action.value.ids,['1','2']);
  await save(key+'.display',{...display,handledIds:[]});
  await accept(rest);await accept(pick(['1','2']));
  await Promise.all([run(entries[2]),run(entries[3])]);
  assert.equal(submissions.length,2);
  assert.equal(patches.at(-1).body.elements[0].text.content,display.summary);
  assert.doesNotMatch(submissions[1].text,/action3/);
  assert.equal((await render()).filter(el=>el.tag==='form').length,0);
  await save(key+'.outcomes',{'1':{status:'verified',evidence:'pass'}});
  assert.match((await render())[1].elements[0].text.content,/已验证/);
  assert.match((await render())[1].header.title.content,/已验证/);
  assert.equal((await readRecord(join(root,key+'.decisions.json'))).length,2);
  await save('current',{key:'f'.repeat(32)});
  assert.equal((await accept(rest)).toast.type,'error');
  assert.equal((await run(entries[3])).choiceBusinessAccepted,true);
  assert.equal(submissions.length,2);
  console.log('PASS review identity, topic, dependencies, form, partial then all, concurrent dedupe, retry, verified status, supersession');
} finally {await rm(storageDir,{recursive:true,force:true});}
