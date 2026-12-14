// node scripts/run-with-clean-instance-env.mjs node tests/test-chat-sidebar-topic-layout-browser.mjs <Playwright module> [Chromium executable]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setIsolatedTestHome } from './isolate-test-environment.mjs';

const [modulePath, executablePath] = process.argv.slice(2);
assert.ok(modulePath, 'Pass the Playwright module path');
const { chromium } = await import(pathToFileURL(resolve(modulePath)));
const home = await mkdtemp(join(tmpdir(), 'topic-layout-browser-'));
setIsolatedTestHome(home);
const config = join(home, '.config/remotelab');
await mkdir(config, { recursive: true });
await writeFile(join(config, 'auth.json'), JSON.stringify({ token: 'fixture-token' }));
await writeFile(join(config, 'auth-sessions.json'), JSON.stringify({ fixture: { role: 'owner', expiry: Date.now() + 3600000 } }));
const port = 44000 + Math.floor(Math.random() * 10000);
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['chat-server.mjs'], {
  env: { ...process.env, CHAT_PORT: String(port), REMOTELAB_CONFIG_DIR: config, SECURE_COOKIES: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser;
try {
  await new Promise((resolveReady, reject) => {
    const timer = setTimeout(() => reject(Error(`Startup timed out: ${logs}`)), 15000);
    server.stderr.on('data', chunk => { logs += chunk; });
    server.stdout.on('data', chunk => {
      logs += chunk;
      if (logs.includes('Chat server listening')) { clearTimeout(timer); resolveReady(); }
    });
    server.once('exit', code => { clearTimeout(timer); reject(Error(`Server exited ${code}: ${logs}`)); });
  });
  const request = async (path, method, body) => {
    const response = await fetch(base + path, { method, headers: {
      Cookie: 'session_token=fixture', 'Content-Type': 'application/json',
    }, body: JSON.stringify(body) });
    const data = await response.json();
    assert.ok(response.ok, `${method} ${path}: ${JSON.stringify(data)}`);
    return data;
  };
  const create = async (name, group, sourceId = 'chat') => (await request('/api/sessions', 'POST', { name, group, sourceId, tool: 'codex', folder: home })).session.id;
  const old = await create('Older frontend work', 'Product', 'feishu');
  const current = await create('Other work', 'Operations');
  const newFeishu = await create('Recent Feishu work', 'Research', 'feishu');
  const latest = await create(`Latest frontend work ${'very-long-title-'.repeat(20)}`, 'Product');
  const pin = await create('Pinned work', 'Operations', 'feishu');
  const archive = await create('Archived work', 'Product', 'feishu');
  await request(`/api/sessions/${pin}`, 'PATCH', { pinned: true });
  await request(`/api/sessions/${archive}`, 'PATCH', { archived: true });

  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
  const errors = [];
  for (const viewport of [{ width: 1120, height: 820 }, { width: 340, height: 600 }]) {
    const mobile = viewport.width < 768;
    const context = await browser.newContext({ viewport, locale: mobile ? 'zh-CN' : 'en-US', hasTouch: mobile,
      colorScheme: mobile ? 'dark' : 'light' });
    await context.addCookies([{ name: 'session_token', value: 'fixture', url: base }]);
    await context.addInitScript(lang => localStorage.setItem('remotelab.locale', lang), mobile ? 'zh-CN' : 'en');
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    let sessionWrites = 0;
    page.on('request', req => { if (req.method() === 'PATCH' && /\/api\/sessions\//.test(req.url())) sessionWrites++; });
    const openSidebar = async () => { if (mobile) await page.locator('#menuBtn').click(); };
    const toolbar = page.locator('#sidebarTopicToolbar');
    const folders = toolbar.getByRole('button', { name: mobile ? '自由分组' : 'Custom folders', exact: true });
    const list = toolbar.getByRole('button', { name: mobile ? '默认分组' : 'Default', exact: true });
    const project = name => page.locator(`[data-group-key="group:${name}"]`);
    const projectRows = name => project(name).locator('[data-session-id]');
    const productHeader = project('Product').locator('.folder-group-header');
    const groups = page.locator('[data-group-key^="custom:"]');
    const folder = name => groups.filter({ has: page.locator('.folder-name', { hasText: name }) });
    const row = id => page.locator(`#sessionList [data-session-id="${id}"]`);
    const ids = rows => rows.evaluateAll(elements => elements.map(row => row.dataset.sessionId));
    await page.goto(`${base}/?session=${current}&tab=sessions`);
    await openSidebar();
    await productHeader.waitFor();
    assert.equal(await list.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#createTopicFolderBtn').isVisible(), false);
    assert.deepEqual(await ids(projectRows('Product')), [latest, old], 'same project combines Web and Feishu');
    assert.deepEqual(await ids(projectRows('Research')), [newFeishu], 'Feishu topics are not bucketed together by source');
    assert.deepEqual(await ids(projectRows('Operations')), [current]);
    assert.equal(await productHeader.locator('.folder-count').textContent(), '2');
    if (mobile) await productHeader.tap();
    else await productHeader.press('Space');
    assert.equal(await productHeader.getAttribute('aria-expanded'), 'false');
    assert.equal(await projectRows('Product').first().isVisible(), false);
    assert.ok(await projectRows('Research').first().isVisible());
    assert.ok(await page.locator(`.pinned-section [data-session-id="${pin}"]`).isVisible());
    await page.reload();
    await openSidebar();
    await productHeader.waitFor();
    assert.equal(await productHeader.getAttribute('aria-expanded'), 'false');
    await productHeader.click();
    assert.ok(await projectRows('Product').first().isVisible());
    const sourceBadge = page.locator(`[data-session-id="${old}"] .session-source-badge`);
    assert.equal(await sourceBadge.textContent(), mobile ? '飞书' : 'Feishu');
    assert.equal(await page.locator('#headerTasksBtn, #tabTasks, #myCodexButton').count(), 0);
    assert.deepEqual(await ids(page.locator('.pinned-section [data-session-id]')), [pin]);
    assert.match(await page.locator('#archivedSection .folder-count').textContent(), /1/);

    const search = page.locator('#sessionSearchInput');
    const archivedMatch = page.locator('#archivedSection .archived-item').filter({ hasText: 'Archived work' });
    assert.equal(await archivedMatch.count(), 0, 'collapsed archive is lazy before searching');
    await search.fill('Archived work');
    await archivedMatch.waitFor({ state: 'visible' });
    assert.equal(await page.locator('#sessionList .session-item').count(), 1);
    assert.equal(await page.locator('#sessionList .session-filter-empty').count(), 0);
    await search.fill('absent-title');
    await page.locator('#archivedSection .archived-empty').waitFor();
    assert.equal(await page.locator('#sessionList .session-item').count(), 0);
    assert.equal((await request(`/api/sessions/${archive}`, 'GET')).session.archived, true);
    await search.press('Escape');
    await page.locator('#archivedSection .archived-section-header.collapsed').waitFor();
    assert.equal(await archivedMatch.isVisible(), false);
    await folders.click();
    assert.equal(await folders.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#sessionList .session-item, #sessionList .folder-group').count(), 0);
    assert.ok(await toolbar.evaluate(node => node.scrollWidth <= node.clientWidth), 'layout controls fit inside the sidebar');
    const dialog = page.locator('#topicFolderDialog');
    const save = dialog.locator('button[type="submit"]');
    const createFolder = page.locator('#createTopicFolderBtn');
    await createFolder.click();
    const geometry = await dialog.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const contents = element.querySelector('#topicFolderTitle').getBoundingClientRect();
      const candidates = element.querySelector('#topicFolderCandidates');
      return { left: bounds.left, right: innerWidth - bounds.right, top: bounds.top,
        bottom: innerHeight - bounds.bottom, padding: contents.left - bounds.left,
        horizontalOverflow: element.scrollWidth - element.clientWidth,
        candidateOverflow: candidates.scrollWidth - candidates.clientWidth };
    });
    assert.ok(geometry.left >= 15 && geometry.right >= 15 && geometry.top >= 15 && geometry.bottom >= 15,
      `dialog should have viewport gutters: ${JSON.stringify(geometry)}`);
    assert.ok(Math.abs(geometry.left - geometry.right) <= 2 && geometry.padding >= 16,
      `dialog should be centered with internal padding: ${JSON.stringify(geometry)}`);
    assert.equal(geometry.horizontalOverflow, 0);
    assert.equal(geometry.candidateOverflow, 0);
    await save.click();
    assert.ok(await page.locator('#topicFolderError').isVisible());
    await page.locator('#topicFolderName').fill('Hand picked');
    await page.locator('#topicFolderSearch').fill('Older');
    await dialog.locator(`input[value="${old}"]`).check();
    await save.click();
    assert.deepEqual(await ids(folder('Hand picked').locator('[data-session-id]')), [old]);
    await list.click();
    assert.deepEqual(await ids(projectRows('Research')), [newFeishu]);
    assert.deepEqual(await ids(projectRows('Product')), [latest]);
    assert.deepEqual(await ids(projectRows('Operations')), [current]);
    await row(current).locator('.move-to-folder').click();
    await page.locator('#topicFolderDestination').selectOption({ label: 'Hand picked' });
    await save.click();
    assert.equal(await folders.getAttribute('aria-pressed'), 'true');
    assert.equal(await row(current).count(), 1);
    await createFolder.click();
    await page.locator('#topicFolderName').fill('Project inbox');
    await page.locator('#topicFolderMode').selectOption('project');
    await page.locator('#topicFolderProject').selectOption('Product');
    await save.click();
    assert.deepEqual(await ids(folder('Project inbox').locator('[data-session-id]')), [latest]);
    assert.equal(await sourceBadge.textContent(), mobile ? '飞书' : 'Feishu');
    await row(latest).locator('.move-to-folder').click();
    await page.locator('#topicFolderDestination').selectOption('');
    await save.click();
    assert.equal(await list.getAttribute('aria-pressed'), 'true');
    assert.equal(await row(latest).count(), 1);
    await request(`/api/sessions/${newFeishu}`, 'PATCH', { group: 'Product' });
    await page.reload();
    await openSidebar();
    await productHeader.waitFor();
    await folders.click();
    await page.locator('#organizeTopicFoldersBtn').click();
    assert.deepEqual(await ids(folder('Project inbox').locator('[data-session-id]')), [newFeishu]);
    assert.equal(await row(latest).count(), 0, 'organization respects an explicit return to Default');
    await page.locator('#organizeTopicFoldersBtn').click();
    assert.deepEqual(await ids(folder('Project inbox').locator('[data-session-id]')), [newFeishu]);
    await row(old).locator('.move-to-folder').click();
    await page.locator('#topicFolderDestination').selectOption({ label: 'Project inbox' });
    await save.click();
    assert.equal(await folder('Project inbox').locator(`[data-session-id="${old}"]`).count(), 1);
    await folder('Project inbox').locator('.topic-folder-edit').click();
    await page.locator('#topicFolderName').fill('Renamed inbox');
    await save.click();
    await folder('Renamed inbox').locator('.topic-folder-edit').click();
    page.once('dialog', confirmation => confirmation.accept());
    await page.locator('#removeTopicFolderBtn').click();
    assert.equal(await folder('Renamed inbox').count(), 0);
    await list.click();
    assert.ok((await ids(projectRows('Product'))).includes(old));
    assert.equal(sessionWrites, 0, 'layout and organization do not write Session metadata');
    await row(latest).click();
    await page.waitForURL(url => url.searchParams.get('session') === latest);
    await openSidebar();
    await page.locator('#tabSettings').click();
    await page.locator('#settingsMonitorBtn').click();
    await page.locator('#taskCenterPanel.visible').waitFor();
    await page.locator('#monitorBackToSettings').click();
    await page.locator('#settingsPanel.visible').waitFor();
    await page.locator('#closeSettingsBtn').click();
    assert.ok(await page.locator('#sessionWorkspace').isVisible());
    assert.equal(new URL(page.url()).searchParams.get('session'), latest);
    await context.close();
    await request(`/api/sessions/${newFeishu}`, 'PATCH', { group: 'Research' });
  }
  assert.deepEqual(errors, []);
  console.log('Verified in desktop and mobile Chromium: empty custom view, cross-source project disclosure, centered dialog without horizontal overflow, manual and project additions, Move both ways and between folders, Organize and manual overrides, reload, rename/remove, pins/archive and Settings → Monitor.');
} finally {
  await browser?.close();
  if (server.exitCode === null && server.signalCode === null) {
    const stopped = once(server, 'exit');
    server.kill();
    await stopped;
  }
  await rm(home, { recursive: true, force: true });
}
