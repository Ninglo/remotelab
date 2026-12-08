// Project-scoped choice surface. A click submits an ordinary attributed input,
// not a device command, completion receipt, or fabricated native question.
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readRecord, writeDurableJson } from '../../lib/durable-records.mjs';
import { createKeyedTaskQueue } from '../../chat/fs-utils.mjs';
import { buildFeishuApiUuid } from './index.mjs';
import { feishuCardTenants } from './group-admission.mjs';
import { feishuResponseError } from './delivery-errors.mjs';
import { demoWorkflowContext, roundIdentity } from './demo-checkin.mjs';
const queue=createKeyedTaskQueue();
const hash=s=>createHash('sha256').update(s).digest('hex');
const idOk=s=>/^om_[a-z0-9]+$/i.test(s||'');
const plain=content=>({tag:'plain_text',content});
const md=content=>({tag:'markdown',content});
const options={
  warmup:['抬起左臂','抬起右臂','完成测试','跳过'],
  'baseline-choice':['积木入孔','擦黑板'],
  codex:['运行 Codex Policy','跳过'],tianyu:['运行天宇策略','跳过'],
  alpha:['运行 WAM Alpha 首试','跳过'],learned:['开始评测','跳过'],
  'collect-ready':['前往墨子外机开始采集','跳过'],collect:['开始下一条采集','核对保存结果','跳过'],
};
const skipText={warmup:'跳过热身',codex:'跳过 Codex Policy',tianyu:'跳过天宇策略',alpha:'跳过 Alpha 首试',learned:'跳过已学任务评测','collect-ready':'跳过采集',collect:'跳过采集'};
const titles={prompt:'05 · 核对任务摆位',warmup:'01 · 热身测试','baseline-choice':'02 · 请选择任务',codex:'03 · Codex Policy',tianyu:'04 · 天宇策略',alpha:'05 · WAM Alpha 首试',learned:'05 · 已学任务评测','collect-ready':'06 · 外机采集准备',collect:'06 · Pico 采集'};
export function demoChoices(state){
  if(state.paused)return [];
  if(state.phase==='prompt')return state.route==='clarify' && typeof state.prompt==='string' && state.prompt.trim() && state.assessment?.goalClear===true && state.assessment.scene==='unknown'
    ? ['道具已摆好，重新核对'] : [];
  return options[state.phase]||[];
}
export function buildDemoStageCard(record){
  const elements=[md(record.text)];
  if(record.phase==='collect-ready'&&!record.submission?.accepted) elements.push(md('到墨子 2 外机、确认现场有人并准备好后再点。按钮启动本机口播，不会自动开录。'));
  const buttons=record.choices.map((label,index)=>({tag:'button',text:plain(label),type:record.phase==='prompt'?'primary_filled':label==='跳过'?'default':'primary',width:'fill',behaviors:[{type:'callback',value:{namespace:'demo-stage',key:record.key,option:index}}]}));
  if(record.submission?.accepted)elements.push(md(`已提交：${record.choices[record.submission.option]}。实际结果以主持人回执为准。`));
  else {
    for(let i=0;i<buttons.length;i+=2) elements.push({tag:'column_set',columns:buttons.slice(i,i+2).map(button=>({tag:'column',width:'weighted',weight:1,elements:[button]}))});
    elements.push(md('可直接提问；选择只提交本轮意图，不代替设备回执。'));
  }
  return {schema:'2.0',config:{update_multi:true,enable_forward:false},header:{template:record.submission?.accepted?'grey':'blue',title:plain(titles[record.phase])},body:{elements}};
}
async function stateFor(config,target){
  if(!config?.choiceCards||Date.now()>=config.endsAt||target.chatId!==config.chatId||target.tenantKey!==config.tenantKey||target.commentId||target.conversationKind!=='thread')return null;
  const identity=roundIdentity(config,target); if(!identity)return null;
  const {stateAt}=await import(pathToFileURL(config.workflowEntry).href);
  try{const {s,record}=await stateAt(dirname(config.directory),identity.id);return {s,record,identity};}
  catch(e){if(e.code==='ENOENT')return null;throw e;}
}
const cardDir=runtime=>join(runtime.config.storageDir,'demo-stage-cards');
const file=(runtime,key)=>join(cardDir(runtime),key+'.json');
const latest=(runtime,round)=>join(cardDir(runtime),'round-'+round+'.json');

