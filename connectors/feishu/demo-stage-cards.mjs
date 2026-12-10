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
const steps={warmup:['抬起左臂','抬起右臂']};
const captureDone='已完成3条数据采集，前往墨子内机';
const priorCaptureDone='我已完成3条录制';
const options={
  warmup:[...steps.warmup,'完成测试','跳过'],
  'baseline-choice':['翻车架','擦黑板','拾积木投孔','摇骰子','立两个长方块'],
  codex:['运行 Codex Policy','跳过'],tianyu:['运行天宇策略','跳过'],
  alpha:['运行 WAM Alpha 首试','跳过'],learned:['开始评测','跳过'],
  'collect-ready':['前往墨子外机开始采集','跳过'],collect:[captureDone],
};
const skipText={warmup:'跳过热身',codex:'跳过 Codex Policy',tianyu:'跳过天宇策略',alpha:'跳过 Alpha 首试',learned:'跳过已学任务评测','collect-ready':'跳过采集',collect:'跳过采集'};
const titles={prompt:'05 · 核对任务摆位',warmup:'01 · 热身测试','baseline-choice':'02 · 请选择任务',codex:'03 · Codex Policy',tianyu:'04 · 天宇策略',alpha:'05 · WAM Alpha 首试',learned:'05 · 已学任务评测','collect-ready':'06 · 外机采集准备',collect:'06 · Pico 采集'};
const isStep=(record,option)=>steps[record.phase]?.includes(record.choices[option])===true;
const hideSkip=(phase,mode)=>phase==='warmup'&&mode==='guided-retest';
export function demoChoices(state){
  if(state.paused)return [];
  if(state.phase==='prompt')return state.route==='clarify' && typeof state.prompt==='string' && state.prompt.trim() && state.assessment?.goalClear===true && state.assessment.scene==='unknown'
    ? ['道具已摆好，重新核对'] : [];
  if(state.phase==='collect'&&!(typeof state.prompt==='string'&&state.prompt.trim()))return [];
  const choices=options[state.phase]||[];
  return hideSkip(state.phase,state.mode)?choices.filter(label=>label!=='跳过'):choices;
}

function normalizeSubmissions(record){
  if(!record?.submission||!isStep(record,record.submission.option))return record;
  // Old warmup cards stored an arm click as their only submission and may have
  // already rendered it as a closed card. Keep the original request identity.
  const {submission,...rest}=record;
  return {...rest,stepSubmissions:{...rest.stepSubmissions,[submission.option]:{...submission,cardRefreshed:false}}};
}
const submissionFor=(record,option)=>isStep(record,option)?record.stepSubmissions?.[option]:record.submission;
function withSubmission(record,option,submission){
  return isStep(record,option)
    ? {...record,stepSubmissions:{...record.stepSubmissions,[option]:submission}}
    : {...record,submission};
}

