import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { refreshRuntimeHrPolicy, runtimeHrPolicy, hrScopes } from '../../lib/hr-policy.mjs';
import { summarizeFeishuCardAction, feishuHrActor } from './restricted-access.mjs';

// Narrow business callback lane; never admit interviewers to the agent executor.
// The business handler binds recipient/message and the backend rechecks own-write.
export function scorecardSummary(config, raw) {
  const event = raw?.event || raw;
  if (!String(event?.action?.name || '').startsWith('pretrain_')) return null;
  const openId = event?.operator?.operator_id?.open_id || event?.operator?.open_id;
  const summary = summarizeFeishuCardAction(config, raw, {sender:{openId}});
  const messageId = event?.context?.open_message_id, chatId = event?.context?.open_chat_id, action = event?.action;
  const name = action?.name;
  const questionSelection = /^pretrain_question_[a-z_]{1,64}$/.test(name || '');
  const formValue = questionSelection && action?.form_value == null ? {} : action?.form_value;
  if (!summary || !/^om_[a-zA-Z0-9]+$/.test(messageId || '') || !/^oc_[a-zA-Z0-9]+$/.test(chatId || '')
      || action?.tag !== 'button' || !(questionSelection
        || /^pretrain_(?:submit|rate_[a-z_]{1,81}_[0-5])(?:_for_[a-z_]{1,64})?$/.test(name))
      || !formValue || Array.isArray(formValue) || typeof formValue !== 'object'
      || JSON.stringify(formValue).length > 10000) throw new Error('Invalid scorecard callback');
  const eventId = raw?.header?.event_id || event?.event_id || event?.token;
  if (typeof eventId !== 'string' || !eventId) throw new Error('Missing scorecard callback ID');
  return {...summary, sourceKind:'interview_scorecard',eventType:'card.action.trigger',
    chatId,chatType:'p2p',messageId,action:{name,form_value:formValue},
    callbackId:createHash('sha256').update(eventId).digest('hex')};
}
async function permitted(runtime, summary, refresh=true) {
  if (runtime.config.accessPolicy?.roles?.hrPolicy !== true
      || !runtime.config.accessPolicy.roles.scorecardWorkflowCommand) return false;
  if (refresh) await refreshRuntimeHrPolicy();
  const actor=feishuHrActor(runtime.config.accessPolicy,summary), current=runtimeHrPolicy();
  return !!current && hrScopes(current.policy,actor,'candidate.read').length > 0
    && hrScopes(current.policy,actor,'feedback.write').length > 0;
}
export async function acceptInterviewScorecard(runtime, raw, inbox) {
  if (!String((raw?.event || raw)?.action?.name || '').startsWith('pretrain_')) return null;
  try {
    const summary=scorecardSummary(runtime.config,raw);
    if (!await permitted(runtime,summary,false)) return {toast:{type:'error',content:'当前身份没有面评填写权限。'}};
    await inbox.accept('scorecard:'+summary.callbackId,{summary,sourceLabel:'card.action.trigger'});
    const name=summary.action.name;
    const score=name.match(/_([0-5])(?:_for_[a-z_]+)?$/)?.[1];
    const content=name.startsWith('pretrain_question_') ? '题目选择已接收，正在更新…' :
      name.startsWith('pretrain_submit') ? '面评已接收，正在提交…' :
        `已接收 ${score==='0'?'未考察':score+' 分'}，正在保存…`;
    return {toast:{type:'info',content}};
  } catch {
    return {toast:{type:'error',content:'面评操作未接收，请稍后重试。'}};
  }
}
export async function processInterviewScorecard(runtime, summary) {
  if (!await permitted(runtime,summary)) return {blocked:true};
  const command=runtime.config.accessPolicy.roles.scorecardWorkflowCommand;
  const result = await new Promise((resolve,reject)=>{
    const child=spawn(command[0],command.slice(1),{stdio:['pipe','pipe','pipe'],shell:false});
    let out='',settled=false;
    const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve(value);};
    const timer=setTimeout(()=>{child.kill('SIGTERM');finish(new Error('Scorecard executor timed out'));},90000);
    // At most three 30-KB cards: current round and two simulated siblings.
    child.stdout.on('data',bytes=>{out+=bytes;if(out.length>128000){child.kill('SIGTERM');finish(new Error('Scorecard receipt too large'));}});
    child.stderr.resume();child.stdin.on('error',error=>finish(error));child.on('error',error=>finish(error));
    child.on('close',code=>{
      if(code!==0)return finish(new Error('Scorecard executor failed; durable receipt retained'));
      try{const result=JSON.parse(out);if(result?.handled!==true)throw new Error('Invalid scorecard receipt');finish(null,result);}
      catch(error){finish(error);}
    });
    child.stdin.end(JSON.stringify({version:1,...summary,deferRepaint:true}));
  });
  const repaints=result.repaints || [];
  await repaintInterviewScorecards(runtime,repaints);
  const {repaints:_cards,...receipt}=result;
  return {...receipt,repainted:repaints.length};
}

// Reuse the authenticated connector client. The fixed business executor owns
// state and recipient checks; the inbox retries failed repaints from that state.
export async function repaintInterviewScorecards(runtime,repaints) {
  if (!Array.isArray(repaints) || repaints.length>3) throw new Error('Invalid scorecard repaint batch');
  for (const card of repaints) {
    if (!/^om_[a-zA-Z0-9]+$/.test(card?.messageId || '') || typeof card.content!=='string'
        || Buffer.byteLength(card.content)>30000 || JSON.parse(card.content)?.schema!=='2.0')
      throw new Error('Invalid scorecard repaint');
  }
  for (const card of repaints) {
    const result=await runtime.appClient.im.message.patch({path:{message_id:card.messageId},data:{content:card.content}});
    if (result?.code!==0) throw new Error('Scorecard repaint failed; durable receipt retained');
  }
}

