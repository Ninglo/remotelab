import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { INDX_SITE_READER_CONFIG_DIR, INDX_SITE_READER_PORT } from './config.mjs';
import { isStaticPublicationSlug } from './site-publication-policy.mjs';

export const INDX_SITE_READER_IDENTITY = 'indx-static-site-reader';
export const INDX_SITE_READER_ORIGIN = 'https://index.jiujianian.dev';
export const INDX_SITE_READER_OWNER = 'person_7a8d672dc6425cc25c75ffc7';
export const INDX_SITE_READER_HOST = '127.0.0.1';
export const INDX_SITE_READER_KEY_FILE = join(INDX_SITE_READER_CONFIG_DIR, 'index.key');
export const INDX_SITE_READER_EXCLUSIONS_FILE = join(INDX_SITE_READER_CONFIG_DIR, 'exclusions.json');
export const INDX_SITE_READER_LOCAL_ORIGIN = `http://${INDX_SITE_READER_HOST}:${INDX_SITE_READER_PORT}`;

export function parseStaticReaderPath(pathname) {
  const match = /^\/public-pages\/([^/]+)(?:\/(.*))?$/.exec(pathname);
  if (!match || !isStaticPublicationSlug(match[1])) return null;
  try {
    const segments = match[2] ? match[2].split('/').map(decodeURIComponent) : [];
    if (segments.some(segment => !segment || segment.startsWith('.') || /[/\\%\x00-\x1f\x7f]/.test(segment))) return null;
    return { slug: match[1], segments };
  } catch {
    return null;
  }
}

export async function readIndxSiteReaderKey(path = INDX_SITE_READER_KEY_FILE) {
  if (!isAbsolute(path)) throw new Error('Reader key path must be absolute');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || stat.size < 64 || stat.size > 66) {
      throw new Error('Reader key must be a mode 0600 file containing a 256-bit hex key');
    }
    const key = (await file.readFile('utf8')).trim();
    if (!/^[0-9a-f]{64}$/i.test(key)) throw new Error('Invalid reader key format');
    return key;
  } finally {
    await file.close();
  }
}
