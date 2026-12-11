// ---- Session list ----
function t(key, vars) {
  return window.remotelabT ? window.remotelabT(key, vars) : key;
}

let activeSessionRename = null;
let sessionListRenderDepth = 0;
let sessionSidebarRenderRevision = 0;
let sessionSidebarUpdateFrame = null;
const pendingSessionSidebarUpdates = new Map();

function queueSessionSidebarUpdate(session, previous) {
  const pending = pendingSessionSidebarUpdates.get(session.id);
  pendingSessionSidebarUpdates.set(session.id, {
    session,
    previous: pending ? pending.previous : previous,
  });
  if (sessionSidebarUpdateFrame !== null) return;
  sessionSidebarUpdateFrame = requestAnimationFrame(flushSessionSidebarUpdates);
}

function flushSessionSidebarUpdates() {
  sessionSidebarUpdateFrame = null;
  const updates = [...pendingSessionSidebarUpdates.values()];
  pendingSessionSidebarUpdates.clear();
  const revision = sessionSidebarRenderRevision;
  sessionListRenderDepth += 1;
  try {
    for (const { session, previous } of updates) {
      updateSessionSidebarRow(session, previous);
      // A structural change rebuilt the list from the latest store, including
      // the other updates in this frame.
      if (revision !== sessionSidebarRenderRevision) return;
    }
    if (updates.length) {
      if (sessionListUsesFolders()) reorderSessionSidebarGroups();
      const previousSpace = activeSessionSpace;
      renderSessionSpaceSwitcher();
      // Classification can remove the last session in the selected Space.
      // The switcher then selects All, which changes the entire visible set.
      if (activeSessionSpace !== previousSpace) renderSessionList();
    }
  } finally {
    sessionListRenderDepth -= 1;
    refocusActiveSessionRenameInput();
  }
}

function reconcileSessionSidebarOrder(parent, orderedIds) {
  const rows = new Map([...parent.children].map((row) => [row.dataset.sessionId, row]));
  let cursor = parent.firstElementChild;
  for (const id of orderedIds) {
    const row = rows.get(id);
    if (!row) continue;
    if (row !== cursor) parent.insertBefore(row, cursor);
    cursor = row.nextElementSibling;
  }
}

function updateSessionSidebarRow(session, previous) {
  if (session.groupFeed && previous?.groupFeed
    && getCurrentPersonFilter() !== GROUP_FEED_FILTER_VALUE) return;
  if (!previous || session.groupFeed || previous.groupFeed
    || session.archived !== previous.archived) {
    renderSessionList();
    return;
  }
  const row = sessionList.querySelector(`.session-item[data-session-id="${CSS.escape(session.id)}"]`);
  const scope = getCurrentPersonFilter();
  const free = isFreeTopicView(scope);
  const organizer = getVisibleTopicOrganizer(scope);
  const visible = session.pinned ? (free ? [] : getVisiblePinnedSessions())
    : filterTopicSidebarSessions(getVisibleActiveSessions(), free, organizer);
  const next = visible.find((entry) => entry.id === session.id);
  if (!row && !next) return;
  const grouped = sessionListUsesFolders(scope) && !session.pinned;
  const groupKeyFor = (entry) => session.pinned ? null : (grouped
    ? getSidebarFolderInfo(entry, organizer).key : getFlatTopicGroupKey(entry));
  const groupKey = groupKeyFor(session);
  if (!row || !next || session.pinned !== previous.pinned || groupKey !== groupKeyFor(previous)) {
    renderSessionList();
    return;
  }
  if (getComparableSessionStateSignature(session) === getComparableSessionStateSignature(previous)) return;
  if (activeSessionRename?.sessionId === session.id) return;
  const parent = row.parentNode;
  // Suppress blur-as-commit while restoring a rename editor on this row.
  sessionListRenderDepth += 1;
  try {
    row.replaceWith(createActiveSessionItem(next, { canMove: !next.pinned && Boolean(organizer?.folders.size) }));
  } finally {
    sessionListRenderDepth -= 1;
  }
  reconcileSessionSidebarOrder(parent, visible
    .filter((entry) => groupKeyFor(entry) === groupKey)
    .map((entry) => entry.id));
  refocusActiveSessionRenameInput();
}

