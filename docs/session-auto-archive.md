# Session auto archive

Archive keeps the original Session, history and connector binding. Opening a
link or reading history leaves the Session archived. Sending a new message
from the browser or the original bound Feishu thread reopens that Session.
Use Restore in Archive to bring it back without sending a message.

The [15-day cache policy](session-catalog.md) runs independently. It keeps
older conversations accessible, including unfinished work. It changes neither
the archive flag nor the sidebar. Sending a new message restores hot reads.

The instance setting is **Off** by default. Administrators can choose 12 or
24 hours, or 3, 7, 30 or 90 days in Settings → Sessions → Auto archive.
The choice applies to everyone on the instance.

When enabled, the server checks once at startup to catch up after downtime,
then every 24 hours from that start. A restart adds a check and resets the
interval. Enabling the setting does not immediately start a scan. A Session
can remain visible for up to another day after crossing the threshold.
With the setting off, the check stops before loading the Session catalog.

Only ordinary Sessions explicitly marked done qualify. Inactivity must exceed
the selected duration, measured from the
latest recorded message, event, review, context update or Session update
(including creation). Missing workflow state, waiting for a reply and parked
work all keep a Session visible.

Pinned Sessions, group feeds, internal Sessions, active or queued work and
Sessions linked to pending or delivering triggers or active schedules stay
visible. This includes automation sources and fixed or bound destinations.
Manual archive remains available independently of these rules.

## Finding and continuing older work

- Search the sidebar by title, description, space or group. It loads archived
  results on demand within the current filters. Clearing the query restores
  the previous Archive expansion preference. First search can load the entire
  authorized archive list.
- For message text, use `/api/sessions/search`. Eligible archived Sessions
  remain in scope automatically, including in a scoped Feishu group search.
  Archiving reduces the active sidebar payload without shrinking the search index.
- For [related work](session-work-awareness.md), broad keyword searches favor
  active topics. Try the complete title or an exact declared object. Restore
  the destination before a handoff, sync or a new Task Center assignment.
- An enabled [trigger or schedule](trigger-control-plane-v0.md) that already
  targets a fixed Session reopens it when submitting the next message. Pause
  or cancel automation separately.
- An eligible @mention on an enabled [document binding](feishu-document-bindings.md)
  can reopen its archived target. [Personal workspace](feishu-personal-workspace.md)
  messages reuse the owner's archived personal binding when no active entry exists.