export function buildDemoStageCard(record){
  record=normalizeSubmissions(record);
  if(record.phase==='collect' && typeof record.prompt==='string' && record.prompt.trim()){
    const submitted=record.submission?.accepted;
    const elements=[{tag:'div',text:plain(`本轮 Prompt：${record.prompt}`)}];
    if(submitted)elements.push({tag:'div',text:plain('已提交，正在核对录制。')});
    else elements.push({tag:'button',text:plain(captureDone),type:'primary_filled',width:'fill',
      behaviors:[{type:'callback',value:{namespace:'demo-stage',key:record.key,option:0}}]});
    return {schema:'2.0',config:{update_multi:true,enable_forward:false},header:{template:submitted?'grey':'blue',title:plain(titles.collect)},body:{elements}};
  }
  const elements=[md(record.text)];
  if(record.phase==='collect-ready'&&!record.submission?.accepted) elements.push(md('到墨子 2 外机、确认现场有人并准备好后再点。按钮启动本机口播，不会自动开录。'));
  const buttons=record.choices.map((label,index)=>({tag:'button',text:plain(label),type:record.phase==='prompt'||record.phase==='collect'?'primary_filled':label==='跳过'?'default':'primary',width:'fill',behaviors:[{type:'callback',value:{namespace:'demo-stage',key:record.key,option:index}}]}))
    .filter(button=>!(hideSkip(record.phase,record.mode)&&button.text.content==='跳过'));
  if(record.submission?.accepted)elements.push(md(`已提交：${record.choices[record.submission.option]}。实际结果以主持人回执为准。`));
  else {
    if(record.phase==='warmup'){
      for(const [index,label] of record.choices.entries()){
        if(record.stepSubmissions?.[index]?.accepted)elements.push(md(`✓ 已提交：${label}`));
      }
      elements.push(md('请依次在真机面板实测左臂、右臂。双臂停稳复位并释放后，点「完成测试」继续。'));
    }
    for(let i=0;i<buttons.length;i+=2) elements.push({tag:'column_set',columns:buttons.slice(i,i+2).map(button=>({tag:'column',width:'weighted',weight:1,elements:[button]}))});
    elements.push(md('可直接提问；选择只提交本轮意图，不代替设备回执。'));
  }
  return {schema:'2.0',config:{update_multi:true,enable_forward:false},header:{template:record.submission?.accepted?'grey':'blue',title:plain(titles[record.phase])},body:{elements}};
}
function scopedRound(config,target){
  if(!config?.choiceCards||Date.now()>=config.endsAt||target.chatId!==config.chatId||target.tenantKey!==config.tenantKey||target.commentId||target.conversationKind!=='thread')return null;
  return roundIdentity(config,target);
}
async function stateFor(config,identity){
  const {stateAt}=await import(pathToFileURL(config.workflowEntry).href);
  try{const {s}=await stateAt(dirname(config.directory),identity.id);return s;}
  catch(e){if(e.code==='ENOENT')return null;throw e;}
}
const cardDir=runtime=>join(runtime.config.storageDir,'demo-stage-cards');
const file=(runtime,key)=>join(cardDir(runtime),key+'.json');
const latest=(runtime,round)=>join(cardDir(runtime),'round-'+round+'.json');

async function currentCard(runtime,config,record){
  const identity=scopedRound(config,record.target);
  if(!identity)return null;
  const [current,pointer]=await Promise.all([stateFor(config,identity),readRecord(latest(runtime,record.round))]);
  if(!current||pointer?.key!==record.key||current.revision!==record.revision||current.phase!==record.phase||current.paused)return null;
  return current;
}

async function patchCard(runtime,record){
  const patched=await runtime.appClient.im.v1.message.patch({path:{message_id:record.messageId},data:{content:JSON.stringify(buildDemoStageCard(record))}});
  if(patched?.code!==0)throw feishuResponseError(patched,'Failed to update Demo choice card');
}

