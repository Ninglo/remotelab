# Session auto archive

Archive keeps the original Session, history, search access and connector
binding. Reading an archived conversation leaves it in Archive. Sending a
message from the browser or a bound connector reopens the same Session.
Use Restore in Archive to bring it back without sending a message.

The instance setting is **Off** by default. Administrators can choose 12 or
24 hours, or 3, 7, 30 or 90 days in Settings → Sessions → Auto archive.
The choice applies to everyone on the instance.

At startup and every 15 minutes, the server checks ordinary Sessions explicitly
marked done. Inactivity must exceed the selected duration, measured from the
latest recorded message, event, review, context update or Session update
(including creation). Missing workflow state, waiting for a reply and parked
work all keep a Session visible.

Pinned Sessions, group feeds, internal Sessions, active or queued work and
Sessions linked to pending or delivering triggers or active schedules stay
visible. This includes automation sources and fixed or bound destinations.
Manual archive remains available independently of these rules.
