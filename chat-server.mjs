#!/usr/bin/env node
import { join } from 'path';
import { pruneSessionCatalog } from './chat/session-meta-store.mjs';
import { startRuntimeHealth } from './chat/runtime-health.mjs';
import { startRecentErrorServiceSource } from './chat/recent-error-service-source.mjs';
import { startRecentErrorAlerts } from './chat/recent-error-alerts.mjs';
import { startCacheRelease } from './chat/cache-release.mjs';
import { startWorkbenchAdmission } from './lib/workbench-admission.mjs';

const http = await import('http');
// Finish the mail worker's shared async dependency graph before starting the
// remaining dynamic imports. Node 18 can strand this import when they overlap.
const embeddedMailWorker = await import('./lib/embedded-mail-worker.mjs');
const [
  {
    CHAT_PORT, CHAT_BIND_HOST, SECURE_COOKIES, MEMORY_DIR, CONFIG_DIR, PUBLIC_BASE_URL,
    INDX_SITE_READER_ENABLED,
  },
  { handleRequest },
  apiRequestLog,
  usageLedger,
  usageObservations,
  ws,
  sessionManager,
  triggers,
  recurringSchedules,
  automationResources,
  sessionAutoArchive,
  groupFeedReview,
  tools,
  { ensureDir, cleanupAtomicTemps },
  guestWeChatConnectorStartup,
  codexAccountMonitor,
  personalCodexAuth,
] = await Promise.all([
  import('./lib/config.mjs'),
  import('./chat/router.mjs'),
  import('./chat/api-request-log.mjs'),
  import('./chat/usage-ledger.mjs'),
  import('./chat/usage-events.mjs'),
  import('./chat/ws.mjs'),
  import('./chat/session-manager.mjs'),
  import('./chat/triggers.mjs'),
  import('./chat/recurring-schedules.mjs'),
  import('./chat/automation-resources.mjs'),
  import('./chat/session-auto-archive.mjs'),
  import('./chat/group-feed-review.mjs'),
  import('./lib/tools.mjs'),
  import('./chat/fs-utils.mjs'),
  import('./lib/guest-wechat-connector-startup.mjs'),
  import('./chat/codex-account-monitor.mjs'),
  import('./chat/personal-codex-auth.mjs'),
]);

await startWorkbenchAdmission(CONFIG_DIR);
let ready = false;
let resolveReady;
const serverReady = new Promise(resolve => { resolveReady = resolve; });
const server = http.createServer((req, res) => {
  if (!ready) { res.writeHead(503); res.end('Instance is recovering'); return; }
  const requestLog = apiRequestLog.startApiRequestLog(req, res);
  handleRequest(req, res).catch(err => {
    requestLog.markError(err);
    console.error('Unhandled request error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Internal Server Error');
    }
  });
});

// Bind the instance's single control endpoint before any scheduler starts writing.
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(CHAT_PORT, CHAT_BIND_HOST, resolve);
});
const { takeSessionListMetrics, startSessionListVersionCheck } = await import('./chat/router-session-main-routes.mjs');
const stopRuntimeHealth = startRuntimeHealth({ takeSessionListMetrics });
const stopSessionListVersionCheck = startSessionListVersionCheck();
const stopRecentErrorServiceSource = startRecentErrorServiceSource();
const stopRecentErrorAlerts = startRecentErrorAlerts();
const cacheRelease = startCacheRelease();
await cleanupAtomicTemps(CONFIG_DIR);
// Old immutable catalog bodies retain a full day for in-flight readers.
const catalogCleanup = setInterval(() => { void pruneSessionCatalog().catch(error => console.error('[session-catalog]', error.message)); }, 3600_000);
catalogCleanup.unref();
for (const dir of [MEMORY_DIR, join(MEMORY_DIR, 'tasks')]) {
  await ensureDir(dir);
}

await apiRequestLog.initApiRequestLog();
await usageLedger.initUsageLedger();
await tools.ensureDefaultMicroAgentToolRegistrationAsync();

