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
  const latest = await create('Latest frontend work', 'Product');
  const pin = await create('Pinned work', 'Operations', 'feishu');
  const archive = await create('Archived work', 'Product', 'feishu');
  await request(`/api/sessions/${pin}`, 'PATCH', { pinned: true });
  await request(`/api/sessions/${archive}`, 'PATCH', { archived: true });

  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
  const errors = [];
  for (const viewport of [{ width: 1120, height: 820 }, { width: 390, height: 844 }]) {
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
    const folders = toolbar.getByRole('button', { name: mobile ? '文件夹' : 'Folders', exact: true });
    const list = toolbar.getByRole('button', { name: mobile ? '列表' : 'List', exact: true });
    const flatRows = page.locator('.topic-list-items [data-session-id]');
    const feishuHeader = page.locator('button[aria-controls="sidebarFeishuTopics"]');
    const feishuRows = page.locator('#sidebarFeishuTopics [data-session-id]');
    const project = page.getByRole('button', { name: /^Product\s+2$/ });
    const productRows = page.locator('[data-group-key="group:Product"] .folder-group-items [data-session-id]');
    const ids = rows => rows.evaluateAll(elements => elements.map(row => row.dataset.sessionId));
    await page.goto(`${base}/?session=${current}&tab=sessions`);
    await openSidebar();
    await flatRows.first().waitFor();
    assert.equal(await list.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#createTopicFolderBtn').isVisible(), false);
    assert.deepEqual(await ids(flatRows), [latest, current]);
    assert.deepEqual(await ids(feishuRows), [newFeishu, old]);
    assert.equal(await feishuHeader.locator('.folder-name').textContent(), mobile ? '飞书' : 'Feishu');
    assert.equal(await feishuHeader.locator('.folder-count').textContent(), '2');
    if (mobile) await feishuHeader.tap();
    else await feishuHeader.press('Space');
    assert.equal(await feishuHeader.getAttribute('aria-expanded'), 'false');
    assert.equal(await feishuRows.first().isVisible(), false);
    assert.ok(await flatRows.first().isVisible());
    assert.ok(await page.locator(`.pinned-section [data-session-id="${pin}"]`).isVisible());
    await page.reload();
    await openSidebar();
    await feishuHeader.waitFor();
    assert.equal(await feishuHeader.getAttribute('aria-expanded'), 'false');
    await feishuHeader.click();
    assert.ok(await feishuRows.first().isVisible());
    const sourceBadge = page.locator(`[data-session-id="${old}"] .session-source-badge`);
    assert.equal(await sourceBadge.textContent(), mobile ? '飞书' : 'Feishu');
    assert.equal(await page.locator('#headerTasksBtn, #tabTasks, #myCodexButton').count(), 0);
    assert.deepEqual(await ids(page.locator('.pinned-section [data-session-id]')), [pin]);
    assert.match(await page.locator('#archivedSection .folder-count').textContent(), /1/);

    await folders.click();
    await project.waitFor();
    assert.equal(await folders.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await ids(productRows), [latest, old]);
    assert.deepEqual(await ids(page.locator('.pinned-section [data-session-id]')), [pin]);
    assert.equal(await page.locator('.folder-group .session-item.active').getAttribute('data-session-id'), current);
    assert.equal(await project.getAttribute('aria-expanded'), 'true');
    if (mobile) await project.tap();
    else await project.press('Space');
    assert.equal(await project.getAttribute('aria-expanded'), 'false');
    assert.equal(await productRows.first().isVisible(), false);
    await list.click();
    assert.deepEqual(await ids(flatRows), [latest, current]);
    assert.deepEqual(await ids(feishuRows), [newFeishu, old]);
    assert.equal(await feishuHeader.getAttribute('aria-expanded'), 'true');
    await folders.click();
    assert.equal(await project.getAttribute('aria-expanded'), 'false');

    await page.reload();
    await openSidebar();
    await project.waitFor();
    assert.equal(await folders.getAttribute('aria-pressed'), 'true');
    assert.equal(await project.getAttribute('aria-expanded'), 'false');
    await project.click();
    assert.equal(await productRows.first().isVisible(), true);
    assert.equal(await sourceBadge.textContent(), mobile ? '飞书' : 'Feishu');
    assert.ok(await toolbar.evaluate(node => node.scrollWidth <= node.clientWidth), 'layout controls fit inside the sidebar');

    const custom = page.locator('[data-group-key^="custom:"]');
    const dialog = page.locator('#topicFolderDialog');
    const save = dialog.locator('button[type="submit"]');
    await page.locator('#createTopicFolderBtn').click();
    await save.click();
    assert.ok(await page.locator('#topicFolderError').isVisible(), 'empty names get a visible error');
    await page.locator('#topicFolderName').fill('Custom project');
    await save.click();
    await custom.waitFor();
    assert.equal(await custom.locator('.folder-count').textContent(), '0');
    await page.locator(`[data-session-id="${old}"] .move-to-folder`).click();
    await page.locator('#topicFolderDestination').selectOption({ label: 'Custom project' });
    await save.click();
    assert.deepEqual(await ids(custom.locator('[data-session-id]')), [old]);
    assert.deepEqual(await ids(productRows), [latest]);
    assert.equal(await sourceBadge.textContent(), mobile ? '飞书' : 'Feishu');
    await page.reload();
    await openSidebar();
    await custom.locator(`[data-session-id="${old}"]`).waitFor();
    await custom.locator('.topic-folder-edit').click();
    await page.locator('#topicFolderName').fill('Renamed project');
    await save.click();
    assert.equal(await custom.locator('.folder-name').textContent(), 'Renamed project');
    await custom.locator('.topic-folder-edit').click();
    page.once('dialog', confirmation => confirmation.accept());
    await page.locator('#removeTopicFolderBtn').click();
    assert.equal(await custom.count(), 0);
    assert.deepEqual(await ids(productRows), [latest, old]);
    assert.equal(sessionWrites, 0, 'layout and folders do not write Session metadata');
    await productRows.first().click();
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
  }
  assert.deepEqual(errors, []);
  console.log('Verified in desktop and mobile Chromium: Feishu disclosure in List, source badges, folder create/move/rename/remove and persistence, pin/archive coexistence, keyboard disclosure, Settings → Monitor → Settings, preserved Session and no metadata writes.');
} finally {
  await browser?.close();
  if (server.exitCode === null && server.signalCode === null) {
    const stopped = once(server, 'exit');
    server.kill();
    await stopped;
  }
  await rm(home, { recursive: true, force: true });
}
