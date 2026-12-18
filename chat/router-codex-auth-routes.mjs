import { codexAuthManager } from './codex-auth.mjs';
import { readBody } from '../lib/utils.mjs';

export async function handleCodexAuthRoutes({
  req,
  res,
  pathname,
  authSession,
  writeJson,
  authManager = codexAuthManager,
}) {
  if (!pathname.startsWith('/api/codex-auth')) return false;
  res.setHeader?.('Cache-Control', 'private, no-store');

  if (pathname === '/api/codex-auth/accounts' && req.method === 'GET') {
    try {
      const refresh = new URL(req.url || pathname, 'http://localhost').searchParams.get('refresh') === '1';
      writeJson(res, 200, { accountList: await authManager.listAccounts({ refresh }) });
    } catch { writeJson(res, 500, { error: 'Failed to read Codex account list' }); }
    return true;
  }

  if (pathname === '/api/codex-auth/accounts/policy' && req.method === 'POST') {
    try {
      const body = JSON.parse(await readBody(req, 4096) || '{}');
      writeJson(res, 200, { accountList: await authManager.setAccountPolicy(
        body.autoSwitch, body.balanceSessions, body.routingAccountIds, body.skipFreePlan) });
    } catch { writeJson(res, 400, { error: 'Invalid Codex account policy' }); }
    return true;
  }

  if (pathname === '/api/codex-auth/accounts/routing' && req.method === 'POST') {
    try {
      const body = JSON.parse(await readBody(req, 4096) || '{}');
      const allocation = {};
      for (const key of ['maxConcurrent', 'priority']) if (Object.hasOwn(body, key)) allocation[key] = body[key];
      writeJson(res, 200, { accountList: await authManager.setAccountRouting(body.accountId, body.enabled, allocation) });
    } catch { writeJson(res, 400, { error: 'Invalid Codex account routing setting' }); }
    return true;
  }

  if (pathname === '/api/codex-auth/status' && req.method === 'GET') {
    try {
      writeJson(res, 200, { codexAuth: await authManager.getStatus() });
    } catch (error) {
      writeJson(res, 500, { error: error.message || 'Failed to check Codex login' });
    }
    return true;
  }

  if (pathname === '/api/codex-auth/accounts/remove' && req.method === 'POST') {
    try {
      const body = JSON.parse(await readBody(req, 4096) || '{}');
      writeJson(res, 200, { accountList: await authManager.removeAccount(body.accountId) });
    } catch { writeJson(res, 400, { error: 'Failed to remove shared Codex account' }); }
    return true;
  }

  if (pathname === '/api/codex-auth/rate-limits' && req.method === 'GET') {
    try {
      const force = new URL(req.url || pathname, 'http://localhost').searchParams.get('refresh') === '1';
      writeJson(res, 200, { codexUsage: await authManager.getRateLimits({ force }) });
    } catch {
      writeJson(res, 200, { codexUsage: { status: 'unavailable', buckets: [], accountRevision: '' } });
    }
    return true;
  }

  if (pathname === '/api/codex-auth/logout' && req.method === 'POST') {
    try {
      writeJson(res, 200, { codexAuth: await authManager.logout() });
    } catch (error) {
      writeJson(res, 500, { error: error.message || 'Failed to log out of Codex' });
    }
    return true;
  }

  if (pathname === '/api/codex-auth/switch-account' && req.method === 'POST') {
    try {
      const raw = await readBody(req, 4096);
      const payload = raw ? JSON.parse(raw) : {};
      writeJson(res, 200, { codexAuth: await authManager.switchAccount({ accountId: payload.accountId }) });
    } catch (error) {
      writeJson(res, 500, { error: error.message || 'Failed to switch Codex account' });
    }
    return true;
  }

  if (pathname === '/api/codex-auth/device-login' && req.method === 'POST') {
    let payload = {};
    try {
      const body = await readBody(req, 4096);
      payload = body ? JSON.parse(body) : {};
    } catch {
      writeJson(res, 400, { error: 'Invalid request body' });
      return true;
    }
    try {
      const codexAuth = await authManager.startDeviceLogin({
        restart: payload?.restart === true,
        accountId: payload?.accountId,
        label: payload?.label,
      });
      writeJson(res, 200, { codexAuth });
    } catch (error) {
      writeJson(res, 500, { error: error.message || 'Failed to start Codex login' });
    }
    return true;
  }

  writeJson(res, 404, { error: 'Codex login route not found' });
  return true;
}
