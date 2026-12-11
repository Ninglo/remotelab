import { readBody } from '../lib/utils.mjs';
import { validSourcePerson } from '../lib/model-source-scope.mjs';
import { antigravityServerAuth, serverAntigravityEnabled } from './antigravity-server-auth.mjs';
import { publicAntigravityAccounts } from './antigravity-public-accounts.mjs';

const publicBodyKeys = { start: ['label', 'accountId', 'revision'], submit: ['code'], cancel: [], disconnect: ['accountId', 'revision'],
  routing: ['accountId', 'revision', 'label', 'priority', 'maxConcurrent', 'enabled'] };

export function publicAntigravityBindingAccess({ personId, browser, restricted, administrator },
  binderIds = process.env.REMOTELAB_PUBLIC_ANTIGRAVITY_BINDER_PERSON_IDS || '') {
  if (!browser || restricted || !validSourcePerson(personId)) return { canManage: false, canDisconnect: false };
  return { canManage: Boolean(administrator || binderIds.split(',').some(id => id.trim() === personId)),
    canDisconnect: Boolean(administrator) };
}

export async function handleAntigravityServerAuth({ req, res, pathname, authSession, writeJson,
  manager = antigravityServerAuth, shared = publicAntigravityAccounts, enabled = serverAntigravityEnabled,
  publicAccess = () => ({ canManage: false, canDisconnect: false }) }) {
  const prefix = '/api/antigravity-server-auth/';
  if (!pathname.startsWith(prefix)) return false;
  res.setHeader('Cache-Control', 'private, no-store');
  const personId = authSession?.personId;
  if (authSession?.authKind === 'service' || !enabled(personId)) {
    writeJson(res, 403, { error: '请用已开放绑定的本人账号登录网页。' });
    return true;
  }
  const route = pathname.slice(prefix.length);
  const isPublic = route.startsWith('public/');
  const action = isPublic ? route.slice('public/'.length) : route;
  const access = isPublic ? publicAccess(req, authSession) : { canManage: true, canDisconnect: true };
  try {
    if (action === 'status' && req.method === 'GET') {
      const refresh = isPublic && new URL(req.url || pathname, 'http://localhost').searchParams.get('refresh') === '1';
      const status = isPublic ? await shared.status(personId, access, { refresh }) : await manager.status(personId);
      writeJson(res, 200, { ...status, ...access });
      return true;
    }
    if (req.method === 'POST' && (['start', 'submit', 'cancel', 'disconnect'].includes(action) || (isPublic && action === 'routing'))) {
      const adminOnly = isPublic && ['disconnect', 'routing'].includes(action);
      if (!access.canManage || (adminOnly && !access.canDisconnect)) {
        writeJson(res, 403, { error: adminOnly ? '仅管理员可管理公用账号分配或移出账号。' : '请由有绑定权限的人员在本人网页登录后操作。' });
        return true;
      }
      if (req.headers['sec-fetch-site'] === 'cross-site' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
        writeJson(res, 403, { error: '请在设置页完成操作。' });
        return true;
      }
      let body;
      try { body = JSON.parse(await readBody(req, 4096) || '{}'); } catch { body = null; }
      const keys = isPublic ? publicBodyKeys[action] : action === 'submit' ? ['code'] : [];
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !keys.includes(key))
          || (isPublic && action === 'start' && (Object.hasOwn(body, 'accountId')
            ? Object.hasOwn(body, 'label') : Object.hasOwn(body, 'revision')))) {
        writeJson(res, 400, { error: '无效的授权请求。' });
        return true;
      }
      const result = isPublic ? await shared.mutate(action, body, personId, access)
        : action === 'submit' ? await manager.submit(personId, body.code) : await manager[action](personId);
      writeJson(res, 200, { ...result, ...access });
      return true;
    }
    writeJson(res, 404, { error: '不存在的授权操作。' });
  } catch (error) {
    writeJson(res, error.status || 500, { error: error.status ? error.message : '服务器无法完成 Antigravity 授权操作。' });
  }
  return true;
}
