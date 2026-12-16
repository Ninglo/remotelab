import {handleOrganizationWork} from './router-organization-work.mjs';
import { handleAdministratorRoutes } from './router-administrator-routes.mjs';
import { canAccessSession, canReadSession, hrBrowserRestricted, isSessionAdministrator, memberRouteAllowed } from './session-access.mjs';
import { requireAttachmentAccess } from './session-attachment-access.mjs';
import { handleSiteLogin } from './router-site-login.mjs';
import { handleSiteUsageRoutes } from './router-site-usage.mjs';
import { handleEmployeeAutomation } from './router-employee-automation.mjs';
import { injectSiteUsageHtml } from './site-usage-html.mjs';
import { siteUsageOrigin } from './site-usage-html.mjs';
import { injectSiteIdentityHtml } from './site-identity-html.mjs';
import { handleEmployeeHost } from './employee-host-proxy.mjs';
import { handleSiteDirectory } from './router-site-directory.mjs';
import { checkEmployeeStaticAccess } from './employee-static-access.mjs';
import { staticContentType } from './static-content-type.mjs';
import { STATIC_PUBLICATION_METADATA } from '../lib/site-publication-policy.mjs';
import {readMonitoringPortal} from './monitoring-portal.mjs';
import { readFile, readdir } from 'fs/promises';
import { createReadStream, watch } from 'fs';
import { homedir } from 'os';
import { performance } from 'perf_hooks';
import { join, resolve, dirname, basename, extname, relative, isAbsolute, sep } from 'path';
import { parse as parseUrl, fileURLToPath } from 'url';
import { createHash } from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { handleBrowserDesktopRequest } from './browser-desktop-proxy.mjs';
import { handlePreviewProxy } from './preview-proxy.mjs';
import {
  CHAT_IMAGES_DIR,
  FILE_ASSET_STORAGE_ENABLED,
  MANAGED_WORK_ROOT_DIR,
  PUBLIC_PAGES_DIR,
} from '../lib/config.mjs';
import {
  getAuthSession, getSessionToken, listPeopleForClient, refreshAuthSession,
} from '../lib/auth.mjs';
import { normalizeInstallHandoffToken } from '../lib/install-handoffs.mjs';
import { getAvailableToolsAsync, saveSimpleToolAsync } from '../lib/tools.mjs';
import {
  appendAssistantMessage,
  cancelActiveRun,
  createSession,
  delegateSession,
  forkSession,
  getHistory,
  getRunState,
  resolveSavedAttachments,
  saveAttachments,
  getSession,
  getSessionEventsAfter,
  getSessionSourceContext,
  getSessionTimelineEvents,
  listSessions,
  renameSession,
  resolveAttachmentMimeType,
  sendMessage,
  submitHttpMessage,
  setSessionArchived,
  setSessionPinned,
  updateSessionEntryMode,
  updateSessionLastReviewedAt,
  updateSessionGrouping,
  updateSessionAgreements,
  updateSessionWorkflowClassification,
  updateSessionRuntimePreferences,
} from './session-manager.mjs';
import { normalizeSessionEntryMode } from './session-entry-mode.mjs';
import {
  createTrigger,
  deleteTrigger,
  getTrigger,
  listTriggers,
  updateTrigger,
} from './triggers.mjs';
import {
  normalizeSessionWorkflowPriority,
  normalizeSessionWorkflowState,
} from './session-workflow-state.mjs';
import { readEventBody } from './history.mjs';
import { getPublicKey, addSubscription } from './push.mjs';
import { getModelsForTool } from './models.mjs';
import { createShareSnapshot, getShareAsset, getShareSnapshot } from './shares.mjs';
import { createSessionDetail, createSessionListItem } from './session-api-shapes.mjs';
import { buildEventBlockEvents, buildSessionDisplayEvents } from './session-display-events.mjs';
import { parseSessionGetRoute } from './session-route-utils.mjs';
import { escapeHtml, readBody } from '../lib/utils.mjs';
import {
  getClientIp, isRateLimited, recordFailedAttempt, clearFailedAttempts,
  setSecurityHeaders, generateNonce, requireAuth,
} from './middleware.mjs';
import { pathExists, statOrNull } from './fs-utils.mjs';
import { broadcastAll } from './ws-clients.mjs';
import { handlePublicRoutes } from './router-public-routes.mjs';
import { handleControlRoutes } from './router-control-routes.mjs';
import { handleUsageRoutes } from './router-usage-routes.mjs';
import { handleCodexAuthRoutes } from './router-codex-auth-routes.mjs';
import { handlePersonalAntigravityRoutes, handlePersonalAntigravityDeviceRoutes } from './router-personal-antigravity.mjs';
import { personalAntigravityEnabled } from './personal-antigravity.mjs';
import { handlePersonalCodexRoutes } from './router-personal-codex-routes.mjs';
import { handleAntigravityServerAuth, publicAntigravityBindingAccess } from './router-antigravity-server-auth.mjs';
import { serverAntigravityEnabled } from './antigravity-server-auth.mjs';
import { handleModelSourceRoutes } from './router-model-source-routes.mjs';
import { isPersonalCodexAvailable } from './personal-codex-access.mjs';
import { handlePiAuthRoutes } from './router-pi-auth-routes.mjs';
import { handleClaudeAuthRoutes } from './router-claude-auth-routes.mjs';
import { handleDisplayPublicRoutes, handleDisplaySettingsRoutes } from './router-display-routes.mjs';
import { handleLocalBridgeOwnerRoutes, handleLocalBridgePublicRoutes } from './router-local-bridge-routes.mjs';
import {
  handleCalendarFeedRoute,
  handleConnectorApiRoutes,
  handleConnectorSurfaceRoutes,
} from './router-connector-routes.mjs';
import { handleSessionMainRoutes } from './router-session-main-routes.mjs';
import { handleWorkAwarenessRoutes } from './router-work-awareness.mjs';
import { handleMonitoringPreview } from './router-monitoring-preview.mjs';
import { handleRecentErrors } from './router-recent-errors.mjs';
import { handleMonitoringResolution } from './monitoring-resolution.mjs';
import { handleMonitoringEvidence } from './router-monitoring-evidence.mjs';
import { handleFeatureObservation } from './router-feature-observation.mjs';
import { handleKnowledgePilot } from './router-knowledge-pilot.mjs';
import { handleHrAccessRoutes } from './router-hr-access.mjs';
import { handleProtectedSourceRoutes } from './router-protected-sources.mjs';
import { handleFeishuWebSettings } from './router-feishu-web-settings.mjs';
import { handleFeishuPersonalWorkspace } from './router-feishu-personal-workspace.mjs';
import { handleFeishuWebTopics } from './router-feishu-web-topics.mjs';
import { handleSiteFeedbackRoutes } from './router-site-feedback-routes.mjs';
import { handleProjectFeedbackRoutes } from './router-project-feedback-routes.mjs';
import { handleQianyanRoutes } from './router-qianyan-routes.mjs';
import { handleQianyanInternalRoutes } from './router-qianyan-internal-routes.mjs';
import { getBootstrapInstanceSettings } from './instance-settings.mjs';
import {
  buildFileAssetDirectUrl,
  createFileAssetUploadIntent,
  finalizeFileAssetUpload,
  getFileAsset,
  getFileAssetBootstrapConfig,
  getFileAssetForClient,
  localizeFileAsset,
  publishLocalFileAssetFromPath,
} from './file-assets.mjs';

// Paths are resolved from the running project root on each request.
const __dirname = dirname(fileURLToPath(import.meta.url));
const chatTemplatePath = join(__dirname, '..', 'templates', 'chat.html');
const loginTemplatePath = join(__dirname, '..', 'templates', 'login.html');
const mobileInstallTemplatePath = join(__dirname, '..', 'templates', 'mobile-install.html');
const staticDir = join(__dirname, '..', 'static');
const packageJsonPath = join(__dirname, '..', 'package.json');
const serviceBuildRoots = [
  join(__dirname, '..', 'chat'),
  join(__dirname, '..', 'lib'),
  join(__dirname, '..', 'chat-server.mjs'),
  packageJsonPath,
];

const serviceBuildStatusPaths = ['chat', 'lib', 'chat-server.mjs', 'package.json'];

