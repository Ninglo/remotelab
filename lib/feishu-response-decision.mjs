import { FEISHU_OUTCOME_REACTIONS, parseFeishuReactionDirective } from './feishu-reaction-directive.mjs';
import { stripHiddenBlocks } from './reply-selection.mjs';

// One model-authored decision accompanies the answer. The transport validates
// structure; it never infers which questions the prose answers.
export function readFeishuResponseDecision(value) {
  let text = String(value || '').trim();
  const decision = { specified: false, text };
  const canonical = /^<private>\s*feishu-response:([\s\S]*?)<\/private>/.exec(text);
  if (canonical) {
    decision.specified = true;
    text = text.slice(canonical[0].length).trim();
    try {
      const fields = JSON.parse(canonical[1]);
      validateFeishuResponseFields(fields);
      Object.assign(decision, fields);
    } catch (error) { decision.error = error.message; }
  } else {
    // Read old accepted turns through an adapter, including either prefix order.
    for (let i = 0; i < 2; i++) {
      const placement = /^<private>\s*feishu-reply:(inline|thread)\s*<\/private>/.exec(text);
      if (placement) { decision.replyMode = placement[1]; text = text.slice(placement[0].length).trim(); continue; }
      const reaction = parseFeishuReactionDirective(text);
      if (!reaction) break;
      if (reaction.invalid) decision.invalidReaction = true;
      else decision.reaction = reaction.emojiType;
      text = reaction.text;
    }
  }
  return { ...decision, text: stripHiddenBlocks(text) };
}

export function validateFeishuResponseFields(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('Response decision must be an object');
  for (const key of Object.keys(fields)) {
    if (!['replyMode', 'requestIds', 'reaction', 'noTextReason', 'participationReason', 'proactivityAction', 'proactivityFeedback'].includes(key)) throw new Error(`Unknown response decision field: ${key}`);
  }
  if (fields.proactivityAction !== undefined && !['silent', 'reply_now', 'verify_then_reply'].includes(fields.proactivityAction)) throw new Error('Invalid proactivity action');
  if (fields.proactivityFeedback !== undefined && !['negative', 'mute_today'].includes(fields.proactivityFeedback)) throw new Error('Invalid proactivity feedback');
  if (fields.replyMode !== undefined && !['inline', 'thread'].includes(fields.replyMode)) throw new Error('replyMode must be inline or thread');
  if (fields.requestIds !== undefined && (!Array.isArray(fields.requestIds) || !fields.requestIds.length
      || fields.requestIds.some(id => typeof id !== 'string' || !id.trim())
      || new Set(fields.requestIds).size !== fields.requestIds.length)) throw new Error('Select distinct non-empty input IDs');
  if (fields.reaction !== undefined && fields.reaction !== null && !FEISHU_OUTCOME_REACTIONS.includes(fields.reaction)) throw new Error('Invalid Feishu reaction');
  if (fields.participationReason !== undefined && (typeof fields.participationReason !== 'string'
      || !fields.participationReason.trim() || fields.participationReason.length > 600)) throw new Error('Provide a brief participationReason');
  if (fields.noTextReason !== undefined && (typeof fields.noTextReason !== 'string'
      || !fields.noTextReason.trim() || fields.noTextReason.length > 600)) throw new Error('Provide a reason no text is needed');
}

export function normalizeFeishuResponsePayload(payload = {}, rawText = payload.text) {
  const decision = readFeishuResponseDecision(rawText);
  if (decision.error) throw new Error(decision.error);
  const text = rawText === payload.text ? decision.text : stripHiddenBlocks(payload.text);
  if (decision.noTextReason && (text || payload.attachments?.length)) throw new Error('Select content or a no-text decision');
  return { ...payload, text,
    ...(decision.reaction !== undefined ? { reaction: decision.reaction, reactionStage: 2 } : {}),
    ...(decision.invalidReaction ? { invalidReactionDirective: true } : {}),
  };
}

// Used by the group prompt and the execution prompt, rather than maintaining
// separate instructions for native finals and the work-reply tool.
export function buildFeishuResponseDecisionPrompt({ topicGroup = false } = {}) {
  return [
    "The main Session makes one response decision:",
    topicGroup ? "1. In this topic group, every human message is addressed to the Agent and needs a reply. Use normal conversation/steer; no participation gate." : "1. Decide from the full conversation: answer directed questions/requests and deliver undertaken work; join human discussion when useful, otherwise stay silent. Quick feedback never gates or accepts work.",
    "2. Combine pending questions, additions and corrections when useful, even across subjects. Do not wait to batch, repeat delivered answers/work, or delay an urgent independent answer.",
    "3. Existing topics continue their bound Session, including corrections, added work and follow-ups after completion or restart; no new @ mention is required. On the group mainline, answer locally with inline unless the user requests a separate topic or the work needs its own durable context and follow-up. Tool use, message length and execution time alone do not require a new Session. When creating a topic, follow the current input's creation contract (work route mode:new when provided); preserve the original input and attachments, and let the target Session own execution and replies. A replyMode marker alone never creates a Session. Simple inline answers contain only the answer, no opening or phase heading.",
    'Before visible text: <private>feishu-response:{"replyMode":"thread"}</private> (inline|thread). Final requestIds names only accepted inputs answered together; omit for one root. A deliberate silent final uses noTextReason and no prose. When joining human discussion, participationReason briefly explains value and interruption cost.',
    "Optional reaction: allowed ID, omit to retain, null to withdraw. Your choice takes precedence over a late quick reaction. Get means received; completion needs evidence. The final commits answer, reaction and input receipts; do not register it again with work reply.",
  ].join('\n\n');
}

