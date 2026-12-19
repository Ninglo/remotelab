import {
  buildFeishuApiUuid,
  shouldReplyInFeishuThread,
  shouldReplyToFeishuMessage,
} from './index.mjs';
import { feishuResponseError } from './delivery-errors.mjs';
import { PUBLIC_BASE_URL } from '../../lib/config.mjs';

export const MAX_FEISHU_OUTBOUND_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_FEISHU_OUTBOUND_FILE_BYTES = 30 * 1024 * 1024;

const FEISHU_OUTBOUND_IMAGE_MIME_TYPES = new Set([
  'image/bmp',
  'image/gif',
  'image/heic',
  'image/heif',
  'image/jpeg',
  'image/png',
  'image/tiff',
  'image/vnd.microsoft.icon',
  'image/webp',
  'image/x-icon',
]);

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function resolveRemoteLabAttachmentDownloadPath(attachment) {
  const assetId = trimString(attachment?.assetId);
  if (assetId) {
    return `/api/assets/${encodeURIComponent(assetId)}/download?download=1`;
  }
  const downloadUrl = trimString(attachment?.downloadUrl);
  if (downloadUrl.startsWith('/api/assets/')) {
    return downloadUrl;
  }
  throw new Error('RemoteLab attachment is missing an asset download reference');
}

async function fetchRemoteLabAttachmentResponse(runtime, attachment, ensureAuthCookie, signal, forceRefresh = false) {
  if (typeof ensureAuthCookie !== 'function') {
    throw new Error('Feishu attachment delivery requires RemoteLab authentication');
  }
  const downloadPath = resolveRemoteLabAttachmentDownloadPath(attachment);
  const cookie = await ensureAuthCookie(runtime, forceRefresh);
  const requestUrl = new URL(downloadPath, `${runtime.config.chatBaseUrl.replace(/\/+$/, '')}/`);
  let response = await fetch(requestUrl, {
    headers: { Cookie: cookie },
    redirect: 'manual',
    signal,
  });

  if ([401, 403].includes(response.status) && !forceRefresh) {
    await response.body?.cancel?.().catch(() => {});
    return fetchRemoteLabAttachmentResponse(runtime, attachment, ensureAuthCookie, signal, true);
  }

  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = trimString(response.headers.get('location'));
    await response.body?.cancel?.().catch(() => {});
    if (!location) {
      throw new Error('RemoteLab attachment download redirect is missing a location');
    }
    response = await fetch(new URL(location, requestUrl), { redirect: 'follow', signal });
  }

  if (!response.ok || !response.body) {
    await response.body?.cancel?.().catch(() => {});
    throw new Error(`Failed to download RemoteLab attachment (${response.status})`);
  }
  return response;
}

// The same bytes cannot pass on another attempt. Keep transient preparation
// failures retryable and let the outbox isolate only this attachment.
function fileLimitError(name, maxBytes) {
  return Object.assign(new Error(`${name} exceeds Feishu's ${maxBytes / (1024 * 1024)} MB file limit`),
    { definiteFailure: true });
}

async function readResponseBufferWithLimit(response, maxBytes) {
  const declaredSize = Number.parseInt(response.headers.get('content-length') || '', 10);
  if (Number.isInteger(declaredSize) && declaredSize > maxBytes) {
    await response.body?.cancel?.().catch(() => {});
    throw fileLimitError('Attachment', maxBytes);
  }

  const chunks = [];
  let sizeBytes = 0;
  for await (const chunk of response.body) {
    const buffer = Buffer.from(chunk);
    sizeBytes += buffer.length;
    if (sizeBytes > maxBytes) {
      await response.body?.cancel?.().catch(() => {});
      throw fileLimitError('Attachment', maxBytes);
    }
    chunks.push(buffer);
  }
  if (sizeBytes === 0) {
    throw new Error('RemoteLab attachment is empty');
  }
  return Buffer.concat(chunks, sizeBytes);
}