const execFileAsync = promisify(execFile);
const BUILD_INFO = await loadBuildInfo();
const staticChatDir = join(staticDir, 'chat');
const staticRootBuildAssets = [
  'apple-touch-icon.png',
  'chat.js',
  'favicon.ico',
  'icon-192.png',
  'icon-512.png',
  'icon.svg',
  'manifest.json',
  'marked.min.js',
  'sw.js',
].map((name) => join(staticDir, name));
const pageBuildRoots = [
  join(__dirname, '..', 'templates'),
  staticChatDir,
  ...staticRootBuildAssets,
];
const pageBuildWatchRoots = [
  { root: join(__dirname, '..', 'templates'), recursive: true },
  { root: staticChatDir, recursive: true },
  {
    root: staticDir,
    recursive: false,
    ignoredTopLevelNames: new Set(['chat', 'public-pages']),
  },
];
let cachedPageBuildInfo = null;
const frontendBuildWatchers = [];
let frontendBuildInvalidationTimer = null;

async function listSessionsForClient(options = {}) {
  const sessions = await listSessions(options);
  return sessions.map(createClientSessionDetail);
}

async function listSessionListItemsForClient(options = {}) {
  const sessions = await listSessions(options);
  return sessions.map(createSessionListItem);
}

async function getSessionForClient(id, options = {}) {
  return createClientSessionDetail(await getSession(id, options));
}

async function getSessionListItemForClient(id, options = {}) {
  return createSessionListItem(await getSession(id, options));
}

function createClientSessionDetail(session) {
  return createSessionDetail(session);
}

const staticDirResolved = resolve(staticDir);
const publicPagesDirResolved = resolve(PUBLIC_PAGES_DIR);
const MESSAGE_SUBMISSION_MAX_BYTES = 256 * 1024 * 1024;
const uploadedMediaMimeTypes = {
  csv: 'text/csv; charset=utf-8',
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  json: 'application/json',
  m4a: 'audio/mp4',
  m4v: 'video/x-m4v',
  md: 'text/markdown; charset=utf-8',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  ogg: 'audio/ogg',
  ogv: 'video/ogg',
  pdf: 'application/pdf',
  png: 'image/png',
  txt: 'text/plain; charset=utf-8',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  wav: 'audio/wav',
  webm: 'video/webm',
  webp: 'image/webp',
  zip: 'application/zip',
};

function bodyTooLargeError() {
  return Object.assign(new Error('Request body too large'), { code: 'BODY_TOO_LARGE' });
}

function getMultipartBodyLength(req) {
  const rawLength = Array.isArray(req.headers['content-length'])
    ? req.headers['content-length'][0]
    : req.headers['content-length'];
  const parsedLength = Number.parseInt(rawLength || '', 10);
  return Number.isFinite(parsedLength) && parsedLength >= 0 ? parsedLength : null;
}

function parseFormString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function parseFormJson(value, fallback) {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function createHttpRequestId(prefix = 'http') {
  const safePrefix = String(prefix || 'http').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32) || 'http';
  const seed = `${safePrefix}:${Date.now()}:${process.pid}:${Math.random()}`;
  return `${safePrefix}_${createHash('sha256').update(seed).digest('hex').slice(0, 24)}`;
}

async function readSessionMessagePayload(req, pathname) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('multipart/form-data')) {
    const body = await readBody(req, MESSAGE_SUBMISSION_MAX_BYTES);
    const payload = JSON.parse(body);
    const attachments = Array.isArray(payload?.attachments)
      ? payload.attachments.filter(Boolean)
      : (Array.isArray(payload?.images) ? payload.images.filter(Boolean) : []);
    return {
      sessionId: typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '',
      requestId: typeof payload?.requestId === 'string' ? payload.requestId.trim() : '',
      nativeQuestionId: typeof payload?.nativeQuestionId === 'string' ? payload.nativeQuestionId.trim() : '',
      nativeQuestionAnswerSource: payload?.nativeQuestionAnswerSource === 'control' ? 'control' : '',
      runId: typeof payload?.runId === 'string' ? payload.runId.trim() : '',
      ...(pathname.endsWith('/assistant-messages') && payload?.workboard ? { workboard: payload.workboard } : {}),
      ...(pathname.endsWith('/assistant-messages') && payload?.workboardPatch ? { workboardPatch: payload.workboardPatch } : {}),
      ...(pathname.endsWith('/assistant-messages') && payload?.progressMode !== undefined ? { progressMode: payload.progressMode } : {}),
      text: typeof payload?.text === 'string' ? payload.text : '',
      tool: typeof payload?.tool === 'string' ? payload.tool.trim() : '',
      model: typeof payload?.model === 'string' ? payload.model.trim() : '',
      effort: typeof payload?.effort === 'string' ? payload.effort.trim() : '',
      runtimeSelectionScope: ['auto', 'default'].includes(payload?.runtimeSelectionScope) ? payload.runtimeSelectionScope : '',
      thinking: payload?.thinking === true,
      source: typeof payload?.source === 'string' ? payload.source.trim() : '',
      sourceContext: payload?.sourceContext && typeof payload.sourceContext === 'object' ? payload.sourceContext : null,
      sourceDelivery: payload?.sourceDelivery,
      ...(payload?.feishuCompare ? { feishuCompare: payload.feishuCompare,
        feishuAdmissionOnly: payload.feishuAdmissionOnly === true } : {}),
      ...(payload?.recordUserMessage === false ? { recordUserMessage: false } : {}),
      attachments,
    };
  }

  const contentLength = getMultipartBodyLength(req);
  if (contentLength !== null && contentLength > MESSAGE_SUBMISSION_MAX_BYTES) {
    throw bodyTooLargeError();
  }

  const formRequest = new Request(`http://127.0.0.1${pathname}`, {
    method: req.method,
    headers: req.headers,
    body: req,
    duplex: 'half',
  });
  const formData = await formRequest.formData();
  const attachments = [];
  for (const fieldName of ['attachments', 'images']) {
    for (const entry of formData.getAll(fieldName)) {
      if (!entry || typeof entry.arrayBuffer !== 'function') continue;
      attachments.push({
        buffer: Buffer.from(await entry.arrayBuffer()),
        mimeType: typeof entry.type === 'string' ? entry.type : '',
        originalName: typeof entry.name === 'string' ? entry.name : '',
      });
    }
  }

  for (const fieldName of ['existingAttachments', 'existingImages']) {
    const existingAttachments = parseFormJson(parseFormString(formData.get(fieldName)), []);
    if (!Array.isArray(existingAttachments)) continue;
    for (const image of existingAttachments) {
      if (!image || typeof image !== 'object') continue;
      if (typeof image.filename !== 'string' || !image.filename.trim()) continue;
      attachments.push({
        filename: image.filename.trim(),
        originalName: parseFormString(image.originalName),
        mimeType: parseFormString(image.mimeType),
      });
    }
  }

  for (const fieldName of ['externalAttachments', 'externalAssets']) {
    const externalAssets = parseFormJson(parseFormString(formData.get(fieldName)), []);
    if (!Array.isArray(externalAssets)) continue;
    for (const asset of externalAssets) {
      if (!asset || typeof asset !== 'object') continue;
      if (typeof asset.assetId !== 'string' || !asset.assetId.trim()) continue;
      attachments.push({
        assetId: asset.assetId.trim(),
        originalName: parseFormString(asset.originalName),
        mimeType: parseFormString(asset.mimeType),
        ...(parseFormString(asset.renderAs) === 'file' ? { renderAs: 'file' } : {}),
      });
    }
  }

  return {
    sessionId: parseFormString(formData.get('sessionId')),
    requestId: parseFormString(formData.get('requestId')),
    runId: parseFormString(formData.get('runId')),
    text: parseFormString(formData.get('text')),
    tool: parseFormString(formData.get('tool')),
    model: parseFormString(formData.get('model')),
    effort: parseFormString(formData.get('effort')),
    thinking: parseFormString(formData.get('thinking')) === 'true',
    source: parseFormString(formData.get('source')),
    sourceContext: parseFormJson(parseFormString(formData.get('sourceContext')), null),
    sourceDelivery: parseFormJson(parseFormString(formData.get('sourceDelivery')), undefined),
    ...(parseFormString(formData.get('recordUserMessage')) === 'false' ? { recordUserMessage: false } : {}),
    attachments,
  };
}

