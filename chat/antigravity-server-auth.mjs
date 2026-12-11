import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CONFIG_DIR } from '../lib/config.mjs';
import { readRecord, writeDurableJson } from '../lib/durable-records.mjs';
import { validSourcePerson } from '../lib/model-source-scope.mjs';
import { resolveToolCommandPathAsync } from '../lib/tools.mjs';
import { createKeyedTaskQueue } from './fs-utils.mjs';

const LOGIN_TTL = 300_000;
const codePattern = /^[A-Za-z0-9_./~+-]{8,2048}$/;
const revisionPattern = /^[a-f0-9-]{36}$/;
const worker = fileURLToPath(new URL('../scripts/antigravity-ssh-login.py', import.meta.url));
const runFile = promisify(execFile);
const fail = (message, status = 409) => Object.assign(new Error(message), { status });

function usageFailure(error) {
  const stderr = typeof error.stderr === 'string' ? error.stderr.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '') : '';
  // Extract only known diagnostics. Never log CLI output, exception messages or OAuth data.
  const http = stderr.match(/\b(?:HTTP(?:\/\d(?:\.\d)?)?(?:\s+(?:status|error))?(?:\s+code)?|status\s+code|response\s+status)\s*[:=]?\s*([45]\d{2})\b/i)?.[1];
  const provider = stderr.match(/\b(ACCESS_TOKEN_SCOPE_INSUFFICIENT|SERVICE_DISABLED|ORG_RESTRICTION_VIOLATION|LOCATION_POLICY_VIOLATED|RATE_LIMIT_EXCEEDED|RESOURCE_EXHAUSTED|PERMISSION_DENIED|UNAUTHENTICATED|FAILED_PRECONDITION|DEADLINE_EXCEEDED|UNAVAILABLE|PermissionDenied|ResourceExhausted|FailedPrecondition|DeadlineExceeded|invalid_grant)\b/i)?.[1];
  const network = stderr.match(/\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|no such host|i\/o timeout|connection refused|connection reset|context deadline exceeded|TLS handshake timeout|x509)\b/i)?.[1];
  const accountDenied = /\baccount (?:is )?not eligible for (?:Google )?Antigravity\b/i.test(stderr);
  const eligibility = /eligibility|not eligible/i.test(stderr);
  const reason = accountDenied ? 'account-not-eligible' : network ? 'network-failure'
    : error.killed ? 'process-killed' : (provider || http) ? 'upstream-error'
      : eligibility ? 'eligibility-check-error' : 'usage-error';
  return {
    eligibility, reason, httpStatus: http ? Number(http) : null,
    providerCode: provider || null, networkError: network?.toLowerCase() || null,
    exitCode: Number.isInteger(error.code) ? error.code : null,
    signal: ['SIGTERM', 'SIGKILL', 'SIGINT'].includes(error.signal) ? error.signal : null,
  };
}

export function serverAntigravityEnabled(personId) {
  return process.platform === 'linux' && validSourcePerson(personId);
}

function officialLink(value) {
  try {
    const url = new URL(value);
    return url.origin === 'https://accounts.google.com' && !url.username && !url.password && !url.hash
      && ['/o/oauth2/auth', '/o/oauth2/v2/auth'].includes(url.pathname)
      && url.searchParams.get('response_type') === 'code'
      && url.searchParams.get('redirect_uri') === 'https://antigravity.google/oauth-callback'
      && url.searchParams.get('code_challenge_method') === 'S256'
      && url.searchParams.get('state') && url.searchParams.get('code_challenge');
  } catch { return false; }
}

export function antigravityProfileEnv(home) {
  return { HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_CACHE_HOME: join(home, 'cache'),
    XDG_DATA_HOME: join(home, 'data'), XDG_STATE_HOME: join(home, 'state') };
}