function getFlatTopicGroupKey(session) {
  return getSidebarSessionSourceKind(session) === "feishu" ? "source:feishu" : null;
}

function customTopicFolderInfo(id, name) {
  return { key: `custom:${id}`, label: name, title: name, customId: id };
}

function getAssignedTopicFolder(session, organizer) {
  const id = organizer?.assignments.get(session.id);
  return organizer?.folders.has(id) ? id : null;
}

function filterTopicSidebarSessions(sessions, free, organizer) {
  return sessions.filter(session => Boolean(getAssignedTopicFolder(session, organizer)) === free);
}

function getSidebarFolderInfo(session, organizer) {
  const id = getAssignedTopicFolder(session, organizer);
  return id ? customTopicFolderInfo(id, organizer.folders.get(id)) : getSessionGroupInfo(session);
}

function getSidebarProjectGroups(sessions, organizer = null) {
  const groups = new Map();
  for (const [id, name] of organizer?.folders || []) {
    const info = customTopicFolderInfo(id, name);
    groups.set(info.key, { ...info, sessions: [] });
  }
  for (const session of sessions) {
    if (organizer && !getAssignedTopicFolder(session, organizer)) continue;
    const info = getSidebarFolderInfo(session, organizer);
    if (!groups.has(info.key)) groups.set(info.key, { ...info, sessions: [] });
    groups.get(info.key).sessions.push(session);
  }
  return sortProjectGroupsByLatestActivity([...groups.values()]);
}

function reorderSessionSidebarGroups() {
  const nodes = new Map([...sessionList.children]
    .filter((node) => node.classList.contains("folder-group"))
    .map((node) => [node.dataset.groupKey, node]));
  let cursor = [...nodes.values()][0] || null;
  if (!cursor) return;
  for (const group of getSidebarProjectGroups(getVisibleActiveSessions(), getVisibleTopicOrganizer())) {
    const node = nodes.get(group.key);
    if (!node) continue;
    if (node !== cursor) sessionList.insertBefore(node, cursor);
    cursor = node.nextElementSibling;
  }
}

function getProjectGroupSessionSortTime(session) {
  if (typeof getSessionSortTime === "function") {
    return getSessionSortTime(session);
  }
  const stamp = session?.lastEventAt || session?.updatedAt || session?.created || "";
  const time = new Date(stamp).getTime();
  return Number.isFinite(time) ? time : 0;
}

function getProjectGroupLatestActivityTime(groupEntry) {
  const groupSessions = Array.isArray(groupEntry?.sessions) ? groupEntry.sessions : [];
  return groupSessions.reduce(
    (latestTime, session) => Math.max(latestTime, getProjectGroupSessionSortTime(session)),
    0,
  );
}

function compareProjectGroupsByLatestActivity(a, b) {
  const latestActivityDiff = getProjectGroupLatestActivityTime(b) - getProjectGroupLatestActivityTime(a);
  if (latestActivityDiff) return latestActivityDiff;

  return String(a.label || a.title || a.key || "").localeCompare(
    String(b.label || b.title || b.key || ""),
    undefined,
    { numeric: true, sensitivity: "base" },
  );
}

function sortProjectGroupsByLatestActivity(groupEntries) {
  return groupEntries.slice().sort(compareProjectGroupsByLatestActivity);
}

function getSessionSpaceEntries() {
  const spaces = new Map();
  for (const session of getActiveSessions()) {
    if (
      session.groupFeed === true
      || session.sessionCollection === "automations"
      || !matchesSourceFilter(session)
      || !matchesSearchQuery(session)
    ) continue;
    const value = getSessionSpaceValue(session);
    const label = value === SESSION_SPACE_LOOSE_VALUE
      ? t("sidebar.space.loose")
      : value;
    if (!spaces.has(value)) {
      spaces.set(value, { key: value, label, title: label, sessions: [] });
    }
    spaces.get(value).sessions.push(session);
  }
  return sortProjectGroupsByLatestActivity([...spaces.values()]);
}

