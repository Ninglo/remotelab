import { materialError } from './meeting-materials.mjs';

const chatPattern = /^oc_[A-Za-z0-9]+$/;
const eventPattern = /^([A-Za-z0-9-]+)_(0|[1-9]\d*)$/;
const calendarPattern = /^[A-Za-z0-9_.@-]{1,250}$/;
const profilePattern = /^[A-Za-z0-9_-]{1,64}$/;
const slotPattern = /^[a-z0-9_-]{1,32}$/;
const calendarPath = id => `/open-apis/calendar/v4/calendars/${encodeURIComponent(id)}/events`;
const joinIds = participants => new Set((Array.isArray(participants) ? participants : [])
  .filter(p => Number(p?.first_join_time) > 0 || Number(p?.in_meeting_duration) > 0)
  .map(p => typeof p.id === 'string' ? p.id : p.id?.open_id));

async function readConfirmedOccurrence(get, base, eventId, startedAt, endedAt) {
  let { event } = await get(`${base}/${eventId}`);
  if (event?.event_id !== eventId) return null;
  if (eventId.endsWith('_0') && event.recurrence) {
    const start = Number(startedAt);
    const end = Math.floor(endedAt / 1000);
    if (!(start > 0 && end > start && end - start < 86400)) return null;
    const uid = eventPattern.exec(eventId)?.[1];
    const overlaps = row => Number(row?.start_time?.timestamp) < end && Number(row?.end_time?.timestamp) > start;
    let exactId;
    try {
      const { items } = await get(`${base}/instance_view`, { start_time: String(start), end_time: String(end) });
      if (!Array.isArray(items)) throw Error('Incomplete calendar instance view');
      const matches = items.filter(item => eventPattern.exec(item.event_id || '')?.[1] === uid
        && !item.event_id.endsWith('_0') && item.status === 'confirmed' && overlaps(item));
      if (matches.length !== 1) return null;
      exactId = matches[0].event_id;
    } catch (error) {
      if (Number(materialError(error).code) !== 191002) throw error;
      for await (const item of calendarRows(get, `${base}/${eventId}/instances`,
        { start_time: String(start), end_time: String(end) })) {
        if (eventPattern.exec(item.event_id || '')?.[1] !== uid || item.event_id.endsWith('_0')
          || item.status !== 'confirmed' || !overlaps(item)) continue;
        if (exactId) return null;
        exactId = item.event_id;
      }
      if (!exactId) return null;
    }
    ({ event } = await get(`${base}/${exactId}`));
    if (event?.event_id !== exactId) return null;
  }
  return event.status === 'confirmed' ? event : null;
}

const isGroupInvitation = row => row?.type === 'chat' && chatPattern.test(row.chat_id || '')
  && !row.is_removed && row.rsvp_status !== 'removed';

async function* calendarRows(get, url, params) {
  const seen = new Set();
  let pageToken;
  do {
    const page = await get(url, { ...params, page_size: 100, ...(pageToken ? { page_token: pageToken } : {}) });
    if (!Array.isArray(page.items) || typeof page.has_more !== 'boolean') throw Error('Incomplete calendar page');
    yield* page.items;
    if (!page.has_more) return;
    pageToken = page.page_token;
    if (typeof pageToken !== 'string' || !pageToken || seen.has(pageToken)) throw Error('Incomplete calendar pagination');
    seen.add(pageToken);
  } while (true);
}

async function readInvitedGroups(get, base, eventId) {
  const groups = new Set();
  for await (const row of calendarRows(get, `${base}/${eventId}/attendees`)) {
    if (isGroupInvitation(row)) groups.add(row.chat_id);
  }
  return groups;
}

async function memberGroup(api, groups) {
  let membershipError;
  for (const chatId of groups) {
    try {
      const member = await api({ method: 'GET', url: `/open-apis/im/v1/chats/${chatId}/members/is_in_chat` });
      if (member.is_in_chat === true) return chatId;
      if (member.is_in_chat !== false) throw Error('Bot group membership unavailable');
    } catch (error) { membershipError ||= error; }
  }
  if (membershipError) throw membershipError;
  return null;
}

