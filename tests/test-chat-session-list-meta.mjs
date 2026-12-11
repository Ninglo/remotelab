#!/usr/bin/env node
import assert from 'assert/strict';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import vm from 'vm';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(__dirname);
const sessionSurfaceUiSource = readFileSync(join(repoRoot, 'static', 'chat', 'session-surface-ui.js'), 'utf8');
const sidebarCssSource = readFileSync(join(repoRoot, 'static', 'chat', 'chat-sidebar.css'), 'utf8');

function extractFunctionSource(source, functionName) {
  const marker = `function ${functionName}`;
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `${functionName} should exist`);
  const paramsStart = source.indexOf('(', start);
  assert.notEqual(paramsStart, -1, `${functionName} should have parameters`);
  let paramsDepth = 0;
  let braceStart = -1;
  for (let index = paramsStart; index < source.length; index += 1) {
    const char = source[index];
    if (char === '(') paramsDepth += 1;
    if (char === ')') {
      paramsDepth -= 1;
      if (paramsDepth === 0) {
        braceStart = source.indexOf('{', index);
        break;
      }
    }
  }
  assert.notEqual(braceStart, -1, `${functionName} should have a body`);
  let depth = 0;
  for (let index = braceStart; index < source.length; index += 1) {
    const char = source[index];
    if (char === '{') depth += 1;
    if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, index + 1);
      }
    }
  }
  throw new Error(`Unable to extract ${functionName}`);
}

const renderSessionMessageCountSource = extractFunctionSource(sessionSurfaceUiSource, 'renderSessionMessageCount');
const buildSessionMetaPartsSource = extractFunctionSource(sessionSurfaceUiSource, 'buildSessionMetaParts');
const getSessionRowStatusInfoSource = extractFunctionSource(sessionSurfaceUiSource, 'getSessionRowStatusInfo');
const renderSessionStatusIndicatorSource = extractFunctionSource(sessionSurfaceUiSource, 'renderSessionStatusIndicator');

const context = {
  console,
  t(key, vars = {}) {
    if (key === 'session.messagesTitle') return 'Messages in this session';
    if (key === 'session.scope.source') return 'Session source';
    if (key === 'sidebar.filter.source.feishu') return 'Feishu';
    if (key === 'session.messages') return `${vars.count} msg${vars.suffix || ''}`;
    if (key === 'session.rowStatus.review') return 'review';
    return key;
  },
  esc(value) {
    return String(value || '');
  },


};
context.globalThis = context;
context.window = context;
context.remotelabT = context.t;
vm.runInNewContext(readFileSync(join(repoRoot, 'static/chat/session-state-model.js'), 'utf8'), context);
vm.runInNewContext(
  `${renderSessionMessageCountSource}\n${extractFunctionSource(sessionSurfaceUiSource, 'getSidebarSessionSourceKind')}\n${extractFunctionSource(sessionSurfaceUiSource, 'renderSessionSourceBadge')}\n${buildSessionMetaPartsSource}\n${getSessionRowStatusInfoSource}\n${renderSessionStatusIndicatorSource}\nglobalThis.renderSessionMessageCount = renderSessionMessageCount;\nglobalThis.buildSessionMetaParts = buildSessionMetaParts;\nglobalThis.getSessionRowStatusInfo = getSessionRowStatusInfo;\nglobalThis.renderSessionStatusIndicator = renderSessionStatusIndicator;`,
  context,
  { filename: 'static/chat/session-surface-ui.js' },
);

assert.equal(
  context.renderSessionMessageCount({ messageCount: 5, activeMessageCount: 2 }),
  '<span class="session-item-count" title="Messages in this session">(5)</span>',
  'session list should show the full session message count, not the active-context count',
);

const parts = context.buildSessionMetaParts({ messageCount: 5, sourceId: 'feishu' });
assert.equal(
  JSON.stringify(parts),
  JSON.stringify([
    '<span class="session-source-badge" title="Session source">Feishu</span>',
    '<span class="session-item-count" title="Messages in this session">(5)</span>',
  ]),
  'session list metadata shows origin alongside the compact message count',
);
const unread = { lastAssistantMessageAt: '2026-12-11T06:00:00Z' };
assert.equal(
  context.getSessionRowStatusInfo({ ...unread, activity: { run: { state: 'running' } } }).key,
  'running',
  'running takes precedence over an old review badge',
);
assert.equal(
  context.getSessionRowStatusInfo({ activity: { run: { state: 'queued' } } }),
  null,
  'queued and other transient states should not add decorative row dots',
);
for (const workflowState of ['done', 'waiting_user', '']) {
  assert.equal(context.getSessionRowStatusInfo({ ...unread, workflowState }).label, 'review',
    'unread results show review independently of workflow classification');
}
assert.equal(
  context.getSessionRowStatusInfo({ workflowState: 'done' }),
  null,
  'reviewed completed work should not render a dot',
);

assert.equal(
  context.renderSessionStatusIndicator({
    key: 'running',
    label: 'running',
    className: 'status-running',
    title: 'Currently running',
  }),
  '<span class="session-row-status status-running" title="Currently running"><span class="session-status-dot" aria-hidden="true"></span>running</span>',
  'running sessions should pair the pulsing dot with a visible text label',
);

assert.equal(
  context.renderSessionStatusIndicator({
    key: 'unread',
    label: 'review',
    className: 'status-unread',
    title: 'New result',
  }),
  '<span class="session-row-status status-unread" title="New result"><span class="session-status-dot" aria-hidden="true"></span>review</span>',
  'sessions with unchecked results should pair the attention dot with a visible text label',
);

assert.match(
  sidebarCssSource,
  /\.session-row-status\.status-unread\s*\{[\s\S]*?var\(--warning\)[\s\S]*?\}/,
  'the review badge should use the warning color so it stays distinct from green running state in the Amber theme',
);
assert.match(
  sidebarCssSource,
  /\.session-row-status\.status-unread \.session-status-dot\s*\{\s*background:\s*var\(--warning\)/,
  'the review dot should use the same warning color as its label',
);

console.log('test-chat-session-list-meta: ok');
