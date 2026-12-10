// ---- WebSocket ----
function t(key, vars) {
  return window.remotelabT ? window.remotelabT(key, vars) : key;
}

function renderRealtimeIcon(name, className = "") {
  return window.RemoteLabIcons?.render(name, { className }) || "";
}

function resolveWsUrl(path) {
  if (typeof resolveProductRequestUrl === "function") {
    return resolveProductRequestUrl(path);
  }
  return typeof path === "string" ? path : String(path || "");
}

function connect() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(`${proto}//${location.host}${resolveWsUrl("/ws")}`);

  ws.onopen = () => {
    updateStatus("connected", getCurrentSession());
    if (hasSeenWsOpen) {
      scheduleSidebarInvalidation({ all: true, current: true });
    } else {
      hasSeenWsOpen = true;
    }
  };

  ws.onmessage = (e) => {
    let msg;
    try {
      msg = JSON.parse(e.data);
    } catch {
      return;
    }
    handleWsMessage(msg);
  };

  ws.onclose = () => {
    updateStatus("disconnected", getCurrentSession());
    scheduleReconnect();
  };

  ws.onerror = () => ws.close();
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, 3000);
}

async function dispatchAction(msg) {
  const actionSessionId = msg.sessionId || currentSessionId;
  try {
    switch (msg.action) {
      case "list":
        await fetchSessionsList();
        return true;
      case "attach": {
        if (typeof setChatCurrentSession === "function") {
          setChatCurrentSession(msg.sessionId, { hasAttachedSession: true });
        } else {
          currentSessionId = msg.sessionId;
          hasAttachedSession = true;
        }
        const attachedSession = resolveCurrentSessionSnapshot();
        if (!attachedSession || attachedSession.id !== msg.sessionId) {
          await refreshCurrentSession();
          return true;
        }
        const runState = typeof getSessionRunState === "function"
          ? getSessionRunState(attachedSession)
          : "idle";
        const eventsPromise = fetchSessionEvents(msg.sessionId, {
          runState,
          viewportIntent: "session_entry",
        });
        const queueCount = Number.isInteger(attachedSession?.activity?.queue?.count)
          ? attachedSession.activity.queue.count
          : 0;
        if ((queueCount > 0 && !Array.isArray(attachedSession?.queuedMessages))
          || (attachedSession?.deliveryIssueCount > 0 && !Array.isArray(attachedSession?.deliveryIssues))) {
          await Promise.all([
            fetchSessionState(msg.sessionId),
            eventsPromise,
          ]);
        } else {
          await eventsPromise;
        }
        return true;
      }
      case "create": {
        const createPayload = {
          folder: msg.folder
            || (typeof window.remotelabGetDefaultSessionFolder === "function"
              ? window.remotelabGetDefaultSessionFolder()
              : "~"),
          tool: msg.tool,
          name: msg.name || "",
          sourceId: msg.sourceId || "",
          sourceName: msg.sourceName || "",
          sourceContext: msg.sourceContext,
          ...(msg.executionProfile ? { executionProfile: msg.executionProfile } : {}),
        };
        if (typeof msg.useSessionRuntimeDefault === "boolean") {
          createPayload.useSessionRuntimeDefault = msg.useSessionRuntimeDefault;
        }
        if (Object.prototype.hasOwnProperty.call(msg, "model")) {
          createPayload.model = msg.model || "";
        }
        if (Object.prototype.hasOwnProperty.call(msg, "effort")) {
          createPayload.effort = msg.effort || "";
        }
        if (Object.prototype.hasOwnProperty.call(msg, "thinking")) {
          createPayload.thinking = msg.thinking === true;
        }
        if (Object.prototype.hasOwnProperty.call(msg, "starterPreset")) {
          createPayload.starterPreset = msg.starterPreset || "";
        }
        if (Object.prototype.hasOwnProperty.call(msg, "systemPrompt")) {
          createPayload.systemPrompt = msg.systemPrompt || "";
        }
        if (Object.prototype.hasOwnProperty.call(msg, "welcomeMessage")) {
          createPayload.welcomeMessage = msg.welcomeMessage || "";
        }
        const data = await fetchJsonOrRedirect("/api/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(createPayload),
        });
        if (data.session) {
          if (typeof bumpSessionListMutationEpoch === "function") {
            bumpSessionListMutationEpoch();
          }
          const session = upsertSession(data.session) || data.session;
          renderSessionList();
          attachSession(session.id, session, {
            forceComposerFocus: msg.forceComposerFocus === true,
          });
          if (typeof fetchSessionsList === "function") {
            void fetchSessionsList({ forceFresh: true }).catch(() => {});
          }
        } else {
          await fetchSessionsList();
        }
        return true;
      }
      case "rename": {
        const data = await fetchJsonOrRedirect(`/api/sessions/${encodeURIComponent(msg.sessionId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: msg.name }),
        });
        if (data.session) {
          const session = upsertSession(data.session) || data.session;
          renderSessionList();
          if (currentSessionId === msg.sessionId) {
            applyAttachedSessionState(msg.sessionId, session);
          }
        } else if (currentSessionId === msg.sessionId) {
          await refreshCurrentSession();
        } else {
          await refreshSidebarSession(msg.sessionId);
        }
        return true;
      }
      case "session_preferences": {
        const payload = {};
        if (Object.prototype.hasOwnProperty.call(msg, "tool")) payload.tool = msg.tool || "";
        if (Object.prototype.hasOwnProperty.call(msg, "model")) payload.model = msg.model || "";
        if (Object.prototype.hasOwnProperty.call(msg, "effort")) payload.effort = msg.effort || "";
        if (Object.prototype.hasOwnProperty.call(msg, "thinking")) payload.thinking = msg.thinking === true;
        if (Object.prototype.hasOwnProperty.call(msg, "runtimeTier")) payload.runtimeTier = msg.runtimeTier || "";
        const data = await fetchJsonOrRedirect(`/api/sessions/${encodeURIComponent(msg.sessionId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (data.session) {
          const session = upsertSession(data.session) || data.session;
          renderSessionList();
          if (currentSessionId === msg.sessionId) {
            applyAttachedSessionState(msg.sessionId, session);
          }
        } else if (currentSessionId === msg.sessionId) {
          await refreshCurrentSession();
        } else {
          await refreshSidebarSession(msg.sessionId);
        }
        return;
      }
      case "archive":
      case "unarchive": {
        const shouldArchive = msg.action === "archive";
        const archivingCurrentSession = shouldArchive && currentSessionId === msg.sessionId;
        const previousSession = typeof getChatStoreSession === "function"
          ? getChatStoreSession(msg.sessionId)
          : (sessions.find((session) => session.id === msg.sessionId) || null);
        if (archivingCurrentSession && typeof settleAttachedSessionSidebarState === "function") {
          Promise.resolve(settleAttachedSessionSidebarState({
            sessionId: msg.sessionId,
            sync: false,
            render: false,
          })).catch(() => {});
        }
        const optimisticArchiveMutation = previousSession
          && typeof beginSessionArchiveOptimisticMutation === "function"
          ? beginSessionArchiveOptimisticMutation(msg.sessionId, shouldArchive)
          : null;
        const optimisticPreviousSession = applyOptimisticSessionArchiveState(msg.sessionId, shouldArchive);
        try {
          const data = await fetchJsonOrRedirect(`/api/sessions/${encodeURIComponent(msg.sessionId)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ archived: shouldArchive }),
          });
          if (optimisticArchiveMutation && typeof finishSessionArchiveOptimisticMutation === "function") {
            finishSessionArchiveOptimisticMutation(msg.sessionId);
          }
          if (data.session) {
            const session = upsertSession(data.session) || data.session;
            renderSessionList();
            if (archivingCurrentSession && typeof restoreSessionSelection === "function") {
              restoreSessionSelection();
            } else if (currentSessionId === msg.sessionId) {
              applyAttachedSessionState(msg.sessionId, session);
            }
          } else if (archivingCurrentSession) {
            await fetchSessionsList();
            if (typeof restoreSessionSelection === "function") {
              restoreSessionSelection();
            }
          } else if (currentSessionId === msg.sessionId) {
            await refreshCurrentSession();
          } else {
            await fetchSessionsList();
          }
        } catch (error) {
          if (optimisticArchiveMutation && typeof finishSessionArchiveOptimisticMutation === "function") {
            finishSessionArchiveOptimisticMutation(msg.sessionId);
          }
          if (optimisticPreviousSession || previousSession) {
            restoreOptimisticSessionSnapshot(optimisticPreviousSession || previousSession);
          }
          throw error;
        }
        return true;
      }
      case "pin":
      case "unpin": {
        const data = await fetchJsonOrRedirect(`/api/sessions/${encodeURIComponent(msg.sessionId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pinned: msg.action === "pin" }),
        });
        if (data.session) {
          const session = upsertSession(data.session) || data.session;
          renderSessionList();
          if (currentSessionId === msg.sessionId) {
            applyAttachedSessionState(msg.sessionId, session);
          }
        } else if (currentSessionId === msg.sessionId) {
          await refreshCurrentSession();
        } else {
          await fetchSessionsList();
        }
        return true;
      }
      case "send": {
        const targetSessionId = msg.sessionId || currentSessionId;
        if (!targetSessionId) return false;
        const requestId = msg.requestId || createRequestId();
        const attachments = Array.isArray(msg.attachments)
          ? msg.attachments
          : (Array.isArray(msg.images) ? msg.images : []);
        const hasLocalFileAttachments = attachments.some((image) => image?.file);
        const canUseMultipart = hasLocalFileAttachments && typeof FormData === "function";
        const requestUrl = `/api/sessions/${encodeURIComponent(targetSessionId)}/messages`;
        const data = canUseMultipart
          ? await (async () => {
              const formData = new FormData();
              const existingAttachments = [];
              const externalAttachments = [];
              formData.set("requestId", requestId);
              formData.set("text", msg.text || "");
              if (msg.tool) formData.set("tool", msg.tool);
              if (msg.model) formData.set("model", msg.model);
              if (msg.effort) formData.set("effort", msg.effort);
              for (const image of attachments) {
                if (image?.file) {
                  formData.append("attachments", image.file, image.originalName || image.file.name || "attachment");
                  continue;
                }
                if (image?.assetId) {
                  externalAttachments.push({
                    assetId: image.assetId,
                    originalName: image.originalName || "",
                    mimeType: image.mimeType || "",
                    ...(image?.renderAs === "file" ? { renderAs: "file" } : {}),
                  });
                  continue;
                }
                if (!image?.filename) continue;
                existingAttachments.push({
                  filename: image.filename,
                  originalName: image.originalName || "",
                  mimeType: image.mimeType || "",
                });
              }
              if (existingAttachments.length > 0) {
                formData.set("existingAttachments", JSON.stringify(existingAttachments));
              }
              if (externalAttachments.length > 0) {
                formData.set("externalAttachments", JSON.stringify(externalAttachments));
              }
              return fetchJsonOrRedirect(requestUrl, {
                method: "POST",
                body: formData,
              });
            })()
          : await fetchJsonOrRedirect(requestUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                requestId,
                text: msg.text,
                ...(attachments.length > 0 ? { attachments } : {}),
                ...(msg.tool ? { tool: msg.tool } : {}),
                ...(msg.model ? { model: msg.model } : {}),
                ...(msg.effort ? { effort: msg.effort } : {}),
              }),
            });
        const acknowledgedRequestId = data.requestId || requestId;
        if (typeof acknowledgeComposerPendingSend === "function") {
          acknowledgeComposerPendingSend(acknowledgedRequestId);
        } else if (typeof finalizeComposerPendingSend === "function") {
          finalizeComposerPendingSend(acknowledgedRequestId);
        }
        if (data.session) {
          const session = upsertSession(data.session) || data.session;
          renderSessionList();
          if (currentSessionId === session.id) {
            applyAttachedSessionState(session.id, session);
          }
        }
        try {
          if (currentSessionId === targetSessionId) {
            await refreshCurrentSession();
          } else {
            await refreshSidebarSession(targetSessionId);
          }
        } catch {
          setTimeout(() => {
            if (currentSessionId === targetSessionId) {
              refreshCurrentSession().catch(() => {});
            } else {
              refreshSidebarSession(targetSessionId).catch(() => {});
            }
          }, 0);
        }
        return true;
      }
      case "cancel":
        await fetchJsonOrRedirect(`/api/sessions/${encodeURIComponent(currentSessionId)}/cancel`, {
          method: "POST",
        });
        await refreshCurrentSession();
        return true;
      default:
        return false;
    }
  } catch (error) {
    console.error("HTTP action failed:", error.message);
    if (typeof showSystemToast === "function") {
      showSystemToast(t(msg.action === "send" ? "notifications.sendFailed" : "notifications.actionFailed", {
        error: error?.message || String(error),
      }), "error", { sessionId: actionSessionId });
    }
    return false;
  }
}