function renderSessionSpaceSwitcher() {
  if (!sidebarSpaceSwitcher) return;
  if ([GROUP_FEED_FILTER_VALUE, "__automations__"].includes(getCurrentPersonFilter())) {
    sidebarSpaceSwitcher.hidden = true;
    return;
  }
  const entries = getSessionSpaceEntries();
  const namedEntries = entries.filter((entry) => entry.key !== SESSION_SPACE_LOOSE_VALUE);
  if (namedEntries.length === 0) {
    sidebarSpaceSwitcher.hidden = true;
    activeSessionSpace = SESSION_SPACE_ALL_VALUE;
    return;
  }

  if (
    activeSessionSpace !== SESSION_SPACE_ALL_VALUE
    && !entries.some((entry) => entry.key === activeSessionSpace)
  ) {
    activeSessionSpace = SESSION_SPACE_ALL_VALUE;
    localStorage.setItem(ACTIVE_SESSION_SPACE_STORAGE_KEY, activeSessionSpace);
  }

  const allEntry = {
    key: SESSION_SPACE_ALL_VALUE,
    label: t("sidebar.space.all"),
    title: t("sidebar.space.all"),
    sessions: entries.flatMap((entry) => entry.sessions),
  };
  sidebarSpaceSwitcher.innerHTML = "";
  for (const entry of [allEntry, ...entries]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "space-switch-btn" + (entry.key === activeSessionSpace ? " active" : "");
    button.textContent = entry.label;
    button.title = `${entry.title} (${entry.sessions.length})`;
    button.setAttribute("aria-pressed", entry.key === activeSessionSpace ? "true" : "false");
    button.addEventListener("click", () => {
      if (entry.key === activeSessionSpace) return;
      activeSessionSpace = entry.key;
      localStorage.setItem(ACTIVE_SESSION_SPACE_STORAGE_KEY, activeSessionSpace);
      sessionList.classList.add("switching-space");
      renderSessionList();
      requestAnimationFrame(() => sessionList.classList.remove("switching-space"));
    });
    sidebarSpaceSwitcher.appendChild(button);
  }
  sidebarSpaceSwitcher.hidden = false;
}

function isFreeTopicView(personScope) {
  return personScope !== GROUP_FEED_FILTER_VALUE && personScope !== "__automations__" && topicSidebarLayout === "folders";
}

function sessionListUsesFolders(personScope = getCurrentPersonFilter()) {
  return personScope === "__automations__" || isFreeTopicView(personScope);
}

function syncSidebarTopicToolbar(personScope) {
  if (!sidebarTopicToolbar) return;
  sidebarTopicToolbar.hidden = personScope === GROUP_FEED_FILTER_VALUE || personScope === "__automations__";
  for (const button of sidebarTopicToolbar.querySelectorAll("[data-topic-layout]")) {
    button.setAttribute("aria-pressed", String(button.dataset.topicLayout === topicSidebarLayout));
  }
  const actions = document.getElementById("sidebarFreeTopicActions");
  if (actions) actions.hidden = !isFreeTopicView(personScope) || !getVisibleTopicOrganizer(personScope);
}

