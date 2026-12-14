import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMeetingScopeChecker, unresolvedMeetingScope } from '../connectors/feishu/meeting-scope.mjs';
import { writeDurableJson } from '../lib/durable-records.mjs';

const root = await mkdtemp(join(tmpdir(), 'meeting-calendar-scope-'));
const uid = '12345678-abcd';
const id = '1234567890123456789';
const start = '1794924404';
const end = '1794927974';
const instance = `${uid}_1794924000`;
const master = `${uid}_0`;
const discovery = { meetingId: id, appId: 'cli_test', tenantKey: 'tenant', endedAt: end };
const runtime = { config: { storageDir: root } };
const target = { chatId: 'oc_source', cardMessageId: 'om_card' };
const required = ['ou_a', 'ou_b', 'ou_c'];
const policy = { appId: discovery.appId, tenantKey: discovery.tenantKey, scope: {
  mode: 'source_group_or_organizer', organizerOpenIds: ['ou_a'],
  calendarSource: { notBefore: '2026-11-16T00:00:00Z', targets: { [uid]: target }, requiredParticipantOpenIds: required },
} };
const roster = [{ id: 'ou_a', first_join_time: start }, { id: { open_id: 'ou_b' }, in_meeting_duration: '60' },
  { id: 'ou_c', first_join_time: start }];