async function resolveRequestedSessionAttachments(authSession, requestedAttachments = [], options = {}) {
  const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
  const allowLocalPaths = options?.allowLocalPaths === true;
  const createdBy = typeof options?.createdBy === 'string' && options.createdBy.trim()
    ? options.createdBy.trim()
    : (authSession?.personId || 'authenticated');
  const uploadedAttachments = requestedAttachments.filter((attachment) => Buffer.isBuffer(attachment?.buffer) || typeof attachment?.data === 'string');
  const existingAttachments = requestedAttachments.filter((attachment) => typeof attachment?.filename === 'string' && attachment.filename.trim() && !attachment?.assetId);
  const localPathAttachments = requestedAttachments.filter((attachment) => typeof attachment?.localPath === 'string' && attachment.localPath.trim());
  const externalAssetAttachments = [];

  if (localPathAttachments.length > 0 && !allowLocalPaths) {
    const error = new Error('localPath attachments are not supported on this route');
    error.statusCode = 400;
    throw error;
  }

  for (const attachment of localPathAttachments) {
    if (!sessionId) {
      const error = new Error('sessionId is required for localPath attachments');
      error.statusCode = 400;
      throw error;
    }
    const originalName = typeof attachment?.originalName === 'string' && attachment.originalName.trim()
      ? attachment.originalName.trim()
      : basename(attachment.localPath);
    const mimeType = resolveAttachmentMimeType(
      typeof attachment?.mimeType === 'string' ? attachment.mimeType.trim() : '',
      originalName,
    );
    const published = await publishLocalFileAssetFromPath({
      sessionId,
      localPath: attachment.localPath,
      originalName,
      mimeType,
      createdBy,
    });
    externalAssetAttachments.push({
      assetId: published.id,
      originalName,
      mimeType,
      ...(Number.isInteger(published?.sizeBytes) && published.sizeBytes > 0 ? { sizeBytes: published.sizeBytes } : {}),
      ...(typeof attachment?.renderAs === 'string' && attachment.renderAs.trim() === 'file' ? { renderAs: 'file' } : {}),
    });
  }

  for (const attachment of requestedAttachments) {
    const assetId = typeof attachment?.assetId === 'string' ? attachment.assetId.trim() : '';
    if (!assetId) continue;
    const asset = await getFileAsset(assetId);
    if (!asset) {
      const error = new Error(`Unknown asset: ${assetId}`);
      error.statusCode = 400;
      throw error;
    }
    if (!await canAccessSession(authSession, asset.sessionId)) {
      const error = new Error('Forbidden');
      error.statusCode = 403;
      throw error;
    }
    if (asset.status !== 'ready') {
      const error = new Error(`Asset is not ready: ${assetId}`);
      error.statusCode = 409;
      throw error;
    }
    const localizedPath = typeof asset.localizedPath === 'string' && asset.localizedPath && await pathExists(asset.localizedPath)
      ? asset.localizedPath
      : '';
    externalAssetAttachments.push({
      assetId: asset.id,
      ...(localizedPath ? {
        savedPath: localizedPath,
        filename: typeof attachment?.filename === 'string' && attachment.filename.trim()
          ? attachment.filename.trim()
          : basename(localizedPath),
      } : {}),
      originalName: typeof attachment?.originalName === 'string' && attachment.originalName.trim()
        ? attachment.originalName.trim()
        : asset.originalName,
      mimeType: typeof attachment?.mimeType === 'string' && attachment.mimeType.trim()
        ? attachment.mimeType.trim()
        : asset.mimeType,
      ...(Number.isInteger(asset?.sizeBytes) && asset.sizeBytes > 0 ? { sizeBytes: asset.sizeBytes } : {}),
      ...(typeof attachment?.renderAs === 'string' && attachment.renderAs.trim() === 'file' ? { renderAs: 'file' } : {}),
    });
  }

  for (const attachment of existingAttachments) await requireAttachmentAccess(authSession, attachment.filename);

  const savedUploadedAttachments = uploadedAttachments.length > 0
    ? await saveAttachments(uploadedAttachments, { sessionId })
    : [];
  const normalizedUploadedAttachments = await maybePublishSavedAttachmentsToFileAssets(savedUploadedAttachments, {
    sessionId,
    createdBy,
  });

  return [
    ...(await resolveSavedAttachments(existingAttachments)),
    ...normalizedUploadedAttachments,
    ...externalAssetAttachments,
  ];
}

async function maybePublishSavedAttachmentsToFileAssets(savedAttachments = [], options = {}) {
  if (!FILE_ASSET_STORAGE_ENABLED) return savedAttachments;

  const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
  if (!sessionId || savedAttachments.length === 0) return savedAttachments;

  try {
    return await Promise.all(savedAttachments.map(async (attachment) => {
      const published = await publishLocalFileAssetFromPath({
        sessionId,
        localPath: attachment.savedPath,
        originalName: attachment.originalName,
        mimeType: attachment.mimeType,
        createdBy: options?.createdBy,
        allowInternalPath: true,
      });
      return {
        assetId: published.id,
        originalName: published.originalName || attachment.originalName,
        mimeType: published.mimeType || attachment.mimeType,
        ...(Number.isInteger(published?.sizeBytes) && published.sizeBytes > 0 ? { sizeBytes: published.sizeBytes } : {}),
        ...(typeof attachment?.renderAs === 'string' && attachment.renderAs.trim() === 'file'
          ? { renderAs: 'file' }
          : {}),
      };
    }));
  } catch (error) {
    console.warn('Failed to offload uploaded attachments to object storage; keeping local attachments.', error);
    return savedAttachments;
  }
}

function formatMtimeFingerprint(mtimeMs, fallbackSeed = Date.now()) {
  const numericValue = Number.isFinite(mtimeMs) && mtimeMs > 0 ? mtimeMs : fallbackSeed;
  return Math.round(numericValue).toString(36);
}

