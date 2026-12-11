#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const catalog = readFileSync(join(root, 'static/chat/bootstrap-session-catalog.js'), 'utf8');
const list = readFileSync(join(root, 'static/chat/session-list-ui.js'), 'utf8');
const template = readFileSync(join(root, 'templates/chat.html'), 'utf8');

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} exists`);
  const paramsStart = source.indexOf('(', start);
  let paramsDepth = 0;
  let bodyStart = -1;
  for (let index = paramsStart; index < source.length; index += 1) {
    if (source[index] === '(') paramsDepth += 1;
    if (source[index] === ')' && --paramsDepth === 0) {
      bodyStart = source.indexOf('{', index);
      break;
    }
  }
  assert.notEqual(bodyStart, -1, `${name} has a body`);
  let depth = 0;
  for (let index = bodyStart; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}' && --depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`Cannot extract ${name}`);
}

assert.match(template, /id="personFilterSelect"/);
for (const id of ['groupChatsNavBtn', 'backToMineNavBtn', 'headerReturnToMineBtn', 'sourceFilterSelect', 'sidebarSpaceSwitcher']) {
  assert.doesNotMatch(template, new RegExp(`id="${id}"`));
}
assert.doesNotMatch(extractFunction(list, 'renderGroupFeedSection'), /groupReadOnly/);

const personal = { id: 'mine', initiatedByIdentityId: 'identity_mine' };
const other = { id: 'other', initiatedByIdentityId: 'identity_other' };
const group = { id: 'group', initiatedByIdentityId: 'identity_system', groupFeed: true };
const active = [group, personal, other];
let scope = 'person_mine';
let current = personal;
let attached = personal.id;
const rendered = [];
const personFilterSelect = { value: 'person_mine', children: [], replaceChildren(...entries) { this.children = entries; } };
const context = vm.createContext({
  GROUP_FEED_FILTER_VALUE: '__group_feed__',
  FILTER_ALL_VALUE: '__all__',
  PERSON_FILTER_UNASSIGNED_VALUE: '__unassigned__',
  ACTIVE_PERSON_FILTER_STORAGE_KEY: 'person-filter',
  activeSessionSpace: '__all__',
  currentPerson: { id: 'person_mine' },
  currentSessionId: attached,
  personFilterSelect,
  document: { activeElement: null, getElementById: () => null, createElement: () => ({ value: '', textContent: '' }) },
  sessionList: { innerHTML: '' },
  sessionSearchQuery: '',
  sessionSearchInput: { value: '' },
  sessionListRenderDepth: 0,
  sessionSidebarRenderRevision: 0,
  pendingSessionSidebarUpdates: new Map(),
  isDesktop: true,
  archivedSessionsLoaded: false,
  localStorage: { setItem() {} },
  getCurrentPersonFilter: () => scope,
  setChatActivePersonFilter: (value) => { scope = value; },
  getPeopleDirectory: () => [{ id: 'person_mine', name: 'Mine' }, { id: 'person_other', name: 'Other' }],
  t: (key) => key,
  syncSidebarFiltersVisibility() {},
  getSessionPersonId: (session) => session === personal ? 'person_mine'
    : session === other ? 'person_other' : '__unassigned__',
  getActiveSessions: () => active,
  getCurrentSession: () => current,
  getActiveSidebarTabValue: () => 'sessions',
  matchesSourceFilter: () => true,
  matchesSearchQuery: () => true,
  matchesSessionSpace: () => true,
  renderSourceFilterOptions() {},
  renderSessionSpaceSwitcher() {},
  sidebarTopicToolbar: { hidden: false, querySelectorAll: () => [] },
  topicSidebarLayout: 'list',
  getVisibleTopicOrganizer: () => null,
  filterTopicSidebarSessions: sessions => sessions,
  getVisiblePinnedSessions: () => [],
  getVisibleActiveSessions: () => scope === '__group_feed__' ? []
    : active.filter((session) => session.groupFeed !== true && (scope === '__all__'
      || (scope === 'person_mine' ? session === personal : session === other))),
  renderGroupFeedSection: (sessions) => rendered.push(['group', sessions.map((s) => s.id)]),
  renderFlatTopicList: (sessions) => rendered.push(['personal', sessions.map((s) => s.id)]),
  renderProjectsView: (sessions) => rendered.push(['automations', sessions.map((s) => s.id)]),
  renderArchivedSection: () => rendered.push(['archive']),
  refocusActiveSessionRenameInput() {},
  switchTab() {},
  attachSession: (id, session) => { attached = id; current = session; context.currentSessionId = id; },
  closeSidebarFn() {},
  showEmpty() {},
  renderHeaderSessionTitle() {},
  syncBrowserState() {},
  getLatestActiveSessionForCurrentFilters: () => active.find((session) => context.matchesCurrentFilters(session)) || null,
  setChatCurrentSession: (id) => { attached = id; current = null; context.currentSessionId = id; },
  resetAttachedSessionRenderState() {},
});

const names = [
  'getFilteredActiveSessions', 'matchesPersonFilter', 'matchesCurrentFilters',
  'getSessionCountForSourceFilter', 'getSessionCountForPersonFilter',
  'renderPersonFilterOptions', 'setPersonScope', 'commitPersonFilterSelection',
];
vm.runInContext([
  'let lastMineSessionId = null;',
  ...names.map((name) => extractFunction(catalog, name)),
  ...['isFreeTopicView', 'sessionListUsesFolders', 'syncSidebarTopicToolbar', 'renderSessionList'].map(name => extractFunction(list, name)),
].join('\n'), context);

assert.equal(vm.runInContext('getSessionCountForPersonFilter("person_mine")', context), 1);
assert.equal(vm.runInContext('getSessionCountForPersonFilter("__all__")', context), 2);
assert.equal(vm.runInContext('getSessionCountForPersonFilter("__unassigned__")', context), 0);
assert.equal(vm.runInContext('getSessionCountForSourceFilter("__all__")', context), 1);
assert.equal(vm.runInContext('matchesPersonFilter(getActiveSessions()[0])', context), false);
vm.runInContext('renderPersonFilterOptions()', context);
assert.deepEqual(personFilterSelect.children.map((option) => option.value),
  ['__all__', 'person_mine', 'person_other', '__group_feed__']);
vm.runInContext('renderSessionList()', context);
assert.deepEqual(rendered, [['personal', ['mine']], ['archive']]);
assert.equal(context.sidebarTopicToolbar.hidden, false);

rendered.length = 0;
personFilterSelect.value = '__group_feed__';
vm.runInContext('commitPersonFilterSelection()', context);
assert.equal(scope, '__group_feed__');
assert.equal(attached, 'group');
assert.deepEqual(rendered.at(-1), ['group', ['group']]);
assert.equal(context.sidebarTopicToolbar.hidden, true);
assert.equal(vm.runInContext('matchesPersonFilter(getActiveSessions()[0])', context), true);
assert.equal(vm.runInContext('matchesCurrentFilters(getActiveSessions()[1])', context), false);

personFilterSelect.value = 'person_mine';
vm.runInContext('commitPersonFilterSelection()', context);
assert.equal(scope, 'person_mine');
assert.equal(attached, 'mine');
assert.equal(context.sidebarTopicToolbar.hidden, false, 'returning to topics restores the layout switcher');
console.log('test-chat-group-feed-navigation: ok');

const automation = { id: 'automated-run', internalRole: 'scheduled_execution', sessionCollection: 'automations' };
active.unshift(automation);
scope = '__all__';
assert.equal(context.matchesCurrentFilters(automation), false);
assert.equal(context.getSessionCountForPersonFilter('__all__'), 2);
assert.equal(context.getSessionCountForPersonFilter('__automations__'), 1);
context.renderPersonFilterOptions();
assert.ok(personFilterSelect.children.some(option => option.value === '__automations__'));
scope = '__automations__';
assert.equal(context.matchesCurrentFilters(automation), true);
assert.equal(context.matchesCurrentFilters(personal), false);
assert.equal(context.matchesCurrentFilters(group), false);
context.sessions = [automation, {id:'evaluation',internalRole:'scheduled_execution'}, personal,
  { ...automation, id:'archived-auto', archived:true },
  { ...automation, id:'linked-run', automationHomeSessionId:'home' }];
vm.runInContext(['getActiveSessions', 'getArchivedSessions', 'getArchivedSessionSortTime'].map(name => extractFunction(catalog,name)).join('\n'), context);
assert.deepEqual(Array.from(context.getActiveSessions(), item => item.id), ['automated-run','mine']);
assert.deepEqual(Array.from(context.getArchivedSessions(), item => item.id), ['archived-auto']);
console.log('Automation collection separates ordinary, group, archived and unselected internal Sessions.');

const httpSource = readFileSync(join(root, 'static/chat/session-http.js'), 'utf8');
Object.assign(context, {
 getAttachedSessionRenderState: () => ({sessionId:automation.id,signature:'same'}),
 getComparableAttachedSessionStateSignature: () => 'same', syncForkButton() {}, syncShareButton() {},
});
vm.runInContext(extractFunction(httpSource,'applyAttachedSessionState'),context);
scope='__all__';
context.applyAttachedSessionState(automation.id, automation);
assert.equal(scope,'__automations__','direct URL hydration selects the collection without a prior attach');
