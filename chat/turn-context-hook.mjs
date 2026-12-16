import { deliveryReviewPrompt } from './delivery-review.mjs';
import { buildGroupRoutingContext } from './group-routing.mjs';
import { buildLocalBridgePromptBlock } from './local-bridge-prompt.mjs';
import { buildSessionAgreementsPromptBlock } from './session-agreements.mjs';
import { buildSourceContextPrompt } from './source-context-prompt.mjs';
import { buildProjectMemoryPromptBlock } from './project-memory-runtime.mjs';
import { buildProjectWorkDirectoryPrompt } from './project-work-directory.mjs';
import { buildPersonMemoryPromptBlock } from './person-memory-context.mjs';
import { buildPersonalMemoryConversationParts } from './personal-memory-conversation.mjs';
import { buildSkillExtractionTrial } from './skill-extraction-trial.mjs';
import { experimentBackground } from './feature-experiment-context.mjs';
import { buildWebTopicDiscoveryPrompt } from './project-topic-context.mjs';
import { buildParallelWorkContext } from './parallel-work-policy.mjs';

function buildFeishuLogPromptBlock(sourceContext) {
  const target = sourceContext?.connector === 'feishu' ? sourceContext.feishuLog : null;
  if (!target || !/^[a-zA-Z0-9_-]{1,128}$/.test(target.sessionId || '')) return '';
  const sessionId = target.sessionId;
  const runId = /^run_[a-zA-Z0-9_-]+$/.test(target.runId || '') ? target.runId : '';
  const path = `/api/sessions/${sessionId}/langsmith?format=json${runId ? `&runId=${runId}` : ''}`;
  return [
    'This turn is a Feishu /log diagnostic in the existing Session. The connector fixed the target before this turn was submitted.',
    `Target Session: ${sessionId}. Prior Run: ${runId || 'none recorded'}. The current /log Run is not the target.`,
    `Follow the user's question verbatim. Verify any LangSmith link and upload status with the read-only GET ${path} endpoint before presenting it.`,
    runId ? `For local Run state, use the read-only GET /api/runs/${runId} endpoint if needed.` : 'If there is no prior Run, say so clearly.',
    'If the LangSmith response does not map the target Run, label any available link as a Session trace rather than that Run. Explain the relevant viewing or debugging steps. Do not upload traces or change configuration as part of /log.',
  ].join('\n');
}

export async function buildTurnContextHook(session = {}, { partTimings, sourceContext, requestId, personId, identityId, query = '', experimentInput = {}, pilotInputReplyContract = false, messageRoutingPolicy, parallelWorkPolicy, separateProjectContext = false } = {}) {
  // Ordinary turns carry accepted source/state and small identity/project
  // pointers. The Harness chooses explicit work/memory reads for its task;
  // only an explicitly enrolled experiment may restore automatic background.
  // Fixed-size wall times; concurrent contributors overlap. No content or extra I/O.
  const timed = async (key, read) => {
    const start = performance.now();
    try { return await read(); } finally { if (partTimings) partTimings[key] = Math.round(performance.now() - start); }
  };
  const independent = Boolean(session.comparisonBranch);
  const sections = await Promise.allSettled([
    timed('project', () => buildProjectMemoryPromptBlock(session, sourceContext)),
    timed('groupRouting', () => independent ? '' : buildGroupRoutingContext(session, sourceContext, { inputReplyContract: pilotInputReplyContract, messageRoutingPolicy })),
    timed('directory', () => independent ? '' : buildProjectWorkDirectoryPrompt(session, sourceContext)),
  ]);
  const [project, groupRouting, directory] = sections.map((result, index) => result.status === 'fulfilled'
    ? result.value : 'Context source unavailable: ' + JSON.stringify({ kind: ['project', 'group-routing', 'project-directory'][index], reason: result.reason.message }));
  const personalMemory = !experimentInput.automated
    ? await timed('personalMemory', () => buildPersonalMemoryConversationParts({ personId, identityId, sourceContext, sessionId: session.id }))
    : { rules: '', feedback: '' };
  const skillExtraction = await timed('skillTrial', () => buildSkillExtractionTrial({ personId, identityId, sourceContext,
    automated: experimentInput.automated }));
  const sectionsBeforeProject = [
    independent ? '这是独立回答话题。仅根据本话题和允许使用的共同资料独立作答，不读取、检索或转发本次比较的其他对话或总结。首轮只给出自己的回答或方案，不执行外部写入，不另开话题。后续仅接续本话题，除非用户明确提供其他材料。' : '',
    buildLocalBridgePromptBlock(session),
    buildSessionAgreementsPromptBlock(session?.activeAgreements || []),
    buildFeishuLogPromptBlock(sourceContext),
    buildSourceContextPrompt(sourceContext, requestId),
    buildPersonMemoryPromptBlock({ personId, identityId }),
    ...(!separateProjectContext ? [personalMemory.rules] : []),
    ...(!separateProjectContext ? [skillExtraction] : []),
    personalMemory.feedback,
  ];
  const [parallelWork, topicDiscovery, background, deliveryReview] = await Promise.all([
    !experimentInput.automated ? timed('parallelWork', () => independent ? '' : buildParallelWorkContext(session, sourceContext, { messageRoutingPolicy, parallelWorkPolicy })) : '',
    timed('topicDiscovery', () => independent ? '' : buildWebTopicDiscoveryPrompt(session, { sourceContext: experimentInput.baselineSourceContext || sourceContext,
      automated: experimentInput.automated })),
    timed('experimentBackground', () => independent ? '' : experimentBackground(session, { ...experimentInput, sourceContext, requestId, personId, identityId, query })),
    timed('deliveryReview', () => deliveryReviewPrompt(session, sourceContext)),
  ]);
  const sectionsAfterProject = [topicDiscovery, background, deliveryReview];
  const render = parts => parts.map(section => String(section || '').trim()).filter(Boolean).join('\n\n');
  // Keep the public text-only reader compatible. The input assembler can put
  // the complete project block in the existing acknowledged/recoverable slots.
  return separateProjectContext
    ? { project, directory, personalMemory: personalMemory.rules, skillExtraction,
      parallelWork, groupRouting, text: render([...sectionsBeforeProject, ...sectionsAfterProject]) }
    : render([...sectionsBeforeProject, project, directory, parallelWork, topicDiscovery, background, groupRouting, deliveryReview]);
}
