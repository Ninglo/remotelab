import { readBody } from '../lib/utils.mjs';
import { antigravityServerAuth, publicAntigravityServerAuth, PUBLIC_ANTIGRAVITY_SLOT, serverAntigravityEnabled } from './antigravity-server-auth.mjs';

export async function handleAntigravityServerAuth({ req, res, pathname, authSession, writeJson,
  manager = antigravityServerAuth, shared = publicAntigravityServerAuth, enabled = serverAntigravityEnabled, canManagePublic = () => false }) {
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
  const manage = !isPublic || canManagePublic(req, authSession);
  try {
    if (action === 'status' && req.method === 'GET') {
      const status = manage ? await binding.status(account, personId)
        : { bound: Boolean(await binding.getRevision(account)) };
      writeJson(res, 200, { ...status, canManage: manage });
      return true;
    }
    if (req.method === 'POST' && ['start', 'submit', 'cancel', 'disconnect'].includes(action)) {
      if (!manage) {
        writeJson(res, 403, { error: '请由现任管理员在本人网页登录后管理 SG 公用号。' });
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
      writeJson(res, 200, { ...result, canManage: true });
      return true;
    }
    writeJson(res, 404, { error: '不存在的授权操作。' });
  } catch (error) {
    writeJson(res, error.status || 500, { error: error.status ? error.message : '服务器无法完成 Antigravity 授权操作。' });
  }
  return true;
}