function buildOptimisticArchivedSession(session, archived) {
  if (!session?.id) return null;
  const next = { ...session };
  if (archived) {
    next.archived = true;
    next.archivedAt = next.archivedAt || new Date().toISOString();
    delete next.pinned;
    return next;
  }
  delete next.archived;
  delete next.archivedAt;
  return next;
}

function resolveCurrentSessionSnapshot() {
  return typeof getChatStoreSession === "function"
    ? getChatStoreSession(currentSessionId)
    : (sessions.find((session) => session.id === currentSessionId) || null);
}

function applyOptimisticSessionArchiveState(sessionId, archived) {
  const previous = typeof getChatStoreSession === "function"
    ? getChatStoreSession(sessionId)
    : (sessions.find((session) => session.id === sessionId) || null);
  if (!previous) return null;
  const next = buildOptimisticArchivedSession(previous, archived);
  if (!next) return null;
  upsertSession(next);
  if (typeof refreshSessionCatalog === "function") {
    refreshSessionCatalog();
  }
  if (currentSessionId === sessionId) {
    applyAttachedSessionState(sessionId, next);
  }
  renderSessionList();
  return previous;
}

function restoreOptimisticSessionSnapshot(session) {
  if (!session?.id) return;
  upsertSession(session);
  if (typeof refreshSessionCatalog === "function") {
    refreshSessionCatalog();
  }
  if (currentSessionId === session.id) {
    applyAttachedSessionState(session.id, session);
  } else {
    renderSessionList();
  }
}

