import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createCodexDriver } from './native/codex.mjs';
import { buildToolProcessEnv } from '../lib/user-shell-env.mjs';
import { codexAccounts } from '../lib/codex-accounts.mjs';
import { enforceModelSourceAccess } from '../lib/model-source-scope.mjs';
import { enforceUsageQuota } from '../lib/usage-quota-gate.mjs';
import { resolveRunnableSessionFolder } from './session-folder.mjs';
import { resolveCommand } from './process-runner.mjs';
import { appendUsageLedgerRecord, buildDetachedUsageLedgerRecord } from './usage-ledger.mjs';

// Only the fork is writable. No user input, normal turn, tools, delivery or Session binding.
export async function compactNativeCopy({ command, cwd, env, options, signal }) {
  signal.throwIfAborted();
  const { promise, resolve, reject } = Promise.withResolvers();
  let compacted = false, metrics, child;
  const driver = createCodexDriver({
    cwd, options, send: frame => child.stdin.write(JSON.stringify(frame) + '\n'),
    onError: reject,
    onEvent(event) {
      if (event.type === 'remotelab.context_compacted') compacted = true;
      if (event.type === 'remotelab.context_metrics') metrics = event;
    },
    onSettled(turn) {
      if (turn.status === 'completed' && compacted) resolve();
      else reject(new Error('Missing successful native compaction receipt'));
    },
  });
  child = spawn(command, driver.args, { env, cwd, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise(done => child.once('close', done));
  const abort = () => reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  child.once('error', reject);
  child.stdin.on('error', reject);
  child.once('exit', () => reject(new Error('Codex exited during compaction')));
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('error', reject);
  lines.on('line', line => {
    try { driver.handle(JSON.parse(line)); } catch (error) { reject(error); }
  });
  try {
    const [copy] = await Promise.all([driver.compactCopy(), promise]);
    signal.throwIfAborted();
    return { threadId: copy.threadId, metrics };
  } finally {
    signal.removeEventListener('abort', abort);
    driver.close();
    child.stdin.end();
    const stop = setTimeout(() => child.kill('SIGKILL'), 3000);
    if (signal.aborted) child.kill('SIGTERM');
    await closed;
    clearTimeout(stop);
    lines.close();
  }
}

export async function prepareIdleCopy({ session, run, manifest, signal }) {
  const sessionId = session.id;
  const runId = 'idle_' + run.id;
  const model = run.model;
  await enforceModelSourceAccess('codex', manifest.modelSourcePersonId, { managed: manifest.managedProviderSource });
  await enforceUsageQuota({ tool: 'codex', personId: manifest.modelSourcePersonId, operationGroup: 'background' });
  const { cwd } = await resolveRunnableSessionFolder(manifest.folder);
  const command = await resolveCommand('codex');
  signal.throwIfAborted();
  // Reserve spare shared capacity only. Never queue, rebind or spend a personal subscription.
  const slot = await codexAccounts.tryAcquireForRun({ runId, sessionId, model, reserveOnly: true,
    isCancelled: () => signal.aborted });
  try {
    if (slot.scope !== 'shared') throw new Error('Unexpected background account scope');
    const env = buildToolProcessEnv({ CODEX_HOME: slot.home, CODEX_SQLITE_HOME: slot.sqliteHome,
      REMOTELAB_SESSION_ID: sessionId, REMOTELAB_RUN_ID: runId });
    const copy = await compactNativeCopy({ command, cwd, env, signal, options: {
      model, threadId: run.codexThreadId, disableApps: true, ruleRecoverySessionId: sessionId,
      codexConfigOverrides: slot.id === 'default' ? [] : ['cli_auth_credentials_store="file"'],
    } });
    if (copy.metrics) {
      const entry = buildDetachedUsageLedgerRecord({ session, usageEvent: copy.metrics,
        tracking: { runId, tool: 'codex', model, internalOperation: 'context_compaction_worker' } });
      if (entry) appendUsageLedgerRecord(entry);
    }
    return { threadId: copy.threadId, contextTokens: copy.metrics?.contextTokens };
  } finally {
    await slot.lease.release();
  }
}
