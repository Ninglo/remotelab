import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { codexSubscriptionIdentity } from './codex-account-ownership.mjs';

const text = value => typeof value === 'string' ? value.trim().slice(0, 320) : '';
const digest = value => createHash('sha256').update(value).digest('hex');
export const codexAccountRevision = (revision, account) => account ? digest(JSON.stringify([revision, account])) : '';

export async function readCodexAuthMetadata(home) {
  try {
    const raw = await readFile(join(home, 'auth.json'), 'utf8');
    const auth = JSON.parse(raw);
    let claims = {};
    try {
      claims = JSON.parse(Buffer.from(auth.tokens?.id_token?.split('.')[1] || '', 'base64url').toString());
    } catch {}
    const profile = claims['https://api.openai.com/auth'];
    const freeIdentityId = text(profile?.chatgpt_plan_type).toLowerCase() === 'free'
      && (!auth.tokens.account_id || auth.tokens.account_id === profile.chatgpt_account_id)
      ? codexSubscriptionIdentity(auth.tokens, claims).identityId : null;
    return { revision: digest(raw), name: text(claims.name), email: text(claims.email), freeIdentityId };
  } catch {
    return { revision: '', name: '', email: '' };
  }
}

function normalizeWindow(value) {
  if (!value || !Number.isFinite(value.usedPercent) || value.usedPercent < 0) return null;
  const reset = Number.isFinite(value.resetsAt) && value.resetsAt > 0
    ? new Date(value.resetsAt * 1000) : null;
  return {
    remainingPercent: Math.max(0, Math.min(100, 100 - value.usedPercent)),
    windowDurationMins: Number.isFinite(value.windowDurationMins) && value.windowDurationMins > 0
      ? value.windowDurationMins : null,
    resetsAt: reset && Number.isFinite(reset.getTime()) ? reset.toISOString() : null,
  };
}

export function normalizeLimits(result) {
  const byId = result?.rateLimitsByLimitId;
  const buckets = byId && typeof byId === 'object' && Object.keys(byId).length
    ? Object.entries(byId) : [['codex', result?.rateLimits]];
  return buckets.slice(0, 20).flatMap(([id, bucket]) => {
    if (!bucket) return [];
    const primary = normalizeWindow(bucket.primary);
    const secondary = normalizeWindow(bucket.secondary);
    if (!primary && !secondary) return [];
    return [{ id: text(bucket.limitId) || text(id), name: text(bucket.limitName), primary, secondary }];
  });
}

export function normalizePlanType(value) {
  const plan = text(value).toLowerCase();
  return plan === 'unknown' ? '' : plan;
}

export function limitsPlanType(result) {
  return normalizePlanType(result?.rateLimitsByLimitId?.codex?.planType) || normalizePlanType(result?.rateLimits?.planType);
}

// Keep reset inventory from the same read-only quota sample, without card IDs
// or arbitrary provider fields. Missing inventory is not a zero balance.
export function normalizeResetCredits(result) {
  const value = result?.rateLimitResetCredits;
  if (!value || !Number.isInteger(value.availableCount) || value.availableCount < 0) return null;
  return { availableCount: value.availableCount,
    credits: Array.isArray(value.credits) ? value.credits.map(card => {
      const expires = Number.isFinite(card.expiresAt) && card.expiresAt > 0 ? new Date(card.expiresAt * 1000) : null;
      return { resetType: text(card.resetType), status: text(card.status),
        expiresAt: expires && Number.isFinite(expires.getTime()) ? expires.toISOString() : null };
    }) : null };
}