export async function checkBotCalendarMeetingSource(policy, meeting, endedAt, api) {
  const cutoff = Date.parse(policy.scope.botCalendarSource?.notBefore);
  if (!Number.isFinite(cutoff) || !Number.isFinite(endedAt) || endedAt < cutoff) return null;
  const eventId = meeting.calendar_event_id;
  if (!eventPattern.test(eventId || '')) return null;

  const evidence = { calendarEventId: eventId, meetingEndedAt: new Date(endedAt).toISOString() };
  const reject = (reason, extra = {}) => ({ allowed: false, reason, ...evidence, ...extra });
  const get = (url, params) => api({ method: 'GET', url, params });
  let stage = 'bot_primary_calendar';
  try {
    const { calendars } = await api({ method: 'POST', url: '/open-apis/calendar/v4/calendars/primary' });
    const calendarId = calendars?.length === 1 && calendars[0]?.calendar?.calendar_id;
    if (!calendarPattern.test(calendarId || '')) throw Error('Bot primary calendar ID unavailable');
    const base = calendarPath(calendarId);
    stage = 'calendar_occurrence';
    const event = await readConfirmedOccurrence(get, base, eventId, meeting.start_time, endedAt);
    if (!event) return reject('bot_calendar_instance_unverified');
    evidence.calendarInstanceId = event.event_id;

    stage = 'calendar_attendee_list';
    const groups = await readInvitedGroups(get, base, event.event_id);
    if (!groups.size) return reject('bot_calendar_no_invited_group');

    stage = 'bot_source_group_membership';
    const chatId = await memberGroup(api, groups);
    if (!chatId) return reject('bot_calendar_bot_not_in_invited_group');
    return { allowed: true, reason: 'bot_calendar_invited_group', ...evidence, chatId,
      evidence: 'bot_primary_calendar_exact_occurrence_group_invitation_and_bot_membership' };
  } catch (error) {
    const failure = materialError(error);
    const invisible = ['calendar_occurrence', 'calendar_attendee_list'].includes(stage) && Number(failure.code) === 193001;
    return reject(invisible ? 'bot_calendar_event_not_visible' : 'bot_calendar_lookup_failed', { stage, error: failure });
  }
}

// Bind a single primary calendar to its owner through this app. Owner reads
// require a separately recorded grant and the same profile's current identity.
async function fallbackReader(config, api, cli) {
  const { ownerOpenId, reader, profile, cliSlot } = config;
  const cliOpts = profile || cliSlot ? { ...(profile ? { profile } : {}), ...(cliSlot ? { cliSlot } : {}) } : null;
  const runCli = (args, identity) => cliOpts ? cli(args, identity, cliOpts) : cli(args, identity);
  const { calendars } = await api({ method: 'POST', url: '/open-apis/calendar/v4/calendars/primarys',
    params: { user_id_type: 'open_id' }, data: { user_ids: [ownerOpenId] } });
  const entry = calendars?.length === 1 && calendars[0];
  const id = entry?.calendar?.calendar_id;
  if (entry?.user_id !== ownerOpenId || entry?.calendar?.type !== 'primary'
    || !calendarPattern.test(id || '') || entry.calendar.is_deleted) return null;
  if (reader === 'bot') return { base: calendarPath(id), get: (url, params) => api({ method: 'GET', url, params }) };
  const result = await runCli(['calendar', 'calendars', 'primary', '--user-id-type', 'open_id'], 'user');
  const account = result?.calendars?.length === 1 && result.calendars[0];
  if (account?.user_id !== ownerOpenId || account?.calendar?.calendar_id !== id) return null;
  return { base: calendarPath(id), get: (url, params) => runCli(['api', 'GET', url,
    ...(params ? ['--params', JSON.stringify(params)] : [])], 'user') };
}

