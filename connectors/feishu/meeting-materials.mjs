import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { writeDurableJson } from '../../lib/durable-records.mjs';

const exec = promisify(execFile);
const launcher = fileURLToPath(new URL('../../scripts/lark-cli.mjs', import.meta.url));
const tokenPattern = /^[A-Za-z0-9]+$/;
export function artifactToken(url, kind) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || !/(^|\.)(feishu\.cn|larksuite\.com)$/.test(parsed.hostname)) return '';
    const match = parsed.pathname.match(new RegExp(`^/${kind}/([A-Za-z0-9]+)$`));
    return match?.[1] || '';
  } catch { return ''; }
}
export function materialError(error) {
  const response = error?.response?.data;
  return { message: String(response?.msg || error?.message || error).slice(0, 1200),
    code: response?.code ?? error?.code ?? null, httpStatus: error?.httpStatus || error?.response?.status || null,
    logId: response?.error?.log_id || error?.logId || null };
}
export function denied(error) {
  return Number(error?.httpStatus) === 403 || [2091005, 121005, 99991672, 1770032].includes(Number(error?.code))
    || /permission|access denied|forbidden|无权限/i.test(error?.message || '');
}
export async function meetingApi(runtime, args) {
  const response = await runtime.appClient.request(args);
  if (response?.code !== 0) throw Object.assign(new Error(response?.msg || 'Invalid Feishu response'),
    { code: response?.code, logId: response?.error?.log_id || response?.log_id });
  return response.data || {};
}

// Only follow the explicit transcript section, never arbitrary linked documents
// or a model-generated summary as a substitute for original speech.
export function transcriptLink(xml) {
  const index = xml.lastIndexOf('文字记录');
  if (index < 0) return '';
  const section = xml.slice(index);
  for (const match of section.matchAll(/href="([^"]+)"/g)) {
    if (artifactToken(match[1], 'docx')) return match[1];
  }
  return '';
}
const profilePattern = /^[A-Za-z0-9_-]{1,64}$/;
const slotPattern = /^[a-z0-9_-]{1,32}$/;
export function createMeetingCli(runtime) {
  return async (args, identity = 'bot', options = {}) => {
    const profile = options.profile !== undefined
      ? (profilePattern.test(options.profile) ? options.profile : '')
      : (runtime.config.sourceRouteId || 'default');
    if (!profile) throw new Error('Invalid Feishu CLI profile');
    if (options.cliSlot !== undefined && !slotPattern.test(options.cliSlot)) {
      throw new Error('Invalid Feishu CLI config slot');
    }
    const cliEnv = {
      ...process.env,
      LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
      LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
      ...(options.cliSlot ? { LARKSUITE_CLI_CONFIG_DIR: resolve(runtime.config.storageDir, 'calendar-readers', options.cliSlot) } : {}),
    };
    let stdout;
    try {
      ({ stdout } = await exec(process.execPath, [launcher, '--profile', profile, ...args,
        '--as', identity, '--format', 'json'], { cwd: options.cwd, timeout: 60000, maxBuffer: 24 * 1024 * 1024,
        env: cliEnv }));
    } catch (error) {
      stdout = error.stdout || error.stderr;
      if (!stdout) throw new Error(`Feishu material CLI failed: ${error.code || 'transport'}`);
    }
    const result = JSON.parse(stdout);
    if (!result.ok) throw Object.assign(new Error(result.error?.message || 'Feishu material read failed'),
      { code: result.error?.code, logId: result.error?.log_id });
    return result.data;
  };
}
function documentReadAttempt(errors) {
  return async (stage, operation) => {
    try { return await operation(); }
    catch (error) { errors.push({ stage, ...materialError(error) }); return null; }
  };
}

