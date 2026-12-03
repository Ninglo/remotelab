import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PUBLIC_PAGES_DIR } from '../lib/config.mjs';
import { isEmployeeStaticPublication, isStaticPublicationSlug, STATIC_PUBLICATION_METADATA } from '../lib/site-publication-policy.mjs';
import { requireEmployeeSite } from './employee-site-auth.mjs';

// This runs before static resolution, including JSON, images and downloads.
export async function checkEmployeeStaticAccess(req, res, pathname, root = PUBLIC_PAGES_DIR) {
  if (!pathname.startsWith('/public-pages/')) return false;
  const slug = pathname.split('/')[2];
  if (!slug || !isStaticPublicationSlug(slug)) return false;
  let policy;
  try { policy = JSON.parse(await readFile(join(root, slug, STATIC_PUBLICATION_METADATA), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return false; // Existing unmanaged publications remain unchanged.
    res.writeHead(503, { 'Cache-Control': 'no-store' }); res.end('Site configuration unavailable'); return true;
  }
  if (!isEmployeeStaticPublication(policy)) return false;
  if (!await requireEmployeeSite(req, res)) return true;
  req.employeeStaticPage = true;
  return false;
}