/** A bounded account RPC exchange. Credential refresh is explicit; no model request. */
export async function readCodexAccountStatus({
  command, env, includeRateLimits = false, spawnProcess = spawn,
  timeoutMs = includeRateLimits ? 45000 : 12000,
  credentialStore,
  refreshToken = false,
  onProcess,
  signal,
}) {
  const before = await readCodexAuthMetadata(env.CODEX_HOME);
  const result = await new Promise((resolve, reject) => {
    let child, timer, killTimer, forceSettleTimer, buffer = '', settled = false, stopping = false, account = null;
    let outcome = null;
    const settle = () => {
      if (settled || !outcome) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      clearTimeout(forceSettleTimer);
      signal?.removeEventListener?.('abort', abort);
      if (outcome.error) reject(outcome.error);
      else resolve({ account, usage: outcome.usage });
    };
    const finish = (error, usage = null) => {
      if (settled || stopping) return;
      stopping = true;
      outcome = {
        error: error instanceof Error ? error : (error ? new Error(error) : null),
        usage,
      };
      clearTimeout(timer);
      child?.stdin?.end();
      if (!child || child.exitCode != null) {
        settle();
        return;
      }
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        if (child.exitCode == null) child.kill('SIGKILL');
      }, 1000);
      killTimer.unref?.();
      forceSettleTimer = setTimeout(settle, 2000);
      forceSettleTimer.unref?.();
    };
    const abort = () => {
      const error = new Error('Codex account check cancelled');
      error.name = 'AbortError';
      error.code = 'ABORT_ERR';
      finish(error);
    };
    const send = message => {
      if (!settled && !stopping) child.stdin.write(JSON.stringify(message) + '\n');
    };
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener?.('abort', abort, { once: true });
    try {
      child = spawnProcess(command, ['app-server', '--listen', 'stdio://',
        ...(credentialStore === 'file' ? ['-c', 'cli_auth_credentials_store="file"'] : [])], {
        env, stdio: ['pipe', 'pipe', 'ignore'],
      });
      child.on('error', () => finish('Codex account check failed'));
      child.on('close', () => {
        if (stopping) settle();
        else finish('Codex account connection closed');
      });
      child.stdin.on('error', () => finish('Codex account connection closed'));
      child.stdout.on('data', chunk => {
        if (settled || stopping) return;
        buffer += chunk;
        if (buffer.length > 1024 * 1024) return finish('Codex account response is too large');
        let end;
        while (!settled && (end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          let message;
          try { message = JSON.parse(line); } catch { continue; }
          if (message.method || ![1, 2, 3].includes(message.id)) continue;
          if (message.error) {
            // Never pass provider errors, stdout, or credentials to the browser.
            if (message.id === 3) finish(null, { status: 'unavailable', buckets: [] });
            else finish('Codex account check failed');
            continue;
          }
          if (message.id === 1) {
            send({ method: 'initialized', params: {} });
            send({ id: 2, method: 'account/read', params: { refreshToken } });
          } else if (message.id === 2) {
            if (!Object.hasOwn(message.result || {}, 'account')) {
              finish('Codex account response is invalid');
              continue;
            }
            const value = message.result.account;
            if (value !== null && (typeof value !== 'object' || !text(value.type))) {
              finish('Codex account response is invalid');
              continue;
            }
            account = value ? {
              type: text(value.type), email: text(value.email), planType: text(value.planType), name: text(value.name),
            } : null;
            if (!includeRateLimits) finish(null);
            else if (account?.type === 'chatgpt') send({ id: 3, method: 'account/rateLimits/read', params: {} });
            else finish(null, { status: account ? 'unsupported' : 'signed_out', buckets: [] });
          } else if (message.id === 3) {
            const buckets = normalizeLimits(message.result);
            account.planType = limitsPlanType(message.result) || account.planType;
            finish(null, { status: buckets.length ? 'ready' : 'unavailable', buckets,
              resetCredits: normalizeResetCredits(message.result) });
          }
        }
      });
      timer = setTimeout(() => {
        if (includeRateLimits && account) finish(null, { status: 'unavailable', buckets: [] });
        else finish('Codex account check timed out');
      }, timeoutMs);
      timer.unref?.();
      Promise.resolve(onProcess?.(child)).then(() => {
        send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'remotelab_account_status', version: '1.0.0' } } });
      }, () => finish('Codex account ownership could not be recorded'));
    } catch {
      finish('Codex account check failed');
    }
  });
  const after = await readCodexAuthMetadata(env.CODEX_HOME);
  if (!refreshToken && before.revision !== after.revision) throw new Error('Codex account changed; check status again');
  if (result.account?.type === 'chatgpt' && result.account.email && result.account.email === after.email) {
    result.account.name ||= after.name;
  }
  return {
    ...result,
    accountRevision: codexAccountRevision(after.revision, result.account),
    credentialRevision: after.revision,
    checkedAt: new Date().toISOString(),
  };
}