function renderSessionList() {
  sessionSidebarRenderRevision += 1;
  pendingSessionSidebarUpdates.clear();
  sessionListRenderDepth += 1;
  try {
    sessionList.innerHTML = "";
    renderSessionSpaceSwitcher();
    const personScope = getCurrentPersonFilter();
    syncSidebarTopicToolbar(personScope);
    if (personScope === GROUP_FEED_FILTER_VALUE) {
      renderGroupFeedSection(getActiveSessions().filter((session) => session.groupFeed === true
        && matchesSearchQuery(session)));
      return;
    }
    const activeSessions = getVisibleActiveSessions();
    const organizer = getVisibleTopicOrganizer(personScope);
    if (isFreeTopicView(personScope)) {
      if (organizer?.folders.size) renderProjectsView(activeSessions, organizer);
      else renderTopicSidebarEmpty(t("sidebar.freeFoldersEmpty"));
      return;
    }
    const pinnedSessions = getVisiblePinnedSessions();
    const visibleSessions = filterTopicSidebarSessions(activeSessions, false, organizer);

    // Pins and archives stay in the default view, independent of folder assignment.
    if (pinnedSessions.length > 0) {
      const section = document.createElement("div");
      section.className = "pinned-section";

      const header = document.createElement("div");
      header.className = "pinned-section-header";
      header.innerHTML = `<span class="pinned-label">${esc(t("sidebar.pinned"))}</span><span class="folder-count">${pinnedSessions.length}</span>`;

      const items = document.createElement("div");
      items.className = "pinned-items";
      for (const session of pinnedSessions) {
        items.appendChild(createActiveSessionItem(session));
      }

      section.appendChild(header);
      section.appendChild(items);
      sessionList.appendChild(section);
    }

    if (personScope === "__automations__") renderProjectsView(visibleSessions);
    else renderFlatTopicList(visibleSessions, Boolean(organizer?.folders.size));

    if (pinnedSessions.length === 0 && visibleSessions.length === 0) {
      const empty = renderTopicSidebarEmpty(activeSessions.length ? t("sidebar.defaultTopicsEmpty") : getFilteredSessionEmptyText());
      const canRestoreStarterSessions = activeSessions.length === 0 && getCurrentSourceFilter() === FILTER_ALL_VALUE
        && !(typeof sessionSearchQuery === "string" && sessionSearchQuery.trim())
        && typeof restoreBootstrapSessions === "function";
      if (canRestoreStarterSessions) {
        const restoreButton = document.createElement("button");
        restoreButton.type = "button";
        restoreButton.className = "new-session-btn secondary";
        restoreButton.textContent = t("sidebar.restoreStarterSessions");
        restoreButton.addEventListener("click", async () => {
          if (restoreButton.disabled) return;
          restoreButton.disabled = true;
          restoreButton.textContent = t("sidebar.restoringStarterSessions");
          try {
            await restoreBootstrapSessions();
          } catch (error) {
            console.warn("[sessions] Failed to restore starter sessions:", error?.message || error);
            restoreButton.textContent = t("sidebar.restoreStarterSessions");
            restoreButton.disabled = false;
            return;
          }
          restoreButton.textContent = t("sidebar.restoreStarterSessions");
          restoreButton.disabled = false;
        });
        empty.appendChild(restoreButton);
      }
    }

    renderArchivedSection();
  } finally {
    sessionListRenderDepth = Math.max(0, sessionListRenderDepth - 1);
    if (sessionListRenderDepth === 0) {
      refocusActiveSessionRenameInput();
    }
  }
}

function renderGroupFeedSection(activeSessions) {
  const archivedSessions = archivedSessionsLoaded
    ? getArchivedSessions().filter((session) => session.groupFeed === true
      && matchesSearchQuery(session))
    : [];
  if (activeSessions.length === 0 && archivedSessions.length === 0) return;
  const items = document.createElement("div");
  items.className = "group-feed-items";
  for (const session of [...activeSessions, ...archivedSessions]) {
    const item = document.createElement("div");
    item.className = "session-item group-feed-item" + (session.id === currentSessionId ? " active" : "");
    item.innerHTML = `<div class="session-item-info"><div class="session-item-name">${esc(getSessionDisplayName(session))}</div><div class="session-item-description">${renderSessionSourceBadge(session)}</div></div>`;
    item.addEventListener("click", () => {
      if (typeof switchTab === "function") switchTab("sessions");
      attachSession(session.id, session);
      if (!isDesktop) closeSidebarFn();
    });
    items.appendChild(item);
  }
  sessionList.appendChild(items);
}

function renderTopicSidebarEmpty(text) {
  const empty = document.createElement("div");
  empty.className = "session-filter-empty";
  const label = document.createElement("div");
  label.textContent = text;
  empty.appendChild(label);
  sessionList.appendChild(empty);
  return empty;
}

