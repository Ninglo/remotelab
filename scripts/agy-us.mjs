#!/usr/bin/env node
// Batch Harness entry point. The SSH command and destination belong to the
// instance operator. Only the authenticated input travels over its stdin.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_DIR } from '../lib/config.mjs';
import { requestKey, requests } from '../chat/requests.mjs';

const digest = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

export function remoteInput(record, runId, args) {
  const source = record?.options?.sourceContext;
  if (!runId || record?.runId !== runId || record.runtimeSelection?.tool !== 'agy-us'
      || record.options.feishuConnectorAuthenticated !== true || source?.connector !== 'feishu'
      || source.sender?.senderType !== 'user' || !source.sender.openId || !source.sourceRouteId
      || !source.chatId || !source.messageId || record.options.internalOperation) {
    throw new Error('/agy-us 需要本次飞书用户请求。');
  }
  const text = source.agyUsText;
  if (record.images?.length || !['text', 'post'].includes(source.messageType)
      || typeof text !== 'string' || !text.trim() || text.includes('\0')) {
    throw new Error('/agy-us 需要纯文本正文。');
  }
  // The first two arguments are -p and its opaque prompt. Never interpret
  // strings inside the prompt as flags, or send the harness context to US.
  const flags = args.slice(2);
  const model = record.runtimeSelection.model;
  return {
    scope: digest([source.sourceRouteId, source.chatId, source.sender.openId, record.sessionId]),
    request: digest([source.sourceRouteId, source.chatId, source.messageId, record.requestId]),
    resume: flags.includes('--conversation'), text, model,
  };
}

async function main() {
  const env = process.env;
  const record = await requests.get(requestKey(env.REMOTELAB_SESSION_ID, env.REMOTELAB_REQUEST_ID));
  const input = remoteInput(record, env.REMOTELAB_RUN_ID, process.argv.slice(2));
  const { transport } = JSON.parse(await readFile(join(CONFIG_DIR, 'agy-us.json'), 'utf8'));
  if (!Array.isArray(transport) || !isAbsolute(transport[0] || '') || !transport.every(s => typeof s === 'string' && s)) {
    throw new Error('US Antigravity 传输入口未配置。');
  }
  const child = spawn(transport[0], [...transport.slice(1), 'exec python3 -I ~/.local/share/remotelab-agy-us/worker.py'],
    { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = once(child, 'close');
  const stop = () => child.kill('SIGTERM');
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  child.stdin.on('error', error => { if (error.code !== 'EPIPE') stop(); });
  child.stdin.end(JSON.stringify(input));
  const [code] = await done;
  if (code !== 0) throw new Error('US Antigravity 运行未成功，请查看本次运行记录。');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); }
  catch (error) {
    console.log(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: error.message } }));
    process.exitCode = 1;
  }
}
