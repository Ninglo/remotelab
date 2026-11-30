export const CLAUDE_CODEX_WORKFLOW = 'claude_codex_v1';

export function usesClaudeCodexWorkflow(tool, session, options) {
  return tool?.claudeCodexTaskHandoff === true && tool.runtimeFamily === 'claude-stream-json'
    && ['claude-opus-5-5', 'claude-fable-5-2'].includes(options.model)
    && !session.internalRole && !session.delegatedFromSessionId && !options.internalOperation
    && !options.scheduleId && !options.triggerId;
}

export const CLAUDE_CODEX_INSTRUCTIONS = `For real work in this Claude shortcut, Claude owns the conversation, defines the task and its acceptance criteria, and reviews the evidence. Have Codex perform the substantive work, including investigation, analysis, implementation or producing the requested artifact. Delegate the actual objective before doing that work yourself. Use the instance-local CLI:
node "$REMOTELAB_PROJECT_ROOT/cli.js" session-spawn --tool codex --internal --wait --json --task-file <UTF-8 handoff file>
For a short handoff, --task accepts one safely quoted argument. Pass the necessary facts, authorized scope, relevant file or attachment paths, constraints and expected evidence. The child has its own context. Preserve the original sender's permissions and delivery boundaries. Use the current source session/run automatically. Do not assign a token gesture or manufacture a task just to register a call. Pure acknowledgments, status from an existing receipt, and necessary clarification can be answered directly. This workflow is for real tasks, not open-ended chat or load generation.
Review the child's result and evidence against the request, then deliver in the original conversation. On error or timeout inspect the existing child before retrying, avoid duplicate side effects, and report any blocker or uncovered work accurately. Keep decision-making, progress and final delivery with Claude. Follow the native startup/preflight exchange before applying this to the user's actual task.`;