async function hasDirtyRepoPaths(paths) {
  try {
    const { stdout } = await execFileAsync('git', ['status', '--porcelain', '--untracked-files=all', '--', ...paths], {
      cwd: join(__dirname, '..'),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

async function loadBuildInfo() {
  let version = 'dev';
  try {
    const pkg = JSON.parse(await readFile(packageJsonPath, 'utf8'));
    if (pkg?.version) version = String(pkg.version);
  } catch {}

  let commit = '';
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: join(__dirname, '..'),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    commit = stdout.trim();
  } catch {}

  const runtimeMode = 'source';
  const serviceDirty = await hasDirtyRepoPaths(serviceBuildStatusPaths);
  const buildRootTimes = await Promise.all(serviceBuildRoots.map((root) => getLatestMtimeMs(root)));
  const computedFingerprint = formatMtimeFingerprint(Math.max(...buildRootTimes, 0));
  const serviceFingerprint = serviceDirty ? computedFingerprint : '';
  const serviceRevisionBase = commit || '';
  const serviceRevisionLabel = serviceRevisionBase
    ? (serviceDirty ? `${serviceRevisionBase}*` : serviceRevisionBase)
    : (serviceDirty ? 'working*' : '');
  const serviceLabelParts = [`Ver ${version}`];
  if (serviceRevisionLabel) serviceLabelParts.push(serviceRevisionLabel);
  const serviceLabel = serviceLabelParts.join(' · ');
  const serviceAssetVersion = sanitizeAssetVersion([
    version,
    commit || 'working',
    serviceDirty && serviceFingerprint ? `dirty-${serviceFingerprint}` : 'clean',
  ].filter(Boolean).join('-'));
  const serviceTitleParts = [`Service v${version}`];
  if (serviceRevisionLabel) serviceTitleParts.push(serviceRevisionLabel);
  if (serviceFingerprint) serviceTitleParts.push(`srv:${serviceFingerprint}`);
  const serviceTitle = serviceTitleParts.join(' · ');
  return {
    version,
    commit,
    assetVersion: serviceAssetVersion,
    label: serviceLabel,
    title: serviceTitle,
    serviceVersion: version,
    serviceCommit: commit,
    serviceDirty,
    serviceFingerprint,
    serviceAssetVersion,
    serviceLabel,
    serviceTitle,
    runtimeMode,
    releaseId: null,
    releaseCreatedAt: null,
  };
}

function renderPageTemplate(template, nonce, replacements = {}) {
  const merged = {
    NONCE: nonce,
    ASSET_VERSION: BUILD_INFO.assetVersion,
    BUILD_LABEL: BUILD_INFO.label,
    BUILD_TITLE: BUILD_INFO.title,
    BUILD_JSON: serializeJsonForScript(BUILD_INFO),
    PAGE_TITLE: 'RemoteLab Chat',
    PAGE_HEAD_TAGS: '',
    PRODUCT_BASE_HREF: '/',
    BODY_CLASS: '',
    BOOTSTRAP_JSON: serializeJsonForScript({ auth: null }),
    EXTRA_BOOTSTRAP_SCRIPTS: '',
    ...replacements,
  };
  if (!Object.prototype.hasOwnProperty.call(replacements, 'BOOTSTRAP_SCRIPT_TAGS')) {
    merged.BOOTSTRAP_SCRIPT_TAGS = [
      `<script nonce="${merged.NONCE}">window.__REMOTELAB_BUILD__ = ${merged.BUILD_JSON};</script>`,
      `<script nonce="${merged.NONCE}">window.__REMOTELAB_BOOTSTRAP__ = ${merged.BOOTSTRAP_JSON};</script>`,
    ].join('\n');
  }
  return Object.entries(merged).reduce(
    (output, [key, value]) => output.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), () => String(value ?? '')),
    template,
  );
}

function normalizeForwardedPrefix(value) {
  const trimmed = trimString(value);
  if (!trimmed) return '';
  const normalized = `/${trimmed.replace(/^\/+|\/+$/g, '')}`;
  return normalized === '/' ? '' : normalized;
}

function ensureDirectoryPathname(pathname) {
  const normalized = trimString(pathname);
  if (!normalized || normalized === '/') return '/';
  return `${normalized.replace(/\/+$/, '')}/`;
}

function getRequestProductBasePath(req) {
  return normalizeForwardedPrefix(req?.headers?.['x-forwarded-prefix']);
}

function buildTemplateReplacements(buildInfo, productBasePath = '') {
  return {
    ASSET_VERSION: buildInfo.assetVersion,
    BUILD_LABEL: buildInfo.label,
    BUILD_TITLE: buildInfo.title,
    BUILD_JSON: serializeJsonForScript(buildInfo),
    PRODUCT_BASE_HREF: ensureDirectoryPathname(productBasePath),
    STATUS_I18N_KEY: 'status.disconnected',
    STATUS_TEXT: 'disconnected',
    INPUT_PLACEHOLDER_I18N_KEY: 'input.placeholder.message',
    INPUT_PLACEHOLDER_TEXT: 'Message...',
  };
}

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isSessionVisibleToAuthSession(authSession, session) {
  return canReadSession(authSession, session);
}

function buildAuthInfo(authSession) {
  if (!authSession) return null;
  const info = {
    features: {
      personalCodexBinding: isPersonalCodexAvailable(authSession),
      serverAntigravityBinding: authSession.authKind !== 'service' && serverAntigravityEnabled(authSession.personId),
      personalAntigravityBinding: personalAntigravityEnabled && authSession.authKind !== 'service'
        && Boolean(authSession.personId && authSession.personId !== 'person_system'),
    },
    person: {
      id: authSession.personId,
      name: authSession.personName,
      identityId: authSession.identityId,
      administrator: isSessionAdministrator(authSession),
    },
  };
  if (typeof authSession.preferredLanguage === 'string' && authSession.preferredLanguage.trim()) {
    info.preferredLanguage = authSession.preferredLanguage.trim();
  }
  return info;
}

async function buildChatPageBootstrap(authSession) {
  const [settings, people, monitoringPortal] = await Promise.all([
    getBootstrapInstanceSettings(authSession),
    listPeopleForClient(),
    readMonitoringPortal(),
  ]);
  return {
    auth: buildAuthInfo(authSession),
    assetUploads: getFileAssetBootstrapConfig(),
    defaultSessionFolder: MANAGED_WORK_ROOT_DIR,
    monitoringPortal,
    people: people.filter(p => isSessionAdministrator(authSession) || p.id === authSession?.personId),
    settings,
  };
}

async function getLatestMtimeMs(path) {
  const stat = await statOrNull(path);
  if (!stat) return 0;

  const ownMtime = Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : 0;
  if (!stat.isDirectory()) return ownMtime;

  let entries = [];
  try {
    entries = await readdir(path, { withFileTypes: true });
  } catch {
    return ownMtime;
  }

  const nestedTimes = await Promise.all(
    entries
      .filter((entry) => !entry.name.startsWith('.'))
      .map((entry) => getLatestMtimeMs(join(path, entry.name))),
  );

  return Math.max(ownMtime, ...nestedTimes, 0);
}

function sanitizeAssetVersion(value) {
  return String(value || 'dev').replace(/[^a-zA-Z0-9._-]+/g, '-');
}

export async function getPageBuildInfo() {
  const now = Date.now();
  if (cachedPageBuildInfo && now - cachedPageBuildInfo.cachedAt < 250) {
    return cachedPageBuildInfo.info;
  }

  let latestMtimeMs = 0;
  for (const root of pageBuildRoots) {
    latestMtimeMs = Math.max(latestMtimeMs, await getLatestMtimeMs(root));
  }

  const frontendFingerprint = latestMtimeMs > 0
    ? Math.round(latestMtimeMs).toString(36)
    : now.toString(36);
  const frontendLabel = `ui:${frontendFingerprint}`;
  const frontendTitle = `Frontend ${frontendLabel}`;
  const assetVersion = sanitizeAssetVersion([
    BUILD_INFO.serviceAssetVersion || BUILD_INFO.assetVersion || 'service',
    frontendFingerprint,
  ].filter(Boolean).join('-'));
  const info = {
    ...BUILD_INFO,
    assetVersion,
    frontendFingerprint,
    frontendLabel,
    frontendTitle,
    label: `${BUILD_INFO.serviceLabel} · ${frontendLabel}`,
    title: `${BUILD_INFO.serviceTitle} · ${frontendTitle}`,
  };

  cachedPageBuildInfo = {
    cachedAt: now,
    info,
  };
  return info;
}

function scheduleFrontendBuildInvalidation() {
  cachedPageBuildInfo = null;
  if (frontendBuildInvalidationTimer) return;
  frontendBuildInvalidationTimer = setTimeout(async () => {
    frontendBuildInvalidationTimer = null;
    try {
      const buildInfo = await getPageBuildInfo();
      broadcastAll({ type: 'build_info', buildInfo });
    } catch (error) {
      console.error(`[build] frontend update broadcast failed: ${error.message}`);
    }
  }, 120);
  if (typeof frontendBuildInvalidationTimer.unref === 'function') {
    frontendBuildInvalidationTimer.unref();
  }
}

function startFrontendBuildWatchers() {
  if (frontendBuildWatchers.length > 0) return;
  for (const {
    root,
    recursive,
    ignoredTopLevelNames = new Set(),
  } of pageBuildWatchRoots) {
    try {
      const watcher = watch(root, { recursive }, (_eventType, filename) => {
        const changedPath = String(filename || '');
        if (changedPath) {
          const segments = changedPath.split(/[\\/]+/).filter(Boolean);
          if (ignoredTopLevelNames.has(segments[0])) {
            return;
          }
          if (segments.some((segment) => segment.startsWith('.'))) {
            return;
          }
        }
        scheduleFrontendBuildInvalidation();
      });
      watcher.on('error', (error) => {
        console.error(`[build] frontend watcher error for ${root}: ${error.message}`);
      });
      frontendBuildWatchers.push(watcher);
    } catch (error) {
      console.warn(`[build] frontend watcher disabled for ${root}: ${error.message}`);
    }
  }
}

startFrontendBuildWatchers();

function getSingleQueryValue(value) {
  if (Array.isArray(value)) return value[0] || '';
  return typeof value === 'string' ? value : '';
}

function hasVersionedAssetTag(query = {}) {
  return getSingleQueryValue(query?.v).trim().length > 0;
}

function isAbsoluteAssetUrl(value = '') {
  const trimmed = String(value || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('//')) return true;
  return /^[a-z][a-z0-9+.-]*:/i.test(trimmed);
}

function appendVersionTagToAssetUrl(assetUrl, versionTag) {
  const normalizedUrl = String(assetUrl || '').trim();
  const normalizedTag = String(versionTag || '').trim();
  if (!normalizedUrl || !normalizedTag || isAbsoluteAssetUrl(normalizedUrl)) {
    return normalizedUrl;
  }

  const hashIndex = normalizedUrl.indexOf('#');
  const baseUrl = hashIndex >= 0 ? normalizedUrl.slice(0, hashIndex) : normalizedUrl;
  const hash = hashIndex >= 0 ? normalizedUrl.slice(hashIndex) : '';
  if (!baseUrl || /(?:^|[?&])v=/.test(baseUrl)) {
    return normalizedUrl;
  }

  const separator = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${separator}v=${encodeURIComponent(normalizedTag)}${hash}`;
}

function findQuotedImportUrl(line) {
  const singleQuoteIndex = line.indexOf("'");
  const doubleQuoteIndex = line.indexOf('"');
  if (singleQuoteIndex < 0 && doubleQuoteIndex < 0) return null;

  const useSingleQuote = singleQuoteIndex >= 0 && (doubleQuoteIndex < 0 || singleQuoteIndex < doubleQuoteIndex);
  const startIndex = useSingleQuote ? singleQuoteIndex : doubleQuoteIndex;
  const quote = useSingleQuote ? "'" : '"';
  const endIndex = line.indexOf(quote, startIndex + 1);
  if (endIndex < 0) return null;

  return {
    startIndex,
    endIndex,
    url: line.slice(startIndex + 1, endIndex),
  };
}

function rewriteCssImportUrls(content, versionTag) {
  const normalizedTag = String(versionTag || '').trim();
  if (!normalizedTag) return content;

  const source = Buffer.isBuffer(content)
    ? content.toString('utf8')
    : String(content || '');
  if (!source.includes('@import')) return content;

  let changed = false;
  const rewrittenSource = source
    .split('\n')
    .map((line) => {
      if (!line.includes('@import')) return line;
      const quotedImport = findQuotedImportUrl(line);
      if (!quotedImport?.url) return line;

      const versionedAssetUrl = appendVersionTagToAssetUrl(quotedImport.url, normalizedTag);
      if (!versionedAssetUrl || versionedAssetUrl === quotedImport.url) {
        return line;
      }

      changed = true;
      return `${line.slice(0, quotedImport.startIndex + 1)}${versionedAssetUrl}${line.slice(quotedImport.endIndex)}`;
    })
    .join('\n');

  return changed ? rewrittenSource : content;
}

async function resolveStaticAsset(pathname, query = {}) {
  if (!pathname.startsWith('/')) return null;

  const staticName = pathname.slice(1);
  if (!staticName || staticName.endsWith('/')) return null;

  const isPublicPageAsset = staticName.startsWith('public-pages/');
  const assetName = isPublicPageAsset ? staticName.slice('public-pages/'.length) : staticName;
  const segments = assetName.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((segment) => segment.startsWith('.'))) {
    return null;
  }

  const assetRoot = isPublicPageAsset ? publicPagesDirResolved : staticDirResolved;
  const filepath = resolve(assetRoot, assetName);
  const relativePath = relative(assetRoot, filepath);
  if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) {
    return null;
  }
  if (relativePath.split(sep).some((segment) => segment === '..' || segment.startsWith('.'))) {
    return null;
  }

  const stat = await statOrNull(filepath);
  if (!stat?.isFile()) return null;

  const filename = basename(filepath).toLowerCase();
  if (isPublicPageAsset && filename === STATIC_PUBLICATION_METADATA) return null;
  const extension = extname(filename);
  const contentType = staticContentType(filename, isPublicPageAsset);

  return {
    filepath,
    cacheControl: filename === 'sw.js'
      ? 'no-store, max-age=0, must-revalidate'
      : hasVersionedAssetTag(query)
        ? 'public, max-age=31536000, immutable'
        : isPublicPageAsset && extension === '.html'
          ? 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400'
          : isPublicPageAsset
            ? 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800'
            : 'public, no-cache, max-age=0, must-revalidate',
    contentType,
    responseHeaders: isPublicPageAsset ? {
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
    } : {},
  };
}

function buildHeaders(headers = {}) {
  return {
    'X-RemoteLab-Build': BUILD_INFO.title,
    ...headers,
  };
}

function formatServerTiming(entries = []) {
  const parts = [];
  for (const [name, value] of entries) {
    if (!name || !Number.isFinite(value)) continue;
    const duration = Math.max(0, value);
    parts.push(`${name};dur=${duration.toFixed(3)}`);
  }
  return parts.join(', ');
}

async function measureStep(timings, key, task) {
  const startMs = performance.now();
  try {
    return await task();
  } finally {
    timings[key] = performance.now() - startMs;
  }
}

function streamResponse(res, filepath, headers = {}) {
  const stream = createReadStream(filepath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500, buildHeaders({ 'Content-Type': 'application/json' }));
    }
    res.end(JSON.stringify({ error: 'Failed to read file' }));
  });
  res.writeHead(200, buildHeaders(headers));
  stream.pipe(res);
}

function writeJson(res, statusCode, payload) {
  res.writeHead(statusCode, buildHeaders({ 'Content-Type': 'application/json' }));
  res.end(JSON.stringify(payload));
}

function createJsonBody(value) {
  return JSON.stringify(value);
}

function createEtag(value) {
  return `"${createHash('sha1').update(value).digest('hex')}"`;
}

function normalizeEtag(value) {
  return String(value || '').trim().replace(/^W\//, '');
}

function requestHasFreshEtag(req, etag) {
  const header = req.headers['if-none-match'];
  if (!header) return false;
  const candidates = String(header)
    .split(',')
    .map((value) => normalizeEtag(value))
    .filter(Boolean);
  if (candidates.includes('*')) return true;
  return candidates.includes(normalizeEtag(etag));
}

function writeCachedResponse(req, res, {
  statusCode = 200,
  contentType,
  body,
  cacheControl,
  vary,
  headers: extraHeaders = {},
  etag: preparedEtag,
} = {}) {
  const etag = preparedEtag || createEtag(body);
  const headers = {
    'Cache-Control': cacheControl,
    ETag: etag,
    'X-RemoteLab-Build': BUILD_INFO.title,
    ...extraHeaders,
  };
  if (vary) headers.Vary = vary;

  if (requestHasFreshEtag(req, etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  if (contentType) headers['Content-Type'] = contentType;
  res.writeHead(statusCode, headers);
  res.end(body);
}

function writeJsonCached(req, res, payload, {
  statusCode = 200,
  cacheControl = 'private, no-cache',
  vary = 'Cookie',
  headers,
  prepared,
} = {}) {
  writeCachedResponse(req, res, {
    statusCode,
    contentType: 'application/json',
    body: prepared?.body ?? createJsonBody(payload),
    etag: prepared?.etag,
    cacheControl,
    vary,
    headers,
  });
}

function createSessionSummaryPayload(session) {
  return { session: createSessionListItem(session) };
}

function createSessionSummaryEtag(session) {
  return createEtag(createJsonBody(createSessionSummaryPayload(session)));
}

function createSessionSummaryRef(session) {
  const projected = createSessionListItem(session);
  return {
    id: projected?.id,
    summaryEtag: createEtag(createJsonBody({ session: projected })),
  };
}

function writeFileCached(req, res, contentType, body, {
  cacheControl = 'public, no-cache',
  vary,
  headers,
} = {}) {
  writeCachedResponse(req, res, {
    statusCode: 200,
    contentType,
    body,
    cacheControl,
    vary,
    headers,
  });
}

function writeRangedStaticResponse(req, res, staticAsset, body) {
  const size = body.length;
  const etag = createEtag(body);
  const headers = {
    'Accept-Ranges': 'bytes',
    'Cache-Control': staticAsset.cacheControl,
    'Content-Type': staticAsset.contentType,
    ETag: etag,
    'X-RemoteLab-Build': BUILD_INFO.title,
    ...staticAsset.responseHeaders,
  };

  const rangeHeader = String(req.headers.range || '').trim();
  if (!rangeHeader && requestHasFreshEtag(req, etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  if (!rangeHeader) {
    headers['Content-Length'] = String(size);
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
  let start;
  let end;
  if (match) {
    if (match[1]) {
      start = Number.parseInt(match[1], 10);
      end = match[2] ? Number.parseInt(match[2], 10) : size - 1;
    } else if (match[2]) {
      const suffixLength = Number.parseInt(match[2], 10);
      start = Math.max(0, size - suffixLength);
      end = size - 1;
    }
  }

  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= size || end < start) {
    res.writeHead(416, buildHeaders({
      ...headers,
      'Content-Range': `bytes */${size}`,
      'Content-Length': '0',
    }));
    res.end();
    return;
  }

  end = Math.min(end, size - 1);
  const chunk = body.subarray(start, end + 1);
  res.writeHead(206, buildHeaders({
    ...headers,
    'Content-Range': `bytes ${start}-${end}/${size}`,
    'Content-Length': String(chunk.length),
  }));
  res.end(req.method === 'HEAD' ? undefined : chunk);
}

const IMMUTABLE_PRIVATE_EVENT_CACHE_CONTROL = 'private, no-store';
const SHARE_RESOURCE_CACHE_CONTROL = 'public, no-cache, max-age=0, must-revalidate';

async function requireSessionAccess(res, authSession, sessionId) {
  if (await canAccessSession(authSession, sessionId)) return true;
  writeJson(res, 403, { error: 'Access denied' });
  return false;
}

async function isDirectoryPath(path) {
  return (await statOrNull(path))?.isDirectory() === true;
}

function setShareSnapshotHeaders(res, nonce = '') {
  const scriptSrc = ["'self'"];
  if (typeof nonce === 'string' && nonce) {
    scriptSrc.push(`'nonce-${nonce}'`);
  }
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', [
    "default-src 'none'",
    // Share pages rely on <base href> so relative asset URLs stay inside the product scope.
    "base-uri 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "connect-src 'none'",
    `script-src ${scriptSrc.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'none'",
  ].join('; '));
}

