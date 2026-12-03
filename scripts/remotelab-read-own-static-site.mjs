#!/usr/bin/env node
import { Agent, request as httpRequest } from 'node:http';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { INDX_SITE_READER_CONFIG_DIR } from '../lib/config.mjs';
import {
  INDX_SITE_READER_LOCAL_ORIGIN, INDX_SITE_READER_ORIGIN, parseStaticReaderPath, readIndxSiteReaderKey,
} from '../lib/indx-site-reader.mjs';

const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_RENDER_BYTES = 16 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);
// Keep the bearer on the local socket even when the host enables proxy env vars.
const localAgent = new Agent({ keepAlive: true });

function parseOfficialUrl(value) {
  // Check the raw path before WHATWG URL parsing can normalize dot segments.
  const suffix = value?.startsWith(INDX_SITE_READER_ORIGIN + '/') ? value.slice(INDX_SITE_READER_ORIGIN.length) : '';
  const target = parseStaticReaderPath(suffix.split(/[?#]/, 1)[0]);
  if (!target || !target.segments.length || /[\x00-\x20\x7f\\]/.test(value)) {
    throw new Error('Expected a registered INDX HTTPS URL with an explicit /public-pages/<slug>/<file> path');
  }
  return { url: new URL(value), slug: target.slug };
}

function request(url, key, method = 'GET') {
  const localUrl = new URL(url.pathname + url.search, INDX_SITE_READER_LOCAL_ORIGIN);
  return new Promise((resolve, reject) => {
    const req = httpRequest(localUrl, {
      agent: localAgent, method, headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }, resolve);
    req.on('error', reject);
    req.end();
  });
}

function mediaType(response) {
  return (response.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
}

async function readBody(response, consume) {
  const chunks = [];
  for await (const chunk of response) {
    if (!consume(chunk.byteLength)) throw new Error('Response exceeds the reader size limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function checkStatus(response) {
  if (response?.statusCode !== 200) throw new Error(`Reader returned HTTP ${response?.statusCode ?? 'unknown'}`);
}

async function readText(url, key) {
  const response = await request(url, key);
  try {
    checkStatus(response);
    const type = mediaType(response);
    if (!type.startsWith('text/') && !/^application\/(?:javascript|json|xml|[^/]+\+(?:json|xml))$/.test(type)) {
      throw new Error('Expected a textual response');
    }
  } catch (error) {
    response.destroy();
    throw error;
  }
  let remaining = MAX_OUTPUT_BYTES;
  return new TextDecoder('utf-8', { fatal: true }).decode(await readBody(response, size => (remaining -= size) >= 0));
}

async function renderPage({ url, slug }, key) {
  const browserDir = join(INDX_SITE_READER_CONFIG_DIR, 'browser');
  const modulePath = process.env.INDX_SITE_READER_PLAYWRIGHT || process.env.EMPLOYEE_TEST_PLAYWRIGHT
    || join(browserDir, 'node_modules', 'playwright-core', 'index.mjs');
  const executablePath = process.env.INDX_SITE_READER_CHROME || process.env.EMPLOYEE_TEST_CHROME
    || join(browserDir, 'chromium');
  if (!isAbsolute(modulePath) || !isAbsolute(executablePath)) {
    throw new Error('Reader browser overrides must be absolute paths');
  }
  const { chromium } = await import(pathToFileURL(modulePath));
  const browser = await chromium.launch({
    executablePath, timeout: TIMEOUT_MS,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const renderDeadline = setTimeout(() => void browser.close().catch(() => {}), TIMEOUT_MS);
  let navigationError;
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', offline: true });
    await context.routeWebSocket('**/*', socket => socket.close());
    const page = await context.newPage();
    let remaining = MAX_RENDER_BYTES;
    await context.route('**/*', async route => {
      const browserRequest = route.request();
      const actual = new URL(browserRequest.url());
      const target = parseStaticReaderPath(actual.pathname);
      const method = browserRequest.method();
      if (actual.origin !== INDX_SITE_READER_ORIGIN
        || target?.slug !== slug || !['GET', 'HEAD'].includes(method)) {
        return route.abort('blockedbyclient');
      }
      try {
        const response = await request(actual, key, method);
        const type = response.headers['content-type'];
        if (browserRequest.isNavigationRequest()) {
          try {
            checkStatus(response);
            if (!HTML_TYPES.has(mediaType(response))) throw new Error('Render requires an HTML response');
          } catch (error) {
            response.destroy();
            throw error;
          }
        }
        if (response.statusCode !== 200 || !type) {
          response.destroy();
          return route.abort('blockedbyclient');
        }
        const body = await readBody(response, size => (remaining -= size) >= 0);
        await route.fulfill({ status: 200, contentType: type, body, headers: { 'Cache-Control': 'no-store' } });
      } catch (error) {
        if (browserRequest.isNavigationRequest()) navigationError ??= error;
        await route.abort('failed');
      }
    });
    page.setDefaultTimeout(TIMEOUT_MS);
    try {
      await page.goto(url.href, { waitUntil: 'networkidle' });
    } catch (error) {
      if (navigationError) throw navigationError;
      throw new Error('Browser could not render the publication', { cause: error });
    }
    const result = await page.evaluate(cap => ({
      title: document.title.slice(0, cap),
      page_text: (document.body?.innerText ?? '').slice(0, cap),
    }), MAX_OUTPUT_BYTES);
    const output = JSON.stringify(result);
    if (Buffer.byteLength(output) + 1 > MAX_OUTPUT_BYTES) throw new Error('Rendered output exceeds the reader size limit');
    return output + '\n';
  } finally {
    clearTimeout(renderDeadline);
    await browser.close();
  }
}

try {
  const { values, positionals } = parseArgs({ options: { render: { type: 'boolean' }, help: { type: 'boolean' } }, allowPositionals: true });
  if (values.help) {
    console.log('Usage: remotelab-read-own-static-site [--render] <INDX employee publication URL>');
  } else {
    if (positionals.length !== 1) throw new Error('Supply one INDX employee publication URL, or use --help');
    const target = parseOfficialUrl(positionals[0]);
    const key = await readIndxSiteReaderKey();
    process.stdout.write(values.render ? await renderPage(target, key) : await readText(target.url, key));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  localAgent.destroy();
}
