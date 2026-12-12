import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createKeyedTaskQueue } from '../../chat/fs-utils.mjs';
import { createRecordStore } from '../../lib/durable-records.mjs';

const keyFor = messageId => createHash('sha256').update(messageId).digest('hex').slice(0, 24);
// These IDs came from this Bot's successful create receipt. If either the
// message or reaction is gone, removing that recorded reaction is complete.
const reactionAlreadyGone = error => [231003, 231011].includes(
  Number(error?.feishuCode ?? error?.response?.data?.code ?? error?.code),
);

// Keep the Bot's temporary reaction ID until the final reaction has replaced it.
// The same store survives connector restarts and event redelivery.
export function createFeishuReadReactionStore(root) {
  const records = createRecordStore(join(root, 'read-reactions'));
  const serialize = createKeyedTaskQueue();
  return {
    active: records.active,
    async ownsReceipt(messageId, reactionId) {
      const receipt = await records.getActive(keyFor(messageId));
      return Boolean(receipt?.reactionId && !receipt.removed && encodeURIComponent(receipt.reactionId) === reactionId);
    },
    add(messageId, create, source = null) {
      const key = keyFor(messageId);
      return serialize(key, async () => {
        const previous = await records.get(key);
        if (previous?.reactionId) return { reactionId: previous.reactionId };
        const receipt = await create();
        if (!receipt?.reactionId) return receipt;
        await records.mutate(key, current => current || {
          messageId, reactionId: receipt.reactionId, removed: false, sequence: Date.now(),
          ...(source ? { source } : {}),
        });
        return receipt;
      });
    },
    async remove(messageId, removeReaction) {
      if (!messageId) return false;
      const key = keyFor(messageId);
      return serialize(key, async () => {
        const receipt = await records.get(key);
        if (!receipt?.reactionId || receipt.removed) return false;
        try {
          await removeReaction(messageId, receipt.reactionId);
        } catch (error) {
          if (!reactionAlreadyGone(error)) throw error;
        }
        await records.mutate(key, current => ({ ...current, removed: true }));
        await records.archive(key);
        return true;
      });
    },
  };
}

// Track only IDs created by this connector/Bot. Replace its own outcome after
// the new create receipt is durable; cleanup retries through delivery receipts.
export function createFeishuOutcomeReactionStore(root) {
  const records = createRecordStore(join(root, 'outcome-reactions'));
  const queues = new Map();
  const serial = async (messageId, fn) => {
    const key = keyFor(messageId);
    const task = (queues.get(key) || Promise.resolve()).catch(() => {}).then(() => fn(key));
    queues.set(key, task);
    try { return await task; } finally { if (queues.get(key) === task) queues.delete(key); }
  };
  return {
    // Read only the durable Bot receipt; never wait for the optional Jev job.
    async snapshot(messageId) {
      const receipt = messageId ? await records.get(keyFor(messageId)) : null;
      return {
        status: receipt?.withdrawn ? (receipt.pendingRemoval?.length ? 'withdrawal-pending' : 'withdrawn') : receipt?.reactionId ? 'applied' : 'not-recorded',
        ...(receipt?.reactionId || receipt?.withdrawn ? { emojiType: receipt.emojiType, stage: receipt.stage || 1 } : {}),
        checkedAt: new Date().toISOString(),
      };
    },
    apply(messageId, emojiType, create, { stage = 1 } = {}) {
      return serial(messageId, async key => {
        const previous = await records.get(key);
        if ((previous?.stage || 1) > stage) return { reactionId: previous.reactionId, superseded: true };
        if (emojiType === null) {
          await records.mutate(key, () => ({ messageId, emojiType: null, reactionId: '', withdrawn: true,
            stage, pendingRemoval: [...new Set([...(previous?.pendingRemoval || []), previous?.reactionId].filter(Boolean))],
            sequence: previous?.sequence || Date.now() }));
          return { withdrawn: true };
        }
        const receipt = previous?.emojiType === emojiType && previous.reactionId
          ? { reactionId: previous.reactionId } : await create();
        if (!receipt?.reactionId) return receipt;
        const pending = new Set(previous?.pendingRemoval || []);
        if (previous?.reactionId && previous.reactionId !== receipt.reactionId) pending.add(previous.reactionId);
        pending.delete(receipt.reactionId);
        await records.mutate(key, () => ({ messageId, emojiType, reactionId: receipt.reactionId,
          stage, pendingRemoval: [...pending], sequence: previous?.sequence || Date.now() }));
        return receipt;
      });
    },
    clean(messageId, remove) {
      if (!messageId) return Promise.resolve();
      return serial(messageId, async key => {
        const current = await records.get(key);
        for (const id of current?.pendingRemoval || []) {
          try { await remove(messageId, id); }
          catch (error) { if (!reactionAlreadyGone(error)) throw error; }
          await records.mutate(key, value => ({ ...value,
            pendingRemoval: value.pendingRemoval.filter(pending => pending !== id) }));
        }
      });
    },
  };
}
