import assert from 'node:assert/strict';
import { access, link, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { configureContextTool, writePairedFile, folderCwd, pairFolder, readPairedFolder } from '../scripts/personal-antigravity-device.mjs';

test('only an edit-enabled pairing can create or replace a unique passage', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'index-edit-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const docs = join(tmp, 'docs');
  const profile = join(tmp, 'profile');
  await Promise.all([mkdir(docs), mkdir(profile)]);
  const folder = await pairFolder(docs, profile);
  const edit = { ...folder, editable: true };
  const create = { path: '说明.txt', text: '第一版\n尾行' };
  await assert.rejects(writePairedFile(folder, create));
  assert.ok((await writePairedFile(edit, create)).created);
  await assert.rejects(writePairedFile(edit, create), { code: 'EEXIST' });
  assert.ok((await writePairedFile(edit, { ...create, oldText: '第一版', text: '第二版' })).edited);
  await assert.rejects(writePairedFile(edit, { ...create, oldText: '第一版' }));
  assert.equal((await readPairedFolder(folder, { path: create.path })).text, '第二版\n尾行');
  await symlink(profile, join(docs, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(profile, 'outside'), '原文');
  await link(join(profile, 'outside'), join(docs, 'hardlink'));
  for (const path of ['../profile/x', 'link/x', join(profile, 'x')]) {
    await assert.rejects(writePairedFile(edit, { path, text: 'new' }));
  }
  await assert.rejects(writePairedFile(edit, { path: 'hardlink', oldText: '原文', text: 'new' }));
  await assert.rejects(access(join(profile, 'x')), { code: 'ENOENT' });
  await rename(docs, docs + '-moved');
  await mkdir(docs);
  await assert.rejects(writePairedFile(edit, create));
});

test('CLI empty config can be used once while another worker or a configured profile is preserved', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'index-config-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const dir = join(tmp, '.gemini', 'config');
  await mkdir(dir, { recursive: true });
  const config = join(dir, 'mcp_config.json');
  await writeFile(config, '');
  const configure = () => configureContextTool(tmp, 'https://example.invalid/', { id: 'job' }, 'fixture', null, '', null);
  const release = await configure();
  await assert.rejects(configure(), { code: 'EEXIST' });
  await release();
  await writeFile(config, '{"mcpServers":{}}');
  await assert.rejects(configure(), { code: 'EEXIST' });
});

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

test('selected historical transcript resolves by ID or exported path and pins the file', async t => {
  const { selectHistory, readHistoryPage, historyReply } = await import('../scripts/personal-antigravity-device.mjs');
  const home = await mkdtemp(join(tmpdir(), 'index-history-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const profile = join(home, 'profile');
  await mkdir(profile);
  const id = '6b7fcc63-aaaa-4000-aaaa-111111111111';
  const logs = join(home, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs');
  await mkdir(logs, { recursive: true });
  const transcript = join(logs, 'transcript.jsonl');
  await writeFile(transcript, '{"tool_calls":[{"name":"run_command"}]}');
  const history = await selectHistory(id.slice(0, 8), profile, home);
  assert.match((await readHistoryPage(history)).text, /run_command/);
  const exported = join(home, '导出.txt');
  await writeFile(exported, 'a'.repeat(32767) + '中文');
  const selection = await selectHistory(exported, profile, home);
  const first = await historyReply(selection, 0);
  assert.match(first.response, /读取已选会话 32767/);
  assert.equal(first.activity[0].output, 'a'.repeat(32767));
  const page = await readHistoryPage(selection);
  assert.equal((await readHistoryPage(selection, page.nextOffset)).text, '中文');
  await rename(transcript, transcript + '.old');
  await writeFile(transcript, 'replacement');
  await assert.rejects(readHistoryPage(history));
  await assert.rejects(selectHistory('abcdef01', profile, home));
});

test('stream records preserve tool arguments, results, timing and partial failure evidence', async () => {
  const { runWithDetails } = await import('../scripts/personal-antigravity-device.mjs');
  const step = { step_index: 1, step_type: 'tool', tool_name: 'read_file' };
  const rows = [
    { event: 'step_update', step_update: { ...step, state: 'ACTIVE', tool_info: { parameters: { path: 'sample.txt' } } } },
    { event: 'step_update', step_update: { ...step, state: 'DONE', duration_seconds: 0.1, tool_info: { output: 'line one' } } },
    { event: 'step_update', step_update: { step_index: 2, step_type: 'agent_response', state: 'DONE', duration_seconds: 3, usage: { thinking_tokens: 42 } } },
  ];
  const output = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  const run = last => runWithDetails(process.execPath, ['-e', 'process.stdout.write(' +
    JSON.stringify(output + JSON.stringify({ event: 'result', result: last })) + ')'], {});
  const details = await run({ status: 'SUCCESS', conversation_id: 'test', response: 'answer' });
  assert.equal(details.response, 'answer');
  assert.equal(details.activity.length, 2);
  assert.match(details.activity[0].input, /sample.txt/);
  assert.equal(details.activity[0].output, 'line one');
  assert.equal(details.activity[0].seconds, 0.1);
  assert.equal(details.activity[1].tokens, 42);
  await assert.rejects(run({ status: 'ERROR', error: 'example' }), error => error.activity[0].done);
});

test('direct directory and file commands work independently of Gemini discovery', async t => {
  const { folderCommand, runWithDetails } = await import('../scripts/personal-antigravity-device.mjs');
  const base = await mkdtemp(join(tmpdir(), 'index-file-command-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const docs = join(base, '我的 Downloads');
  const profile = join(base, 'profile');
  await mkdir(docs);
  await mkdir(profile);
  const folder = await pairFolder(docs, profile);
  const name = '文件 A.txt';
  const body = 'a'.repeat(32767) + '原文';
  await writeFile(join(docs, name), body);
  assert.match((await folderCommand('列出本机目录', folder)).activity[0].output, /文件 A\.txt/);
  assert.match((await folderCommand('读取本机文件 ' + name, null)).response, /没有选资料目录/);
  assert.match((await folderCommand('读取本机文件 不存在', folder)).response, /找不到/);
  assert.match((await folderCommand('读取本机文件 ' + join(profile, name), folder)).response, /目录之外/);
  assert.match((await folderCommand('读取本机文件 ../profile', folder)).response, /相对路径/);
  const first = await folderCommand('读取本机文件 "' + join(docs, name) + '"', folder);
  assert.match(first.response, /--offset=32767/);
  assert.equal(first.activity[0].output, body.slice(0, 32767));
  assert.equal((await folderCommand('读取本机文件 --offset=32767 ' + name, folder)).activity[0].output, '原文');
  const { prompt } = await folderCommand('读取本机文件 ' + name + '\n请总结', folder);
  assert.ok(prompt.startsWith('请总结'));
  assert.ok(prompt.includes(body.slice(0, 32767)));
  assert.match(prompt, /只读到一页/);
  const mock = "process.stdin.setEncoding('utf8'); let s='';process.stdin.on('data',x=>s+=x);process.stdin.on('end',()=>console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:JSON.parse(s).message.content}})));";
  assert.equal((await runWithDetails(process.execPath, ['-e', mock], {}, prompt)).response, prompt);
});
