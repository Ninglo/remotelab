import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { demoCheckinReply, normalizeDemoCheckin, parseDemoCheckin, registerDemoCheckin } from '../connectors/feishu/demo-checkin.mjs';

const directory = await mkdtemp(join(tmpdir(),'feishu-demo-checkin-'));
try {
  const config = normalizeDemoCheckin({chatId:'oc_test',tenantKey:'tenantA',directory,endsAt:'2099-01-01T00:00:00Z',deskUrl:'https://test.example/desk'});
  const root = {chatId:'oc_test',chatType:'group',chatMode:'topic',threadId:'omt_test',messageType:'text',messageId:'om_root',sender:{senderType:'user',tenantKey:'tenantA',isInternal:true}};
  for (const plain of ['普通群消息','建议使用 /demo','/demolition','/demo123','`/demo`']) assert.equal(parseDemoCheckin(config,root,plain),null);
  assert.equal(parseDemoCheckin(config,{...root,chatId:'oc_other'},'/demo'),null);
  assert.equal(parseDemoCheckin(config,{...root,sender:{...root.sender,senderType:'app'}},'/demo'),null);
  assert.equal(parseDemoCheckin(config,{...root,sender:{...root.sender,tenantKey:'other'}},'/demo'),null);
  assert.equal(parseDemoCheckin(config,root,'/demo',config.endsAt),null);
  assert.equal(parseDemoCheckin(config,root,'/demo').hasTaskText,false);
  assert.equal(parseDemoCheckin(config,root,'/demo 擦板').hasTaskText,true);
  assert.equal(await registerDemoCheckin(config,{...root,chatMode:'group'}),null);
  assert.equal((await readdir(directory)).length,0);
  const child = {...root, rootId:'om_root',parentId:'om_root',messageId:'om_child'};
  const [original, again, repeat] = await Promise.all([registerDemoCheckin(config,root),registerDemoCheckin(config,child),registerDemoCheckin(config,root)]);
  assert.deepEqual(original,again);
  assert.deepEqual(original,repeat);
  assert.equal((await readdir(directory)).length,1);
  assert.match(original.topicUrl,/open_thread_id=omt_test$/);
  assert.match(demoCheckinReply(config,original,true),new RegExp(original.id));
  assert.deepEqual(Object.keys(original).sort(),['createdAt','id','topicUrl']);
  const separate = await registerDemoCheckin(config,{...root,threadId:'',messageId:'om_other'});
  assert.notEqual(separate.id,original.id);
  assert.match(separate.topicUrl,/message_id=om_other$/);
  console.log('PASS 飞书登记：普通话题、其他群、其他租户、Bot、过期均不触发；重投与话题内重复合并同一轮；独立话题分开。');
} finally { await rm(directory,{recursive:true,force:true}); }
