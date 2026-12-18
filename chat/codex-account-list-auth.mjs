import { codexAccounts } from '../lib/codex-accounts.mjs';
import { readCodexAuthMetadata, codexAccountRevision } from '../lib/codex-account-status.mjs';
import { resolveToolCommandPathAsync } from '../lib/tools.mjs';
import { isSharedCodexAccount } from '../lib/codex-account-ownership.mjs';

export function createCodexAccountListAuthManager({ createManager, pool = codexAccounts,
  resolveCommand = () => resolveToolCommandPathAsync('codex') } = {}) {
  let login = null;
  let operationTail = Promise.resolve();
  const serialize = operation => {
    const result = operationTail.then(operation, operation);
    operationTail = result.catch(() => {});
    return result;
  };
  const withList = async status => ({ ...status, accountList: await pool.list() });
  async function readStatus() {
    if (login) {
      const status = await login.manager.getStatus();
      if (status.loggedIn) {
        const completed = login;
        try {
          await pool.inspect(await pool.account(completed.id), await resolveCommand(), completed.lease, { includeRateLimits: false });
          const list = await pool.list();
          if (list.accounts.find(a => a.id === completed.id)?.routingEnabled) await pool.select(completed.id);
        } finally {
          login = null; await completed.lease.release();
        }
        return readStatus();
      }
      if (!status.deviceLoginActive) { await login.lease.release(); login = null; }
      return withList(status);
    }
    const account = await pool.account();
    if (account.removedAt) return withList({ available: Boolean(await resolveCommand()), loggedIn: false,
      phase: 'idle', deviceLoginActive: false, account: null, error: '' });
    if (!account.account) await pool.refresh(account.id, await resolveCommand());
    const current = await pool.account(account.id);
    const metadata = await readCodexAuthMetadata(current.home);
    const loggedIn = !current.credentialIssue && !!current.account && (!!metadata.revision || current.id === 'default');
    return withList({ available: Boolean(await resolveCommand()), loggedIn,
      phase: loggedIn ? 'authenticated' : current.credentialIssue ? 'failed' : 'idle', deviceLoginActive: false,
      account: loggedIn ? current.account : null, accountRevision: codexAccountRevision(metadata.revision, current.account),
      checkedAt: current.checkedAt || new Date().toISOString(), error: current.credentialIssue || '' });
  }
  async function startLogin({ label = '', accountId, restart = false } = {}) {
    if (login && !restart) return readStatus();
    if (login) { await login.manager.stopActiveLogin(); await login.lease.release(); login = null; }
    const account = accountId ? await pool.account(accountId) : await pool.add(label);
    if (!isSharedCodexAccount(account) || account.removedAt) throw new Error('找不到可管理的公共账号');
    // Stop new assignments before a login can replace this cache. The account
    // becomes eligible again only after inspect validates its ownership.
    await pool.mutate(data => { data.accounts.find(a => a.id === account.id).credentialIssue = '账号正在重新授权，请完成登录'; });
    const lease = await pool.lease(account, { wait: false });
    if (!lease) {
      await pool.mutate(data => { data.accounts.find(a => a.id === account.id).credentialIssue = account.credentialIssue || ''; });
      throw new Error('这个账号正在执行任务，请等任务结束后重新登录');
    }
    const manager = createManager({ resolveHome: () => account.home, resolveCommand,
      resolveSqliteHome: () => account.sqliteHome || account.home,
      onProcess: child => lease.setToolProcessId(child.pid),
      onLoginExit: () => { void serialize(() => login?.manager === manager ? readStatus() : null)
        .catch(() => { /* The saved account remains available for status recovery. */ }); },
      credentialStore: account.id === 'default' ? undefined : 'file' });
    login = { id: account.id, manager, lease };
    try { return withList(await manager.startDeviceLogin({ restart: true })); }
    catch (error) { login = null; await lease.release(); throw error; }
  }
  return {
    getStatus: () => serialize(readStatus),
    startDeviceLogin: options => serialize(() => startLogin(options)),
    async getRateLimits() {
      if (login) return { status: 'unavailable', buckets: [], accountRevision: '' };
      const account = await pool.refresh(null, await resolveCommand());
      return account.usage || { status: 'unavailable', buckets: [], accountRevision: '' };
    },
    async listAccounts({ refresh = false } = {}) { return pool.list({ refresh, command: await resolveCommand() }); },
    async setAccountPolicy(autoSwitch, balanceSessions, routingAccountIds, skipFreePlan) {
      return pool.policy(autoSwitch, balanceSessions, routingAccountIds, skipFreePlan);
    },
    async setAccountRouting(accountId, enabled, allocation = {}) {
      return pool.setRoutingSettings(accountId, { ...(enabled !== undefined ? { enabled } : {}), ...allocation });
    },
    removeAccount: accountId => serialize(async () => {
      if (login?.id === accountId) {
        await login.manager.stopActiveLogin(); await login.lease.release(); login = null;
      }
      return pool.remove(accountId);
    }),
    switchAccount: ({ accountId } = {}) => serialize(async () => {
      if (!accountId) return startLogin({ restart: true });
      await pool.select(accountId); return readStatus();
    }),
    logout: () => serialize(async () => {
      const account = await pool.account(); const lease = await pool.lease(account, { wait: false });
      if (!lease) throw new Error('这个账号正在执行任务，请等任务结束后退出');
      try {
        const manager = createManager({ resolveHome: () => account.home, resolveCommand,
          resolveSqliteHome: () => account.sqliteHome || account.home,
          credentialStore: account.id === 'default' ? undefined : 'file' });
        await manager.logout(); await pool.inspect(account, await resolveCommand(), lease); return readStatus();
      } finally { await lease.release(); }
    }),
  };
}
