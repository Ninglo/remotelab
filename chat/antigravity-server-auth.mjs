import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { CONFIG_DIR } from '../lib/config.mjs';
import { readRecord, writeDurableJson } from '../lib/durable-records.mjs';
import { validSourcePerson } from '../lib/model-source-scope.mjs';
import { resolveToolCommandPathAsync } from '../lib/tools.mjs';
import { createKeyedTaskQueue } from './fs-utils.mjs';

const LOGIN_TTL = 300_000;
const codePattern = /^[A-Za-z0-9_./~+-]{8,2048}$/;
export const antigravityRevisionPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const runFile = promisify(execFile);
const fail = (message, status = 409) => Object.assign(new Error(message), { status });

export function antigravityUsageFailure(error) {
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
      && ['response_type', 'redirect_uri', 'code_challenge_method', 'state', 'code_challenge']
        .every(key => url.searchParams.getAll(key).length === 1)
      && url.searchParams.get('response_type') === 'code'
      && url.searchParams.get('redirect_uri') === 'https://antigravity.google/oauth-callback'
      && url.searchParams.get('code_challenge_method') === 'S256'
      && url.searchParams.get('state') && url.searchParams.get('code_challenge');
  } catch { return false; }
}

export function antigravityProfileEnv(home, hostHome = '') {
  if (home && home === hostHome) {
    return { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'),
      XDG_DATA_HOME: join(home, '.local', 'share'), XDG_STATE_HOME: join(home, '.local', 'state') };
  }
  // Keep managed logins, quota checks and runs on agy's per-profile SSH file store.
  return { HOME: home, SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 22',
    XDG_CONFIG_HOME: join(home, 'config'), XDG_CACHE_HOME: join(home, 'cache'),
    XDG_DATA_HOME: join(home, 'data'), XDG_STATE_HOME: join(home, 'state') };
}