export const FEISHU_RESPONSE_DECISION_PROMPT = buildFeishuResponseDecisionPrompt();

// Response ownership is transport protocol, independent of personal routing
// experiments. Retain old accepted pilot records through the compatibility arm.
export function hasFeishuInputReplyContract(record) {
  return record?.options?.sourceContext?.feishuResponseProtocolVersion === 1
    || (record?.options?.routingPilotMainline === true && record.options.routingPilotMainlineProtocol === 2);
}


export function feishuProactivityPrompt(pilot) {
  if (!pilot) return '';
  const source = '读群记录用该条自己的原消息 ID，回复指向的 ID 属于被回复的上一条。转发、卡片或附件的占位不算原文。只用本群可见的材料，不在正文暴露内部 ID。';
  if (pilot.direct) return [
    source,
    '本条明确交给你，必须答复。查证只围绕会改变答案的事实，结果不全时说清缺口，不反复换词搜索。先给核实的结果，再说对当前决定的影响。群内查事实只答所问，优先三句话说清，保留关键条件，查到直接证据就收住。区分事实、建议和未确认的说法。要求今天停止主动发言时在 feishu-response JSON 中加 "proactivityFeedback":"mute_today" 并简短确认。',
    '替讨论落待办、写结论或汇总前，先用可用的飞书只读入口核对原讨论从点名到交付前的最新几条，尤其留意补充、反对意见和谁来决定。同一次交付只回看一次。只把同一事项的变化带入原交付，不扩大授权，不把其他人的建议写成定论。查不到时说明覆盖到哪条。如果这项待办源于具体失败案例，可附一条能用原例验证改进的建议，清楚标成建议，不添加新任务。无需为此等待或另发跟进。',
  ].join('\n');
  return [
    source,
    '本条是讨论群旁听。默认安静，问号、观点、附件和成员之间的追问都不等于请你解答。先看大家正要作什么决定，前面人和你已经说过什么。有人已点名交办的同一件事，把后续补充留给那次交付，不独立追发。大家正在各自提想法、回应彼此或已有人在接时，直接 silent，不要为了凑一句话搜资料。',
    '先等一个明确的缺口。有人刚提出办法、描述现状或分享案例时，先让人把话说完，直接 silent。只有大家明确卡在一个事实、质疑方案能否解决问题、提出实质取舍，或正依据错误事实行动，才考虑查证。先想清楚用哪个原件能区分哪些解释，查到什么会改变下一步。说不清就不查。旁听只做一次有明确目标的只读查询，优先查原件，没查到就停，不换词追搜，不查最新消息，发送前由系统检查。检索相似话题、重复常识、复述共识、泛泛建议或再列一套验收清单，都不值得打断。',
    '若能指出一个大家尚未用到的确切事实，并说明它会改变哪一步，可插一句。有人明确说难以判断、难以选择时，可以从原案例提出区分两种解释的试法，说明结果分别意味着什么。同一件事看上下文中 Index 实际说过什么，用过的例子和结论不换个角度重说。每段讨论原则上只主动补一次，只有新的关键纠错或阻塞才例外。以群里实际送达的内容为准，未发送的草稿不算共同历史。',
    '最终只作一次决定，在 feishu-response JSON 中写 proactivityAction。缺证据、时机已过、有人已回答、只是想附和时用 silent 并填 noTextReason，不写正文。有核实依据才用 verify_then_reply，并在 participationReason 简述新增事实和为什么值得打断。正文一两句话，尽量 120 字以内，带本群可核对的出处。不要开场、进度、表情、附件、写入、开话题或派任务。',
    '真人对 Index 的负面反馈用 proactivityFeedback: "negative"。明确要求今天停止 Index 主动发言用 "mute_today"。这类旁听输入应 silent。只把当事人的清楚指令当反馈，引用或讨论这些措辞不算。',
    '最终回执只包含同一讨论且同为旁听的输入 ID。明确 @ 你的独立输入须另行回答。',
  ].join('\n');
}
