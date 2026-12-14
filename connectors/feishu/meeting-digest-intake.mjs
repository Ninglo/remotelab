import { watch } from 'node:fs';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { readRecord, serialQueue, writeDurableJson } from '../../lib/durable-records.mjs';
import { meetingIntakeKey, meetingSourceId } from './meeting-intake.mjs';

// The same intake key is registered atomically by both capture and permission
// recovery. Only inspect keys for this Connector's admitted, delivered roots.
export async function digestEvidence(job, policy, route) {
  if (!policy.intake?.root || !job.intake) return {};
  const key = meetingIntakeKey(route, job.chatId, job.meetingId);
  const file = join(policy.intake.root, 'records', `${key}.json`);
  if (job.intake.path !== file) return {};
  const data = await readRecord(file);
  const source = data?.source;
  if (data?.key !== key || source?.id !== meetingSourceId(job.meetingId)
      || source.route_id !== route || source.chat_id !== job.chatId || source.meeting_id !== job.meetingId
      || source.message_id !== job.messageId || source.thread_id !== job.threadId) return {};
  const saved = role => !!data.files?.[role] && data.file_metadata?.[role]?.bytes > 0
    && /^[a-f0-9]{64}$/.test(data.file_metadata[role].sha256);
  const transcript = data.stages?.transcription === 'complete' && saved('transcript');
  return { transcript, analysis: transcript && data.stages?.analysis === 'complete' && saved('result') };
}

// A filesystem notification is only a hint. Register first, then check, and
// reconcile unfinished markers on restart (never enumerate historical intake).
export function createDigestIntakeSignals({ root, route, now, getJob, policy, enqueue }) {
  const pending = join(root, 'pending-transcripts');
  const queue = serialQueue();
  let watcher;
  const report = error => console.warn(`[feishu-meeting-ingest] transcript signal: ${error.message}`);
  const changed = file => queue(async () => {
    if (!/^[a-f0-9]{24}\.json$/.test(file || '')) return;
    const path = join(pending, file);
    const marker = await readRecord(path);
    if (!marker) return;
    if (marker.expiresAt > now()) {
      const job = await getJob(marker.meetingId);
      const p = await policy();
      if (!p || !job?.messageReceipt || job.chatId !== p.chatId || job.messageId !== marker.messageId
          || !(await digestEvidence(job, p, route)).transcript) return;
      await enqueue(job, 'transcript');
    }
    await rm(path, { force: true });
  });
  function listen(p) {
    if (watcher || !p?.intake?.root || p.deliveryFormat !== 'meeting_digest') return;
    try {
      watcher = watch(join(p.intake.root, 'records'), { persistent: false }, (_, file) => {
        void changed(file).catch(report);
      });
      watcher.on('error', error => { watcher?.close(); watcher = null; report(error); });
    } catch (error) { if (error.code !== 'ENOENT') report(error); }
  }
  return {
    async start() {
      await mkdir(pending, { recursive: true, mode: 0o700 });
      try { listen(await policy()); } catch (error) { report(error); return; }
      for (const file of await readdir(pending)) await changed(file).catch(report);
    },
    async track(job, p) {
      if (!job.permissionRecovery || !job.intake || !p.intake?.root) return;
      listen(p);
      const file = `${meetingIntakeKey(route, job.chatId, job.meetingId)}.json`;
      await writeDurableJson(join(pending, file), { meetingId: job.meetingId, messageId: job.messageId,
        expiresAt: job.sendAttemptedAt + 14 * 86400000 });
      await changed(file);
    },
    stop() { watcher?.close(); watcher = null; }, idle: () => queue.idle(),
  };
}