export function resolveFeishuAttachmentFilename(attachment) {
  const raw = trimString(attachment?.originalName) || trimString(attachment?.filename) || 'attachment';
  const candidate = raw.replace(/\\/g, '/').split('/').filter(Boolean).pop() || 'attachment';
  return candidate.slice(0, 255) || 'attachment';
}

export function resolveFeishuOutboundFileType(attachment) {
  const mimeType = trimString(attachment?.mimeType).toLowerCase();
  const filename = resolveFeishuAttachmentFilename(attachment).toLowerCase();
  if (mimeType === 'video/mp4' || filename.endsWith('.mp4')) return 'mp4';
  if (mimeType === 'application/pdf' || filename.endsWith('.pdf')) return 'pdf';
  if (mimeType === 'audio/opus' || filename.endsWith('.opus')) return 'opus';
  if (/wordprocessingml|msword/.test(mimeType) || /\.docx?$/.test(filename)) return 'doc';
  if (/spreadsheetml|ms-excel/.test(mimeType) || /\.xlsx?$/.test(filename)) return 'xls';
  if (/presentationml|ms-powerpoint/.test(mimeType) || /\.pptx?$/.test(filename)) return 'ppt';
  return 'stream';
}

export async function loadRemoteLabReplyAttachment(runtime, attachment, {
  ensureAuthCookie,
} = {}) {
  let buffer = null;
  if (Buffer.isBuffer(attachment?.buffer)) {
    buffer = attachment.buffer;
  } else if (typeof attachment?.data === 'string' && attachment.data) {
    buffer = Buffer.from(attachment.data, 'base64');
  } else {
    const statedSize = Number.parseInt(String(attachment?.sizeBytes || ''), 10);
    if (Number.isInteger(statedSize) && statedSize > MAX_FEISHU_OUTBOUND_FILE_BYTES) {
      throw fileLimitError(resolveFeishuAttachmentFilename(attachment), MAX_FEISHU_OUTBOUND_FILE_BYTES);
    }
    const timeout = Math.min(30_000, Math.max(1, Math.floor(Number(runtime.config?.apiTimeoutMs) || 30_000)));
    const response = await fetchRemoteLabAttachmentResponse(runtime, attachment, ensureAuthCookie, AbortSignal.timeout(timeout));
    buffer = await readResponseBufferWithLimit(response, MAX_FEISHU_OUTBOUND_FILE_BYTES);
  }
  if (buffer.length === 0) {
    throw new Error(`${resolveFeishuAttachmentFilename(attachment)} is empty`);
  }
  if (buffer.length > MAX_FEISHU_OUTBOUND_FILE_BYTES) {
    throw fileLimitError(resolveFeishuAttachmentFilename(attachment), MAX_FEISHU_OUTBOUND_FILE_BYTES);
  }
  return {
    buffer,
    filename: resolveFeishuAttachmentFilename(attachment),
    mimeType: trimString(attachment?.mimeType).toLowerCase() || 'application/octet-stream',
  };
}

async function uploadFeishuReplyImage(runtime, prepared) {
  const uploaded = await runtime.appClient.im.v1.image.create({
    data: { image_type: 'message', image: prepared.buffer },
  });
  const imageKey = trimString(uploaded?.image_key || uploaded?.data?.image_key);
  if ((uploaded?.code !== undefined && uploaded.code !== 0) || !imageKey)
    throw feishuResponseError(uploaded, `Failed to upload Feishu image ${prepared.filename}`);
  return imageKey;
}

