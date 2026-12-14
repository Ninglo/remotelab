import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMeetingScopeChecker, unresolvedMeetingScope } from '../connectors/feishu/meeting-scope.mjs';
import { writeDurableJson } from '../lib/durable-records.mjs';

const root = await mkdtemp(join(tmpdir(), 'meeting-fallback-'));
const uid = '12345678-abcd', master = uid + '_0', instance = uid + '_1794924000';
const start = '1794924404', end = '1794925000', id = '1234567890123456789';
const discovery = { meetingId: id, appId: 'cli_acme', tenantKey: 'tenant', endedAt: end };
const event = { event_id: instance, status: 'confirmed', start_time: { timestamp: '1794924000' },
  end_time: { timestamp: '1794926000' } };
const invited = { type: 'chat', chat_id: 'oc_team' };
const calendar = { user_id: 'ou_owner', calendar: { type: 'primary', calendar_id: 'shared@calendar' } };
const base = '/open-apis/calendar/v4/calendars/';
const source = base + 'shared%40calendar/events/';
const when = new Date(Number(end) * 1000).toISOString();
const config = { ownerOpenId: 'ou_owner', authorizationRef: 'feishu:om_operator', reader: 'bot', notBefore: when };
const policy = { appId: discovery.appId, tenantKey: discovery.tenantKey, scope: {
  mode: 'source_group_or_organizer', organizerOpenIds: ['ou_authorized'], botCalendarSource: { notBefore: when },
} };
const fail = code => { throw Object.assign(Error('provider error with private data'), { code }); };

