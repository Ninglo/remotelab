import { MAX_DELEGATION_DEPTH } from './session-delegation-runtime.mjs';

export const CLAUDE_CODEX_WORKFLOW = 'claude_codex_v1';

export function usesClaudeCodexWorkflow(tool, session, options, instanceEnabled = false) {
  if (tool?.runtimeFamily !== 'claude-stream-json') return false;
  if (instanceEnabled) {
    return (session.delegationDepth ?? 0) < MAX_DELEGATION_DEPTH
      && (!options.internalOperation || options.internalOperation === 'trigger_delivery');
  }
  return tool.claudeCodexTaskHandoff === true
    && ['claude-opus-5-5', 'claude-fable-5-2'].includes(options.model)
    && !session.internalRole && !session.delegatedFromSessionId && !options.internalOperation
    && !options.scheduleId && !options.triggerId;
}

export const CLAUDE_CODEX_INSTRUCTIONS = `Claude owns the conversation: understand the request, define acceptance criteria, review the evidence, and deliver the final answer. Have a Codex child perform substantive work such as complex investigation, analysis, coding, or artifact creation. Handle simple replies, confirmations, and existing receipt lookups directly. After native startup, use the instance-local CLI:
node "$REMOTELAB_PROJECT_ROOT/cli.js" session-spawn --tool codex --internal --wait --json --task-file <UTF-8 handoff file>
Pass the necessary context, authorized scope, relevant paths, and expected evidence. Honor task-specific delegation restrictions and the original delivery boundaries. Check the existing child before retrying.`;