function getCurrentSession() {
  return typeof getChatStoreSession === "function"
    ? getChatStoreSession(currentSessionId)
    : (sessions.find((s) => s.id === currentSessionId) || null);
}

const dirtySidebarIds = new Set();
let sidebarInvalidationTimer = null;
let sidebarInvalidationInFlight = false;
let sidebarIndexDirty = false;
let sidebarOpenSessionDirty = false;
let sidebarDeliveryIssuesDirty = false;
function scheduleSidebarInvalidation({ id, all, current, deliveryIssues } = {}) {
  if (id) dirtySidebarIds.add(id);
  sidebarIndexDirty ||= Boolean(all);
  sidebarOpenSessionDirty ||= Boolean(current);
  sidebarDeliveryIssuesDirty ||= Boolean(deliveryIssues);
  if (document.hidden || sidebarInvalidationInFlight || sidebarInvalidationTimer !== null) return;
  sidebarInvalidationTimer = setTimeout(async () => {
    sidebarInvalidationTimer = null;
    if (document.hidden) return;
    sidebarInvalidationInFlight = true;
    const ids = [...dirtySidebarIds];
    const full = sidebarIndexDirty, focused = sidebarOpenSessionDirty, issues = sidebarDeliveryIssuesDirty;
    dirtySidebarIds.clear();
    sidebarIndexDirty = sidebarOpenSessionDirty = sidebarDeliveryIssuesDirty = false;
    try {
      if (full) {
        await syncSessionSidebarRefs();
        if (focused && currentSessionId) await refreshCurrentSession({ forceFresh: true });
      } else {
        for (let n = 0; n < ids.length; n += 8) {
          await Promise.allSettled(ids.slice(n, n + 8).map(sessionId => refreshSidebarSession(sessionId, { forceFresh: true })));
        }
      }
    } catch (error) {
      console.warn('[sessions] sidebar sync failed', error?.message || error);
    } finally {
      if (issues && typeof RemoteLabNotifications !== 'undefined') RemoteLabNotifications.refreshDeliveryIssues().catch(() => {});
      sidebarInvalidationInFlight = false;
      if (dirtySidebarIds.size || sidebarIndexDirty || sidebarDeliveryIssuesDirty) scheduleSidebarInvalidation();
    }
  }, 250);
}
if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', () => {
  if (!document.hidden && (dirtySidebarIds.size || sidebarIndexDirty || sidebarDeliveryIssuesDirty)) scheduleSidebarInvalidation();
});

