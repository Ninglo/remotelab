import { projectWorkboards } from './workboard-state.mjs';

// The Harness owns the semantic decision. This text is stable; task data lives
// in a separate slot so completed snapshots are not repeated on every turn.
export const WORKBOARD_INSTRUCTIONS = [
  "The Harness decides whether a visible checklist helps track requested outcomes. Follow the requester’s display settings.",
  "Reuse the existing card for follow-ups. To create one, use `node \"$REMOTELAB_PROJECT_ROOT/cli.js\" assistant-message --source workboard_checklist --text <text> --progress-mode expanded|collapsed --compact --json`: one 目标： line and 2–5 [ ] title — acceptance lines, with actual newlines. Do not invent items or repeat a published list.",
  "Use `workboard show` and `workboard update` for existing items. Mark done only with acceptance evidence. Scope changes use assistant-message --workboard-file. See workboard --help.",
].join('\n\n');

export function workboardContext(history = []) {
  const tasks = projectWorkboards(history);
  const unfinished = tasks.filter(task => !['completed', 'cancelled'].includes(task.board.status)).slice(-3);
  const recent = tasks.filter(task => ['completed', 'cancelled'].includes(task.board.status)).slice(-3);
  return {
    activeTasks: unfinished.map(task => task.board),
    recentTasks: recent.map(({ board }) => ({ taskId: board.taskId, revision: board.revision,
      goal: board.goal, status: board.status })),
  };
}

export function workboardReadback(history = [], taskId = '') {
  const tasks = projectWorkboards(history);
  const task = taskId ? tasks.find(task => task.taskId === taskId || task.aliases?.includes(taskId)) : null;
  if (taskId && !task) {
    const error = new Error('Workboard task not found'); error.statusCode = 404; throw error;
  }
  const evidence = history.filter(event => ['tool_result', 'artifact', 'file_change', 'source_delivery'].includes(event.type))
    .slice(-12).map(event => ({ seq: event.seq, type: event.type,
      ...(typeof event.exitCode === 'number' ? { exitCode: event.exitCode } : {}),
      ...(event.type === 'source_delivery' ? { state: event.state, externalId: event.externalId } : {}),
      preview: String(event.output || event.content || event.filename || '').slice(0, 200) }));
  return { ...(task ? { task: task.board } : { tasks: tasks.map(({ board }) => ({
    taskId: board.taskId, revision: board.revision, goal: board.goal, status: board.status,
  })) }), evidence };
}