// Used by the existing durable final-delivery worker. No separate listener.
export async function maybeSendDemoStageCard(runtime,delivery,target){
  if(delivery.kind!=='content'||delivery.nativeQuestion||delivery.surfaceKind!=='final'||!delivery.sessionId||!delivery.text)return null;
  const config=runtime.config.demoCheckin;
  const current=await stateFor(config,target);if(!current)return null;
  const {s,identity}=current; const choices=demoChoices(s); if(!choices.length)return null;
  const key=hash(JSON.stringify([runtime.config.sourceRouteId,delivery.id,identity.id]));
  return queue(identity.id,async()=>{
    let record=await readRecord(file(runtime,key));
    if(!record){
      const previous=await readRecord(latest(runtime,identity.id));
      const prior=previous?.key?await readRecord(file(runtime,previous.key)):null;
      // Questions during a stage need not send another copy of its control card.
      if(prior&&prior.revision===s.revision&&!prior.submission?.accepted)return null;
      record={key,round:identity.id,revision:s.revision,phase:s.phase,choices,text:delivery.text,sessionId:delivery.sessionId,
        target:{...target,rootId:identity.root},creating:false};
      await writeDurableJson(file(runtime,key),record);
    }
    const app=runtime.appClient.im.v1.message;
    if(!record.messageId){
      if(record.creating)throw Object.assign(Error('Demo card delivery outcome unknown'),{definiteFailure:true});
      await writeDurableJson(file(runtime,key),{...record,creating:true});
      const response=await app.reply({path:{message_id:record.target.rootId},data:{msg_type:'interactive',content:JSON.stringify(buildDemoStageCard(record)),reply_in_thread:true,uuid:buildFeishuApiUuid(delivery.id,target)}});
      if(response?.code!==0||!response.data?.message_id){
        if(Number.isInteger(response?.code)&&response.code!==0)await writeDurableJson(file(runtime,key),{...record,creating:false});
        throw feishuResponseError(response,'Demo choice card send failed');
      }
      record={...record,creating:false,messageId:response.data.message_id,threadId:response.data.thread_id||target.threadId};
      await writeDurableJson(file(runtime,key),record);
    }
    const got=await app.get({path:{message_id:record.messageId}});
    const item=got?.data?.items?.find(x=>x.message_id===record.messageId);
    if(got?.code!==0||!item||item.deleted||item.msg_type!=='interactive'||item.chat_id!==record.target.chatId)throw Error('Demo choice card readback failed');
    if(item.thread_id&&record.threadId&&item.thread_id!==record.threadId)throw Error('Demo choice card topic mismatch');
    await writeDurableJson(latest(runtime,identity.id),{key});
    return {message_id:record.messageId,thread_id:record.threadId};
  });
}

