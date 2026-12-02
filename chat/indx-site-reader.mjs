import { timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { createServer, ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { INDX_SITE_READER_PORT, PUBLIC_PAGES_DIR } from '../lib/config.mjs';
import {
  INDX_SITE_READER_EXCLUSIONS_FILE, INDX_SITE_READER_HOST, INDX_SITE_READER_IDENTITY,
  INDX_SITE_READER_KEY_FILE, INDX_SITE_READER_OWNER, parseStaticReaderPath, readIndxSiteReaderKey,
} from '../lib/indx-site-reader.mjs';
import { isStaticPublicationSlug, STATIC_PUBLICATION_METADATA } from '../lib/site-publication-policy.mjs';
import { startApiRequestLog } from './api-request-log.mjs';
import { staticContentType } from './static-content-type.mjs';

const DIRECTORY_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY;
const FILE_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const MISSING_PATH = new Set(['ENOENT', 'ENOTDIR', 'ELOOP']);
const additionalContentTypes = {
  '.csv': 'text/csv; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.mjs': 'application/javascript',
  '.wasm': 'application/wasm',
  '.xml': 'application/xml',
};

async function authorized(req, keyFile) {
  const supplied = /^Bearer ([0-9a-f]{64})$/i.exec(req.headers.authorization ?? '');
  try {
    const expected = await readIndxSiteReaderKey(keyFile);
    return !!supplied && timingSafeEqual(Buffer.from(supplied[1]), Buffer.from(expected));
  } catch {
    return false;
  }
}

async function loadExclusions(path) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const rules = JSON.parse(raw);
  if (!Array.isArray(rules) || !rules.every(slug => typeof slug === 'string' && isStaticPublicationSlug(slug))) {
    throw new Error('Invalid reader exclusions');
  }
  return rules;
}

// Pin the published directory so policy and content come from the same
// generation even if the publisher renames it while this request is running.
function openAt(directory, name, flags) {
  return open(`/proc/self/fd/${directory.fd}/${name}`, flags);
}

async function openAsset(site, segments) {
  let directory = site;
  try {
    for (const segment of segments.slice(0, -1)) {
      const child = await openAt(directory, segment, DIRECTORY_FLAGS);
      if (directory !== site) await directory.close();
      directory = child;
    }
    return await openAt(directory, segments.at(-1), FILE_FLAGS);
  } finally {
    if (directory !== site) await directory.close();
  }
}

export async function startIndxSiteReader({
  port = INDX_SITE_READER_PORT, publicPagesDir = PUBLIC_PAGES_DIR,
  keyFile = INDX_SITE_READER_KEY_FILE, exclusionsFile = INDX_SITE_READER_EXCLUSIONS_FILE,
} = {}) {
  async function handle(req, res) {
    const pathname = (req.url || '').split('?', 1)[0];
    const slug = /^\/public-pages\/([a-z0-9][a-z0-9._-]*)(?:\/|$)/.exec(pathname)?.[1] ?? null;
    const log = startApiRequestLog(req, res, {
      serviceReader: { identity: INDX_SITE_READER_IDENTITY, slug, port: server.address()?.port },
    });
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const deny = (status, reason, headers = {}) => {
      log.markDenied(reason);
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
      res.end(req.method === 'HEAD' ? undefined : `${reason}\n`);
    };

    try {
      if (!await authorized(req, keyFile)) return deny(401, 'invalid_bearer', { 'WWW-Authenticate': 'Bearer' });
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(405, 'method_not_allowed', { Allow: 'GET, HEAD' });
      const target = parseStaticReaderPath(pathname);
      if (!target) return deny(403, 'path_not_allowed');

      let site;
      try {
        site = await open(join(publicPagesDir, target.slug), DIRECTORY_FLAGS);
      } catch (error) {
        if (MISSING_PATH.has(error.code)) return deny(404, 'site_not_found');
        throw error;
      }
      try {
        let metadata;
        try {
          metadata = await openAt(site, STATIC_PUBLICATION_METADATA, FILE_FLAGS);
        } catch (error) {
          if (MISSING_PATH.has(error.code)) return deny(403, 'unmanaged_site');
          throw error;
        }
        let publication;
        try {
          if (!(await metadata.stat()).isFile()) return deny(403, 'unmanaged_site');
          publication = JSON.parse(await metadata.readFile('utf8'));
        } finally {
          await metadata.close();
        }

        if (publication?.access !== 'employee') return deny(403, 'access_not_employee');
        if (publication.ownerPersonId !== INDX_SITE_READER_OWNER) return deny(403, 'owner_not_allowed');
        if ((await loadExclusions(exclusionsFile)).includes(target.slug)) return deny(403, 'site_excluded');
        const filename = target.segments.at(-1)?.toLowerCase();
        if (filename === STATIC_PUBLICATION_METADATA) return deny(403, 'path_not_allowed');
        if (!filename) return deny(404, 'asset_not_found');

        let asset;
        try {
          asset = await openAsset(site, target.segments);
        } catch (error) {
          if (MISSING_PATH.has(error.code)) return deny(404, 'asset_not_found');
          throw error;
        }
        try {
          const stat = await asset.stat();
          if (!stat.isFile()) return deny(404, 'asset_not_found');
          const type = additionalContentTypes[extname(filename)] || staticContentType(filename, true);
          res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size });
          if (req.method === 'HEAD') return res.end();
          await pipeline(asset.createReadStream({ autoClose: false }), res);
        } finally {
          await asset.close();
        }
      } finally {
        await site.close();
      }
    } catch {
      if (res.headersSent || res.destroyed) res.destroy();
      else deny(503, 'reader_unavailable');
    }
  }

  const server = createServer((req, res) => void handle(req, res));
  server.on('connect', (req, socket) => {
    const res = new ServerResponse(req);
    res.assignSocket(socket);
    res.setHeader('Connection', 'close');
    res.once('finish', () => socket.end());
    void handle(req, res);
  });
  server.listen(port, INDX_SITE_READER_HOST);
  await once(server, 'listening');
  return server;
}