function buildShareSnapshotClientPayload(snapshot) {
  const timelineEvents = Array.isArray(snapshot?.events)
    ? snapshot.events
      .filter((event) => event && typeof event === 'object')
      .map((event, index) => ({
        ...event,
        seq: Number.isInteger(event.seq) && event.seq > 0 ? event.seq : index + 1,
      }))
    : [];
  const displayEvents = buildSessionDisplayEvents(timelineEvents, {
    sessionRunning: false,
  });
  const eventBlocks = Object.create(null);
  for (const event of displayEvents) {
    if (event?.type !== 'thinking_block') continue;
    const startSeq = Number.isInteger(event?.blockStartSeq) ? event.blockStartSeq : 0;
    const endSeq = Number.isInteger(event?.blockEndSeq) ? event.blockEndSeq : 0;
    if (startSeq < 1 || endSeq < startSeq) continue;
    const key = `${startSeq}-${endSeq}`;
    if (eventBlocks[key]) continue;
    eventBlocks[key] = buildEventBlockEvents(timelineEvents, startSeq, endSeq);
  }

  return {
    id: snapshot?.id,
    version: snapshot?.version,
    createdAt: snapshot?.createdAt || null,
    session: snapshot?.session && typeof snapshot.session === 'object'
      ? snapshot.session
      : {},
    view: snapshot?.view && typeof snapshot.view === 'object'
      ? snapshot.view
      : {},
    eventCount: timelineEvents.length,
    displayEvents,
    eventBlocks,
  };
}

