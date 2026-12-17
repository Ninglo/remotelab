// Run with the Playwright module and Chromium executable paths as arguments.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [module, executablePath] = process.argv.slice(2);
if (!module || !executablePath) throw new Error('Provide the Playwright module and Chromium executable paths');
const { chromium } = await import(pathToFileURL(resolve(module)));
const load = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
const [template, css, js] = await Promise.all(['templates/chat.html', 'static/chat/chat-sidebar.css',
  'static/chat/antigravity-server-auth.js'].map(load));
const section = template.match(/<section[^>]+id="settings-public-antigravity"[^>]*>[\s\S]*?<\/section>/)?.[0];
assert.ok(section);
const row = (label, id, remaining = .8) => ({ label, id, revision: `fixture-${id}`, enabled: true, priority: 10, maxConcurrent: null,
  activeExecutions: 0, usage: {
  state: 'available', checkedAt: Date.now(), refreshing: false,
  quotas: [{ group: 'Gemini Models', name: 'Weekly Limit Remaining', remaining, resetAt: Date.now() + 3600000 }],
} });
const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
try {
  for (const role of ['admin', 'binder', 'viewer']) {
    const context = await browser.newContext({ viewport: { width: role === 'binder' ? 390 : 1300, height: 840 } });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const errors = [], calls = [];
    const accounts = [row('原有公用号', '1'), { ...row('团队账号 2', '2', .25), hostLogin: true }];
    let login, pending;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://settings.fixture/**', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><style>${css}</style>
        <details class="settings-account-public" data-account-public="google"><summary>公共账号</summary>${section}</details>
        <script>window.fetchJsonOrRedirect = async (...args) => (await fetch(...args)).json();</script>
        <script src="/agy.js"></script><script>window.remotelabAntigravityServer.init({features:{serverAntigravityBinding:true}})</script>` });
      if (url.pathname === '/agy.js') return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: js });
      const action = url.pathname.split('/').pop();
      const body = req.postDataJSON();
      calls.push({ action, body, refresh: url.searchParams.get('refresh') });
      if (action === 'start') {
        pending = body.label;
        login = { phase: 'starting', url: '' };
      } else if (action === 'status' && login?.phase === 'starting') {
        login = { phase: 'authorize', url: 'https://accounts.google.com/o/oauth2/auth' };
      }
      if (action === 'routing') {
        const { accountId, revision, ...settings } = body;
        const account = accounts.find(row => row.id === accountId && row.revision === revision);
        assert.ok(account);
        Object.assign(account, settings);
      }
      if (action === 'submit') {
        assert.equal(body.code, 'fixture-only-code');
        accounts.push(row(pending, '3')); login = null;
      }
      await route.fulfill({ json: { bound: true, accounts, login, canManage: role !== 'viewer', canDisconnect: role === 'admin' } });
    });
    await page.goto('https://settings.fixture/');
    assert.equal(calls.length, 0, 'closed account section must not poll');
    await page.getByText('公共账号', { exact: true }).click();
    await page.locator('#agyPublicAccounts .settings-app-card').nth(1).waitFor();
    const add = page.getByRole('button', { name: '新增公用账号' });
    assert.equal(await add.isEnabled(), role !== 'viewer');
    assert.equal(await page.locator('#agyPublicReadOnly').isVisible(), role === 'viewer');
    assert.equal(await page.getByRole('button', { name: '移出 · 原有公用号' }).isVisible(), role === 'admin');
    assert.equal(await page.getByRole('button', { name: '重新授权 · 原有公用号' }).isVisible(), role !== 'viewer');
    assert.equal(await page.locator('#agyPublicLabel').isVisible(), false);
    assert.ok((await add.boundingBox()).y < (await page.locator('#agyPublicAccounts').boundingBox()).y);
    assert.ok(await page.getByText(/剩余 25%/).isVisible());
    assert.ok(await page.getByText(/SG 主机登录 · \/agy-c/).isVisible());
    assert.equal(await page.getByRole('button', { name: '重新授权 · 团队账号 2' }).count(), 0);
    const check = page.waitForResponse(r => new URL(r.url()).searchParams.get('refresh') === '1');
    await page.getByRole('button', { name: '检查状态' }).click();
    await (await check).finished();
    if (role === 'admin') {
      const second = page.locator('#agyPublicAccounts .settings-app-card').nth(1);
      await second.getByLabel('账号名称').fill('团队 Gemini');
      await second.getByLabel('并发上限').fill('2');
      await second.getByLabel('优先级（数字越小越优先）').fill('1');
      await second.getByRole('button', { name: '保存设置' }).click();
      await second.getByText('团队 Gemini', { exact: true }).waitFor();
      assert.match(await second.innerText(), /正在运行：0 \/ 2.*优先级 1/);
      await second.getByRole('button', { name: '暂时禁用 · 团队 Gemini' }).click();
      await second.getByText(/已暂停/).waitFor();
      assert.deepEqual(calls.filter(call => call.action === 'routing').map(call => call.body), [
        { accountId: '2', revision: 'fixture-2', label: '团队 Gemini', maxConcurrent: 2, priority: 1 },
        { accountId: '2', revision: 'fixture-2', enabled: false },
      ]);
    } else assert.equal(await page.getByText('并发上限', { exact: true }).count(), 0);
    if (role !== 'viewer') {
      await add.click();
      assert.equal(await add.getAttribute('aria-expanded'), 'true');
      await page.locator('#agyPublicLabel').fill('团队账号 3');
      await page.getByRole('button', { name: '开始 Google 授权' }).click();
      await page.getByText('正在取得 Google 授权链接…', { exact: true }).waitFor();
      await page.getByRole('link', { name: '在 Google 授权' }).waitFor();
      assert.deepEqual(calls.find(call => call.action === 'start')?.body, { label: '团队账号 3' });
      assert.equal(await add.isEnabled(), false);
      await page.getByLabel('Google 授权码').fill('fixture-only-code');
      await page.getByRole('button', { name: '验证并保存' }).click();
      await page.getByText('团队账号 3', { exact: true }).waitFor();
      assert.equal(await page.locator('#agyPublicAccounts .settings-app-card').count(), 3);
      assert.ok(await page.getByText('原有公用号', { exact: true }).isVisible());
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'public account controls must fit the viewport');
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log('PASS: desktop and mobile, admin/binder/viewer, top add action, independent quotas and append without replacing');
} finally { await browser.close(); }