function renderFlatTopicList(sessions, canMove) {
  const feishu = [];
  const other = [];
  for (const session of sessions) (getFlatTopicGroupKey(session) ? feishu : other).push(session);
  if (feishu.length) {
    const label = t("sidebar.filter.source.feishu");
    renderSidebarTopicFolder({ key: "source:feishu", label, title: label, sessions: feishu }, "sidebarFeishuTopics", { canMove });
  }
  if (other.length) {
    const items = document.createElement("div");
    items.className = "topic-list-items";
    for (const session of other) items.appendChild(createActiveSessionItem(session, { canMove }));
    sessionList.appendChild(items);
  }
}

function renderProjectsView(visibleSessions, organizer = null) {
  const canMove = Boolean(organizer?.folders.size);
  for (const [index, entry] of getSidebarProjectGroups(visibleSessions, organizer).entries()) {
    renderSidebarTopicFolder(entry, `sidebarFolderItems-${index}`, { canMove });
  }
}

function renderSidebarTopicFolder(entry, itemsId, { canMove = false } = {}) {
  const searching = Boolean(sessionSearchQuery);
  const group = document.createElement("div");
  group.className = "folder-group";
  group.dataset.groupKey = entry.key;

  const items = document.createElement("div");
  items.id = itemsId;
  items.className = "folder-group-items";
  items.hidden = !searching && Boolean(collapsedFolders[entry.key]);
  for (const session of entry.sessions) items.appendChild(createActiveSessionItem(session, { canMove }));
  if (entry.customId && entry.sessions.length === 0) {
    const empty = document.createElement("div");
    empty.className = "topic-folder-empty";
    empty.textContent = t("sidebar.folderEmpty");
    items.appendChild(empty);
  }

  const header = document.createElement("button");
  header.type = "button";
  header.className = "folder-group-header";
  header.setAttribute("aria-controls", items.id);
  header.setAttribute("aria-expanded", String(!items.hidden));
  header.innerHTML = `<span class="folder-chevron">${renderUiIcon("chevron-down")}</span>
    <span class="folder-symbol">${renderUiIcon("folder")}</span>
    <span class="folder-name" title="${esc(entry.title)}">${esc(entry.label)}</span>
    <span class="folder-count">${entry.sessions.length}</span>`;
  header.addEventListener("click", () => {
    items.hidden = !items.hidden;
    header.setAttribute("aria-expanded", String(!items.hidden));
    if (!searching) {
      if (items.hidden) collapsedFolders[entry.key] = true;
      else delete collapsedFolders[entry.key];
      writeStoredJsonValue(COLLAPSED_GROUPS_STORAGE_KEY, collapsedFolders);
    }
  });

  if (entry.customId) {
    const heading = document.createElement("div");
    heading.className = "folder-group-heading";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "topic-folder-edit";
    edit.title = t("sidebar.editFolder");
    edit.setAttribute("aria-label", edit.title);
    edit.innerHTML = renderUiIcon("edit");
    edit.addEventListener("click", () => openTopicFolderDialog("edit", entry.customId));
    heading.append(header, edit);
    group.appendChild(heading);
  } else {
    group.appendChild(header);
  }
  group.appendChild(items);
  sessionList.appendChild(group);
}