function normalizePageText(value, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized || fallback;
}

function getRequestOrigin(req) {
  const forwardedProto = typeof req?.headers?.['x-forwarded-proto'] === 'string'
    ? req.headers['x-forwarded-proto'].split(',')[0].trim().toLowerCase()
    : '';
  const protocol = forwardedProto === 'http' || forwardedProto === 'https'
    ? forwardedProto
    : (req.socket?.encrypted ? 'https' : 'http');
  const forwardedHost = typeof req?.headers?.['x-forwarded-host'] === 'string'
    ? req.headers['x-forwarded-host'].split(',')[0].trim()
    : '';
  const host = forwardedHost || (typeof req?.headers?.host === 'string' ? req.headers.host.trim() : '');
  return host ? `${protocol}://${host}` : '';
}

function getShareSnapshotPageDisplayName(snapshot) {
  const sessionName = normalizePageText(snapshot?.session?.name);
  if (sessionName) return sessionName;
  const toolName = normalizePageText(snapshot?.session?.tool);
  if (toolName) return toolName;
  return 'Shared Snapshot';
}

function buildShareSnapshotPageReplacements(req, shareId, snapshot, productBasePath = '') {
  const displayName = getShareSnapshotPageDisplayName(snapshot);
  const pageTitle = `${displayName} · Shared Snapshot`;
  const description = 'A read-only RemoteLab conversation snapshot.';
  const origin = getRequestOrigin(req);
  const sharePath = `${ensureDirectoryPathname(productBasePath)}share/${encodeURIComponent(shareId)}`;
  const shareUrl = origin ? `${origin}${sharePath}` : '';
  const escapedDisplayName = escapeHtml(displayName);
  const escapedDescription = escapeHtml(description);
  const escapedShareUrl = shareUrl ? escapeHtml(shareUrl) : '';
  return {
    PAGE_TITLE: escapeHtml(pageTitle),
    STATUS_I18N_KEY: 'status.readOnlySnapshot',
    STATUS_TEXT: 'read-only snapshot',
    INPUT_PLACEHOLDER_I18N_KEY: 'input.placeholder.readOnlySnapshot',
    INPUT_PLACEHOLDER_TEXT: 'Read-only snapshot',
    PAGE_HEAD_TAGS: [
      `<meta name="description" content="${escapedDescription}">`,
      `<meta property="og:type" content="website">`,
      `<meta property="og:site_name" content="RemoteLab">`,
      `<meta property="og:title" content="${escapedDisplayName}">`,
      `<meta property="og:description" content="${escapedDescription}">`,
      escapedShareUrl ? `<meta property="og:url" content="${escapedShareUrl}">` : '',
      `<meta name="twitter:card" content="summary">`,
      `<meta name="twitter:title" content="${escapedDisplayName}">`,
      `<meta name="twitter:description" content="${escapedDescription}">`,
    ].filter(Boolean).join('\n'),
  };
}

async function writeSnapshotPage(req, res, shareId, {
  snapshot = null,
  cacheControl,
  headers = {},
  failureText = 'Failed to load snapshot page',
} = {}) {
  const pageNonce = '';
  const productBasePath = getRequestProductBasePath(req);
  setShareSnapshotHeaders(res, pageNonce);
  try {
    const pageBuildInfo = await getPageBuildInfo();
    const sharePage = await readFile(chatTemplatePath, 'utf8');
    const body = renderPageTemplate(sharePage, pageNonce, {
      ...buildTemplateReplacements(pageBuildInfo, productBasePath),
      ...(snapshot ? buildShareSnapshotPageReplacements(req, shareId, snapshot, productBasePath) : {}),
      BODY_CLASS: 'share-snapshot-mode',
      BOOTSTRAP_SCRIPT_TAGS: `<script src="share-payload/${shareId}.js"></script>`,
    });
    writeCachedResponse(req, res, {
      statusCode: 200,
      contentType: 'text/html; charset=utf-8',
      body,
      cacheControl,
      headers,
    });
  } catch {
    res.writeHead(500, buildHeaders({ 'Content-Type': 'text/plain' }));
    res.end(failureText);
  }
}

function serializeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function parseSharePayloadRoute(pathname) {
  const match = /^\/share-payload\/(snap_[a-f0-9]{48})\.js$/.exec(pathname || '');
  return match ? match[1] : null;
}

function parseTriggerRoute(pathname) {
  const match = /^\/api\/triggers\/(trg_[a-f0-9]{24})$/.exec(pathname || '');
  return match ? match[1] : null;
}

function parseScheduleRoute(pathname) {
  const match = /^\/api\/schedules\/(sch_[a-f0-9]{24})$/.exec(pathname || '');
  return match ? match[1] : null;
}

function parseSourceDeliveryRoute(pathname) {
  const match = /^\/api\/source-deliveries\/(srcd_[a-f0-9]{24}_\d+)\/(complete|fail|resolve|dismiss)$/.exec(pathname || '');
  return match ? { deliveryId: match[1], action: match[2] } : null;
}

function parseFileAssetRoute(pathname) {
  const match = /^\/api\/assets\/(fasset_[a-f0-9]{24})(?:\/(download|finalize|upload))?$/.exec(pathname || '');
  if (!match) return null;
  return {
    assetId: match[1],
    action: match[2] || null,
  };
}

function parseShareAssetRoute(pathname) {
  const match = /^\/share-asset\/(snap_[a-f0-9]{48})\/(asset_[a-f0-9]{24})$/.exec(pathname || '');
  if (!match) return null;
  return { shareId: match[1], assetId: match[2] };
}

