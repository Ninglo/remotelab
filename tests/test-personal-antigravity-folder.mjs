import assert from 'node:assert/strict';
import { access, link, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { folderCwd, pairFolder, readPairedFolder } from '../scripts/personal-antigravity-device.mjs';

test('local folder selection, bounded reads and workspace lifecycle', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'index-folder-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const docs = join(tmp, '我的资料');
  const profile = join(tmp, 'profile');
  for (const dir of [profile, docs, join(docs, '子目录')]) await mkdir(dir);
  assert.equal(await pairFolder('', profile), null);
  await assert.rejects(pairFolder(tmp, profile));
  await assert.rejects(pairFolder(profile, profile));
  const folder = await pairFolder('"' + docs + '"', profile);
  const scratch = join(tmp, 'scratch');
  assert.equal(await folderCwd(null, scratch), scratch);
  assert.equal(await folderCwd(folder, scratch), folder.root);
  const body = 'a'.repeat(32767) + '中文';
  const filename = '子目录/说明.md';
  await writeFile(join(docs, filename), body);
  assert.deepEqual((await readPairedFolder(folder, { path: '.' })).entries, [{name:'子目录', type:'directory'}]);
  const page = await readPairedFolder(folder, { path: filename });
  const last = await readPairedFolder(folder, { path: filename, offset: page.nextOffset });
  assert.equal(page.text + last.text, body);
  await writeFile(join(docs, filename), '已更新');
  assert.equal((await readPairedFolder(folder, { path: filename })).text, '已更新');

  await writeFile(join(tmp, 'outside'), 'private');
  await link(join(tmp, 'outside'), join(docs, 'reference'));
  await symlink(tmp, join(docs, 'shortcut'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const path of ['reference', 'shortcut', 'shortcut/outside', '../outside', '..\\outside', join(tmp, 'outside')]) {
    await assert.rejects(readPairedFolder(folder, { path }));
  }
  const script = fileURLToPath(new URL('../scripts/personal-antigravity-device.mjs', import.meta.url));
  const requests = [
    { id: 1, method: 'tools/list' },
    { id: 2, method: 'tools/call', params: { name: 'read_paired_folder', arguments: { path: filename } } },
    { id: 3, method: 'tools/call', params: { name: 'read_paired_folder', arguments: { path: '../outside' } } },
  ];
  const stdout = await new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [script, '--index-context-mcp'], {
      env: { INDEX_CONTEXT_URL: 'https://example.invalid', INDEX_CONTEXT_JOB: 'fixture',
        INDEX_CONTEXT_TOKEN: 'fixture', INDEX_TOOL_LIST_RECEIPT: join(tmp, 'listed'), INDEX_PAIRED_FOLDER: JSON.stringify(folder) },
    }, (error, output) => error ? reject(error) : resolve(output));
    child.stdin.end(requests.map(message => JSON.stringify({ jsonrpc: '2.0', ...message })).join('\n') + '\n');
  });
  const [list, read, denied] = stdout.trim().split('\n').map(row => JSON.parse(row).result);
  await access(join(tmp, 'listed'));
  assert.ok(list.tools.every(tool => tool._meta['antigravity/alwaysLoad'] === true));
  assert.ok(list.tools.some(tool => tool.name === 'read_paired_folder'));
  assert.equal(JSON.parse(read.content[0].text).text, '已更新');
  assert.equal(denied.isError, true);
  await mkdir(join(docs, '.agents'));
  assert.equal(await folderCwd(folder, scratch), scratch);
  await rename(docs, join(tmp, 'original'));
  await mkdir(docs);
  await assert.rejects(readPairedFolder(folder, {path: '.'}));
  await assert.rejects(folderCwd(folder, scratch));
});
