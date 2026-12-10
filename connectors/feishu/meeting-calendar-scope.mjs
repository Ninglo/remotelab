import { materialError } from './meeting-materials.mjs';

const chatPattern = /^oc_[A-Za-z0-9]+$/;
const eventPattern = /^([A-Za-z0-9-]+)_(0|[1-9]\d*)$/;
const calendarPattern = /^[A-Za-z0-9_.@-]{1,250}$/;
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
    const { items } = await get(`${base}/instance_view`, { start_time: String(start), end_time: String(end) });
    if (!Array.isArray(items)) throw Error('Incomplete calendar instance view');
    const uid = eventPattern.exec(eventId)?.[1];
    const matches = items.filter(item => eventPattern.exec(item.event_id || '')?.[1] === uid
      && !item.event_id.endsWith('_0') && item.status === 'confirmed'
      && Number(item.start_time?.timestamp) < end && Number(item.end_time?.timestamp) > start);
    if (matches.length !== 1) return null;
    const exactId = matches[0].event_id;
    ({ event } = await get(`${base}/${exactId}`));
    if (event?.event_id !== exactId) return null;
  }
  return event.status === 'confirmed' ? event : null;
}

const isGroupInvitation = row => row?.type === 'chat' && chatPattern.test(row.chat_id || '')
  && !row.is_removed && row.rsvp_status !== 'removed';

async function readInvitedGroups(get, base, eventId) {
  const groups = new Set();
  const seen = new Set();
  let pageToken;
  do {
    const page = await get(`${base}/${eventId}/attendees`, { page_size: 100, ...(pageToken ? { page_token: pageToken } : {}) });
    if (!Array.isArray(page.items) || typeof page.has_more !== 'boolean') throw Error('Incomplete calendar attendee list');
    for (const row of page.items) {
      if (isGroupInvitation(row)) groups.add(row.chat_id);
    }
    if (!page.has_more) return groups;
    pageToken = page.page_token;
    if (typeof pageToken !== 'string' || !pageToken || seen.has(pageToken)) throw Error('Incomplete calendar attendee pagination');
    seen.add(pageToken);
  } while (true);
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
    let membershipError;
    for (const chatId of groups) {
      try {
        const member = await get(`/open-apis/im/v1/chats/${chatId}/members/is_in_chat`);
        if (member.is_in_chat === true) return {
          allowed: true, reason: 'bot_calendar_invited_group', ...evidence, chatId,
          evidence: 'bot_primary_calendar_exact_occurrence_group_invitation_and_bot_membership',
        };
        if (member.is_in_chat !== false) throw Error('Bot group membership unavailable');
      } catch (error) { membershipError ||= error; }
    }
    if (membershipError) throw membershipError;
    return reject('bot_calendar_bot_not_in_invited_group');
  } catch (error) {
    const failure = materialError(error);
    const invisible = ['calendar_occurrence', 'calendar_attendee_list'].includes(stage) && Number(failure.code) === 193001;
    return reject(invisible ? 'bot_calendar_event_not_visible' : 'bot_calendar_lookup_failed', { stage, error: failure });
  }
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
  const required = config.requiredParticipantOpenIds;
  const participantMatch = config.participantMatch === undefined ? 'all' : config.participantMatch;
  const invitationOnly = participantMatch === 'invitation';
  evidence.participantMatch = participantMatch;
  if (!invitationOnly) {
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
    const confirmed = /^feishu:om_[A-Za-z0-9]+$/.test(target.confirmedBinding?.sourceRef || '')
      && calendarPattern.test(target.confirmedBinding?.organizerCalendarId || '');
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
      : 'exact_calendar_occurrence_actual_attendance_and_bot_membership' };
  } catch (error) {
    return reject('calendar_source_lookup_failed', { stage, error: materialError(error) });
  }
}
