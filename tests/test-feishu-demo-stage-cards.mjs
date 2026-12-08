import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {registerDemoCheckin,normalizeDemoCheckin} from '../connectors/feishu/demo-checkin.mjs';
import {maybeSendDemoStageCard,handleDemoStageCardAction,demoChoices} from '../connectors/feishu/demo-stage-cards.mjs';
const root=await mkdtemp(join(tmpdir(),'demo-choice-'));
try{
 const directory=join(root,'rounds');await mkdir(directory);const workflowEntry=join(root,'workflow.mjs');
 await writeFile(workflowEntry,`import {readFile} from 'node:fs/promises';import {join} from 'node:path';export async function stateAt(root,id){const record=JSON.parse(await readFile(join(root,'rounds',id+'.json')));const s=JSON.parse(await readFile(join(root,'s.json')));return {s,record};}`);
 const config=normalizeDemoCheckin({chatId:'oc_demo',tenantKey:'tenant',directory,deskUrl:'https://example.test/desk',endsAt:new Date(Date.now()+60000).toISOString(),workflowEntry,choiceCards:true});
 const target={chatId:'oc_demo',tenantKey:'tenant',chatType:'group',chatMode:'topic',conversationKind:'thread',rootId:'om_demo_root'.replaceAll('_','').replace('om','om_'),messageId:'om_root',threadId:'omt_demo'};
 // Feishu IDs are opaque alphanumerics.
 target.rootId=target.messageId;
 const enrolled=await registerDemoCheckin(config,target);assert.ok(enrolled);
 const state=(phase,revision=0,paused=false,extra={})=>writeFile(join(root,'s.json'),JSON.stringify({phase,revision,paused,...extra}));await state('warmup');
 const calls=[];let card;
 const runtime={config:{demoCheckin:config,sourceRouteId:'bot-test',storageDir:root,appId:'cli_test',accessPolicy:{mode:'whitelist',allowedGroupChatIds:[target.chatId]}},appClient:{im:{v1:{message:{reply:async({path,data})=>{assert.equal(path.message_id,target.rootId);assert.equal(data.reply_in_thread,true);card=JSON.parse(data.content);calls.push('send');return {code:0,data:{message_id:'om_card'+calls.filter(x=>x==='send').length,thread_id:target.threadId}};},get:async({path})=>({code:0,data:{items:[{message_id:path.message_id,msg_type:'interactive',chat_id:target.chatId,thread_id:target.threadId}]}}),patch:async()=>{calls.push('patch');return {code:0};}}}}}};
 const delivery={id:'d1',kind:'content',surfaceKind:'final',text:'Hello!',sessionId:'bound-demo-session'};
 assert.equal(await maybeSendDemoStageCard(runtime,delivery,{...target,chatId:'oc_other'}),null);
 const first=await maybeSendDemoStageCard(runtime,delivery,target);assert.equal(first.message_id,'om_card1');
 const buttons=card.body.elements.filter(x=>x.tag==='column_set').flatMap(x=>x.columns).map(x=>x.elements[0]);assert.deepEqual(buttons.map(x=>x.text.content),['抬起左臂','抬起右臂','完成测试','跳过']);
 const value=buttons[3].behaviors[0].value;
 assert.equal((await maybeSendDemoStageCard(runtime,delivery,target)).message_id,first.message_id);assert.equal(calls.filter(x=>x==='send').length,1);
 assert.equal(await maybeSendDemoStageCard(runtime,{...delivery,id:'side-question'},target),null);
 const raw={header:{tenant_key:'tenant',app_id:'cli_test'},event:{operator:{open_id:'ou_human',tenant_key:'tenant'},context:{open_chat_id:target.chatId,open_message_id:first.message_id},action:{value}}};
 let count=0;
 const helpers={authorize:async summary=>summary.sender.openId==='ou_human',submit:async(summary,p)=>{count++;assert.equal(p.sessionId,delivery.sessionId);assert.equal(p.payload.sourceDelivery.target.rootId,target.rootId);assert.match(p.payload.text,/跳过热身/);assert.equal(summary.sender.openId,'ou_human');return {requestId:p.payload.requestId};}};
 const foreign=structuredClone(raw);foreign.event.operator.tenant_key='other';assert.equal((await handleDemoStageCardAction(runtime,foreign,helpers)).toast.type,'error');
 await state('warmup',1);assert.equal((await handleDemoStageCardAction(runtime,raw,helpers)).toast.type,'error');assert.equal(count,0);await state('warmup',0);
 assert.equal((await handleDemoStageCardAction(runtime,raw,helpers)).toast.type,'success');assert.equal((await handleDemoStageCardAction(runtime,raw,helpers)).toast.type,'success');assert.equal(count,1);
 await state('baseline-choice',1);await maybeSendDemoStageCard(runtime,{...delivery,id:'d2',text:'请选择任务'},target);
 assert.deepEqual(card.body.elements.filter(x=>x.tag==='column_set').flatMap(x=>x.columns).map(x=>x.elements[0].text.content),['积木入孔','擦黑板']);
 for(const phase of ['codex','tianyu','alpha','learned','collect-ready','collect'])assert.ok(demoChoices({phase}).includes('跳过'));
 await state('collect-ready',2);const outer=await maybeSendDemoStageCard(runtime,{...delivery,id:'d-outer',text:'去墨子 2 示范'},target);
 const outerButton=card.body.elements.find(x=>x.tag==='column_set').columns[0].elements[0];
 assert.equal(outerButton.text.content,'前往墨子外机开始采集');
 assert.ok(card.body.elements.some(x=>x.content?.includes('不会自动开录')));
 const arrive=structuredClone(raw);arrive.event.context.open_message_id=outer.message_id;arrive.event.action.value=outerButton.behaviors[0].value;
 assert.equal((await handleDemoStageCardAction(runtime,arrive,{authorize:helpers.authorize,submit:async(_,p)=>{
   assert.equal(p.sessionId,delivery.sessionId);assert.match(p.payload.text,/已点击到场采集按钮[\s\S]*启动外机口播一次/);return {requestId:p.payload.requestId};
 }})).toast.type,'success');
 assert.deepEqual(demoChoices({phase:'warmup',paused:true}),[]);
 assert.deepEqual(demoChoices({phase:'prompt'}),[]);
 await state('prompt',3,false,{route:'clarify',prompt:'放骰子',assessment:{goalClear:true,scene:'unknown'}});
 const waiting=await maybeSendDemoStageCard(runtime,{...delivery,id:'d-wait',text:'等待摆位'},target);
 const recheck=card.body.elements.find(x=>x.tag==='column_set').columns[0].elements[0];
 assert.equal(recheck.text.content,'道具已摆好，重新核对');
 const selected=structuredClone(raw);selected.event.context.open_message_id=waiting.message_id;selected.event.action.value=recheck.behaviors[0].value;
 assert.equal((await handleDemoStageCardAction(runtime,selected,{authorize:helpers.authorize,submit:async(_,p)=>{
   assert.equal(p.sessionId,delivery.sessionId);assert.match(p.payload.text,/沿用本轮已登记的原始 Prompt[\s\S]*墨子 2 外机/);return {requestId:p.payload.requestId};
 }})).toast.type,'success');
 console.log('PASS scoped stage cards: welcome and four choices, same-topic admission, no new card on Q&A, stale/foreign rejection, duplicate click once, next task menu; no live Feishu or devices');
}finally{await rm(root,{recursive:true,force:true});}