function renderArchivedSection() {
  const archivedSessions = getVisibleArchivedSessions();
  const existing = document.getElementById("archivedSection");
  if (existing) existing.remove();

  const section = document.createElement("div");
  section.id = "archivedSection";
  section.className = "archived-section";

  const header = document.createElement("div");
  header.className = "archived-section-header";
  const isCollapsed = localStorage.getItem("archivedCollapsed") !== "false";
  if (isCollapsed) header.classList.add("collapsed");
  const archivedCount = archivedSessionsLoaded ? archivedSessions.length : archivedSessionCount;
  header.innerHTML = `<span class="folder-chevron">${renderUiIcon("chevron-down")}</span><span class="archived-label">${esc(t("sidebar.archive"))}</span><span class="folder-count">${archivedCount}</span>`;
  header.addEventListener("click", () => {
    header.classList.toggle("collapsed");
    localStorage.setItem("archivedCollapsed", header.classList.contains("collapsed") ? "true" : "false");
    if (!header.classList.contains("collapsed") && !archivedSessionsLoaded && !archivedSessionsLoading && archivedSessionCount > 0) {
      Promise.resolve(fetchArchivedSessions()).catch((error) => {
        console.warn("[sessions] Failed to load archived sessions:", error.message);
      });
    }
  });

  const items = document.createElement("div");
  items.className = "archived-items";

  if (!isCollapsed && !archivedSessionsLoaded && archivedSessionCount > 0) {
    if (!archivedSessionsLoading) {
      Promise.resolve(fetchArchivedSessions()).catch((error) => {
        console.warn("[sessions] Failed to load archived sessions:", error.message);
      });
    }
    const loading = document.createElement("div");
    loading.className = "archived-empty";
    loading.textContent = archivedSessionsLoading
      ? t("sidebar.loadingArchived")
      : t("sidebar.loadArchived");
    items.appendChild(loading);
  } else if (archivedSessions.length === 0) {
    const empty = document.createElement("div");
    empty.className = "archived-empty";
    empty.textContent = getFilteredSessionEmptyText({ archived: true });
    items.appendChild(empty);
  } else {
    for (const s of archivedSessions) {
      const div = document.createElement("div");
      div.className =
        "session-item archived-item" + (s.id === currentSessionId ? " active" : "");
      const displayName = getSessionDisplayName(s);
      const groupInfo = getSessionGroupInfo(s);
      const shortFolder = getShortFolder(s.folder || "");
      const date = s.archivedAt ? new Date(s.archivedAt).toLocaleDateString() : "";
      div.innerHTML = `
        <div class="session-item-info">
          <div class="session-item-name">${esc(displayName)}</div>
          <div class="session-item-meta">${renderSessionSourceBadge(s)} <span title="${esc(shortFolder || groupInfo.title)}">${esc(groupInfo.label)}</span>${date ? ` · ${date}` : ""}</div>
        </div>
        <div class="session-item-actions">
          <button class="session-action-btn restore" type="button" title="${esc(t("action.restore"))}" aria-label="${esc(t("action.restore"))}" data-id="${s.id}">${renderUiIcon("unarchive")}</button>
        </div>`;
      div.addEventListener("click", (e) => {
        if (e.target.closest(".session-action-btn")) return;
        if (typeof switchTab === "function") switchTab("sessions");
        attachSession(s.id, s);
        if (!isDesktop) closeSidebarFn();
      });
      div.querySelector(".restore").addEventListener("click", (e) => {
        e.stopPropagation();
        dispatchAction({ action: "unarchive", sessionId: s.id });
      });
      items.appendChild(div);
    }
  }

  section.appendChild(header);
  section.appendChild(items);
  sessionList.appendChild(section);
}

function getSessionRenameBaseName(session) {
  return session.name || session.tool || "";
}

function clearActiveSessionRename(sessionId) {
  if (activeSessionRename?.sessionId === sessionId) {
    activeSessionRename = null;
  }
}

function isSessionListRendering() {
  return sessionListRenderDepth > 0;
}

function focusSessionRenameInput(input, shouldSelect = false) {
  try {
    input.focus({ preventScroll: true });
  } catch {
    input.focus();
  }
  if (shouldSelect) input.select();
}

function refocusActiveSessionRenameInput() {
  if (!activeSessionRename || !sessionList || typeof sessionList.querySelector !== "function") return;
  const input = sessionList.querySelector(".session-rename-input");
  if (!input) return;
  focusSessionRenameInput(input, false);
}

