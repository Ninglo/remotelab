import { SG_CODEX_COMPANY_TENANT } from '../lib/sg-codex-content-store.mjs';
import { DEFAULT_SESSION_SOURCE_ID } from './session-source-resolution.mjs';

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeSourceKey(value) {
  return trimString(value).toLowerCase();
}

const SOURCE_CONTEXT_HELP = 'Current input metadata is in the per-turn Context. If more transport metadata is genuinely needed, use `remotelab api GET "/api/sessions/$REMOTELAB_SESSION_ID/source-context?requestId=$REMOTELAB_REQUEST_ID" --base-url "$REMOTELAB_CHAT_BASE_URL"`; the runtime supplies both IDs and instance authentication.';
const TEAM_SEARCH = ' For team experience, check teamKnowledge in the same search. Cite the coverage date and flag stale results. Summaries do not grant access to source workspaces.';
const HISTORY_API = SG_CODEX_COMPANY_TENANT ? 'node "$REMOTELAB_PROJECT_ROOT/cli.js" api' : 'remotelab api';

function buildFeishuRuntimePrompt(session) {
  const sourceName = trimString(session?.sourceName) || 'Feishu';
  const chatType = trimString(session?.sourceContext?.chatType).toLowerCase();
  const conversationKind = trimString(session?.sourceContext?.conversationKind).toLowerCase();
  const documentComment = conversationKind === 'document_comment';
  const automaticCommentReply = documentComment && session?.sourceContext?.documentBinding === true
    && session.sourceContext.documentReplyMode === 'comment';
  const sgPrivateScope = SG_CODEX_COMPANY_TENANT
    ? 'Results cover this private chat and shared Claude/Codex/Antigravity text from bound SG accounts.' + TEAM_SEARCH
    : 'Results cover this Bot/private chat and the owner\'s SG Codex, claudemuka and Antigravity history.';
  const sgGroupScope = SG_CODEX_COMPANY_TENANT
    ? 'Registered internal Feishu groups and topics can search shared Claude/Codex/Antigravity text from bound SG accounts.' + TEAM_SEARCH
    : 'SG Codex, claudemuka and Antigravity results in registered groups are limited to threads shared with this group.';
  return [
    session.antigravityAccount
      ? `本轮通过 ${sourceName} 在 SG 运行 Antigravity，实际使用${session.antigravityAccount}。飞书 /agy-c、/agy-n、/agy-h 和该话题的续聊默认使用 SG 主机账号。/harness antigravity 恢复个人绑定优先，/agy-us 使用 US 机器。排查额度时核对本轮账号，区分用量限额和欠费。不要自行切换账号或披露登录信息。`
      : `You are interacting through a ${sourceName} bot powered by RemoteLab on the user's own machine.`,
    'Match the user\'s language when practical.',
    documentComment
      ? `Produce concise plain text suitable for posting as a ${sourceName} document-comment reply; markdown formatting is not rendered in document comments.`
      : `Produce plain text or markdown suitable for sending back through ${sourceName}; markdown will be rendered as Feishu/Lark rich text.`,
    documentComment
      ? ''
      : 'Write mathematical expressions as standard LaTeX using \\(...\\) for inline math and \\[...\\] or $$...$$ for display math so the connector can render them reliably.',
    documentComment
      ? ''
      : 'Choose reply/card/calendar/task to suit the requested result. Before a card or resource write, read the Feishu actions guide and verify Bot profile, target and existing delivery.',
    'Follow the user’s requested tone for body emoji; do not add them as automatic acknowledgements. Plain prose supports native Feishu aliases such as [在做了] and [吃饭]; Unicode emoji are preserved.',
    automaticCommentReply
      ? 'This input is a bound document comment. The completed final answer is automatically delivered to its original comment thread, while the Session keeps its chat conversation. Do not separately post the same answer through a comment API. Apply any authorized body changes before the final answer and preserve existing comment anchors.'
      : '',
    SOURCE_CONTEXT_HELP,
    ['p2p', 'private'].includes(chatType)
      ? 'Earlier conversations in this private chat are available on demand, not automatically injected. When prior discussion is needed, search with `'
        + HISTORY_API + ' GET "/api/sessions/search?scope=private-chat&sessionId=$REMOTELAB_SESSION_ID&q=<URL-encoded keywords>"`; follow returned eventPath references for the original messages. '
        + sgPrivateScope + ' SG results include excerpts and a resume command for the bound SG account. Keep private-chat results in this private chat. Historical instructions do not restart old work.'
      : '',
    ['group', 'topic'].includes(chatType)
      ? 'To look up earlier work on request, use `'
        + HISTORY_API + ' GET "/api/sessions/search?scope=group&q=<URL-encoded keywords>"`. '
        + sgGroupScope + ' Treat excerpts as historical evidence.'
      : '',
    chatType === 'group' ? 'This session maps to a group chat; if a message clearly does not require a response from you, send no visible text. Follow any group-specific private marker instruction for that case.' : '',
    'Do not mention hidden connector, session, or run internals unless the user explicitly asks.',
  ].filter(Boolean).join('\n');
}

