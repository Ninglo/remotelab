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
  if (pilot.direct) return 'Index 主动模式试点。本条明确交给你，必须答复。直接处理，发回原讨论。若是要求今天停止主动发言，在正文前的 feishu-response JSON 中加 "proactivityFeedback":"mute_today" 并简短确认。';
  return [
    'Index 主动模式试点。本条是旁听输入。只在这一次正常 Harness 回合里作决定，任选 silent、reply_now、verify_then_reply。最终在原有 feishu-response JSON 中写 proactivityAction。',
    '用放宽档：有实际增量即可简短参与。考虑相关旧讨论、决定、文档、现成结果或接手人，澄清一个会改变下一步的问题，或给长讨论做一次阶段性对齐。附本群成员有权访问的依据。核验后仍有价值才发。',
    '一般聊天、已有同等答复、无实际增量、尚缺可共享证据时用 silent，填 noTextReason 并省略正文。群内已有负责人时只补未覆盖的具体信息。',
    'reply_now 直接给简短正文。verify_then_reply 在同一次运行中只读核验，不发进度、单独消息、提问卡、表情，不执行写操作、开话题或发起任务。用同一个最终决定交付短正文；拿不到证据就 silent。正文最多 1200 字，不附文件。',
    '真人对 Index 的负面反馈用 proactivityFeedback: "negative"。明确要求今天停止 Index 主动发言用 "mute_today"。这类旁听输入应 silent。只把当事人的清楚指令当反馈，引用或讨论这些措辞不算。',
    '最终回执只包含同一讨论且同为旁听的输入 ID。明确 @ 你的独立输入须另行回答。',
  ].join('\n');
}
