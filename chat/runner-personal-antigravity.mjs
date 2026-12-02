import { createRemoteLabHttpClient } from '../lib/remotelab-http-client.mjs';
import { PERSONAL_ANTIGRAVITY_API } from './personal-antigravity.mjs';

try {
  const { response, json } = await createRemoteLabHttpClient().request(PERSONAL_ANTIGRAVITY_API + '/run', {
    method: 'POST',
    body: { runId: process.env.REMOTELAB_RUN_ID },
    signal: AbortSignal.timeout(250_000),
  });
  const note = content => console.log(JSON.stringify({ type: 'remotelab.activity', presentation: 'reasoning', content }));
  const emit = step => console.log(JSON.stringify({ event: 'step_update', step_update: step }));
  for (const call of json?.activity || []) {
    if (call?.kind === 'truncated') {
      note('本次工具记录过长，后续记录已省略。');
      continue;
    }
    if (!Number.isSafeInteger(call?.index) || call.index < 0) continue;
    const seconds = Number.isFinite(call.seconds) && call.seconds >= 0 ? Number(call.seconds.toFixed(2)) + ' 秒' : '';
    if (call.kind === 'generation') {
      const tokens = Number.isSafeInteger(call.tokens) && call.tokens >= 0 ? call.tokens + ' 个思考 token' : '';
      const stats = [seconds, tokens].filter(Boolean).join('，');
      if (stats) note('生成回复 · ' + stats);
    } else if (typeof call.name === 'string') {
      if (seconds) note(call.name + ' · ' + seconds);
      const info = { parameters: typeof call.input === 'string' ? call.input : '' };
      if (typeof call.output === 'string') info[call.failed ? 'error' : 'output'] = call.output;
      emit({ step_type: 'tool', step_index: call.index, conversation_id: process.env.REMOTELAB_RUN_ID,
        state: call.done === true ? 'DONE' : 'ACTIVE', tool_name: call.name, tool_info: info });
    }
  }
  if (!response.ok || typeof json?.response !== 'string') throw new Error(json?.error || '本机 Antigravity 没有返回结果。');
  console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: json.response } }));
} catch (error) {
  console.log(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: error.message } }));
  process.exitCode = 1;
}