const group = { type: 'chat', chat_id: target.chatId, rsvp_status: 'needs_action' };
let meeting, requests, eventStatus, cardChat, listError, pages, inGroup, duplicates, wrongInstance, denyInstanceView;
function reset() {
  meeting = { id, calendar_event_id: instance, owner: { id: 'ou_other' }, participants: roster, start_time: start };
  requests = []; eventStatus = 'confirmed'; cardChat = target.chatId; listError = null; inGroup = true;
  pages = [{ has_more: true, page_token: 'next', items: [] }, { has_more: false, items: [group] }];
  duplicates = false; wrongInstance = false; denyInstanceView = false;
}
const api = async ({ method, url, params }) => {
  assert.equal(method, 'GET');
  requests.push(url);
  if (url.includes('/vc/')) return { meeting };
  if (url.endsWith('/is_in_chat')) return { is_in_chat: inGroup };
  if (url.endsWith('/messages/om_card')) return { items: [{ message_id: 'om_card', chat_id: cardChat,
    msg_type: 'share_calendar_event', body: { content: JSON.stringify({ open_event_id: instance, open_calendar_id: 'shared' }) } }] };
  if (url.endsWith(`/shared/events/${instance}`)) return { event: { event_id: instance, organizer_calendar_id: 'organizer' } };
  if (url.endsWith(`/organizer/events/${master}`)) return { event: { event_id: master, recurrence: 'FREQ=WEEKLY' } };
  if (url.endsWith(`/organizer/events/${instance}`)) return { event: { event_id: wrongInstance ? `${uid}_1` : instance, status: eventStatus } };
  if (url.endsWith('/organizer/events/instance_view')) {
    if (denyInstanceView) throw Object.assign(Error('no calendar access_role'), { code: 191002 });
    assert.deepEqual(params, { start_time: start, end_time: end });
    const item = { event_id: instance, status: 'confirmed', start_time: { timestamp: start }, end_time: { timestamp: end } };
    return { items: duplicates ? [item, { ...item, event_id: `${uid}_1` }] : [item] };
  }
  if (url.endsWith(`/organizer/events/${master}/instances`)) {
    assert.equal(params.start_time, start);
    assert.equal(params.end_time, end);
    const item = { event_id: instance, status: 'confirmed', start_time: { timestamp: start }, end_time: { timestamp: end } };
    return { items: duplicates ? [item, { ...item, event_id: `${uid}_1` }] : [item], has_more: false };
  }
  if (url.endsWith(`/organizer/events/${instance}/attendees`)) {
    if (listError) throw Object.assign(Error('provider rejection'), { code: listError, logId: 'diagnostic' });
    return pages[params.page_token ? 1 : 0];
  }
  assert.fail(`Unexpected request: ${url}`);
};
const check = createMeetingScopeChecker(runtime, api, { cli: async () => assert.fail('Never use personal OAuth for calendar') });
const checkReason = async (reason, p = policy, d = discovery) => assert.equal((await check(p, d)).reason, reason);
try {
  reset();
  const allowed = await check(policy, discovery);
  assert.equal(allowed.reason, 'calendar_invited_source_group');
  assert.equal(allowed.calendarInstanceId, instance);
  assert.equal(requests.filter(url => url.endsWith('/attendees')).length, 2);
  reset(); meeting.calendar_event_id = master;
  await checkReason('calendar_invited_source_group');
  assert(requests.some(url => url.endsWith('/instance_view')));
  reset(); meeting.calendar_event_id = master; duplicates = true;
  await checkReason('calendar_instance_unverified');
  reset(); meeting.calendar_event_id = master;
  await writeDurableJson(join(root, 'meeting-observer', id + '.json'), { ...discovery, calendarEventId: instance });
  await checkReason('calendar_invited_source_group');
  assert(!requests.some(url => url.endsWith('/instance_view')));
  reset(); meeting.calendar_event_id = `${uid}_1794924001`;
  await checkReason('calendar_instance_unverified');
  reset(); meeting.participants = roster.slice(0, 2).concat({ id: 'ou_c', status: 4 });
  await checkReason('calendar_required_attendees_unverified');
  assert.equal(requests.length, 1);
  const any = structuredClone(policy);
  any.scope.calendarSource.participantMatch = 'any';
  for (const participant of roster) {
    reset(); meeting.participants = [participant];
    await checkReason('calendar_invited_source_group', any);
  }
  reset(); meeting.participants = [{ id: 'ou_a', status: 4 }, { id: 'ou_other', first_join_time: start }];
  await checkReason('calendar_required_attendees_unverified', any);
  assert.equal(requests.length, 1, 'no calendar access if none actually attended');
  reset(); inGroup = false;
  await checkReason('calendar_bot_not_in_source_group', any);
  reset(); any.scope.calendarSource.participantMatch = 'invalid';
  await checkReason('calendar_participation_unconfigured', any);
  const invited = structuredClone(policy);
  invited.scope.calendarSource.participantMatch = 'invitation';
  delete invited.scope.calendarSource.requiredParticipantOpenIds;
  reset(); meeting.participants = [];
  const invitation = await check(invited, discovery);
  assert.equal(invitation.reason, 'calendar_invited_source_group');
  assert.equal(invitation.evidence, 'exact_calendar_occurrence_group_invitation_and_bot_membership');
  reset(); pages = [{ has_more: false, items: [] }];
  await checkReason('calendar_source_group_not_invited', invited);
  reset(); inGroup = false;
  await checkReason('calendar_bot_not_in_source_group', invited);
  reset(); listError = 194001;
  invited.scope.calendarSource.targets[uid].confirmedBinding = { organizerCalendarId: 'organizer', sourceRef: 'feishu:om_decision' };
  await checkReason('calendar_invite_lookup_denied', invited);
  reset(); cardChat = 'oc_other';
  await checkReason('calendar_source_card_unverified');
  reset(); eventStatus = 'cancelled';
  await checkReason('calendar_instance_unverified');
  reset(); wrongInstance = true;
  await checkReason('calendar_instance_unverified');
  reset(); inGroup = false;
  await checkReason('calendar_bot_not_in_source_group');
  reset(); listError = 194001;
  const denied = await check(policy, discovery);
  assert.equal(denied.reason, 'calendar_invite_lookup_denied');
  assert.equal(denied.error.code, 194001);
  const p = structuredClone(policy);
  p.scope.calendarSource.targets[uid] = { chatId: target.chatId,
    confirmedBinding: { organizerCalendarId: 'organizer', sourceRef: 'feishu:om_decision' } };
  await checkReason('calendar_confirmed_source_binding', p);
  const seriesPolicy = structuredClone(invited);
  seriesPolicy.scope.calendarSource.targets[uid] = { chatId: target.chatId, participantMatch: 'series',
    confirmedBinding: { organizerCalendarId: 'organizer', sourceRef: 'feishu:om_series' } };
  await rm(join(root, 'meeting-observer', id + '.json'), { force: true });
  reset(); meeting.calendar_event_id = master; meeting.participants = []; denyInstanceView = true; listError = 194001;
  const seriesAllowed = await check(seriesPolicy, discovery);
  assert.equal(seriesAllowed.allowed, true);
  assert.equal(seriesAllowed.reason, 'calendar_confirmed_source_binding');
  assert.equal(seriesAllowed.evidence, 'exact_calendar_occurrence_confirmed_series_and_bot_membership');
  assert(requests.some(url => url.endsWith(`/organizer/events/${master}/instances`)));
  reset(); meeting.participants = []; pages = [{ has_more: false, items: [{ ...group, chat_id: 'oc_other' }] }];
  await checkReason('calendar_source_group_not_invited', seriesPolicy);
  const unconfirmedSeries = structuredClone(seriesPolicy);
  delete unconfirmedSeries.scope.calendarSource.targets[uid].confirmedBinding;
  reset(); meeting.participants = [];
  await checkReason('calendar_participation_unconfigured', unconfirmedSeries);
  await writeDurableJson(join(root, 'meeting-observer', id + '.json'), { ...discovery, calendarEventId: instance });
  reset(); listError = 193001;
  await checkReason('calendar_source_lookup_failed', p);
  reset(); pages = [{ has_more: false, items: [{ ...group, is_removed: true }, { ...group, chat_id: 'oc_other' }] }];
  await checkReason('calendar_source_group_not_invited', p);
  reset(); pages[1] = pages[0];
  await checkReason('calendar_invite_list_incomplete');
  reset(); await checkReason('outside_source_group_and_organizers', policy, { ...discovery, endedAt: '1794100000' });
  assert.equal(requests.length, 1, 'no calendar queries before the new cutoff');
  reset(); await checkReason('meeting_identity_unverified', policy, { ...discovery, tenantKey: 'other' });
  assert.equal(requests.length, 0);
  reset(); meeting.chat_id = 'oc_native';
  await checkReason('source_group_member');
  assert.equal(requests.length, 2);
  reset(); meeting.owner = { id: 'ou_a' };
  await checkReason('authorized_organizer');
  assert.equal(requests.length, 1);

  const botPolicy = structuredClone(policy);
  delete botPolicy.scope.calendarSource;
  botPolicy.scope.botCalendarSource = { notBefore: '2026-11-16T00:00:00Z' };
  const primary = '/open-apis/calendar/v4/calendars/primary';
  const base = '/open-apis/calendar/v4/calendars/bot%40calendar/events';
  const botGroup = { ...group, chat_id: 'oc_invited' };
  const attendeePath = `${base}/${instance}/attendees`;
  let failAt, failureCode;
  const botApi = async ({ method, url, params }) => {
    requests.push(url);
    assert.equal(method, url === primary ? 'POST' : 'GET');
    if (url === failAt) throw Object.assign(Error('provider rejection'), { code: failureCode });
    if (url.includes('/vc/')) return { meeting };
    if (url === primary) return { calendars: [{ calendar: { calendar_id: 'bot@calendar' } }] };
    if (url === `${base}/${master}`) return { event: { event_id: master, recurrence: 'FREQ=WEEKLY' } };
    if (url === `${base}/${instance}`) return { event: { event_id: instance, status: eventStatus } };
    if (url === `${base}/instance_view`) {
      assert.deepEqual(params, { start_time: start, end_time: end });
      const row = { event_id: instance, status: 'confirmed', start_time: { timestamp: start }, end_time: { timestamp: end } };
      return { items: duplicates ? [row, { ...row, event_id: `${uid}_1` }] : [row] };
    }
    if (url === attendeePath) return pages[params.page_token ? 1 : 0];
    if (url.endsWith('/is_in_chat')) return { is_in_chat: inGroup };
    assert.fail(`Unexpected request: ${url}`);
  };
  const checkBot = createMeetingScopeChecker(runtime, botApi, { cli: async () => assert.fail('Never use personal OAuth for calendar') });
  function resetBot() {
    reset();
    failAt = null;
    failureCode = null;
    pages[1].items = [botGroup];
  }
  const botDecision = () => checkBot(botPolicy, discovery);
  resetBot();
  const botAllowed = await botDecision();
  assert.equal(botAllowed.allowed, true);
  assert.equal(botAllowed.reason, 'bot_calendar_invited_group');
  assert.equal(botAllowed.chatId, 'oc_invited');
  assert.equal(botAllowed.calendarInstanceId, instance);
  assert.equal(botAllowed.meetingEndedAt, new Date(Number(end) * 1000).toISOString());
  assert.equal(requests.filter(url => url === attendeePath).length, 2);
  assert.equal(requests.at(-1), '/open-apis/im/v1/chats/oc_invited/members/is_in_chat');
  resetBot(); meeting.calendar_event_id = master;
  assert.equal((await botDecision()).calendarInstanceId, instance);
  assert.equal(requests.filter(url => url.endsWith('/instance_view')).length, 1);
  resetBot(); meeting.calendar_event_id = master; duplicates = true;
  assert.equal((await botDecision()).reason, 'bot_calendar_instance_unverified');
  resetBot(); eventStatus = 'cancelled';
  assert.equal((await botDecision()).reason, 'bot_calendar_instance_unverified');
  resetBot(); inGroup = false;
  assert.equal((await botDecision()).reason, 'bot_calendar_bot_not_in_invited_group');
  resetBot();
  pages = [{ has_more: false, items: [{ type: 'user', user_id: 'ou_bot' }, { ...botGroup, is_removed: true },
    { ...botGroup, rsvp_status: 'removed' }] }];
  assert.equal((await botDecision()).reason, 'bot_calendar_no_invited_group');
  assert(!requests.some(url => url.endsWith('/is_in_chat')));
  resetBot(); failAt = `${base}/${instance}`; failureCode = 193001;
  const invisible = await botDecision();
  assert.equal(invisible.reason, 'bot_calendar_event_not_visible');
  assert.equal(unresolvedMeetingScope(invisible), false);
  resetBot(); pages[0].items = [botGroup]; pages[1] = pages[0];
  const incomplete = await botDecision();
  assert.equal(incomplete.reason, 'bot_calendar_lookup_failed');
  assert.equal(incomplete.stage, 'calendar_attendee_list');
  assert.equal(unresolvedMeetingScope(incomplete), true);
  assert(!requests.some(url => url.endsWith('/is_in_chat')));
  resetBot(); failAt = attendeePath; failureCode = 194001;
  const failedRead = await botDecision();
  assert.equal(failedRead.reason, 'bot_calendar_lookup_failed');
  assert.equal(failedRead.error.code, 194001);
  assert.equal(unresolvedMeetingScope(failedRead), true);
  resetBot(); failAt = '/open-apis/im/v1/chats/oc_invited/members/is_in_chat'; failureCode = 503;
  const failedMembership = await botDecision();
  assert.equal(failedMembership.reason, 'bot_calendar_lookup_failed');
  assert.equal(failedMembership.stage, 'bot_source_group_membership');
  pages[1].items.push({ ...botGroup, chat_id: 'oc_other' });
  assert.equal((await botDecision()).chatId, 'oc_other');
  resetBot(); meeting.chat_id = 'oc_native'; inGroup = false;
  assert.equal((await botDecision()).reason, 'outside_source_group_and_organizers');
  assert(!requests.includes(primary));
  resetBot(); meeting.owner = { id: 'ou_a' };
  assert.equal((await botDecision()).reason, 'authorized_organizer');
  assert(!requests.includes(primary));
  resetBot(); delete meeting.owner;
  const unknownOrganizer = structuredClone(botPolicy);
  unknownOrganizer.scope.userOrganizerLookup = true;
  const checkWithoutOrganizer = createMeetingScopeChecker(runtime, botApi, {
    cli: async () => { throw Error('Temporary organizer lookup failure'); },
  });
  assert.equal((await checkWithoutOrganizer(unknownOrganizer, discovery)).reason, 'bot_calendar_invited_group');
  failAt = `${base}/${instance}`; failureCode = 193001;
  assert.equal((await checkWithoutOrganizer(unknownOrganizer, discovery)).reason, 'organizer_lookup_unavailable');
  resetBot();
  assert.equal((await checkBot(botPolicy, { ...discovery, endedAt: '1794100000' })).allowed, false);
  assert(!requests.includes(primary));
  console.log('meeting calendar scope: registered and Bot calendar paths, exact instances, pagination, membership, cutoff and classified failures passed');
} finally { await rm(root, { recursive: true, force: true }); }