function handleWsMessage(msg) {
  switch (msg.type) {
    case "build_info":
      void window.RemoteLabBuild?.applyBuildInfo?.(msg.buildInfo);
      break;

    case "sessions_invalidated":
      scheduleSidebarInvalidation({ all: true, current: true });
      if ((typeof getActiveSidebarTabValue === "function" ? getActiveSidebarTabValue() : "") === "tasks") {
        window.RemoteLabTaskCenter?.refresh?.({ force: true }).catch(() => {});
      }
      break;

    case "session_invalidated":
      scheduleSidebarInvalidation({ id: msg.sessionId, all: !msg.sessionId,
        current: !msg.sessionId || msg.sessionId === currentSessionId, deliveryIssues: msg.deliveryIssuesChanged === true });
      break;

    case "system_notification":
      if (typeof showSystemToast === "function") {
        showSystemToast(msg.message || "System notification", msg.level || "info");
      } else {
        console.warn("[system_notification]", msg.message);
      }
      break;

    case "instance_settings_updated":
      if (typeof window.remotelabFetchInstanceSettings === "function") {
        window.remotelabFetchInstanceSettings({ force: true }).catch((error) => {
          console.warn("[instance_settings_updated] failed to refresh settings:", error?.message || error);
        });
      }
      break;

    case "people_updated":
      scheduleSidebarInvalidation({ all: true, current: true });
      if (typeof requestPeople === "function") {
        requestPeople().then(() => {
          if (typeof renderPeopleSettings === "function") void renderPeopleSettings();
          window.remotelabRefreshMobileVoiceUi?.({ preferences: true });
        }).catch((error) => {
          console.warn("[people_updated] failed to refresh people:", error?.message || error);
        });
      }
      break;

    case "automation_tasks_updated":
      window.refreshAutomationHome?.();
      if ((typeof getActiveSidebarTabValue === "function" ? getActiveSidebarTabValue() : "") === "tasks") {
        window.RemoteLabTaskCenter?.refresh?.({ force: true }).catch(() => {});
      }
      break;

    case "error":
      console.error("WS error:", msg.message);
      break;
  }
}

