import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { loadEmployeeSiteSettings } from './site-publication-policy.mjs';

const clean = (v) => typeof v === 'string' ? v.trim() : '';
const hash = (v) => createHash('sha256').update(v).digest('hex');
const cookie = (req, name) => clean((req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(name + '='))?.slice(name.length + 1));
const sessionToken = req => cookie(req, 'employee_site_session') || cookie(req, 'qianyan_session');
const pendingToken = req => cookie(req, 'employee_site_pending') || cookie(req, 'qianyan_pending');
const RENEW_INTERVAL = 86400_000;
const SESSION_AGE = 30 * RENEW_INTERVAL;

// Shared employee-site login. This never issues a RemoteLab control-plane credential.
// Keep the existing durable store so deployed research-site sessions survive upgrades.
export function createEmployeeSiteIdentity({ configDir, authDocument, registerIdentity, fetchImpl = fetch, now = Date.now,
  loadSettings = () => loadEmployeeSiteSettings(configDir) }) {
  const path = join(configDir, 'qianyan-identity.json');
  let queue = Promise.resolve();
  const verifiedSessions = new WeakMap();
  async function document() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return { pending: {}, sessions: {} }; throw e; }
  }
  async function save(value) {
    await mkdir(configDir, { recursive: true });
    const tmp = path + '.' + randomBytes(8).toString('hex');
    await writeFile(tmp, JSON.stringify(value), { mode: 0o600 }); await rename(tmp, path);
  }
  function serialized(fn) { const result = queue.then(fn); queue = result.catch(() => {}); return result; }
  async function settings() {
    return loadSettings();
  }
  async function app(cfg) {
    return JSON.parse(await readFile(cfg.feishuConfigPath, 'utf8'));
  }
  async function request(url, values, credential) {
    const headers = {};
    if (values) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    if (credential?.appSecret) headers.Authorization = 'Basic ' + Buffer.from(credential.appId + ':' + credential.appSecret).toString('base64');
    else if (credential?.token) headers.Authorization = 'Bearer ' + credential.token;
    const res = await fetchImpl(url, { method: values ? 'POST' : 'GET', headers,
      body: values ? new URLSearchParams(values) : undefined, signal: AbortSignal.timeout(10000) });
    const data = await res.json();
    // OAuth states also carry Feishu numeric codes (e.g. pending = 20094).
    // Let poll handle them before treating nonzero API codes as failures.
    if (!data.error && (!res.ok || data.code && data.code !== 0)) throw new Error('飞书身份服务暂时不可用');
    return data;
  }
  function sessionCookie(name, token, maxAge, req) {
    const secure = req.socket?.encrypted || String(req.headers['x-forwarded-proto']).split(',')[0] === 'https';
    return `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  }
  async function member(req, remoteSession) {
    let cfg; try { cfg = await settings(); } catch { return null; }
    if (cfg.enabled === false) return null;
    const people = (await authDocument()).people || [];
    let remotePerson;
    if (remoteSession?.personId && remoteSession.authKind !== 'service') {
      const p = people.find(p => p.id === remoteSession.personId);
      if (p && (cfg.personIds?.includes(p.id)
        || p.identities?.some(i => i.kind === 'feishu' && i.realm === cfg.realm && i.subjectId))) {
        remotePerson = { id: p.id, name: p.name, auth_kind: 'remotelab',
          feishu_verified: p.identities?.some(i => i.kind === 'feishu' && i.realm === cfg.realm && Boolean(i.subjectId)) === true };
        verifiedSessions.set(remotePerson, { remote: true,
          openId: p.identities?.find(i => i.kind === 'feishu' && i.realm === cfg.realm)?.subjectId });
      }
    }
    const tokens = [...new Set([cookie(req, 'employee_site_session'), cookie(req, 'qianyan_session')].filter(Boolean))];
    if (!tokens.length) return remotePerson || null;
    let d;
    try { d = await document(); } catch (error) { if (remotePerson) return remotePerson; throw error; }
    for (const token of tokens) {
      const entry = d.sessions[hash(token)];
      if (!entry || entry.expiresAt <= now() || entry.tenantKey !== cfg.tenantKey || entry.realm !== cfg.realm) continue;
      const p = people.find(p => p.id === entry.personId);
      if (!p?.identities?.some(i => i.kind === 'feishu' && i.realm === cfg.realm && i.subjectId === entry.openId)) continue;
      if (remotePerson && remotePerson.id !== p.id) continue;
      if (remotePerson) {
        verifiedSessions.set(remotePerson, { remote: true, openId: entry.openId, token, expiresAt: entry.expiresAt });
        return remotePerson;
      }
      const person = { id: p.id, name: p.name, auth_kind: 'feishu' };
      verifiedSessions.set(person, { token, expiresAt: entry.expiresAt });
      return person;
    }
    return remotePerson || null;
  }
  async function begin(req, { restart = false } = {}) {
    return serialized(async () => {
      const cfg = await settings();
      if (cfg.enabled === false) throw new Error('Employee login disabled');
      const credential = await app(cfg), d = await document();
      for (const [id, p] of Object.entries(d.pending)) if (p.expiresAt <= now()) delete d.pending[id];
      for (const [id, s] of Object.entries(d.sessions)) if (s.expiresAt <= now()) delete d.sessions[id];
      const oldKey = hash(pendingToken(req)), old = d.pending[oldKey];
      if (!restart && old?.realm === cfg.realm && old.expiresAt > now()) return { verification_url: old.url, expires_at: old.expiresAt, interval: old.interval / 1000 };
      if (Object.keys(d.pending).length - (old ? 1 : 0) >= 100) throw new Error('登录请求较多，请稍后重试');
      const data = await request('https://accounts.feishu.cn/oauth/v1/device_authorization', { client_id: credential.appId }, credential);
      const url = data.verification_uri_complete || data.verification_uri;
      if (!data.device_code || new URL(url).origin !== 'https://accounts.feishu.cn') throw new Error('飞书授权入口无效');
      const token = randomBytes(32).toString('hex'), interval = Math.max(5, +data.interval || 5) * 1000;
      // Replace only this browser's attempt, and only after the provider succeeds.
      delete d.pending[oldKey];
      d.pending[hash(token)] = { deviceCode: data.device_code, realm: cfg.realm, url, expiresAt: now() + Math.min(600, +data.expires_in || 600) * 1000, nextPollAt: now() + interval, interval };
      await save(d);
      return { verification_url: url, interval: interval / 1000, expires_at: d.pending[hash(token)].expiresAt,
        cookie: sessionCookie('employee_site_pending', token, 600, req) };
    });
  }
  const cookieUntil = (req, token, expiresAt) =>
    sessionCookie('employee_site_session', token, Math.max(0, Math.floor((expiresAt - now()) / 1000)), req);
  async function renew(req, person, { syncCookie = false } = {}) {
    // Update the durable expiry at most once per day. A status check can also
    // align this host's cookie with a renewal that happened on a different host.
    if (!['feishu', 'remotelab'].includes(person?.auth_kind)) return null;
    const verified = verifiedSessions.get(person), sharedToken = cookie(req, 'employee_site_session');
    const isFresh = expiresAt => expiresAt - now() > SESSION_AGE - RENEW_INTERVAL;
    const sync = (token, expiresAt) => syncCookie ? cookieUntil(req, token, expiresAt) : null;
    // Reuse this request's verified expiry; ordinary assets do not queue another read.
    if (verified?.token === sharedToken && isFresh(verified.expiresAt)) return sync(verified.token, verified.expiresAt);
    return serialized(async () => {
      if (verified?.remote && !verified.token && verified.openId) {
        const cfg = await settings();
        if (cfg.enabled === false) return null;
        const p = (await authDocument()).people.find(p => p.id === person.id);
        if (!p?.identities?.some(i => i.kind === 'feishu' && i.realm === cfg.realm && i.subjectId === verified.openId)) return null;
        const d = await document(), token = randomBytes(32).toString('hex');
        d.sessions[hash(token)] = { personId: p.id, openId: verified.openId, realm: cfg.realm,
          tenantKey: cfg.tenantKey, expiresAt: now() + SESSION_AGE };
        await save(d);
        verifiedSessions.set(person, { token, expiresAt: now() + SESSION_AGE });
        return sessionCookie('employee_site_session', token, SESSION_AGE / 1000, req);
      }
      const token = verified?.token || sessionToken(req); if (!token) return null;
      const d = await document(), entry = d.sessions[hash(token)];
      const rechecked = await member(req, null);
      if (!rechecked || rechecked.id !== person.id || entry?.personId !== person.id) return null;
      if (sharedToken === token && isFresh(entry.expiresAt)) return sync(token, entry.expiresAt);
      entry.expiresAt = now() + SESSION_AGE;
      await save(d);
      return sessionCookie('employee_site_session', token, SESSION_AGE / 1000, req);
    });
  }
  async function poll(req) {
    return serialized(async () => {
      const cfg = await settings(), d = await document(), key = hash(pendingToken(req)), p = d.pending[key];
      if (cfg.enabled === false || !p || p.expiresAt <= now() || p.realm !== cfg.realm) return { state: 'expired' };
      if (p.nextPollAt > now()) return { state: 'pending', interval: Math.ceil((p.nextPollAt - now()) / 1000) };
      const a = await app(cfg);
      const data = await request('https://open.feishu.cn/open-apis/authen/v2/oauth/token', {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: p.deviceCode, client_id: a.appId, client_secret: a.appSecret });
      if (['authorization_pending', 'slow_down'].includes(data.error)) {
        if (data.error === 'slow_down') p.interval = Math.min(60000, p.interval + 5000);
        p.nextPollAt = now() + p.interval; await save(d); return { state: 'pending', interval: p.interval / 1000 };
      }
      if (!data.access_token) { delete d.pending[key]; await save(d); return { state: 'denied' }; }
      const response = await request('https://open.feishu.cn/open-apis/authen/v1/user_info', null, { token: data.access_token });
      const user = response.data;
      if (!user?.open_id || user.tenant_key !== cfg.tenantKey) {
        delete d.pending[key]; await save(d); return { state: 'wrong_company' };
      }
      const person = await registerIdentity({ realm: cfg.realm, openId: user.open_id, name: user.name });
      const token = randomBytes(32).toString('hex');
      d.sessions[hash(token)] = { personId: person.id, openId: user.open_id, realm: cfg.realm, tenantKey: user.tenant_key, expiresAt: now() + SESSION_AGE };
      delete d.pending[key]; await save(d);
      return { state: 'connected', person: { id: person.id, name: person.name, auth_kind: 'feishu' },
        cookies: [sessionCookie('employee_site_session', token, SESSION_AGE / 1000, req), sessionCookie('employee_site_pending', '', 0, req)] };
    });
  }
  async function logout(req) {
    return serialized(async () => {
      const d = await document();
      for (const name of ['employee_site_session', 'qianyan_session']) delete d.sessions[hash(cookie(req, name))];
      for (const name of ['employee_site_pending', 'qianyan_pending']) delete d.pending[hash(cookie(req, name))];
      await save(d);
      return [sessionCookie('employee_site_session', '', 0, req), sessionCookie('employee_site_pending', '', 0, req),
        sessionCookie('qianyan_session', '', 0, req).replace('Path=/;', 'Path=/api/qianyan/internal;')];
    });
  }
  async function sessionForTransfer(req, person) {
    const verified = verifiedSessions.get(person);
    if (!verified?.token || !(person.auth_kind === 'feishu' || person.feishu_verified === true)) return null;
    // Recheck revocation and the exact provider identity before issuing a code.
    const current = await member({ headers: { cookie: 'employee_site_session=' + verified.token } }, null);
    return current?.id === person.id ? verified.token : null;
  }
  async function cookieForTransfer(req, token) {
    if (!/^[a-f0-9]{64}$/.test(token || '')) return null;
    const person = await member({ headers: { cookie: 'employee_site_session=' + token } }, null);
    if (!person) return null;
    const verified = verifiedSessions.get(person);
    return cookieUntil(req, token, verified.expiresAt);
  }
  return { member, begin, poll, renew, logout, sessionForTransfer, cookieForTransfer };
}