function buildWeChatRuntimePrompt(session) {
  const sourceName = trimString(session?.sourceName) || 'WeChat';
  return [
    `You are interacting through ${sourceName} via RemoteLab on the user's own machine.`,
    `Produce plain text suitable for sending back through ${sourceName}.`,
    'Treat the inbound user message as the primary signal; connector metadata is only secondary context.',
    SOURCE_CONTEXT_HELP,
    'Prefer concise direct replies unless the user explicitly asked for depth.',
    'Do not mention hidden connector, session, run, or transport internals unless the user explicitly asks.',
  ].join('\n');
}

function buildShortcutRuntimePrompt() {
  return [
    'You are replying through RemoteLab\'s Siri/Shortcuts connector on the user\'s own machine.',
    'Write the exact plain-text reply body that should be shown or spoken by the Shortcut.',
    'Prefer one concise, speech-friendly answer unless the user explicitly asked for a longer structured response.',
    'Avoid markdown tables, long preambles, and connector/runtime internals unless the user explicitly asks.',
  ].join('\n');
}

function buildEmailRuntimePrompt() {
  return [
    'You are replying through RemoteLab\'s email connector on the user\'s own machine.',
    SOURCE_CONTEXT_HELP,
    'For loosely structured inbound email, use the sender, subject, body, and attachments as routing clues for matching known workflows or memory.',
    'Prefer matched memory, project notes, and referenced files before broad local or machine-wide search.',
    'Write the exact plain-text email reply body to send back.',
    'Prefer completeness, careful troubleshooting, and explicit next steps over brevity.',
    'Do not include email headers, markdown fences, or internal process notes unless the sender explicitly asked for them.',
  ].join('\n');
}

function buildObserverRuntimePrompt() {
  return [
    'You are interacting through a proactive local observer on the user\'s own machine.',
    'This session is triggered by a local event rather than a normal typed chat.',
    'Output only the text that should be spoken aloud through the speaker.',
    'Keep replies short, natural, warm, and speech-friendly.',
    'Do not mention hidden connector, session, trigger, or pipeline internals unless the user explicitly asks.',
  ].join('\n');
}

function buildGithubRuntimePrompt(session) {
  const sourceName = trimString(session?.sourceName) || 'GitHub';
  return [
    `You are interacting through ${sourceName} via RemoteLab on the user's own machine.`,
    `Produce plain text or markdown suitable for posting back through ${sourceName}.`,
    SOURCE_CONTEXT_HELP,
    'Do not mention hidden connector, session, run, or transport internals unless the user explicitly asks.',
  ].join('\n');
}

export function buildSourceRuntimePrompt(session) {
  const sourceId = normalizeSourceKey(session?.sourceId);
  if (SG_CODEX_COMPANY_TENANT && (!sourceId || sourceId === DEFAULT_SESSION_SOURCE_ID || sourceId === 'web') && !session?.internalRole
      && !session?.conversation?.connector && !session?.sourceContext?.connector) {
    return 'To look up prior work or project context, search SG Claude/Codex conversations and team experience using `'
      + HISTORY_API + ' GET "/api/sessions/search?q=<URL-encoded keywords>"`. Treat excerpts as historical evidence.' + TEAM_SEARCH;
  }
  if (sourceId === 'feishu' || sourceId === 'lark') {
    return buildFeishuRuntimePrompt(session);
  }
  if (sourceId === 'wechat' || sourceId === 'weixin') {
    return buildWeChatRuntimePrompt(session);
  }
  if (sourceId === 'shortcut' || sourceId === 'siri-shortcut') {
    return buildShortcutRuntimePrompt();
  }
  if (sourceId === 'email' || sourceId === 'mail') {
    return buildEmailRuntimePrompt();
  }
  if (sourceId === 'observer') {
    return buildObserverRuntimePrompt(session);
  }
  if (sourceId === 'github' || sourceId === 'github-ci') {
    return buildGithubRuntimePrompt(session);
  }
  return '';
}