async function resolveMeetingDocumentLinks(meetingId, base, { api, cli, attempt, lookupNote, known = {} }) {
  const artifacts = await attempt('artifacts', () => api({ method: 'GET',
    url: `/open-apis/vc/v1/meetings/${meetingId}`, params: { query_mode: 1 } }));
  const related = artifacts?.related_artifacts || {};
  const docUrl = token => tokenPattern.test(token || '') && artifactToken(`${base}/docx/${token}`, 'docx')
    ? `${base}/docx/${token}` : '';
  let summaryDocUrl = known.summaryDocUrl || docUrl(related.note_doc_token);
  let verbatimDocUrl = known.verbatimDocUrl || docUrl(related.verbatim_doc_token);
  let noteArtifacts, noteId;
  // Bot meeting metadata can expose note_id even while related_artifacts is empty.
  // The user-only Note metadata fallback requires the existing policy opt-in.
  if (lookupNote && (!summaryDocUrl || !verbatimDocUrl || lookupNote === 'read_original')) {
    const metadata = await attempt('meeting_note_id', () => api({ method: 'GET',
      url: `/open-apis/vc/v1/meetings/${meetingId}`, params: { query_mode: 0 } }));
    noteId = metadata?.meeting?.note_id;
    if (/^\d{10,30}$/.test(noteId || '')) {
      const data = await attempt('note_metadata', async () => {
        const data = await cli(['note', '+detail', '--note-id', noteId], 'user');
        if (data?.note?.note_id !== noteId) throw new Error('Note metadata identity mismatch');
        return data;
      });
      noteArtifacts = data?.note;
      summaryDocUrl ||= docUrl(noteArtifacts?.note_doc_token);
      verbatimDocUrl ||= docUrl(noteArtifacts?.verbatim_doc_token);
    } else noteId = '';
  }
  if (summaryDocUrl === verbatimDocUrl) verbatimDocUrl = '';
  return { summaryDocUrl, verbatimDocUrl, noteArtifacts, noteId };
}

function documentStatus({ summaryDocUrl, verbatimDocUrl, noteArtifacts }, errors) {
  const reason = (...stages) => {
    const failure = errors.find(error => stages.includes(error.stage));
    return failure?.code ? `飞书接口返回 ${failure.code}`
      : failure ? '飞书文档读取失败' : '飞书未返回独立文档链接';
  };
  const metadataStages = ['note_metadata', 'meeting_note_id', 'artifacts'];
  return { summaryDocUrl, verbatimDocUrl,
    summaryDocReason: summaryDocUrl ? '' : reason(...metadataStages),
    verbatimDocReason: verbatimDocUrl ? '' : noteArtifacts?.note_display_type === 'unified'
      ? '飞书提供一体式纪要，未返回独立逐字稿文档' : reason('verbatim_document', ...metadataStages) };
}

// Finalization checks only the missing document slots. It neither re-exports
// Minutes nor overwrites the original source bundle.
export async function refreshMeetingDigestDocuments(runtime, meetingId, policy, known, options = {}) {
  const api = options.api || (args => meetingApi(runtime, args));
  const cli = options.cli || createMeetingCli(runtime);
  const errors = [];
  const attempt = documentReadAttempt(errors);
  const links = await resolveMeetingDocumentLinks(meetingId, policy.documentBaseUrl, {
    api, cli, attempt, known, lookupNote: policy.userNoteLookup === true,
  });
  if (!links.verbatimDocUrl && links.summaryDocUrl && links.noteArtifacts?.note_display_type !== 'unified') {
    const note = await attempt('note_document', () => cli(['docs', '+fetch', '--doc', links.summaryDocUrl]));
    const url = transcriptLink(note?.document?.content || '');
    if (url && url !== links.summaryDocUrl) {
      const data = await attempt('verbatim_document', () => cli(['docs', '+fetch', '--doc', url]));
      if (hasStandaloneTranscript(data?.document?.content)) links.verbatimDocUrl = url;
    }
  }
  return { ...documentStatus(links, errors), unified: links.noteArtifacts?.note_display_type === 'unified', errors };
}

const hasStandaloneTranscript = content => content && !content.includes('<vc-transcribe-tab') && /\d{2}:\d{2}:\d{2}/.test(content);