export async function handleDemoStageCardAction(runtime,raw,{authorize,submit,enqueue,background=false,receivedAt=Date.now(),onSubmitted}){
  const event=raw?.event||raw;let value=event.action?.value;
  if(typeof value==='string'){try{value=JSON.parse(value);}catch{return null;}}
  if(value?.namespace!=='demo-stage')return null;
  const toast=(content,type='error')=>({toast:{type,content}});
  const config=runtime.config.demoCheckin;
  if(!config?.choiceCards||Date.now()>=config.endsAt||!(/^[a-f0-9]{64}$/.test(value.key||'')))return toast('此 Demo 卡片已结束。');
  const record=await readRecord(file(runtime,value.key));
  const chatId=event.context?.open_chat_id||event.context?.chat_id;
  const messageId=event.context?.open_message_id||event.context?.message_id;
  const actor=event.operator?.operator_id?.open_id||event.operator?.open_id;
  if(!record||!actor||!idOk(messageId)||record.messageId!==messageId||chatId!==config.chatId||record.target.chatId!==chatId||!Number.isInteger(value.option)||!record.choices[value.option])return toast('无法核对原选择卡。');
  const tenants=feishuCardTenants(runtime.config,raw,record.target);
  const summary={...record.target,messageId,appId:runtime.config.appId,tenantKey:tenants.tenantKey,threadId:record.threadId||record.target.threadId,
    sender:{senderType:'user',openId:actor,tenantKey:tenants.actorTenant||tenants.tenantKey,userId:event.operator?.operator_id?.user_id||'',unionId:event.operator?.operator_id?.union_id||''},messageType:'interactive',createTime:String(receivedAt)};
  if(tenants.tenantKey!==config.tenantKey||(tenants.actorTenant&&tenants.actorTenant!==config.tenantKey)||!await authorize(summary))return background ? { blocked:true } : toast('此轮选择不属于当前身份。');
  const otherChoice=r=>r.submission&&(r.submission.actor!==actor||r.submission.option!==value.option);
  const existingChoice=()=>toast('已有其他选择，本次未采用。需要修改请在原话题说明。');
  if(enqueue){
    if(otherChoice(record))return existingChoice();
    if(record.submission?.accepted)return toast('已提交，无需重复点击。','success');
    // Never wait for the execution queue: it may hold an in-flight Feishu patch.
    return enqueue(summary,value,String(value.option));
  }
  const refresh=async r=>{
    await onSubmitted?.();
    if(r.submission.cardRefreshed)return;
    const patched=await runtime.appClient.im.v1.message.patch({path:{message_id:r.messageId},data:{content:JSON.stringify(buildDemoStageCard(r))}});
    if(patched?.code!==0)throw feishuResponseError(patched,'Failed to update Demo choice card');
    if(background)await writeDurableJson(file(runtime,r.key),{...r,submission:{...r.submission,cardRefreshed:true}});
  };
  return queue(record.round,async()=>{
    let r=await readRecord(file(runtime,value.key));
    if(!r)return toast('无法核对原选择卡。');
    if(otherChoice(r))return existingChoice();
    if(r.submission?.accepted){
      if(background)await refresh(r);
      return toast('已提交，无需重复点击。','success');
    }
    const current=await stateFor(config,r.target);const pointer=await readRecord(latest(runtime,r.round));
    if(!current||pointer?.key!==r.key||current.s.revision!==r.revision||current.s.phase!==r.phase||current.s.paused)return toast('进度已更新，请使用最新卡片。');
    const label=r.choices[value.option];const text=label==='跳过'?skipText[r.phase]:label;
    const submission=r.submission||{actor,option:value.option,requestId:`feishu-demo-choice:${r.key}`,text};
    if(!r.submission){r={...r,submission};await writeDurableJson(file(runtime,r.key),r);}
    try{
      const context=await demoWorkflowContext(config,summary);
      if(!context)return toast('本轮已结束，未应用这次选择。');
      const captureStart=label==='前往墨子外机开始采集'||label==='开始下一条采集';
      const actionNote=captureStart?'【用户已点击到场采集按钮】按 LIVE-WORKFLOW.md 的到场入口启动外机口播一次并读取回执，不等待 Pico 预先连好才播第一句，不下发运动或开录。':r.phase==='prompt'?'【核对已登记的新任务】沿用本轮已登记的原始 Prompt，执行同发布目录的 ego_snapshot.py 并实际查看墨子 2 外机的新帧。不重问原指令，不把点击当摆位或设备已通过的证据；如果仍缺条件就说明缺什么。':'【飞书卡片选择，仅意图，须核对实际状态】';
      const result=await submit(summary,{mode:'execute',sessionId:r.sessionId,receipt:{},payload:{requestId:submission.requestId,
        text:context+'\n\n'+actionNote+'\n'+submission.text,
        sourceContext:{connector:'feishu',sourceRouteId:runtime.config.sourceRouteId||'default',...summary,feishuResponseProtocolVersion:1},
        sourceDelivery:{connector:'feishu',sourceRouteId:runtime.config.sourceRouteId||'default',target:{...r.target,messageId,threadId:r.threadId||r.target.threadId}}}});
      if(result?.ignored||!result?.requestId)return toast('选择未获接纳；请在原话题继续。');
      r={...r,submission:{...submission,accepted:true}};await writeDurableJson(file(runtime,r.key),r);
      if(background)await refresh(r);
      else try{await refresh(r);}catch(e){console.warn('[demo-stage-card] card refresh failed:',e.message);}
      return toast('选择已提交。','success');
    }catch(e){
      if(background){
        if(e.retryable===false&&!r.submission?.accepted){
          // A definite rejection may be corrected; don't unpin an uncertain write.
          await writeDurableJson(file(runtime,r.key),{...r,submission:null});
          return toast('选择未获接纳；请在原话题继续。');
        }
        throw e;
      }
      console.warn('[demo-stage-card]',e.message);return toast('提交尚未确认，请重试同一选项。');
    }
  });
}