export async function appendFeishuInlineReplyAttachments(runtime, text, attachments, ensureAuthCookie) {
  const rows = await Promise.all(attachments.map(async attachment => {
    if (FEISHU_OUTBOUND_IMAGE_MIME_TYPES.has(trimString(attachment?.mimeType).toLowerCase())
        && !(Number(attachment.sizeBytes) > MAX_FEISHU_OUTBOUND_IMAGE_BYTES)) {
      const prepared = await loadRemoteLabReplyAttachment(runtime, attachment, { ensureAuthCookie });
      if (prepared.buffer.length <= MAX_FEISHU_OUTBOUND_IMAGE_BYTES) {
        const imageKey = await uploadFeishuReplyImage(runtime, prepared);
        if (!/^img_[\w-]+$/.test(imageKey)) throw Error('Invalid Feishu inline image key');
        return `![图片](${imageKey})`;
      }
    }
    const filename = resolveFeishuAttachmentFilename(attachment).replace(/[\[\]\r\n]/g, '');
    if (!PUBLIC_BASE_URL) return `附件保存在原会话：${filename}`;
    const download = new URL(resolveRemoteLabAttachmentDownloadPath(attachment), PUBLIC_BASE_URL);
    return `[${filename}](${download.href})`;
  }));
  return [text, ...rows].filter(Boolean).join('\n\n');
}

async function prepareFeishuAttachmentMessage(runtime, attachment, ensureAuthCookie) {
  const prepared = await loadRemoteLabReplyAttachment(runtime, attachment, { ensureAuthCookie });
  const useImageMessage = FEISHU_OUTBOUND_IMAGE_MIME_TYPES.has(prepared.mimeType)
    && prepared.buffer.length <= MAX_FEISHU_OUTBOUND_IMAGE_BYTES;
  let msgType;
  let content;

  if (useImageMessage) {
    const imageKey = await uploadFeishuReplyImage(runtime, prepared);
    msgType = 'image';
    content = JSON.stringify({ image_key: imageKey });
  } else {
    const fileType = resolveFeishuOutboundFileType({ ...attachment, filename: prepared.filename, mimeType: prepared.mimeType });
    const uploaded = await runtime.appClient.im.v1.file.create({
      data: {
        file_type: fileType,
        file_name: prepared.filename,
        file: prepared.buffer,
      },
    });
    const fileKey = trimString(uploaded?.file_key || uploaded?.data?.file_key);
    if ((uploaded?.code !== undefined && uploaded.code !== 0) || !fileKey) {
      throw feishuResponseError(uploaded, `Failed to upload Feishu file ${prepared.filename}`);
    }
    msgType = fileType === 'mp4' ? 'media' : fileType === 'opus' ? 'audio' : 'file';
    content = JSON.stringify({ file_key: fileKey });
  }
  return { msg_type: msgType, content };
}

export async function sendFeishuAttachment(runtime, summary, attachment, uuid = '', {
  ensureAuthCookie,
} = {}) {
  let prepared;
  try {
    prepared = await prepareFeishuAttachmentMessage(runtime, attachment, ensureAuthCookie);
  } catch (error) {
    // Upload/download failures precede the user-visible message operation.
    throw Object.assign(error, { deliveryPhase: 'prepare' });
  }
  const messageData = {
    ...prepared,
    uuid: buildFeishuApiUuid(uuid, summary),
  };
  if (shouldReplyToFeishuMessage(summary)) {
    const response = await runtime.appClient.im.v1.message.reply({
      path: {
        message_id: summary.messageId,
      },
      data: {
        ...messageData,
        reply_in_thread: shouldReplyInFeishuThread(summary),
      },
    });
    if ((response.code !== undefined && response.code !== 0) || !response.data?.message_id) {
      throw feishuResponseError(response, `Failed to send Feishu ${prepared.msg_type} reply`);
    }
    return response.data;
  }

  const response = await runtime.appClient.im.v1.message.create({
    params: {
      receive_id_type: 'chat_id',
    },
    data: {
      receive_id: summary.chatId,
      ...messageData,
    },
  });
  if ((response.code !== undefined && response.code !== 0) || !response.data?.message_id) {
    throw feishuResponseError(response, `Failed to send Feishu ${prepared.msg_type} message`);
  }
  return response.data;
}