ws.attachWebSocket(server);
await sessionManager.startDetachedRunObservers();
await triggers.reconcileTriggeredSessionOwnership();
triggers.startTriggerScheduler();
recurringSchedules.startRecurringScheduleScheduler({
  createScheduledTrigger: triggers.createScheduledTrigger,
  countOpenScheduleTriggers: triggers.countOpenScheduleTriggers,
  getScheduleTriggerCounts: triggers.getScheduleTriggerCounts,
  getScheduleRenewalBatch: triggers.getScheduleRenewalBatch,
  publishScheduleRenewal: (await import('./chat/automation-confirmations.mjs')).publishScheduleRenewal,
  publishGateFailureNotice: (await import('./chat/automation-confirmations.mjs')).publishGateFailureNotice,
  publishLifecycleNotice: (await import('./chat/automation-confirmations.mjs')).publishLifecycleNotice,
  onMaterialized: () => triggers.processDueTriggersNow(),
  ensureEventResources: async (wakeCause, quietPeriods) => {
    await serverReady;
    return automationResources.startAutomationResourceObserver({ wakeCause, quietPeriods });
  },
  releaseEventResources: automationResources.releaseAutomationResourceObserver,
});
sessionAutoArchive.startSessionAutoArchive();
groupFeedReview.startGroupFeedReview();
const stopCodexAccountMonitor = codexAccountMonitor.startCodexAccountMonitor({
  reconcileUnbinds: personalCodexAuth.personalCodexAuthManager.reconcileUnbinds,
});

const mailWorker = await embeddedMailWorker.startEmbeddedMailWorker({
  createSession: sessionManager.createSession,
  submitHttpMessage: sessionManager.submitHttpMessage,
  saveAttachments: sessionManager.saveAttachments,
});

let indxSiteReader;
async function shutdown() {
  stopRuntimeHealth();
  stopSessionListVersionCheck();
  stopRecentErrorServiceSource();
  stopRecentErrorAlerts();
  cacheRelease.stop();
  clearInterval(catalogCleanup);
  if (!ready) return;
  ready = false;
  server.close();
  server.closeIdleConnections?.();
  console.log('Shutting down chat server...');
  // Drain completion receipts, not background model calls. Unfinished reviews
  // retain their persisted retry state; foreground runners are separate.
  sessionManager.stopDetachedAssistantPrompts();
  if (mailWorker) mailWorker.stop();
  if (indxSiteReader) {
    await new Promise(resolve => {
      indxSiteReader.close(resolve);
      indxSiteReader.closeAllConnections();
    });
  }
  await apiRequestLog.closeApiRequestLog();
  await usageLedger.closeUsageLedger();
  triggers.stopTriggerScheduler();
  recurringSchedules.stopRecurringScheduleScheduler();
  automationResources.stopAutomationResourceObserver();
  sessionAutoArchive.stopSessionAutoArchive();
  groupFeedReview.stopGroupFeedReview();
  stopCodexAccountMonitor();
  await personalCodexAuth.personalCodexAuthManager.shutdown();
  await sessionManager.killAll();
  await usageObservations.usageEvents.idle();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

ready = true;
resolveReady();
if (INDX_SITE_READER_ENABLED) {
  try {
    const { INDX_SITE_READER_ORIGIN } = await import('./lib/indx-site-reader.mjs');
    if (process.platform !== 'linux' || PUBLIC_BASE_URL !== INDX_SITE_READER_ORIGIN) {
      throw new Error('Static site reader is available only on the INDX Linux instance');
    }
    const { startIndxSiteReader } = await import('./chat/indx-site-reader.mjs');
    indxSiteReader = await startIndxSiteReader();
    const { address, port } = indxSiteReader.address();
    console.log(`[indx-site-reader] listening on http://${address}:${port}`);
  } catch (error) {
    console.error('[indx-site-reader] could not start:', error.message);
  }
}
{
  console.log(`Chat server listening on http://${CHAT_BIND_HOST}:${CHAT_PORT}`);
  console.log(`Cookie mode: ${SECURE_COOKIES ? 'Secure (HTTPS)' : 'Non-secure (localhost)'}`);
  void (async () => {
    try {
      const result = await guestWeChatConnectorStartup.ensureGuestWeChatConnectorStartup();
      if (result?.attempted) {
        console.log(`[startup] guest WeChat connector ensure: ${result.stdout || result.reason}`);
      }
    } catch (error) {
      console.error(`[startup] guest WeChat connector ensure failed: ${error?.message || error}`);
    }
  })();
}