export async function handleRequest(req, res) {
  const parsedUrl = parseUrl(req.url, true);
  const pathname = parsedUrl.pathname;

  if (await handleEmployeeHost(req, res)) return;
  if (await handleSiteLogin(req, res, pathname)) return;
  if (await handleEmployeeAutomation(req, res, pathname)) return;
  if (pathname === '/api/site-usage/events' && await handleSiteUsageRoutes({ req, res, pathname })) return;
  if (await handleSiteDirectory(req, res, pathname)) return;
  if (await checkEmployeeStaticAccess(req, res, pathname)) return;

  // Static assets (read from disk each time for hot-reload)
  const staticAsset = await resolveStaticAsset(pathname, parsedUrl.query);
  if (staticAsset) {
    if (req.employeeStaticPage) {
      staticAsset.cacheControl = 'private, no-store';
      staticAsset.responseHeaders = { ...staticAsset.responseHeaders, Vary: 'Cookie' };
    }
    try {
      const versionTag = getSingleQueryValue(parsedUrl.query?.v).trim();
      let content = rewriteCssImportUrls(
        await readFile(staticAsset.filepath),
        staticAsset.contentType.startsWith('text/css') ? versionTag : '',
      );
      if (req.employeeStaticPage && req.method === 'GET' && !req.headers.range && /^text\/html/.test(staticAsset.contentType)) {
        content = injectSiteIdentityHtml(injectSiteUsageHtml(content), '', siteUsageOrigin(req));
      }
      if (/^(?:audio|video)\//.test(staticAsset.contentType)) {
        writeRangedStaticResponse(req, res, staticAsset, content);
        return;
      }
      writeFileCached(req, res, staticAsset.contentType, content, {
        cacheControl: staticAsset.cacheControl,
        headers: staticAsset.responseHeaders,
      });
    } catch {
      res.writeHead(404, buildHeaders({ 'Content-Type': 'text/plain' }));
      res.end('Not Found');
    }
    return;
  }

  const nonce = generateNonce();
  setSecurityHeaders(res, nonce);

  if (await handlePreviewProxy(req, res, pathname)) return;

  if (pathname === '/manifest.install.json' && req.method === 'GET') {
    try {
      const manifestTemplate = JSON.parse(await readFile(join(staticDir, 'manifest.json'), 'utf8'));
      const handoffToken = normalizeInstallHandoffToken(getSingleQueryValue(parsedUrl.query?.h));
      const manifest = {
        ...manifestTemplate,
        // Launch through the HTTP-only login bridge, never the install guide.
        // Existing authenticated cookies take precedence over the short-lived handoff.
        start_url: handoffToken
          ? `m/continue?h=${encodeURIComponent(handoffToken)}`
          : 'm/continue',
      };
      writeCachedResponse(req, res, {
        statusCode: 200,
        contentType: 'application/manifest+json',
        body: JSON.stringify(manifest, null, 2),
        cacheControl: 'private, no-store, max-age=0, must-revalidate',
        headers: {
          'Referrer-Policy': 'no-referrer',
          'X-Robots-Tag': 'noindex, nofollow, noarchive',
        },
      });
    } catch {
      res.writeHead(500, buildHeaders({ 'Content-Type': 'text/plain' }));
      res.end('Failed to load install manifest');
    }
    return;
  }

  if (await handleQianyanInternalRoutes({ req, res, pathname, writeJson })) return;
  if (await handleQianyanRoutes({ req, res, pathname, writeJson })) return;

  if (await handleCalendarFeedRoute({ req, res, pathname })) {
    return;
  }

  if (await handlePublicRoutes({
    req,
    res,
    parsedUrl,
    pathname,
    nonce,
    loginTemplatePath,
    mobileInstallTemplatePath,
    getPageBuildInfo,
    buildHeaders,
    renderPageTemplate,
    buildTemplateReplacements,
    parseSharePayloadRoute,
    buildShareSnapshotClientPayload,
    serializeJsonForScript,
    writeCachedResponse,
    SHARE_RESOURCE_CACHE_CONTROL,
    parseShareAssetRoute,
    writeFileCached,
    writeSnapshotPage,
    writeJsonCached,
  })) {
    return;
  }

  if (await handlePersonalAntigravityDeviceRoutes({ req, res, pathname, writeJson })) return;
  if (await handleLocalBridgePublicRoutes({
    req,
    res,
    pathname,
    parsedUrl,
    writeJson,
  })) {
    return;
  }

  if (await handleDisplayPublicRoutes({ req, res, pathname, writeJson })) {
    return;
  }

  // Auth required from here on
  const feishuWebRuntime = { getSession, getModels: getModelsForTool, updateRuntime: updateSessionRuntimePreferences };
  if (await handleFeishuPersonalWorkspace({ req, res, pathname, writeJson, nonce })) return;
  if (await handleFeishuWebTopics({ req, res, pathname, writeJson, nonce })) return;
  if (await handleFeishuWebSettings({ req, res, pathname, parsedUrl, writeJson, nonce, runtime: feishuWebRuntime })) return;
  if (await handleBrowserDesktopRequest(req, res)) return;
  if (!await requireAuth(req, res, pathname)) return;
  const authSession = getAuthSession(req);
  if (await handleHrAccessRoutes({req,res,pathname,authSession,writeJson})) return;
  if (await handlePersonalAntigravityRoutes({ req, res, pathname, authSession, writeJson })) return;
  if (await handleAntigravityServerAuth({ req, res, pathname, authSession, writeJson,
    publicAccess: (request, actor) => publicAntigravityBindingAccess({
      browser: !request.headers.authorization && Boolean(getSessionToken(request)),
      personId: actor?.personId, administrator: isSessionAdministrator(actor), restricted: hrBrowserRestricted(actor),
    }),
  })) return;
  if (await handlePersonalCodexRoutes({ req, res, pathname, authSession, writeJson })) return;
  if (await handleModelSourceRoutes({ req, res, pathname, authSession, writeJson })) return;
  res.setHeader('Cache-Control', 'private, no-store');
  if ((!isSessionAdministrator(authSession) || hrBrowserRestricted(authSession)) && !memberRouteAllowed(req.method, pathname, authSession?.personId)) {
    writeJson(res, 403, { error: 'Administrator access required' }); return;
  }
  const scopedSessionId = /^\/api\/sessions\/([^/]+)/.exec(pathname)?.[1];
  if (scopedSessionId && !['archived', 'search'].includes(scopedSessionId)
      && !await requireSessionAccess(res, authSession, scopedSessionId)) return;
  const pageSessionId = pathname === '/' ? parsedUrl.query.session : '';
  if (pageSessionId && !await canAccessSession(authSession, pageSessionId)) {
    const page = await readFile(new URL('../templates/session-access-denied.html', import.meta.url), 'utf8');
    res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store' });
    res.end(page.replaceAll('{{NONCE}}', nonce)); return;
  }
  if (await handleAdministratorRoutes({ req, res, pathname, authSession, nonce, writeJson })) return;
  if (await handleSiteUsageRoutes({ req, res, pathname, authSession })) return;

  if (await handleMonitoringResolution({ req, res, pathname, authSession, writeJson })) return;
  if (await handleOrganizationWork({ req, res, pathname, authSession })) return;
  if (await handleMonitoringPreview({ req, res, pathname, canSeeRecentErrors: Boolean(authSession.personId && authSession.authKind !== 'service') })) return;
  if (await handleRecentErrors({ req, res, pathname, authSession, writeJson })) return;
  if (await handleMonitoringEvidence({ req, res, pathname, authSession })) return;
  if (await handleFeatureObservation({ req, res, pathname, parsedUrl, authSession, writeJson })) return;
  if (await handleKnowledgePilot({ req, res, pathname, authSession, writeJson })) return;
  if (await handleProtectedSourceRoutes({ req, res, pathname, authSession, writeJson })) return;

  if (await handleFeishuWebSettings({ req, res, pathname, parsedUrl, authSession, writeJson, nonce, runtime: feishuWebRuntime })) return;
  if (await handleFeishuPersonalWorkspace({ req, res, pathname, authSession, writeJson, nonce })) return;
  if (await handleFeishuWebTopics({ req, res, pathname, authSession, writeJson, nonce })) return;

  if (await handleWorkAwarenessRoutes({ req, res, pathname,
    parsedUrl: new URL(req.url, 'http://localhost'), authSession, writeJson })) return;

  // ---- API endpoints ----

  if (await handleSiteFeedbackRoutes({ req, res, pathname, authSession, writeJson })) return;
  if (await handleProjectFeedbackRoutes({ req, res, pathname, authSession, writeJson })) return;

  if (await handleDisplaySettingsRoutes({ req, res, pathname, authSession, writeJson })) {
    return;
  }

  if (await handleConnectorSurfaceRoutes({
    req,
    res,
    pathname,
    authSession,
    writeJson,
    buildHeaders,
    nonce,
  })) {
    return;
  }

  if (await handleConnectorApiRoutes({
    req,
    res,
    pathname,
    authSession,
    writeJson,
    nonce,
    buildHeaders,
    getPageBuildInfo,
    renderPageTemplate,
    buildTemplateReplacements,
    serializeJsonForScript,
  })) {
    return;
  }

  const sessionGetRoute = req.method === 'GET' ? parseSessionGetRoute(pathname) : null;
  const triggerId = parseTriggerRoute(pathname);
  const scheduleId = parseScheduleRoute(pathname);
  const sourceDeliveryRoute = parseSourceDeliveryRoute(pathname);
  const fileAssetRoute = parseFileAssetRoute(pathname);

  if (await handleSessionMainRoutes({
    req,
    res,
    parsedUrl,
    pathname,
    authSession,
    sessionGetRoute,
    createSessionSummaryRef,
    immutablePrivateEventCacheControl: IMMUTABLE_PRIVATE_EVENT_CACHE_CONTROL,
    isDirectoryPath,
    readSessionMessagePayload,
    requireSessionAccess,
    isSessionVisibleToAuthSession,
    resolveRequestedSessionAttachments,
    writeJson,
    writeJsonCached,
  })) {
    return;
  }

  if (await handleLocalBridgeOwnerRoutes({
    req,
    res,
    pathname,
    authSession,
    requireSessionAccess,
    writeJson,
  })) {
    return;
  }

  if (await handleCodexAuthRoutes({
    req,
    res,
    pathname,
    authSession,
    writeJson,
  })) {
    return;
  }

  if (await handlePiAuthRoutes({
    req,
    res,
    pathname,
    authSession,
    writeJson,
  })) {
    return;
  }

  if (await handleClaudeAuthRoutes({
    req,
    res,
    pathname,
    authSession,
    writeJson,
  })) {
    return;
  }

  if (await handleUsageRoutes({ req, res, pathname, parsedUrl, authSession, writeJson })) return;

  if (await handleControlRoutes({
    req,
    res,
    parsedUrl,
    pathname,
    authSession,
    triggerId,
    scheduleId,
    sourceDeliveryRoute,
    fileAssetRoute,
    buildHeaders,
    isDirectoryPath,
    readSessionMessagePayload,
    requireSessionAccess,
    resolveRequestedSessionAttachments,
    streamResponse,
    writeFileCached,
    writeJson,
    writeJsonCached,
  })) {
    return;
  }

  if (pathname === '/upload-fallback' && req.method === 'GET') {
    const sessionId = typeof parsedUrl?.query?.sessionId === 'string' ? parsedUrl.query.sessionId.trim() : '';
    const escapedSessionId = escapeHtml(sessionId);
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>应急上传</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif; margin: 0; background: #f5f2ea; color: #1f2937; }
    .wrap { max-width: 560px; margin: 0 auto; padding: 24px 16px 40px; }
    .card { background: #fffdf8; border: 1px solid #d6d3c8; border-radius: 16px; padding: 18px; box-shadow: 0 8px 24px rgba(0,0,0,0.06); }
    h1 { margin: 0 0 10px; font-size: 24px; }
    p { line-height: 1.5; color: #4b5563; }
    label { display: block; margin: 14px 0 6px; font-weight: 600; }
    input[type="file"], textarea { width: 100%; box-sizing: border-box; }
    textarea { min-height: 88px; padding: 10px 12px; border: 1px solid #c9c5b8; border-radius: 10px; background: #fff; }
    input[type="file"] { padding: 10px 0; }
    button { margin-top: 16px; width: 100%; border: 0; border-radius: 999px; padding: 14px 18px; background: #1f2937; color: #fff; font-size: 16px; font-weight: 600; }
    .meta { font-size: 13px; color: #6b7280; word-break: break-all; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <h1>应急上传</h1>
      <p>这个页面绕过聊天输入框的附件逻辑，直接把文件送进当前会话。</p>
      <p class="meta">sessionId: ${escapedSessionId || '未指定'}</p>
      <form method="post" enctype="multipart/form-data">
        <input type="hidden" name="sessionId" value="${escapedSessionId}">
        <label for="text">说明</label>
        <textarea id="text" name="text" placeholder="可选：给这个文件加一句说明"></textarea>
        <label for="attachments">文件</label>
        <input id="attachments" name="attachments" type="file" required>
        <button type="submit">上传到当前会话</button>
      </form>
    </div>
  </div>
</body>
</html>`;
    res.writeHead(200, buildHeaders({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
    }));
    res.end(html);
    return;
  }

  if (pathname === '/upload-fallback' && req.method === 'POST') {
    let body;
    try {
      body = await readSessionMessagePayload(req, pathname);
    } catch (error) {
      res.writeHead(400, buildHeaders({ 'Content-Type': 'text/html; charset=utf-8' }));
      res.end(`<p>上传失败：${escapeHtml(error?.message || 'Bad request')}</p>`);
      return;
    }
    const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
    if (!sessionId) {
      res.writeHead(400, buildHeaders({ 'Content-Type': 'text/html; charset=utf-8' }));
      res.end('<p>上传失败：缺少 sessionId</p>');
      return;
    }
    if (!await requireSessionAccess(res, authSession, sessionId)) return;
    try {
      const attachments = await resolveRequestedSessionAttachments(authSession, body.attachments || [], { sessionId });
      const messageText = typeof body?.text === 'string' && body.text.trim()
        ? body.text.trim()
        : (attachments.length > 0 ? '(attachment)' : '');
      await submitHttpMessage(
        sessionId,
        messageText,
        [],
        {
          requestId: createHttpRequestId('upload_fallback'),
          ...(attachments.length > 0 ? { preSavedAttachments: attachments } : {}),
        },
      );
      res.writeHead(200, buildHeaders({
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
      }));
      res.end('<p>上传成功。现在回到聊天页面刷新一下，就能看到文件了。</p>');
    } catch (error) {
      res.writeHead(500, buildHeaders({ 'Content-Type': 'text/html; charset=utf-8' }));
      res.end(`<p>上传失败：${escapeHtml(error?.message || 'unknown error')}</p>`);
    }
    return;
  }

  // ---- Auth info endpoint ----
  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const authSession = getAuthSession(req);
    if (!authSession) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not authenticated' }));
      return;
    }
    const info = buildAuthInfo(authSession);
    const refreshedCookie = await refreshAuthSession(req);
    writeJsonCached(req, res, info, {
      headers: refreshedCookie ? { 'Set-Cookie': refreshedCookie } : undefined,
    });
    return;
  }

  // Main page (chat UI) — read from disk each time for hot-reload
  if (pathname === '/') {
    const timings = {};
    const totalStartMs = performance.now();
    try {
      const authSession = getAuthSession(req);
      const [pageBuildInfo, chatPage, refreshedCookie, pageBootstrap] = await Promise.all([
        measureStep(timings, 'build', async () => getPageBuildInfo()),
        measureStep(timings, 'template', async () => readFile(chatTemplatePath, 'utf8')),
        measureStep(timings, 'refresh_auth', async () => refreshAuthSession(req)),
        measureStep(timings, 'bootstrap', async () => buildChatPageBootstrap(authSession)),
      ]);
      const renderStartMs = performance.now();
      const body = renderPageTemplate(chatPage, nonce, {
        ...buildTemplateReplacements(pageBuildInfo, getRequestProductBasePath(req)),
        BOOTSTRAP_JSON: serializeJsonForScript(pageBootstrap),
      });
      timings.render = performance.now() - renderStartMs;
      timings.total = performance.now() - totalStartMs;
      res.writeHead(200, buildHeaders({
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
        'Server-Timing': formatServerTiming([
          ['build', timings.build],
          ['template', timings.template],
          ['refresh_auth', timings.refresh_auth],
          ['bootstrap', timings.bootstrap],
          ['render', timings.render],
          ['total', timings.total],
        ]),
        ...(refreshedCookie ? { 'Set-Cookie': refreshedCookie } : {}),
      }));
      res.end(body);
    } catch {
      res.writeHead(500, buildHeaders({ 'Content-Type': 'text/plain' }));
      res.end('Failed to load chat page');
    }
    return;
  }

  res.writeHead(404, buildHeaders({ 'Content-Type': 'text/plain' }));
  res.end('Not Found');
}