// ---- Status ----
function canStartSessionFromDetachedComposer() {
  return !currentSessionId;
}

function updateStatus(connState, session = getCurrentSession()) {
  if (typeof syncQuickSessionUi === "function") syncQuickSessionUi(session);
  if (session?.groupFeed === true) {
    statusDot.className = "status-dot";
    statusText.textContent = t("sidebar.groupReadOnly");
    msgInput.disabled = true;
    msgInput.placeholder = t("input.placeholder.groupReadOnly");
    sendBtn.style.display = "";
    sendBtn.disabled = true;
    sendBtn.title = t("action.readOnly");
    cancelBtn.style.display = "none";
    setAttachmentPickerDisabled(true);
    inlineToolSelect.disabled = true;
    inlineProviderSelect.disabled = true;
    inlineModelSelect.disabled = true;
    effortSelect.disabled = true;
    if (typeof syncComposerVoiceCleanupToggle === "function") syncComposerVoiceCleanupToggle();
    syncForkButton();
    syncShareButton();
    if (typeof window.remotelabRefreshVoiceInputUi === "function") window.remotelabRefreshVoiceInputUi();
    return;
  }
  if (typeof shareSnapshotMode !== "undefined" && shareSnapshotMode) {
    statusDot.className = "status-dot";
    statusText.textContent = t("status.readOnlySnapshot");
    msgInput.disabled = true;
    msgInput.readOnly = true;
    msgInput.placeholder = t("input.placeholder.readOnlySnapshot");
    sendBtn.style.display = "";
    sendBtn.disabled = true;
    sendBtn.title = t("action.readOnly");
    cancelBtn.style.display = "none";
    setAttachmentPickerDisabled(true);
    inlineToolSelect.disabled = true;
    inlineProviderSelect.disabled = true;
    inlineModelSelect.disabled = true;
    effortSelect.disabled = true;
    if (typeof syncComposerVoiceCleanupToggle === "function") {
      syncComposerVoiceCleanupToggle();
    }
    syncForkButton();
    syncShareButton();
    if (typeof window.remotelabRefreshVoiceInputUi === "function") {
      window.remotelabRefreshVoiceInputUi();
    }
    return;
  }
  const archived = session?.archived === true;
  if (connState === "disconnected") {
    statusDot.className = "status-dot";
    statusText.textContent = t("status.reconnecting");
    const composerEnabled = Boolean(currentSessionId) || canStartSessionFromDetachedComposer();
    msgInput.disabled = !composerEnabled;
    msgInput.placeholder = canStartSessionFromDetachedComposer()
      ? t("input.placeholder.newSession")
      : t("input.placeholder.message");
    sendBtn.style.display = "";
    sendBtn.disabled = !composerEnabled;
    sendBtn.title = canStartSessionFromDetachedComposer()
      ? t("action.startNewSession")
      : t("action.send");
    setAttachmentPickerDisabled(!composerEnabled);
    if (typeof syncComposerVoiceCleanupToggle === "function") {
      syncComposerVoiceCleanupToggle();
    }
    if (typeof window.remotelabRefreshVoiceInputUi === "function") {
      window.remotelabRefreshVoiceInputUi();
    }
    return;
  }
  const visualStatus = getSessionVisualStatus(session);
  const activity = getSessionActivity(session);
  const runIsActive = activity.run.state === "running";
  const inputBusy = isSessionBusy(session);
  if (typeof setChatSessionStatus === "function") {
    setChatSessionStatus(runIsActive ? "running" : "idle");
  } else {
    sessionStatus = runIsActive ? "running" : "idle";
  }
  const showArchivedOnly = archived && visualStatus.key === "idle";
  if (showArchivedOnly) {
    statusDot.className = "status-dot";
    statusText.textContent = t("status.archived");
  } else if (visualStatus.label) {
    statusDot.className = visualStatus.dotClass
      ? `status-dot ${visualStatus.dotClass}`
      : "status-dot";
    statusText.textContent = archived
      ? `${visualStatus.label} · ${t("status.archived")}`
      : visualStatus.label;
  } else {
    statusDot.className = "status-dot";
    statusText.textContent = currentSessionId ? t("status.idle") : t("status.connected");
  }
  const hasSession = !!currentSessionId;
  const canStartSessionFromComposer = canStartSessionFromDetachedComposer();
  const composerEnabled = hasSession || canStartSessionFromComposer;
  msgInput.disabled = !composerEnabled;
  msgInput.placeholder = canStartSessionFromComposer
      ? t("input.placeholder.newSession")
      : inputBusy
        ? t("input.placeholder.queueFollowUp")
        : t("input.placeholder.message");
  sendBtn.style.display = "";
  sendBtn.disabled = !composerEnabled;
  sendBtn.title = canStartSessionFromComposer
    ? t("action.startNewSession")
    : inputBusy
      ? t("action.queueFollowUp")
      : t("action.send");
  sendBtn.setAttribute("aria-label", sendBtn.title);
  cancelBtn.style.display = runIsActive && hasSession ? "flex" : "none";
  setAttachmentPickerDisabled(!composerEnabled);
  inlineToolSelect.disabled = false;
  inlineProviderSelect.disabled = !composerEnabled;
  inlineModelSelect.disabled = !composerEnabled;
  effortSelect.disabled = !composerEnabled;
  if (typeof syncComposerVoiceCleanupToggle === "function") {
    syncComposerVoiceCleanupToggle();
  }
  syncForkButton();
  syncShareButton();
  if (typeof window.remotelabRefreshVoiceInputUi === "function") {
    window.remotelabRefreshVoiceInputUi();
  }
}