function renderActiveSessionRenameEditor(itemEl, session, options = {}) {
  if (!itemEl || !session?.id || activeSessionRename?.sessionId !== session.id) {
    return false;
  }
  const nameEl = itemEl.querySelector(".session-item-name");
  if (!nameEl) return false;

  const input = document.createElement("input");
  input.className = "session-rename-input";
  input.value = activeSessionRename.draftName ?? getSessionRenameBaseName(session);
  nameEl.replaceWith(input);

  let completed = false;
  let isComposing = false;
  const originalName = activeSessionRename.originalName ?? getSessionRenameBaseName(session);

  function commit() {
    if (completed) return;
    completed = true;
    const newName = input.value.trim();
    clearActiveSessionRename(session.id);
    if (newName && newName !== originalName) {
      dispatchAction({ action: "rename", sessionId: session.id, name: newName });
    } else {
      renderSessionList(); // revert
    }
  }

  input.addEventListener("input", () => {
    if (activeSessionRename?.sessionId === session.id) {
      activeSessionRename.draftName = input.value;
    }
  });
  input.addEventListener("compositionstart", () => {
    isComposing = true;
  });
  input.addEventListener("compositionend", () => {
    isComposing = false;
    if (activeSessionRename?.sessionId === session.id) {
      activeSessionRename.draftName = input.value;
    }
  });
  input.addEventListener("blur", () => {
    if (isSessionListRendering()) return;
    commit();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      if (isComposing || e.isComposing) return;
      e.preventDefault();
      commit();
    }
    if (e.key === "Escape") {
      completed = true;
      clearActiveSessionRename(session.id);
      renderSessionList();
    }
  });

  if (options.focus === true) {
    focusSessionRenameInput(input, options.select === true);
  }
  return true;
}

function startRename(itemEl, session) {
  const current = getSessionRenameBaseName(session);
  activeSessionRename = {
    sessionId: session.id,
    originalName: current,
    draftName: current,
  };
  renderActiveSessionRenameEditor(itemEl, session, { focus: true, select: true });
}

function attachSession(id, session, { forceComposerFocus = false } = {}) {
  if (typeof pendingNewSessionCreateOptions !== "undefined") {
    pendingNewSessionCreateOptions = null;
  }
  const shouldReattach = !hasAttachedSession || currentSessionId !== id;
  const previousSessionId = currentSessionId;
  if (
    shouldReattach
    && previousSessionId
    && previousSessionId !== id
    && typeof settleAttachedSessionSidebarState === "function"
  ) {
    Promise.resolve(settleAttachedSessionSidebarState({
      sessionId: previousSessionId,
      sync: true,
      render: false,
    })).catch(() => {});
  }
  const attachedSession = (typeof getChatStoreSession === "function" ? getChatStoreSession(id) : null)
    || session
    || { id };
  if (attachedSession.sessionCollection === "automations") {
    setPersonScope("__automations__");
  } else if (attachedSession.groupFeed === true && getCurrentPersonFilter() !== GROUP_FEED_FILTER_VALUE) {
    setPersonScope(GROUP_FEED_FILTER_VALUE);
  } else if (attachedSession.groupFeed !== true && [GROUP_FEED_FILTER_VALUE, "__automations__"].includes(getCurrentPersonFilter())) {
    const personId = getSessionPersonId(attachedSession);
    setPersonScope(personId === PERSON_FILTER_UNASSIGNED_VALUE ? FILTER_ALL_VALUE : personId);
  }
  if (attachedSession.groupFeed !== true && attachedSession.sessionCollection !== "automations" && getSessionPersonId(attachedSession) === currentPerson?.id) {
    lastMineSessionId = id;
  }
  if (typeof holdAttachedSessionSidebarState === "function") {
    holdAttachedSessionSidebarState(attachedSession);
  }
  if (shouldReattach) {
    clearMessages();
    dispatchAction({ action: "attach", sessionId: id });
    if (typeof renderCachedSessionEvents === "function") {
      renderCachedSessionEvents(id, {
        runState: typeof getSessionRunState === "function" ? getSessionRunState(attachedSession) : "idle",
        viewportIntent: "session_entry",
      });
    }
  }
  applyAttachedSessionState(id, attachedSession);
  if (typeof stageSessionReviewedForAttachedSession === "function") {
    Promise.resolve(stageSessionReviewedForAttachedSession(attachedSession)).catch(() => {});
  }
  if (typeof focusComposer === "function") {
    focusComposer({ force: forceComposerFocus === true, preventScroll: true });
  } else {
    msgInput.focus();
  }
}