const cliDir = home => join(home, '.gemini', 'antigravity-cli');
const tokenBase = home => join(cliDir(home), 'antigravity-oauth-token');
async function fileInfo(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

// agy selects a store by marker, even when a stale token from the other store exists.
export async function antigravityCredentialFile(home, host = false) {
  const base = tokenBase(home);
  const marker = host ? join(home, '.gemini', 'antigravity-unified-session') : base + '-unified-session';
  const path = await fileInfo(marker) ? base + '-unified' : base;
  const info = await fileInfo(path);
  return info?.isFile() && info.size ? path : null;
}

export const runAntigravityUsage = (command, home, hostHome = '') => runFile(command, ['usage', '--json'], {
  cwd: home, env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', ...antigravityProfileEnv(home, hostHome) },
  timeout: 20_000, maxBuffer: 131_072,
});

export function createServerAntigravityAuth({ root = join(CONFIG_DIR, 'server-antigravity'), linkTimeoutMs = 10_000, bindingLabel = '个人',
  bindingPath = (_id, directory) => join(directory, 'binding.json'),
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
  const pointer = id => bindingPath(id, personDir(id));
  const readBinding = async id => {
    const saved = await readRecord(pointer(id));
    if (saved !== null && !antigravityRevisionPattern.test(saved?.revision || '')) throw new Error('Antigravity 绑定记录无效。');
    return saved;
  };
  const profile = (id, rev) => join(personDir(id), `profile-${rev}`);
  async function removeToken(home) {
    const base = tokenBase(home);
    await Promise.all([base, base + '-unified'].map(path => rm(path, { force: true })));
  }
  function stop(job, failure = '') {
    if (!job || job.stopped) return;
    clearTimeout(job.timer);
    job.stopped = true;
    job.failure = failure;
    job.url = '';
    job.child.kill('SIGKILL');
    job.child.stdin.end();
  }
  async function status(id, actor = id) {
    const binding = await readBinding(id);
    const job = jobs.get(id);
    return { bound: Boolean(binding), login: job && job.actor === actor ? { phase: job.submitted ? 'verifying' : job.url ? 'authorize' : 'starting',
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
    let stage = 'credential';
    const reference = job.revision.slice(-12);
    try {
      if (job.stopped) {
        if (job.failure) failures.set(id, job.failure);
        return;
      }
      if (exitCode !== 0 || !job.submitted) {
        throw fail(job.submitted ? '授权未完成或授权码已失效，请重新开始。' : '未取得 Google 授权链接，请检查服务器的 Antigravity CLI 是否支持 login --no-browser。');
      }
      const credential = await antigravityCredentialFile(job.home);
      if (!credential) throw Object.assign(new Error(), { code: 'AGY_CREDENTIAL_MISSING' });
      await chmod(credential, 0o600);
      try { await checkUsage(job.command, job.home, job.env); }
      catch (error) {
        const { eligibility, ...diagnostic } = antigravityUsageFailure(error);
        console.warn('[antigravity-usage] %s', JSON.stringify({ reference, ...diagnostic }));
        const message = eligibility ? 'Google 账号未通过 Antigravity 资格校验。'
          : 'Google 已返回授权，但 SG 未能通过 agy usage 验证。请检查账号和服务器连接。';
        throw fail(`${message}（诊断编号：${reference}）`);
      }
      stage = 'binding';
      const old = await readBinding(id);
      const label = job.label ?? old?.label;
      await writeDurableJson(pointer(id), { revision: job.revision, ...(label ? { label } : {}) });
      committed = true;
      stage = 'cleanup';
      if (old) await removeToken(profile(id, old.revision));
    } catch (error) {
      if (error.status) failures.set(id, error.message);
      else {
        const code = ['AGY_CREDENTIAL_MISSING', 'ENOENT', 'EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EDQUOT', 'EIO']
          .includes(error.code) ? error.code : 'OTHER';
        console.warn('[antigravity-binding] %s', JSON.stringify({ reference, stage, code }));
        const message = { credential: '登录命令已结束，但服务器未能读取该账号的独立凭据。',
          binding: '账号验证通过，但服务器未能保存绑定记录。', cleanup: '新绑定已保存，但旧凭据清理失败。' }[stage];
        failures.set(id, `${message}（诊断编号：${reference}）`);
      }
    } finally {
      jobs.delete(id);
      // A failed staging home cannot become a routing target.
      if (!committed) await rm(job.home, { recursive: true, force: true });
    }
  }
  const locked = fn => (id, ...args) => serial(id, () => fn(id, ...args));
  return {
    status,
    takeFailure(id) {
      const message = failures.get(id) || '';
      failures.delete(id);
      return message;
    },
    start: locked(async (id, actor = id, label) => {
      if (actorJob(id, actor)) return status(id, actor);
      const directory = personDir(id);
      const command = await resolveCommand();
      if (!command) throw fail('服务器没有安装 Antigravity CLI。');
      const revision = randomUUID(), home = profile(id, revision);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await mkdir(cliDir(home), { recursive: true, mode: 0o700 });
      await chmod(directory, 0o700);
      const env = { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', ...antigravityProfileEnv(home) };
      const child = spawn(command, ['login', '--no-browser'], { cwd: home, env, stdio: ['pipe', 'pipe', 'ignore'] });
      const job = { actor, label, revision, home, command, env, child, submitted: false, url: '', expiresAt: Date.now() + linkTimeoutMs };
      jobs.set(id, job);
      failures.delete(id);
      job.timer = setTimeout(() => stop(job, '获取 Google 授权链接超时，请重新开始。'), linkTimeoutMs).unref();
      child.stdin.on('error', () => {});
      child.once('error', () => { void serial(id, () => finish(id, job, 1)).catch(() => {}); });
      child.once('close', code => { void serial(id, () => finish(id, job, code)).catch(() => {}); });
      // The CLI prints the URL on its own line. Ignore all menu and prompt text and never log stdout.
      const output = createInterface({ input: child.stdout });
      output.on('line', line => {
        if (job.url || job.submitted || job.stopped || line.length > 8192) return;
        const url = line.trim();
        if (!url.startsWith('https://accounts.google.com/') || !officialLink(url)) return;
        clearTimeout(job.timer);
        job.url = url;
        job.expiresAt = Date.now() + LOGIN_TTL;
        job.timer = setTimeout(() => stop(job, 'Google 授权已超时，请重新开始。'), LOGIN_TTL).unref();
      });
      return status(id, actor);
    }),
    submit: locked(async (id, code, actor = id) => {
      personDir(id);
      if (typeof code !== 'string' || !codePattern.test(code)) throw fail('请输入 Google 页面显示的授权码。', 400);
      const job = actorJob(id, actor);
      if (!job?.url || job.submitted || job.stopped || Date.now() >= job.expiresAt) {
        throw fail('没有待完成的授权，请重新开始。');
      }
      job.url = '';
      job.submitted = true;
      job.child.stdin.end(code + '\n');
      return status(id, actor);
    }),
    cancel: locked(async (id, actor = id) => {
      personDir(id);
      stop(actorJob(id, actor));
      return status(id, actor);
    }),
    disconnect: locked(async (id, actor = id) => {
      const binding = await readBinding(id);
      stop(actorJob(id, actor));
      if (binding) {
        await removeToken(profile(id, binding.revision));
        await rm(pointer(id), { force: true });
      }
      failures.delete(id);
      return status(id, actor);
    }),
    async getBinding(id) { return allowed(id) ? readBinding(id) : null; },
    async getRevision(id) { return allowed(id) ? (await readBinding(id))?.revision || '' : ''; },
    async requireHome(id, expected) {
      if (!antigravityRevisionPattern.test(expected || '') || !allowed(id) || (await readBinding(id))?.revision !== expected) {
        throw fail(`这条请求使用的${bindingLabel} Antigravity 绑定已变化，请重新发送。`);
      }
      const home = profile(id, expected);
      if (!await antigravityCredentialFile(home)) {
        throw Object.assign(fail(`${bindingLabel} Antigravity 授权已失效，请在设置页重新绑定。`), { code: 'AGY_CREDENTIAL_MISSING' });
      }
      return home;
    },
  };
}
export const antigravityServerAuth = createServerAntigravityAuth();