async function run(opts = {}) {
  const calls = [];
  async function read(url, params, reader) {
    calls.push([reader, url]);
    if (url === source + master) return { event: { ...event, event_id: master, recurrence: 'FREQ=DAILY' } };
    if (url === source + master + '/instances') {
      assert.deepEqual([params.start_time, params.end_time], [start, end]);
      return params.page_token === 'more' ? { items: [event], has_more: false }
        : { items: opts.duplicate ? [event] : [], has_more: true, page_token: 'more' };
    }
    if (url === source + instance) {
      if (opts.eventError) fail(opts.eventError);
      return { event: { ...event, ...opts.event } };
    }
    if (url === source + instance + '/attendees') {
      if (opts.listError) fail(opts.listError);
      if (opts.broken) return { items: [invited], has_more: true, page_token: 'cycle' };
      return params.page_token ? { items: opts.rows || [invited], has_more: false }
        : { items: [], has_more: true, page_token: '2' };
    }
    assert.fail('Unexpected personal calendar access: ' + url);
  }
  const api = async ({ url, method, params, data }) => {
    if (url.startsWith(source)) return read(url, params, 'bot');
    calls.push(['bot', url]);
    if (url === '/open-apis/vc/v1/meetings/' + id) return { meeting: { id, calendar_event_id: master,
      start_time: start, owner: { id: 'ou_other' }, ...opts.meeting } };
    if (url === base + 'primary') return { calendars: [{ calendar: { calendar_id: 'bot' } }] };
    if (url === base + 'bot/events/' + (opts.meeting?.calendar_event_id || master)) {
      if (opts.botRows) return { event: { ...event, event_id: master } };
      fail(opts.botError || 193001);
    }
    if (url === base + 'bot/events/' + master + '/attendees') return { items: opts.botRows, has_more: false };
    if (url === base + 'primarys') {
      assert.equal(method, 'POST');
      assert.deepEqual(data, { user_ids: ['ou_owner'] });
      assert.equal(params.user_id_type, 'open_id');
      return { calendars: [opts.calendar || calendar] };
    }
    if (url === '/open-apis/im/v1/chats/oc_team/members/is_in_chat') return { is_in_chat: opts.member !== false };
    assert.fail('Unexpected Bot request: ' + url);
  };
  const cli = async (args, identity) => {
    assert.equal(identity, 'user');
    if (args[0] === 'calendar') {
      assert.deepEqual(args, ['calendar', 'calendars', 'primary', '--user-id-type', 'open_id']);
      calls.push(['owner', 'primary']);
      return { calendars: [opts.profile || calendar] };
    }
    assert.deepEqual(args.slice(0, 2), ['api', 'GET']);
    return read(args[2], args[4] && JSON.parse(args[4]), 'owner');
  };
  const check = createMeetingScopeChecker({ config: { storageDir: root } }, api, { cli });
  const scope = { ...policy.scope, fallbackCalendarSource: { ...config, ...opts.config } };
  const decision = await check({ ...policy, scope }, discovery);
  return { decision, calls };
}
async function expect(reason, opts) {
  const { decision, calls } = await run(opts);
  assert.equal(decision.reason, reason);
  assert.equal(decision.allowed, reason === 'fallback_calendar_invited_group');
  return { decision, calls };
}
try {
  const success = await expect('fallback_calendar_invited_group');
  assert.equal(success.decision.calendarInstanceId, instance);
  assert.equal(success.decision.previousCode, 193001);
  assert.equal(success.decision.chatId, 'oc_team');
  assert(success.calls.every(([who]) => who === 'bot'));
  assert(!success.calls.some(([, url]) => url.includes('instance_view')));
  const owner = { reader: 'owner', ownerAuthorizationRef: 'feishu:om_permission' };
  const delegate = await expect('fallback_calendar_invited_group', { config: owner });
  assert.deepEqual(delegate.calls.at(-1), ['bot', '/open-apis/im/v1/chats/oc_team/members/is_in_chat']);
  assert.equal(delegate.calls.filter(([who, url]) => who === 'owner' && url.endsWith('/attendees')).length, 2);
  const mismatch = await expect('fallback_calendar_identity_mismatch', { config: owner,
    profile: { ...calendar, user_id: 'ou_different' } });
  assert.equal(mismatch.calls.at(-1)[1], 'primary');
  await expect('fallback_calendar_identity_mismatch', { calendar: { ...calendar, user_id: 'ou_different' } });
  for (const opts of [{ config: { reader: 'owner' } }, { config: { authorizationRef: '' } }]) {
    const invalid = await expect('fallback_calendar_not_authorized', opts);
    assert(!invalid.calls.some(([who, url]) => who === 'owner' || url.endsWith('/primarys')));
  }
  for (const opts of [{ botRows: [] }, { botRows: [invited] }, { botError: 503 }, { meeting: { chat_id: 'oc_team' } },
    { meeting: { owner: { id: 'ou_authorized' } } }, { meeting: { calendar_event_id: '' } },
    { config: { notBefore: '2030-01-01T00:00:00Z' } }]) {
    assert(!(await run(opts)).calls.some(([, url]) => url.endsWith('/primarys')));
  }
  await expect('fallback_calendar_no_invited_group', { rows: [{ type: 'user', user_id: 'ou_owner' },
    { ...invited, is_removed: true }, { ...invited, rsvp_status: 'removed' }] });
  await expect('fallback_calendar_bot_not_in_invited_group', { member: false });
  await expect('fallback_calendar_event_not_visible', { eventError: 193001 });
  const denied = await expect('fallback_calendar_read_denied', { listError: 194001 });
  assert.equal(denied.decision.stage, 'calendar_attendee_list');
  assert.equal(denied.decision.error.code, 194001);
  assert(!JSON.stringify(denied.decision).includes('private data'));
  assert(!unresolvedMeetingScope(denied.decision));
  const broken = await expect('fallback_calendar_lookup_failed', { broken: true });
  assert(unresolvedMeetingScope(broken.decision));
  assert(!broken.calls.some(([, url]) => url.endsWith('/is_in_chat')));
  for (const opts of [{ duplicate: true }, { event: { status: 'cancelled' } }, { event: { event_id: uid + '_1' } },
    { event: { start_time: { timestamp: end } } }]) await expect('fallback_calendar_instance_unverified', opts);
  await writeDurableJson(join(root, 'meeting-observer', id + '.json'), { ...discovery, calendarEventId: instance });
  const exact = await expect('fallback_calendar_invited_group');
  assert(!exact.calls.some(([, url]) => url.endsWith('/instances')));
  await expect('fallback_calendar_instance_unverified', { meeting: { calendar_event_id: uid + '_1' } });

  // Multi-calendar fallback chain with per-entry CLI profile and early exit on definite negative.
  const chainCalls = [];
  const chainApi = async ({ url, method, data }) => {
    chainCalls.push(['bot', url]);
    if (url === '/open-apis/vc/v1/meetings/' + id) return { meeting: { id, calendar_event_id: instance, start_time: start, owner: { id: 'ou_other' } } };
    if (url === base + 'primary') return { calendars: [{ calendar: { calendar_id: 'bot' } }] };
    if (url === base + 'bot/events/' + instance) fail(193001);
    if (url === base + 'primarys') {
      assert.equal(method, 'POST');
      const u = data.user_ids[0];
      return { calendars: [{ user_id: u, calendar: { type: 'primary', calendar_id: `${u}@cal` } }] };
    }
    if (url === `${base}ou_first%40cal/events/${instance}`) fail(193001);
    if (url === `${base}ou_second%40cal/events/${instance}`) return { event };
    if (url === `${base}ou_second%40cal/events/${instance}/attendees`) fail(194001);
    if (url === '/open-apis/im/v1/chats/oc_team/members/is_in_chat') return { is_in_chat: true };
    assert.fail('Unexpected chain Bot request: ' + url);
  };
  let chainRows = [invited];
  const chainCli = async (args, identity, options) => {
    assert.equal(identity, 'user');
    chainCalls.push([`${options?.profile || 'default'}:${options?.cliSlot || ''}`, args[0] === 'calendar' ? 'primary' : args[2]]);
    if (args[0] === 'calendar') return { calendars: [{ user_id: 'ou_third', calendar: { type: 'primary', calendar_id: 'ou_third@cal' } }] };
    if (args[2] === `${base}ou_third%40cal/events/${instance}`) return { event };
    if (args[2] === `${base}ou_third%40cal/events/${instance}/attendees`) return { items: chainRows, has_more: false };
    assert.fail('Unexpected chain CLI request: ' + args[2]);
  };
  const chainCheck = createMeetingScopeChecker({ config: { storageDir: root } }, chainApi, { cli: chainCli });
  const chainDecision = await chainCheck({
    ...policy,
    scope: {
      ...policy.scope,
      fallbackCalendarSources: [
        { ownerOpenId: 'ou_first', authorizationRef: 'feishu:om_1', reader: 'bot', notBefore: when },
        { ownerOpenId: 'ou_second', authorizationRef: 'feishu:om_2', reader: 'bot', notBefore: when },
        { ownerOpenId: 'ou_third', authorizationRef: 'feishu:om_3', ownerAuthorizationRef: 'feishu:om_3u', reader: 'owner', profile: 'bot-2', cliSlot: 'third', notBefore: when },
      ],
    },
  }, discovery);
  assert.equal(chainDecision.allowed, true);
  assert.equal(chainDecision.reason, 'fallback_calendar_invited_group');
  assert.equal(chainDecision.calendarOwnerOpenId, 'ou_third');
  assert.equal(chainDecision.calendarProfile, 'bot-2');
  assert.equal(chainDecision.calendarCliSlot, 'third');
  assert(chainCalls.some(([who]) => who === 'bot-2:third'));

  chainCalls.length = 0;
  chainRows = [{ type: 'user', user_id: 'ou_third' }];
  const stopDecision = await chainCheck({
    ...policy,
    scope: {
      ...policy.scope,
      fallbackCalendarSources: [
        { ownerOpenId: 'ou_third', authorizationRef: 'feishu:om_3', ownerAuthorizationRef: 'feishu:om_3u', reader: 'owner', profile: 'bot-2-third', notBefore: when },
        { ownerOpenId: 'ou_first', authorizationRef: 'feishu:om_1', reader: 'bot', notBefore: when },
      ],
    },
  }, discovery);
  assert.equal(stopDecision.reason, 'fallback_calendar_no_invited_group');
  assert(!chainCalls.some(([, u]) => String(u).includes('ou_first')));
  console.log('meeting fallback calendar: identity, cutoff, exact instance, complete pagination, group membership and access failures passed');
} finally { await rm(root, { recursive: true, force: true }); }