// A series-specific query avoids enumerating the person's other appointments.
async function fallbackOccurrence(get, base, eventId, start, end) {
  const uid = eventPattern.exec(eventId)[1];
  const overlaps = row => Number(row?.start_time?.timestamp) < end && Number(row?.end_time?.timestamp) > start;
  let { event } = await get(`${base}/${eventId}`);
  if (event?.event_id !== eventId || event.status !== 'confirmed') return null;
  if (eventId.endsWith('_0') && event.recurrence) {
    let instance;
    for await (const item of calendarRows(get, `${base}/${eventId}/instances`,
      { start_time: String(start), end_time: String(end) })) {
      if (eventPattern.exec(item.event_id || '')?.[1] !== uid || item.event_id.endsWith('_0')
        || item.status !== 'confirmed' || !overlaps(item)) continue;
      if (instance) return null;
      instance = item.event_id;
    }
    if (!instance) return null;
    ({ event } = await get(`${base}/${instance}`));
    if (event?.event_id !== instance || event.status !== 'confirmed') return null;
  }
  return overlaps(event) ? event.event_id : null;
}

async function checkSingleFallbackCalendar(config, meeting, saved, endedAt, api, cli, previous) {
  const cutoff = Date.parse(config?.notBefore);
  if (!Number.isFinite(cutoff) || !Number.isFinite(endedAt) || endedAt < cutoff) return null;
  const eventId = meeting.calendar_event_id;
  const evidence = { calendarEventId: eventId, meetingEndedAt: new Date(endedAt).toISOString(),
    previousReason: previous.reason, previousCode: previous.error?.code };
  const reject = (reason, extra = {}) => ({ allowed: false, reason, ...evidence, ...extra });
  const ref = /^feishu:om_[A-Za-z0-9]+$/;
  if (!/^ou_[A-Za-z0-9]+$/.test(config.ownerOpenId || '') || !ref.test(config.authorizationRef || '')
    || !['bot', 'owner'].includes(config.reader)
    || (config.profile !== undefined && !profilePattern.test(config.profile))
    || (config.cliSlot !== undefined && !slotPattern.test(config.cliSlot))
    || (config.reader === 'owner' && !ref.test(config.ownerAuthorizationRef || ''))) {
    return reject('fallback_calendar_not_authorized');
  }
  evidence.calendarReader = config.reader;
  evidence.calendarOwnerOpenId = config.ownerOpenId;
  if (config.profile) evidence.calendarProfile = config.profile;
  if (config.cliSlot) evidence.calendarCliSlot = config.cliSlot;
  evidence.authorizationRef = config.reader === 'owner' ? config.ownerAuthorizationRef : config.authorizationRef;
  const start = Number(meeting.start_time), end = Math.floor(endedAt / 1000);
  const detail = eventPattern.exec(eventId || ''), observed = eventPattern.exec(saved?.calendarEventId || '');
  if (!detail || !(start > 0 && end > start && end - start < 86400)
    || (saved?.calendarEventId && (!observed || observed[1] !== detail[1]
      || (detail[2] !== '0' && observed[2] !== '0' && observed[2] !== detail[2])))) {
    return reject('fallback_calendar_instance_unverified');
  }
  const exact = detail[2] === '0' && observed ? observed[0] : eventId;
  let stage = 'fallback_primary_calendar';
  try {
    const source = await fallbackReader(config, api, cli);
    if (!source) return reject('fallback_calendar_identity_mismatch');
    stage = 'calendar_occurrence';
    const instance = await fallbackOccurrence(source.get, source.base, exact, start, end);
    if (!instance) return reject('fallback_calendar_instance_unverified');
    evidence.calendarInstanceId = instance;
    stage = 'calendar_attendee_list';
    const groups = await readInvitedGroups(source.get, source.base, instance);
    if (!groups.size) return reject('fallback_calendar_no_invited_group');
    stage = 'bot_source_group_membership';
    const chatId = await memberGroup(api, groups);
    if (!chatId) return reject('fallback_calendar_bot_not_in_invited_group');
    return { allowed: true, reason: 'fallback_calendar_invited_group', ...evidence, chatId,
      evidence: 'fallback_primary_calendar_exact_occurrence_group_invitation_and_bot_membership' };
  } catch (error) {
    const { code, httpStatus, logId } = materialError(error);
    const calendarRead = ['calendar_occurrence', 'calendar_attendee_list'].includes(stage);
    const reason = calendarRead && Number(code) === 193001 ? 'fallback_calendar_event_not_visible'
      : calendarRead && [191002, 194001].includes(Number(code)) ? 'fallback_calendar_read_denied'
      : 'fallback_calendar_lookup_failed';
    return reject(reason, { stage, error: { code, httpStatus, logId } });
  }
}

