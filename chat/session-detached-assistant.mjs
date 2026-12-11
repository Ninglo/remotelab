import { spawn } from 'child_process';
import { createInterface } from 'readline';
import { buildToolProcessEnv } from '../lib/user-shell-env.mjs';
import { createToolInvocation, resolveCommand, resolveCwd } from './process-runner.mjs';
import { applyProviderRuntimeEnv } from './runtime-policy.mjs';
import { codexAccounts } from '../lib/codex-accounts.mjs';
import { appendUsageLedgerRecord, buildDetachedUsageLedgerRecord } from './usage-ledger.mjs';
import { captureBackgroundPrompt } from './prompt-review.mjs';

const DEFAULT_TIMEOUT_MS = 3 * 60 * 1000; // 3 minutes
const shutdown = new AbortController();
export function stopDetachedAssistantPrompts() { shutdown.abort(); }

function appendDetachedPromptUsage(sessionMeta, usageEvent, usageTracking = {}, state = 'completed') {
  if (!usageTracking || !usageEvent) return false;
  try {
    const record = buildDetachedUsageLedgerRecord({
      session: sessionMeta,
      usageEvent,
      tracking: {
        ...usageTracking,
        state,
      },
    });
    if (!record) return false;
    return appendUsageLedgerRecord(record);
  } catch (error) {
    console.error(`[usage-ledger] Failed to append detached prompt usage for ${sessionMeta?.id?.slice?.(0, 8) || 'unknown'}: ${error.message}`);
    return false;
  }
}

export async function runDetachedAssistantPrompt(sessionMeta, prompt, options = {}) {
  const { signal } = shutdown;
  signal.throwIfAborted();
  await captureBackgroundPrompt(sessionMeta, prompt, options.usageTracking?.operation).catch(() => console.error('[prompt-review] Background prompt capture failed'));
  const {
    folder,
    tool,
    model,
    effort,
    thinking,
  } = sessionMeta;

  if (!tool) {
    throw new Error('Detached assistant prompt requires an explicit tool');
  }

  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULT_TIMEOUT_MS;

  const invocation = await createToolInvocation(tool, prompt, {
    dangerouslySkipPermissions: true,
    model: options.model ?? model,
    effort: options.effort ?? effort,
    thinking: options.thinking ?? thinking,
    systemPrefix: Object.prototype.hasOwnProperty.call(options, 'systemPrefix')
      ? options.systemPrefix
      : '',
    developerInstructions: options.developerInstructions,
  });
  const resolvedCmd = await resolveCommand(invocation.command);
  const resolvedFolder = resolveCwd(folder);
  let env = buildToolProcessEnv(invocation.envOverrides || {});
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  env = applyProviderRuntimeEnv(tool, env, {
    runtimeFamily: invocation.runtimeFamily,
  });
  const account = invocation.runtimeFamily === 'codex-json'
    ? await codexAccounts.acquireForRun({ sessionId: sessionMeta.id || '', model: options.model ?? model,
      waitTimeoutMs: timeoutMs, isCancelled: () => signal.aborted }) : null;
  if (account) {
    env.CODEX_HOME = account.home;
    env.CODEX_SQLITE_HOME = account.sqliteHome;
    if (account.id !== 'default') invocation.args.unshift('-c', 'cli_auth_credentials_store="file"');
  }

  let proc;
  try {
    signal.throwIfAborted();
    proc = spawn(resolvedCmd, invocation.args, {
      cwd: resolvedFolder,
      env,
      signal,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) { await account?.lease.release(); throw error; }
  return new Promise((resolve, reject) => {
    let settled = false;
    account?.lease.setToolProcessId(proc.pid).catch(() => {});
    proc.stdin.end();

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill('SIGTERM'); } catch {}
      setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch {}
      }, 5000);
      reject(new Error(`Detached assistant prompt timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    const rl = createInterface({ input: proc.stdout });
    const textParts = [];
    let latestUsageEvent = null;

    rl.on('line', (line) => {
      const events = invocation.adapter.parseLine(line);
      for (const evt of events) {
        if (evt.type === 'message' && evt.role === 'assistant') {
          textParts.push(evt.content || '');
        } else if (evt.type === 'usage') {
          latestUsageEvent = evt;
        }
      }
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(err);
    });

    proc.on('close', async (code) => {
      clearTimeout(timer);
      await account?.lease.release().catch(() => {});
      if (settled) return;
      settled = true;
      if (latestUsageEvent && options.usageTracking) {
        appendDetachedPromptUsage(sessionMeta, latestUsageEvent, {
          tool: options.tool ?? tool,
          model: options.model ?? model,
          effort: options.effort ?? effort,
          ...options.usageTracking,
        }, code === 0 ? 'completed' : 'failed');
      }
      const raw = textParts.join('\n').trim();
      if (code !== 0 && !raw) {
        reject(new Error(`${tool} exited with code ${code}`));
        return;
      }
      resolve(raw);
    });
  });
}