export function createServerAntigravityAuth({ root = join(CONFIG_DIR, 'server-antigravity'), startWorker = spawn, bindingLabel = '个人',
  resolveCommand = () => resolveToolCommandPathAsync('agy'), allowed = serverAntigravityEnabled,
  checkUsage = async (command, cwd, env) => {
    await runFile(command, ['usage'], { cwd, env, timeout: 20_000, maxBuffer: 131_072 });
  } } = {}) {
  const serial = createKeyedTaskQueue();
  const jobs = new Map();
  const failures = new Map();
  const personDir = id => {
    if (!allowed(id) || !validSourcePerson(id)) throw fail('当前账号未开放服务器 Antigravity 绑定。', 403);
    return join(root, id);
  };
  const pointer = id => join(personDir(id), 'binding.json');
  const readBinding = async id => {
    const saved = await readRecord(pointer(id));
    if (saved !== null && !revisionPattern.test(saved?.revision || '')) throw new Error('Antigravity 绑定记录无效。');
    return saved?.revision || '';
  };
  const profile = (id, rev) => join(personDir(id), `profile-${rev}`);
  const token = home => join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
  async function removeToken(home) {
    await rm(token(home), { force: true });
  }
  function stop(job) {
    if (!job) return;
    clearTimeout(job.timer);
    job.controller.abort();
    job.child.kill();
    job.child.stdin.end();
  }
  async function status(id, actor = id) {
    const revision = await readBinding(id);
    const job = jobs.get(id);
    return { bound: Boolean(revision), login: job && job.actor === actor ? { phase: job.submitted ? 'verifying' : job.url ? 'authorize' : 'starting',
      url: job.submitted ? '' : job.url, expiresAt: job.expiresAt } : null, ...(job && job.actor !== actor ? { occupied: true } : {}), error: failures.get(id) || '' };
  }
  function actorJob(id, actor) {
    const job = jobs.get(id);
    if (job && job.actor !== actor) throw fail('另一位有绑定权限的人员正在授权，请等本次授权结束。');
    return job;
  }
  async function finish(id, job, exitCode) {
    if (jobs.get(id) !== job) return;
    clearTimeout(job.timer);
    job.url = '';
    let committed = false;
    try {
      if (job.controller.signal.aborted || exitCode !== 0 || !job.submitted) {
        throw fail(job.submitted ? '授权未完成或授权码已失效，请重新开始。' : '未取得 Google 授权链接，请重新开始。');
      }
      const credential = await lstat(token(job.home));
      if (!credential.isFile() || !credential.size) throw new Error('Google 未返回可用凭据。');
      await chmod(token(job.home), 0o600);
      try { await checkUsage(job.command, job.home, job.env); }
      catch (error) {
        const reference = job.revision.slice(-12);
        const { eligibility, ...diagnostic } = usageFailure(error);
        console.warn('[antigravity-usage] %s', JSON.stringify({ reference, ...diagnostic }));
        const message = eligibility ? 'Google 账号未通过 Antigravity 资格校验。'
          : 'Google 已返回授权，但 SG 未能通过 agy usage 验证。请检查账号和服务器连接。';
        throw fail(`${message}（诊断编号：${reference}）`);
      }
      const old = await readBinding(id);
      await writeDurableJson(pointer(id), { revision: job.revision });
      committed = true;
      if (old) await removeToken(profile(id, old));
    } catch (error) {
      failures.set(id, error.status ? error.message : '无法完成 Antigravity 绑定，请重试。');
    } finally {
      jobs.delete(id);
      // A failed staging home cannot become a routing target.
      if (!committed) await rm(job.home, { recursive: true, force: true });
    }
  }
  const locked = fn => (id, ...args) => serial(id, () => fn(id, ...args));
  return {
    status: locked(status),
    start: locked(async (id, actor = id) => {
      if (actorJob(id, actor)) return status(id, actor);
      const directory = personDir(id);
      const command = await resolveCommand();
      if (!command) throw fail('服务器没有安装 Antigravity CLI。');
      const revision = randomUUID(), home = profile(id, revision);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await mkdir(home, { mode: 0o700 });
      await chmod(directory, 0o700);
      const env = { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', TERM: 'xterm-256color',
        SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 22', ...antigravityProfileEnv(home) };
      const child = startWorker('/usr/bin/python3', ['-I', worker, command], { cwd: home, env, stdio: ['pipe', 'pipe', 'ignore'] });
      const job = { actor, revision, home, command, env, child, submitted: false, url: '', expiresAt: Date.now() + LOGIN_TTL,
        controller: new AbortController() };
      jobs.set(id, job);
      failures.delete(id);
      job.timer = setTimeout(() => stop(job), LOGIN_TTL);
      job.timer.unref();
      child.stdin.on('error', () => {});
      child.once('error', () => { void serial(id, () => finish(id, job, 1)).catch(() => {}); });
      child.once('close', code => { void serial(id, () => finish(id, job, code)).catch(() => {}); });
      const output = createInterface({ input: child.stdout });
      output.on('line', line => {
        if (job.url || job.submitted || job.controller.signal.aborted || line.length > 8192) return;
        try { const { url } = JSON.parse(line); if (typeof url === 'string' && officialLink(url)) job.url = url; }
        catch { /* Ignore malformed worker data. */ }
      });
      return status(id, actor);
    }),
    submit: locked(async (id, code, actor = id) => {
      personDir(id);
      if (typeof code !== 'string' || !codePattern.test(code)) throw fail('请输入 Google 页面显示的授权码。', 400);
      const job = actorJob(id, actor);
      if (!job?.url || job.submitted || job.controller.signal.aborted || Date.now() >= job.expiresAt) {
        throw fail('没有待完成的授权，请重新开始。');
      }
      job.url = '';
      job.submitted = true;
      job.child.stdin.write(code + '\n');
      return status(id, actor);
    }),
    cancel: locked(async (id, actor = id) => {
      personDir(id);
      stop(actorJob(id, actor));
      return status(id, actor);
    }),
    disconnect: locked(async (id, actor = id) => {
      const revision = await readBinding(id);
      stop(actorJob(id, actor));
      if (revision) {
        await removeToken(profile(id, revision));
        await rm(pointer(id), { force: true });
      }
      failures.delete(id);
      return status(id, actor);
    }),
    async getRevision(id) { return allowed(id) ? readBinding(id) : ''; },
    async requireHome(id, expected) {
      if (!revisionPattern.test(expected || '') || !allowed(id) || await readBinding(id) !== expected) {
        throw fail(`这条请求使用的${bindingLabel} Antigravity 绑定已变化，请重新发送。`);
      }
      const home = profile(id, expected);
      const credential = await lstat(token(home)).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
      if (!credential?.isFile() || !credential.size) throw fail(`${bindingLabel} Antigravity 授权已失效，请在设置页重新绑定。`);
      return home;
    },
  };
}
export const antigravityServerAuth = createServerAntigravityAuth();
// Internal singleton key; never accepted from the browser or used as a Person.
export const PUBLIC_ANTIGRAVITY_SLOT = 'person_agy_public_sg';
export const publicAntigravityServerAuth = createServerAntigravityAuth({
  root: join(CONFIG_DIR, 'server-antigravity-public'), bindingLabel: 'SG 公用',
  allowed: id => process.platform === 'linux' && id === PUBLIC_ANTIGRAVITY_SLOT,
});
const publicRevisionPrefix = 'public:';

export function createServerAntigravityRouting({ personal = antigravityServerAuth, shared = publicAntigravityServerAuth } = {}) {
  return {
    async revisionFor(personId, options) {
      const humanFeishu = options.feishuConnectorAuthenticated === true && options.sourceContext?.connector === 'feishu'
        && options.sourceContext.sender?.senderType === 'user';
      if (!serverAntigravityEnabled(personId) || options.internalOperation || options.scheduleId || options.triggerId
          || (options.recordUserMessage === false && !humanFeishu)
          || options.automationAttribution || options.workReference || options.confirmedHandoff) return '';
      const own = await personal.getRevision(personId);
      if (own) return own;
      if (!humanFeishu) return '';
      const rev = await shared.getRevision(PUBLIC_ANTIGRAVITY_SLOT);
      return rev ? publicRevisionPrefix + rev : '';
    },
    requireHome(personId, revision) {
      if (!serverAntigravityEnabled(personId)) throw fail('需要已验证的 Antigravity 请求人。');
      if (revision.startsWith(publicRevisionPrefix)) {
        return shared.requireHome(PUBLIC_ANTIGRAVITY_SLOT, revision.slice(publicRevisionPrefix.length));
      }
      return personal.requireHome(personId, revision);
    },
  };
}
export const serverAntigravityRouting = createServerAntigravityRouting();