export function createMeetingMaterialReader(runtime, options = {}) {
  const api = options.api || (args => meetingApi(runtime, args));
  const cli = options.cli || createMeetingCli(runtime);
  const exportTranscript = options.exportTranscript || (async minuteToken => {
    const result = await runtime.appClient.minutes.v1.minuteTranscript.get({ path: { minute_token: minuteToken },
      params: { need_speaker: true, need_timestamp: true, file_format: 'txt' } });
    let length = 0; const chunks = [];
    for await (const chunk of result.getReadableStream()) {
      length += chunk.length;
      if (length > 16 * 1024 * 1024) throw new Error('Transcript exceeds 16 MiB limit');
      chunks.push(Buffer.from(chunk));
    }
    const text = Buffer.concat(chunks).toString('utf8');
    // Binary SDK methods can return an HTTP-success JSON error body.
    if (text.trim().startsWith('{')) {
      try {
        const json = JSON.parse(text);
        if (json.code) throw Object.assign(new Error(json.msg), { code: json.code, logId: json.error?.log_id });
      } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    }
    return text;
  });
  return async function readMaterials(state, hints = {}, policy = {}, { includeDigestDocuments = false } = {}) {
    const dir = resolve(runtime.config.storageDir, 'meeting-ingest', 'materials', state.meetingId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const evidence = { meetingId: state.meetingId, readAt: new Date().toISOString(), identity: 'bot', errors: [],
      sourceRefs: hints.sourceRefs || [], minuteUrl: hints.minuteUrl || '', noteUrl: hints.noteUrl || '', transcriptUrl: '' };
    const attempt = documentReadAttempt(evidence.errors);
    const recording = await attempt('recording', () => api({ method: 'GET',
      url: `/open-apis/vc/v1/meetings/${state.meetingId}/recording` }));
    if (artifactToken(recording?.recording?.url, 'minutes')) evidence.minuteUrl ||= recording.recording.url;
    let transcript = '';
    const minuteToken = artifactToken(evidence.minuteUrl, 'minutes');
    if (minuteToken) transcript = await attempt('minutes_transcript', () => exportTranscript(minuteToken)) || '';
    if (transcript.trim()) evidence.transcriptUrl = evidence.minuteUrl;
    const base = policy.documentBaseUrl || (hints.noteUrl ? new URL(hints.noteUrl).origin : '');
    const links = await resolveMeetingDocumentLinks(state.meetingId, base, { api, cli, attempt,
      lookupNote: policy.userNoteLookup === true && (!transcript.trim() ? 'read_original' : includeDigestDocuments) });
    const { summaryDocUrl, noteArtifacts, noteId } = links;
    let { verbatimDocUrl } = links;
    evidence.noteUrl ||= summaryDocUrl;
    if (noteId) evidence.noteLookup = { noteId, identity: 'user', profile: runtime.config.sourceRouteId || 'default',
      displayType: noteArtifacts?.note_display_type || '' };
    if (!transcript.trim() && noteArtifacts?.note_display_type === 'unified' && policy.userNoteTranscript === true) {
      const original = await attempt('unified_transcript', async () => {
        const filename = `unified-${randomUUID()}.txt`;
        await cli(['note', '+transcript', '--note-id', evidence.noteLookup.noteId,
          '--transcript-format', 'plain_text', '--output', filename], 'user', { cwd: dir });
        // CLI finishes all pages before writing; never reuse an earlier file
        // or mistake JSON/summary output for the original transcript.
        const text = await readFile(join(dir, filename), 'utf8');
        if (!text.trim() || !/\d{2}:\d{2}:\d{2}/.test(text)) throw Error('Unified transcript is empty or has no timestamps');
        evidence.unifiedTranscriptPath = join(dir, filename);
        return text;
      });
      if (original) {
        transcript = original;
        evidence.transcriptIdentity = 'user';
        evidence.transcriptUrl = evidence.noteUrl;
      }
    }
    let note = '';
    if (artifactToken(evidence.noteUrl, 'docx')) {
      const data = await attempt('note_document', () => cli(['docs', '+fetch', '--doc', evidence.noteUrl]));
      note = data?.document?.content || '';
      if (note) await writeFile(join(dir, 'note.xml'), note, { mode: 0o600 });
    }
    if (!transcript.trim() || (includeDigestDocuments && !verbatimDocUrl)) {
      const url = noteArtifacts?.note_display_type === 'unified' ? '' : verbatimDocUrl || transcriptLink(note);
      if (url) {
        const data = await attempt('verbatim_document', () => cli(['docs', '+fetch', '--doc', url]));
        const content = data?.document?.content || '';
        // Unified notes are not a standalone transcript. Keep the missing
        // capability explicit rather than analysing the summary tab.
        if (hasStandaloneTranscript(content)) {
          verbatimDocUrl ||= url;
          if (!transcript.trim()) { transcript = content; evidence.transcriptUrl = url; }
        }
      }
    }
    if (transcript.trim()) {
      evidence.transcriptIdentity ||= 'bot';
      const path = join(dir, 'transcript.txt');
      await writeFile(path, transcript, { mode: 0o600 });
      evidence.transcriptPath = path;
      evidence.characters = transcript.length;
      evidence.sha256 = createHash('sha256').update(transcript).digest('hex');
      evidence.status = 'readable_transcript';
    } else evidence.status = evidence.errors.some(denied) ? 'permission_denied' : 'waiting_material';
    if (includeDigestDocuments) Object.assign(evidence,
      documentStatus({ summaryDocUrl, verbatimDocUrl, noteArtifacts }, evidence.errors));
    await writeDurableJson(join(dir, 'source.json'), evidence);
    return { ...evidence, sourcePath: join(dir, 'source.json'), minuteToken };
  };
}
