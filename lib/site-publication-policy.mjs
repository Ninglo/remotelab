import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_DIR } from './config.mjs';
import { validateEmployeeGatewaySettings } from './employee-site-gateway.mjs';

export const STATIC_PUBLICATION_METADATA = '_remote_publish.json';

export function isStaticPublicationSlug(slug) {
  return typeof slug === 'string' && /^[a-z0-9][a-z0-9._-]*$/.test(slug);
}

export function isEmployeeStaticPublication(publication) {
  return publication?.access === 'employee';
}

export function validateSiteSsoSettings(settings) {
  if (!settings.sso || settings.sso.enabled === false) return null;
  if (settings.enabled === false || settings.provider === 'muka-sso-gateway') throw Error('Site SSO requires the enabled Feishu device provider');
  const origin = settings.sso.issuerOrigin;
  const url = new URL(origin);
  const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.origin !== origin || url.username || url.password || (url.protocol !== 'https:' && !loopback)) throw Error('Site SSO requires an exact HTTPS issuer origin');
  return { issuerOrigin: origin };
}

export async function loadEmployeeSiteSettings(configDir = CONFIG_DIR) {
  try { return JSON.parse(await readFile(join(configDir, 'site-login.json'), 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return JSON.parse(await readFile(join(configDir, 'qianyan-internal.json'), 'utf8'));
  }
}

export async function siteLoginConfigured(configDir = CONFIG_DIR) {
  try {
    const cfg = await loadEmployeeSiteSettings(configDir);
    if (cfg.provider === 'muka-sso-gateway') validateEmployeeGatewaySettings(cfg);
    else if ((cfg.provider && cfg.provider !== 'feishu-device') || !(cfg.realm && cfg.tenantKey && cfg.feishuConfigPath)) throw new Error('Incomplete employee login configuration');
    validateSiteSsoSettings(cfg);
    return true;
  } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

// Attribution follows the accepted input, never the Session creator or OS user.
export async function resolveSiteCreator(explicitPersonId) {
  const { loadAuthDocument } = await import('./auth-config.mjs');
  const { people } = await loadAuthDocument({ persistMigration: false });
  let personId = explicitPersonId;
  if (!personId && process.env.REMOTELAB_SESSION_ID && process.env.REMOTELAB_REQUEST_ID) {
    const { requests } = await import('../chat/requests.mjs');
    const request = await requests.byRequest(process.env.REMOTELAB_SESSION_ID, process.env.REMOTELAB_REQUEST_ID);
    const identityId = request?.options?.initiatedByIdentityId;
    personId = request?.options?.viewPersonId
      || people.find(p => p.identities?.some(i => i.id === identityId))?.id;
  }
  if (!personId) return null;
  if (!people.some(p => p.id === personId)) throw new Error('Site owner must be an existing verified Person');
  return personId;
}

export async function resolveSitePolicy({ access, ownerPersonId, existing, configDir, legacyAccess = 'public' } = {}) {
  const configured = await siteLoginConfigured(configDir);
  const selected = access || (existing ? existing.access || legacyAccess : configured ? 'employee' : legacyAccess);
  if (!['employee', 'public', 'basic'].includes(selected)) throw new Error('Invalid site access mode');
  if (selected === 'employee') {
    if (!configured) throw new Error('Configure employee site login before publishing an internal site');
    if ((await loadEmployeeSiteSettings(configDir)).enabled === false) throw new Error('Employee site login is disabled');
  }
  const owner = existing?.ownerPersonId || await resolveSiteCreator(ownerPersonId);
  if (selected === 'employee' && !owner) throw new Error('Cannot identify site creator; supply --owner <verified-person-id> outside a human Request');
  return { access: selected, ownerPersonId: owner, adminPersonIds: existing?.adminPersonIds || [] };
}
