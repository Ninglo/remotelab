import { readBody } from '../lib/utils.mjs';
import { validSourcePerson } from '../lib/model-source-scope.mjs';
import { antigravityServerAuth, publicAntigravityServerAuth, PUBLIC_ANTIGRAVITY_SLOT, serverAntigravityEnabled } from './antigravity-server-auth.mjs';

export function publicAntigravityBindingAccess({ personId, browser, restricted, administrator },
  binderIds = process.env.REMOTELAB_PUBLIC_ANTIGRAVITY_BINDER_PERSON_IDS || '') {
  if (!browser || restricted || !validSourcePerson(personId)) return { canManage: false, canDisconnect: false };
  return { canManage: Boolean(administrator || binderIds.split(',').some(id => id.trim() === personId)),
    canDisconnect: Boolean(administrator) };
}

export async function handleAntigravityServerAuth({ req, res, pathname, authSession, writeJson,
  manager = antigravityServerAuth, shared = publicAntigravityServerAuth, enabled = serverAntigravityEnabled,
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
  const account = isPublic ? PUBLIC_ANTIGRAVITY_SLOT : personId;
  const binding = isPublic ? shared : manager;
  const access = isPublic ? publicAccess(req, authSession) : { canManage: true, canDisconnect: true };
  try {
    if (action === 'status' && req.method === 'GET') {
      const status = access.canManage ? await binding.status(account, personId)
        : { bound: Boolean(await binding.getRevision(account)) };
      writeJson(res, 200, { ...status, ...access });
      return true;
    }
    if (req.method === 'POST' && ['start', 'submit', 'cancel', 'disconnect'].includes(action)) {
      if (!access.canManage || (action === 'disconnect' && !access.canDisconnect)) {
        writeJson(res, 403, { error: action === 'disconnect' ? '仅管理员可解除 SG 公用绑定。' : '请由有绑定权限的人员在本人网页登录后操作。' });
        return true;
      }
      if (req.headers['sec-fetch-site'] === 'cross-site' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
        writeJson(res, 403, { error: '请在设置页完成操作。' });
        return true;
      }
      let body;
      try { body = JSON.parse(await readBody(req, 4096) || '{}'); } catch { body = null; }
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => action !== 'submit' || key !== 'code')) {
        writeJson(res, 400, { error: '无效的授权请求。' });
        return true;
      }
      const result = action === 'submit' ? await binding.submit(account, body.code, personId) : await binding[action](account, personId);
      writeJson(res, 200, { ...result, ...access });
      return true;
    }
    writeJson(res, 404, { error: '不存在的授权操作。' });
  } catch (error) {
    writeJson(res, error.status || 500, { error: error.status ? error.message : '服务器无法完成 Antigravity 授权操作。' });
  }
  return true;
}