// Used by the existing durable final-delivery worker. No separate listener.
export async function maybeSendDemoStageCard(runtime,delivery,target){
  if(delivery.kind!=='content'||delivery.nativeQuestion||delivery.surfaceKind!=='final'||!delivery.sessionId||!delivery.text)return null;
  const config=runtime.config.demoCheckin;
  const identity=scopedRound(config,target);if(!identity)return null;
  const key=hash(JSON.stringify([runtime.config.sourceRouteId,delivery.id,identity.id]));
  return queue(identity.id,async()=>{
    const s=await stateFor(config,identity);if(!s)return null;
    const choices=demoChoices(s);if(!choices.length)return null;
    let record=await readRecord(file(runtime,key));
    if(!record){
      const previous=await readRecord(latest(runtime,identity.id));
      const prior=previous?.key?await readRecord(file(runtime,previous.key)):null;
      // Questions during a stage need not send another copy of its control card.
      const active=normalizeSubmissions(prior);
      if(active&&active.revision===s.revision&&active.phase===s.phase&&!active.submission?.accepted&&
          (s.phase!=='collect'||active.choices[0]===captureDone&&active.prompt===s.prompt)){
        if(active!==prior||(hideSkip(s.phase,s.mode)&&prior.mode!==s.mode&&prior.choices.includes('跳过'))){
          const refreshed={...active,mode:s.mode};
          await patchCard(runtime,refreshed);
          const legacyStep=prior.submission;
          await writeDurableJson(file(runtime,prior.key),active!==prior&&legacyStep.accepted
            ? withSubmission(refreshed,legacyStep.option,{...legacyStep,cardRefreshed:true})
            : refreshed);
        }
        return null;
      }
      record={key,round:identity.id,revision:s.revision,phase:s.phase,mode:s.mode,choices,text:delivery.text,sessionId:delivery.sessionId,
        ...(s.phase==='collect'?{prompt:s.prompt}:{}),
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
  const record=normalizeSubmissions(await readRecord(file(runtime,value.key)));
  const chatId=event.context?.open_chat_id||event.context?.chat_id;
  const messageId=event.context?.open_message_id||event.context?.message_id;
  const actor=event.operator?.operator_id?.open_id||event.operator?.open_id;
  if(!record||!actor||!idOk(messageId)||record.messageId!==messageId||chatId!==config.chatId||record.target.chatId!==chatId||!Number.isInteger(value.option)||!record.choices[value.option])return toast('无法核对原选择卡。');
  if(record.phase==='collect'&&![captureDone,priorCaptureDone].includes(record.choices[value.option]))return toast(`请用新版采集卡的「${captureDone}」。`);
  const tenants=feishuCardTenants(runtime.config,raw,record.target);
  const summary={...record.target,messageId,appId:runtime.config.appId,tenantKey:tenants.tenantKey,threadId:record.threadId||record.target.threadId,
    sender:{senderType:'user',openId:actor,tenantKey:tenants.actorTenant||tenants.tenantKey,userId:event.operator?.operator_id?.user_id||'',unionId:event.operator?.operator_id?.union_id||''},messageType:'interactive',createTime:String(receivedAt)};
  if(tenants.tenantKey!==config.tenantKey||(tenants.actorTenant&&tenants.actorTenant!==config.tenantKey)||!await authorize(summary))return background ? { blocked:true } : toast('此轮选择不属于当前身份。');
  const multiStep=Object.hasOwn(steps,record.phase);
  const step=isStep(record,value.option);
  const otherChoice=r=>{
    const pinned=submissionFor(r,value.option);
    return (pinned&&(pinned.actor!==actor||pinned.option!==value.option))||(step&&r.submission?.accepted&&!pinned?.accepted);
  };
  const existingChoice=()=>toast('已有其他选择，本次未采用。需要修改请在原话题说明。');
  const stale=()=>toast('进度已更新，请使用最新卡片。');
  const alreadySubmitted=()=>toast('已提交，无需重复点击。','success');
  const skipUnavailable=s=>record.choices[value.option]==='跳过'&&hideSkip(s.phase,s.mode);
  if(enqueue){
    if(multiStep){
      const current=await currentCard(runtime,config,record);
      if(!current)return stale();
      if(skipUnavailable(current))return toast('本轮热身须实测，无法跳过。');
    }
    if(otherChoice(record))return existingChoice();
    if(submissionFor(record,value.option)?.accepted)return alreadySubmitted();
    // Never wait for the execution queue: it may hold an in-flight Feishu patch.
    return enqueue(summary,value,String(value.option));
  }
  const refresh=async r=>{
    await onSubmitted?.();
    const submission=submissionFor(r,value.option);
    if(submission.cardRefreshed)return;
    await patchCard(runtime,r);
    if(background)await writeDurableJson(file(runtime,r.key),withSubmission(r,value.option,{...submission,cardRefreshed:true}));
  };
  return queue(record.round,async()=>{
    let r=normalizeSubmissions(await readRecord(file(runtime,value.key)));
    if(!r)return toast('无法核对原选择卡。');
    const pinned=submissionFor(r,value.option);
    const current=multiStep?await currentCard(runtime,config,r):null;
    if(multiStep&&!current){
      // An accepted inbox replay can still finish its durable receipt after the
      // workflow moves on. New clicks on this card are rejected at ingress.
      if(background&&pinned?.accepted&&!otherChoice(r)){
        if(step)await onSubmitted?.();
        else await refresh(r);
        return alreadySubmitted();
      }
      return stale();
    }
    if(current&&skipUnavailable(current))return toast('本轮热身须实测，无法跳过。');
    if(otherChoice(r))return existingChoice();
    if(multiStep)r={...r,mode:current.mode};
    if(pinned?.accepted){
      if(background)await refresh(r);
      return alreadySubmitted();
    }
    if(!multiStep&&!await currentCard(runtime,config,r))return stale();
    const label=r.choices[value.option];const text=label==='跳过'?skipText[r.phase]:label;
    const requestId=multiStep?`feishu-demo-choice:${r.key}:${value.option}`:`feishu-demo-choice:${r.key}`;
    const submission=pinned||{actor,option:value.option,requestId,text};
    if(!pinned){r=withSubmission(r,value.option,submission);await writeDurableJson(file(runtime,r.key),r);}
    try{
      const context=await demoWorkflowContext(config,summary);
      if(!context)return toast('本轮已结束，未应用这次选择。');
      const captureStart=label==='前往墨子外机开始采集';
      const actionNote=captureStart?'【用户已点击到场采集按钮】按 LIVE-WORKFLOW.md 的到场入口启动外机口播一次并读取回执，不等待 Pico 预先连好才播第一句，不下发运动或开录。':r.phase==='collect'?'【采集完成核对】逐条在墨子2原生回执及 MCAP 核查是否按 Y 确认。X、缺少 Y 或不可回读不计。按钮不启动口播、录制或真机评测。未满3条就告知缺项并留在采集；核验满3条后，才请访客前往墨子内机，后续按既有现场流程。':r.phase==='prompt'?'【核对已登记的新任务】沿用本轮已登记的原始 Prompt，执行同发布目录的 ego_snapshot.py 并实际查看墨子 2 外机的新帧。不重问原指令，不把点击当摆位或设备已通过的证据；如果仍缺条件就说明缺什么。':'【飞书卡片选择，仅意图，须核对实际状态】';
      const result=await submit(summary,{mode:'execute',sessionId:r.sessionId,receipt:{},payload:{requestId:submission.requestId,
        text:context+'\n\n'+actionNote+'\n'+submission.text,
        sourceContext:{connector:'feishu',sourceRouteId:runtime.config.sourceRouteId||'default',...summary,feishuResponseProtocolVersion:1},
        sourceDelivery:{connector:'feishu',sourceRouteId:runtime.config.sourceRouteId||'default',target:{...r.target,messageId,threadId:r.threadId||r.target.threadId}}}});
      if(result?.ignored||!result?.requestId)return toast('选择未获接纳；请在原话题继续。');
      r=withSubmission(r,value.option,{...submission,accepted:true});await writeDurableJson(file(runtime,r.key),r);
      if(background)await refresh(r);
      else try{await refresh(r);}catch(e){console.warn('[demo-stage-card] card refresh failed:',e.message);}
      return toast('选择已提交。','success');
    }catch(e){
      if(background){
        if(e.retryable===false&&!submissionFor(r,value.option)?.accepted){
          // A definite rejection may be corrected; don't unpin an uncertain write.
          await writeDurableJson(file(runtime,r.key),withSubmission(r,value.option,null));
          return toast('选择未获接纳；请在原话题继续。');
        }
        throw e;
      }
      console.warn('[demo-stage-card]',e.message);return toast('提交尚未确认，请重试同一选项。');
    }
  });
}