export async function checkFallbackCalendar(policy, meeting, saved, endedAt, api, cli, previous) {
  const configs = Array.isArray(policy.scope.fallbackCalendarSources)
    ? policy.scope.fallbackCalendarSources
    : (policy.scope.fallbackCalendarSource ? [policy.scope.fallbackCalendarSource] : []);
  let unresolved = null, last = null;
  for (const config of configs) {
    const decision = await checkSingleFallbackCalendar(config, meeting, saved, endedAt, api, cli, previous);
    if (!decision) continue;
    if (decision.allowed) return decision;
    if (['fallback_calendar_no_invited_group', 'fallback_calendar_bot_not_in_invited_group'].includes(decision.reason)) {
      return decision;
    }
    if (!unresolved && decision.reason === 'fallback_calendar_lookup_failed') unresolved = decision;
    last = decision;
  }
  return unresolved || last;
}

// This adds only designated calendar sources. A card is a locator, not proof
// that this occurrence invited the chat. No personal identity or calendar scan.
export async function checkCalendarMeetingSource(policy, meeting, saved, endedAt, api) {
  const config = policy.scope.calendarSource;
  const cutoff = Date.parse(config?.notBefore);
  if (!Number.isFinite(cutoff) || !(endedAt >= cutoff)) return null;
  const detailId = meeting.calendar_event_id;
  const observerId = saved?.calendarEventId;
  const detail = eventPattern.exec(detailId || '');
  const observer = eventPattern.exec(observerId || '');
  // The provider can give a series master in one view and the exact instance
  // in the other. Distinct occurrences or unrelated series are not equivalent.
  const eventId = detail?.[2] === '0' && observer?.[1] === detail[1] ? observerId : (detailId || observerId);
  const uid = eventPattern.exec(eventId || '')?.[1];
  const target = uid && config.targets && Object.hasOwn(config.targets, uid) && config.targets[uid];
  if (!target || !chatPattern.test(target.chatId || '')) return null;
  const evidence = { chatId: target.chatId, calendarEventId: eventId };
  const reject = (reason, extra = {}) => ({ allowed: false, reason, ...evidence, ...extra });
  if (detailId && observerId && detailId !== observerId
    && (!detail || !observer || detail[1] !== observer[1] || (detail[2] !== '0' && observer[2] !== '0')))
    return reject('calendar_instance_unverified');
  const confirmed = /^feishu:om_[A-Za-z0-9]+$/.test(target.confirmedBinding?.sourceRef || '')
    && calendarPattern.test(target.confirmedBinding?.organizerCalendarId || '');
  const required = target.requiredParticipantOpenIds ?? config.requiredParticipantOpenIds;
  const participantMatch = target.participantMatch === undefined
    ? (config.participantMatch === undefined ? 'all' : config.participantMatch)
    : target.participantMatch;
  const invitationOnly = participantMatch === 'invitation';
  const seriesOnly = participantMatch === 'series';
  evidence.participantMatch = participantMatch;
  if (seriesOnly) {
    if (!confirmed) return reject('calendar_participation_unconfigured');
  } else if (!invitationOnly) {
    if (!Array.isArray(required) || !required.length || !required.every(id => /^ou_[A-Za-z0-9_]+$/.test(id))
      || !['any', 'all'].includes(participantMatch)) return reject('calendar_participation_unconfigured');
    const attended = joinIds(meeting.participants);
    const present = id => attended.has(id);
    if (!(participantMatch === 'any' ? required.some(present) : required.every(present)))
      return reject('calendar_required_attendees_unverified');
  }

  const get = (url, params) => api({ method: 'GET', url, params });
  let stage = 'source_locator';
  try {
    // Registered organizer confirmation is a separate scoped authorization,
    // only a fallback for a denied attendee read, never for a known non-invite.
    let calendarId;
    if (/^om_[A-Za-z0-9]+$/.test(target.cardMessageId || '')) {
      const { items } = await get(`/open-apis/im/v1/messages/${target.cardMessageId}`);
      const card = items?.find(item => item.message_id === target.cardMessageId && item.chat_id === target.chatId
        && item.msg_type === 'share_calendar_event' && !item.deleted);
      let body;
      try { if (card) body = JSON.parse(card.body?.content); } catch { /* Unusable provider card. */ }
      if (eventPattern.exec(body?.open_event_id || '')?.[1] !== uid || !calendarPattern.test(body?.open_calendar_id || ''))
        return reject('calendar_source_card_unverified');
      evidence.calendarCardMessageId = target.cardMessageId;
      stage = 'organizer_calendar';
      const { event } = await get(`${calendarPath(body.open_calendar_id)}/${body.open_event_id}`);
      if (event?.event_id !== body.open_event_id || !calendarPattern.test(event.organizer_calendar_id || ''))
        return reject('calendar_organizer_unverified');
      calendarId = event.organizer_calendar_id;
      if (confirmed && calendarId !== target.confirmedBinding.organizerCalendarId)
        return reject('calendar_organizer_unverified');
    } else if (confirmed) calendarId = target.confirmedBinding.organizerCalendarId;
    else return reject('calendar_source_locator_unconfigured');

    stage = 'calendar_occurrence';
    const base = calendarPath(calendarId);
    const event = await readConfirmedOccurrence(get, base, eventId, meeting.start_time, endedAt);
    if (!event) return reject('calendar_instance_unverified');
    evidence.calendarInstanceId = event.event_id;

    stage = 'calendar_attendee_list';
    let source = 'calendar_invited_source_group';
    try {
      let pageToken;
      let groupFound = false;
      const seen = new Set();
      do {
        const page = await get(`${base}/${event.event_id}/attendees`, { page_size: 100, ...(pageToken ? { page_token: pageToken } : {}) });
        if (!Array.isArray(page.items)) return reject('calendar_invite_list_incomplete');
        groupFound = page.items.some(row => isGroupInvitation(row) && row.chat_id === target.chatId);
        if (groupFound || page.has_more === false) break;
        pageToken = page.page_token;
        if (!pageToken || seen.has(pageToken)) return reject('calendar_invite_list_incomplete');
        seen.add(pageToken);
      } while (true);
      if (!groupFound) return reject('calendar_source_group_not_invited');
    } catch (error) {
      if (Number(materialError(error).code) !== 194001) throw error;
      if (invitationOnly || !confirmed) return reject('calendar_invite_lookup_denied', { stage, error: materialError(error) });
      evidence.calendarBindingSource = target.confirmedBinding.sourceRef;
      source = 'calendar_confirmed_source_binding';
    }
    stage = 'bot_source_group_membership';
    const member = await get(`/open-apis/im/v1/chats/${target.chatId}/members/is_in_chat`);
    if (member.is_in_chat !== true) return reject('calendar_bot_not_in_source_group');
    return { allowed: true, reason: source, ...evidence, evidence: invitationOnly
      ? 'exact_calendar_occurrence_group_invitation_and_bot_membership'
      : seriesOnly
        ? 'exact_calendar_occurrence_confirmed_series_and_bot_membership'
        : 'exact_calendar_occurrence_actual_attendance_and_bot_membership' };
  } catch (error) {
    return reject('calendar_source_lookup_failed', { stage, error: materialError(error) });
  }
}
