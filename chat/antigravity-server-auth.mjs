import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CONFIG_DIR, INSTANCE_LOCAL_ACCESS_BOUNDARY_ENFORCED, IS_GUEST_INSTANCE } from '../lib/config.mjs';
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

// The application never enables personal credentials on the shared owner instance.
// Its operator must run the opted-in guest under a dedicated Unix account.
export function serverAntigravityEnabled(personId) {
  return process.platform === 'linux' && IS_GUEST_INSTANCE && INSTANCE_LOCAL_ACCESS_BOUNDARY_ENFORCED
    && validSourcePerson(personId) && process.env.REMOTELAB_SERVER_ANTIGRAVITY_PERSON_ID?.trim() === personId;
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

export function createServerAntigravityAuth({ root = join(CONFIG_DIR, 'server-antigravity'), startWorker = spawn,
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
  async function status(id) {
    const revision = await readBinding(id);
    const job = jobs.get(id);
    return { bound: Boolean(revision), login: job ? { phase: job.submitted ? 'verifying' : job.url ? 'authorize' : 'starting',
      url: job.submitted ? '' : job.url, expiresAt: job.expiresAt } : null, error: failures.get(id) || '' };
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
        if (/eligibility|not eligible/i.test(error.stderr || '')) throw fail('Google 账号未通过 Antigravity 资格校验。');
        throw fail('Google 已返回授权，但 SG 未能通过 agy usage 验证。请检查账号和服务器连接。');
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
    start: locked(async id => {
      if (jobs.has(id)) return status(id);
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
      const job = { revision, home, command, env, child, submitted: false, url: '', expiresAt: Date.now() + LOGIN_TTL,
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
      return status(id);
    }),
    submit: locked(async (id, code) => {
      personDir(id);
      if (typeof code !== 'string' || !codePattern.test(code)) throw fail('请输入 Google 页面显示的授权码。', 400);
      const job = jobs.get(id);
      if (!job?.url || job.submitted || job.controller.signal.aborted || Date.now() >= job.expiresAt) {
        throw fail('没有待完成的授权，请重新开始。');
      }
      job.url = '';
      job.submitted = true;
      job.child.stdin.write(code + '\n');
      return status(id);
    }),
    cancel: locked(async id => {
      personDir(id);
      stop(jobs.get(id));
      return status(id);
    }),
    disconnect: locked(async id => {
      const revision = await readBinding(id);
      stop(jobs.get(id));
      if (revision) {
        await removeToken(profile(id, revision));
        await rm(pointer(id), { force: true });
      }
      failures.delete(id);
      return status(id);
    }),
    async getRevision(id) { return allowed(id) ? readBinding(id) : ''; },
    async requireHome(id, expected) {
      if (!revisionPattern.test(expected || '') || !allowed(id) || await readBinding(id) !== expected) {
        throw fail('这条请求使用的个人 Antigravity 绑定已变化，请重新发送。');
      }
      const home = profile(id, expected);
      const credential = await lstat(token(home)).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
      if (!credential?.isFile() || !credential.size) throw fail('个人 Antigravity 授权已失效，请在设置页重新绑定。');
      return home;
    },
  };
}
export const antigravityServerAuth = createServerAntigravityAuth();
