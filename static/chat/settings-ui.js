function t(key, vars) {
  return window.remotelabT ? window.remotelabT(key, vars) : key;
}

const voiceInputProviderSelect = document.getElementById("voiceInputProviderSelect");
const voiceInputAppId = document.getElementById("voiceInputAppId");
const voiceInputAccessToken = document.getElementById("voiceInputAccessToken");
const voiceInputClusterPresetSelect = document.getElementById("voiceInputClusterPresetSelect");
const voiceInputCluster = document.getElementById("voiceInputCluster");
const voiceInputGatewayApiKey = document.getElementById("voiceInputGatewayApiKey");
const voiceInputGatewayUrl = document.getElementById("voiceInputGatewayUrl");
const voiceInputGatewayModel = document.getElementById("voiceInputGatewayModel");
const voiceInputLanguageSelect = document.getElementById("voiceInputLanguageSelect");
const voiceInputStatus = document.getElementById("voiceInputStatus");
const voiceShortcutEnabled = document.getElementById("voiceShortcutEnabled");
const voiceShortcutBinding = document.getElementById("voiceShortcutBinding");
const voiceShortcutRecordBtn = document.getElementById("voiceShortcutRecordBtn");
const voiceShortcutClearBtn = document.getElementById("voiceShortcutClearBtn");
const voiceShortcutTripleOptionBtn = document.getElementById("voiceShortcutTripleOptionBtn");
const voiceShortcutStatus = document.getElementById("voiceShortcutStatus");
const sessionAutoArchiveSelect = document.getElementById("sessionAutoArchiveSelect");
const settingsToc = document.getElementById("settingsToc");
let voiceInputSettingsLoaded = false;
const monitoringPortal = window.__REMOTELAB_BOOTSTRAP__?.monitoringPortal;
if (monitoringPortal?.url) {
  const link = document.createElement('a');
  const destination = new URL(monitoringPortal.url);
  destination.searchParams.set('from', 'settings');
  link.href = destination.href;
  link.textContent = monitoringPortal.preview ? '试用新版监管 →' : '打开监管中心 →';
  link.className = 'settings-toc-link'; link.dataset.testid = 'monitoring-portal-link';
  link.addEventListener('click', () => {
    try { sessionStorage.setItem('monitoring-settings-scroll', String(settingsPanel.scrollTop)); } catch {}
    const theme = document.documentElement.dataset.theme;
    if (['light','dark','amber'].includes(theme)) destination.searchParams.set('theme', theme);
    link.href = destination.href;
  });
  document.querySelector('#settingsPanel .settings-page-header')?.append(link);
}
// One return restores the position within Settings, without carrying Session IDs
// or credentials to the independently hosted presentation.
window.restoreMonitoringSettingsPosition = () => {
  if (new URL(location.href).searchParams.get('monitorReturn') !== '1') return;
  let top; try { top = Number(sessionStorage.getItem('monitoring-settings-scroll') || 0); } catch { top = 0; }
  if (!Number.isFinite(top) || top < 0) return;
  requestAnimationFrame(() => settingsPanel.scrollTo({top, behavior:'instant'}));
  const url = new URL(location.href); url.searchParams.delete('monitorReturn');
  history.replaceState(history.state, '', url);
};



function initSettingsNavigation() {
  if (!settingsPanel || !settingsToc || settingsToc.dataset.bound === "true") return;
  const links = Array.from(settingsToc.querySelectorAll("[data-settings-target]"));
  const sections = links
    .map((link) => document.getElementById(link.dataset.settingsTarget || ""))
    .filter(Boolean);
  if (links.length === 0 || sections.length === 0) return;

  const setActiveSection = (sectionId) => {
    for (const link of links) {
      const active = link.dataset.settingsTarget === sectionId;
      link.classList.toggle("active", active);
      if (active) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    }
  };

  const openTarget = target => {
    for (let node = target; node && node !== settingsPanel; node = node.parentElement) {
      if (node.tagName === "DETAILS") node.open = true;
    }
  };
  window.remotelabOpenSettingsTarget = id => {
    const target = document.getElementById(id);
    if (!target || target.hidden || !settingsPanel.contains(target)) return;
    openTarget(target);
    target.scrollIntoView({ behavior: "auto", block: "start" });
    setActiveSection(target.closest("[data-settings-section]")?.id);
  };
  for (const link of links) {
    link.addEventListener("click", (event) => {
      const target = document.getElementById(link.dataset.settingsTarget || "");
      if (!target) return;
      event.preventDefault();
      openTarget(target);
      const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
      target.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "start" });
      setActiveSection(target.id);
    });
  }

  let updateQueued = false;
  const updateActiveSection = () => {
    updateQueued = false;
    const visibleSections = sections.filter(section => !section.hidden);
    if (!visibleSections.length) return;
    const remainingScroll = settingsPanel.scrollHeight - settingsPanel.scrollTop - settingsPanel.clientHeight;
    if (remainingScroll <= 2) {
      setActiveSection(visibleSections[visibleSections.length - 1].id);
      return;
    }
    const panelTop = settingsPanel.getBoundingClientRect().top;
    const activationLine = panelTop + (window.innerWidth < 768 ? 92 : 48);
    let activeSection = visibleSections[0];
    for (const section of visibleSections) {
      if (section.getBoundingClientRect().top <= activationLine) activeSection = section;
      else break;
    }
    setActiveSection(activeSection.id);
  };
  settingsPanel.addEventListener("scroll", () => {
    if (updateQueued) return;
    updateQueued = true;
    window.requestAnimationFrame(updateActiveSection);
  }, { passive: true });
  window.addEventListener("resize", updateActiveSection);
  settingsToc.dataset.bound = "true";
  updateActiveSection();
  const anchor = () => window.remotelabOpenSettingsTarget(window.location.hash.slice(1));
  window.requestAnimationFrame(anchor);
  window.addEventListener("hashchange", anchor);
}

function getSessionAutoArchiveOptions() {
  return [
    { value: "0", label: t("settings.autoArchive.optionOff") },
    { value: "12", label: t("settings.autoArchive.option12h") },
    { value: "24", label: t("settings.autoArchive.option24h") },
    { value: "72", label: t("settings.autoArchive.option3d") },
    { value: "168", label: t("settings.autoArchive.option7d") },
    { value: "720", label: t("settings.autoArchive.option30d") },
    { value: "2160", label: t("settings.autoArchive.option90d") },
  ];
}

function syncSessionAutoArchiveSettings() {
  if (!sessionAutoArchiveSelect) return;
  const settings = typeof window.remotelabGetInstanceSettings === "function"
    ? window.remotelabGetInstanceSettings().sessionAutoArchive
    : { enabled: false, inactiveAfterHours: 24 };
  const value = settings?.enabled === true ? String(settings.inactiveAfterHours || 24) : "0";
  sessionAutoArchiveSelect.innerHTML = "";
  for (const optionData of getSessionAutoArchiveOptions()) {
    const option = document.createElement("option");
    option.value = optionData.value;
    option.textContent = optionData.label;
    sessionAutoArchiveSelect.appendChild(option);
  }
  sessionAutoArchiveSelect.value = value;
  sessionAutoArchiveSelect.disabled = !canManageInstanceSettingsFromUi();
}

async function persistSessionAutoArchiveSettings() {
  if (!sessionAutoArchiveSelect || !canManageInstanceSettingsFromUi()) return;
  const hours = Number.parseInt(sessionAutoArchiveSelect.value, 10);
  await window.remotelabUpdateInstanceSettings({
    sessionAutoArchive: {
      enabled: hours > 0,
      inactiveAfterHours: hours > 0 ? hours : 24,
    },
  });
  syncSessionAutoArchiveSettings();
}

function initSessionAutoArchiveSettings() {
  if (!sessionAutoArchiveSelect) return;
  syncSessionAutoArchiveSettings();
  if (sessionAutoArchiveSelect.dataset.bound === "true") return;
  sessionAutoArchiveSelect.addEventListener("change", () => {
    void persistSessionAutoArchiveSettings().catch((error) => {
      syncSessionAutoArchiveSettings();
      console.warn("[settings] Failed to save session auto-archive settings:", error?.message || error);
    });
  });
  sessionAutoArchiveSelect.dataset.bound = "true";
}

const settingsConnectorsList = document.getElementById("settingsConnectorsList");
const settingsPeopleList = document.getElementById("settingsPeopleList");
const settingsCurrentPersonSummary = document.getElementById("settingsCurrentPersonSummary");
const settingsDefaultPersonFilter = document.getElementById("settingsDefaultPersonFilter");
const settingsPersonCreateToggle = document.getElementById("settingsPersonCreateToggle");
const settingsPersonCreatePanel = document.getElementById("settingsPersonCreatePanel");
const settingsPersonName = document.getElementById("settingsPersonName");
const settingsPersonUsername = document.getElementById("settingsPersonUsername");
const settingsPersonCreate = document.getElementById("settingsPersonCreate");
const settingsPersonCreateCancel = document.getElementById("settingsPersonCreateCancel");
const settingsPeopleStatus = document.getElementById("settingsPeopleStatus");
let connectorSurfacesCache = [];
let connectorSurfacesLoaded = false;
let expandedConnectorSurfaceId = "";
let codexAuthState = null;
let codexRoutingPending = false;
let codexAuthPollTimer = null;
let piAuthPollTimer = null;
let codexAuthRequestId = 0;
const CODEX_AUTH_MUTATION_TIMEOUT_MS = 20_000;
let piAuthState = null;
let claudeAuthState = null;
let claudeAuthPollTimer = null;
let claudeAuthRequestId = 0;
function setPeopleStatus(message = "", { error = false } = {}) {
  if (!settingsPeopleStatus) return;
  settingsPeopleStatus.hidden = !message;
  settingsPeopleStatus.textContent = message;
  settingsPeopleStatus.classList.toggle("error", error);
}

async function requestPeople(path = "/api/people", options = {}) {
  const payload = await fetchJsonOrRedirect(path, {
    revalidate: false,
    ...options,
    headers: options.body ? { "Content-Type": "application/json", ...(options.headers || {}) } : options.headers,
  });
  if (Array.isArray(payload?.people)) {
    replacePeopleDirectory(payload.people);
    if (typeof refreshSessionCatalog === "function") refreshSessionCatalog();
  }
  return payload;
}

function getPersonInitials(person) {
  const name = String(person?.name || person?.handle || "?").trim();
  if (!name) return "?";
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length > 1) return words.slice(0, 2).map((word) => Array.from(word)[0]).join("").toUpperCase();
  const characters = Array.from(name);
  return characters.length > 0 ? characters[0].toUpperCase() : "?";
}

function getPersonTone(person) {
  let hash = 0;
  for (const character of String(person?.handle || person?.id || "")) hash = ((hash << 5) - hash + character.charCodeAt(0)) | 0;
  return String(Math.abs(hash) % 5);
}

function buildPersonAvatar(person, className = "") {
  const avatar = document.createElement("div");
  avatar.className = `settings-person-avatar${className ? ` ${className}` : ""}`;
  avatar.dataset.tone = getPersonTone(person);
  avatar.textContent = getPersonInitials(person);
  avatar.setAttribute("aria-hidden", "true");
  return avatar;
}

function buildPersonBadge(text, variant = "") {
  const badge = document.createElement("span");
  badge.className = `settings-person-badge${variant ? ` ${variant}` : ""}`;
  badge.textContent = text;
  return badge;
}

function getConnectedIdentities(person) {
  return (person.identities || []).filter((identity) => identity.kind !== "web" && identity.kind !== "system");
}

function buildPersonSummaryMeta(person) {
  const meta = document.createElement("div");
  meta.className = "settings-person-summary-meta";
  const identities = getConnectedIdentities(person);
  const identityCounts = new Map();
  for (const identity of identities) {
    const kind = identity.kind === "feishu" ? "Feishu" : identity.kind;
    identityCounts.set(kind, (identityCounts.get(kind) || 0) + 1);
  }
  for (const [kind, count] of identityCounts) meta.appendChild(buildPersonBadge(count > 1 ? `${kind} ×${count}` : kind, "connected"));
  const passwords = (person.credentials || []).filter((credential) => credential.type === "password");
  const tokens = (person.credentials || []).filter((credential) => credential.type === "token");
  if (passwords.length > 0) meta.appendChild(buildPersonBadge(t("settings.people.passwordAccess")));
  if (tokens.length > 0) meta.appendChild(buildPersonBadge(tokens.length > 1 ? `${t("settings.people.token")} ×${tokens.length}` : t("settings.people.token")));
  const feishu = (person.credentials || []).some(credential => credential.type === "feishu");
  if (feishu) meta.appendChild(buildPersonBadge(t("login.feishu")));
  if (passwords.length === 0 && tokens.length === 0 && !feishu) meta.appendChild(buildPersonBadge(t("settings.people.noWebSignIn"), "muted"));
  return meta;
}

function buildPersonSection(title, note = "") {
  const section = document.createElement("section");
  section.className = "settings-person-detail-section";
  const heading = document.createElement("div");
  heading.className = "settings-person-detail-heading";
  const label = document.createElement("h4");
  label.textContent = title;
  heading.appendChild(label);
  if (note) {
    const description = document.createElement("p");
    description.textContent = note;
    heading.appendChild(description);
  }
  section.appendChild(heading);
  return section;
}

function buildCredentialRow(person, credential) {
  const row = document.createElement("div");
  row.className = "settings-person-data-row";
  const icon = document.createElement("div");
  icon.className = "settings-person-data-icon";
  icon.textContent = credential.type === "feishu" ? "F" : credential.type === "password" ? "P" : "T";
  icon.setAttribute("aria-hidden", "true");
  row.appendChild(icon);
  const copy = document.createElement("div");
  copy.className = "settings-person-data-copy";
  const title = document.createElement("strong");
  title.textContent = credential.type === "password"
    ? t("settings.people.passwordAccess")
    : (credential.label || t("settings.people.token"));
  const detail = document.createElement("span");
  detail.textContent = credential.type === "feishu" ? `@${person.handle}` : credential.type === "password"
    ? `@${credential.username || person.handle}`
    : `•••• ${credential.tokenSuffix || ""}`;
  copy.append(title, detail);
  row.appendChild(copy);
  const remove = document.createElement("button");
  remove.className = "settings-person-text-btn danger";
  remove.type = "button";
  remove.textContent = t("action.remove");
  remove.addEventListener("click", async () => {
    if (!window.confirm(t("settings.people.removeCredentialConfirm"))) return;
    remove.disabled = true;
    try {
      await requestPeople(`/api/people/${encodeURIComponent(person.id)}/credentials/${encodeURIComponent(credential.id)}`, { method: "DELETE" });
      await renderPeopleSettings();
    } catch (error) {
      setPeopleStatus(error?.message || t("settings.people.saveFailed"), { error: true });
      remove.disabled = false;
    }
  });
  row.appendChild(remove);
  return row;
}

function buildIdentityRow(identity) {
  const row = document.createElement("div");
  row.className = "settings-person-data-row";
  const icon = document.createElement("div");
  icon.className = "settings-person-data-icon connected";
  icon.textContent = identity.kind === "feishu" ? "飞" : String(identity.kind || "?").slice(0, 1).toUpperCase();
  icon.setAttribute("aria-hidden", "true");
  row.appendChild(icon);
  const copy = document.createElement("div");
  copy.className = "settings-person-data-copy";
  const title = document.createElement("strong");
  title.textContent = identity.kind === "feishu" ? "Feishu" : identity.kind;
  const detail = document.createElement("span");
  detail.textContent = [identity.displayName, identity.realm].filter(Boolean).join(" · ");
  copy.append(title, detail);
  row.appendChild(copy);
  const status = document.createElement("span");
  status.className = "settings-person-connected-status";
  status.textContent = t("settings.people.connected");
  row.appendChild(status);
  return row;
}

function buildPersonCard(person) {
  const card = document.createElement("details");
  card.className = "settings-person-card";
  const summary = document.createElement("summary");
  summary.className = "settings-person-summary";
  summary.appendChild(buildPersonAvatar(person));
  const summaryCopy = document.createElement("div");
  summaryCopy.className = "settings-person-summary-copy";
  const titleRow = document.createElement("div");
  titleRow.className = "settings-person-title-row";
  const title = document.createElement("strong");
  title.textContent = person.name;
  titleRow.appendChild(title);
  if (person.id === currentPerson?.id) titleRow.appendChild(buildPersonBadge(t("settings.people.you"), "current"));
  const handle = document.createElement("span");
  handle.className = "settings-person-handle";
  handle.textContent = `@${person.handle}`;
  summaryCopy.append(titleRow, handle, buildPersonSummaryMeta(person));
  summary.appendChild(summaryCopy);
  const manage = document.createElement("span");
  manage.className = "settings-person-manage";
  manage.textContent = t("settings.people.manage");
  summary.appendChild(manage);
  card.appendChild(summary);

  const body = document.createElement("div");
  body.className = "settings-person-body";
  const profile = buildPersonSection(t("settings.people.profile"), t("settings.people.profileNote"));
  const profileGrid = document.createElement("div");
  profileGrid.className = "settings-person-profile-grid";
  const nameField = document.createElement("label");
  nameField.className = "settings-person-field";
  const nameLabel = document.createElement("span");
  nameLabel.textContent = t("settings.people.nameLabel");
  const name = document.createElement("input");
  name.className = "settings-inline-input";
  name.value = person.name;
  name.maxLength = 120;
  nameField.append(nameLabel, name);
  const handleField = document.createElement("label");
  handleField.className = "settings-person-field";
  const handleLabel = document.createElement("span");
  handleLabel.textContent = t("settings.people.handleLabel");
  const handleInput = document.createElement("input");
  handleInput.className = "settings-inline-input";
  handleInput.value = person.handle || "";
  handleInput.autocomplete = "username";
  handleField.append(handleLabel, handleInput);
  profileGrid.append(nameField, handleField);
  profile.appendChild(profileGrid);
  const profileActions = document.createElement("div");
  profileActions.className = "settings-person-form-actions";
  const save = document.createElement("button");
  save.className = "settings-app-btn settings-person-primary";
  save.type = "button";
  save.textContent = t("action.save");
  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      await requestPeople(`/api/people/${encodeURIComponent(person.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ name: name.value, handle: handleInput.value }),
      });
      setPeopleStatus(t("settings.people.saved"));
      await renderPeopleSettings();
    } catch (error) {
      setPeopleStatus(error?.message || t("settings.people.saveFailed"), { error: true });
      save.disabled = false;
    }
  });
  profileActions.appendChild(save);
  profile.appendChild(profileActions);
  body.appendChild(profile);

  const credentials = person.credentials || [];
  const signIn = buildPersonSection(t("settings.people.signIn"), t("settings.people.signInNote"));
  const credentialList = document.createElement("div");
  credentialList.className = "settings-person-data-list";
  for (const credential of credentials) credentialList.appendChild(buildCredentialRow(person, credential));
  if (credentials.length === 0) {
    const empty = document.createElement("div");
    empty.className = "settings-person-empty-state";
    empty.textContent = t("settings.people.noSignInMethods");
    credentialList.appendChild(empty);
  }
  signIn.appendChild(credentialList);
  const credentialActions = document.createElement("div");
  credentialActions.className = "settings-person-form-actions left";
  if (!credentials.some((credential) => credential.type === "password")) {
    const addPassword = document.createElement("button");
    addPassword.className = "settings-app-btn";
    addPassword.type = "button";
    addPassword.textContent = t("settings.people.addPassword");
    addPassword.addEventListener("click", async () => {
      const password = window.prompt(t("settings.people.passwordPrompt"), "") || "";
      if (!password) return;
      addPassword.disabled = true;
      try {
        await requestPeople(`/api/people/${encodeURIComponent(person.id)}/credentials`, {
          method: "POST",
          body: JSON.stringify({ type: "password", password }),
        });
        setPeopleStatus(t("settings.people.passwordAdded"));
        await renderPeopleSettings();
      } catch (error) {
        setPeopleStatus(error?.message || t("settings.people.saveFailed"), { error: true });
        addPassword.disabled = false;
      }
    });
    credentialActions.appendChild(addPassword);
  }
  const addToken = document.createElement("button");
  addToken.className = "settings-app-btn";
  addToken.type = "button";
  addToken.textContent = t("settings.people.addToken");
  addToken.addEventListener("click", async () => {
    addToken.disabled = true;
    try {
      const result = await requestPeople(`/api/people/${encodeURIComponent(person.id)}/credentials`, {
        method: "POST",
        body: JSON.stringify({ type: "token" }),
      });
      setPeopleStatus(`${t("settings.people.copyToken")}: ${result.issuedToken || ""}`);
      await renderPeopleSettings();
    } catch (error) {
      setPeopleStatus(error?.message || t("settings.people.saveFailed"), { error: true });
      addToken.disabled = false;
    }
  });
  credentialActions.appendChild(addToken);
  signIn.appendChild(credentialActions);
  body.appendChild(signIn);

  const identities = getConnectedIdentities(person);
  const connections = buildPersonSection(t("settings.people.connectedApps"), t("settings.people.connectedAppsNote"));
  const identityList = document.createElement("div");
  identityList.className = "settings-person-data-list";
  for (const identity of identities) identityList.appendChild(buildIdentityRow(identity));
  if (identities.length === 0) {
    const empty = document.createElement("div");
    empty.className = "settings-person-empty-state";
    empty.textContent = t("settings.people.noConnectedApps");
    identityList.appendChild(empty);
  }
  connections.appendChild(identityList);
  body.appendChild(connections);
  card.appendChild(body);
  return card;
}

function renderCurrentPersonSettings(people = getPeopleDirectory()) {
  if (!settingsCurrentPersonSummary || !settingsDefaultPersonFilter) return;
  const person = people.find((entry) => entry.id === currentPerson?.id && entry.system !== true);
  settingsCurrentPersonSummary.replaceChildren();
  if (!person) {
    settingsDefaultPersonFilter.disabled = true;
    return;
  }
  settingsCurrentPersonSummary.appendChild(buildPersonAvatar(person, "small"));
  const copy = document.createElement("div");
  copy.className = "settings-current-person-copy";
  const name = document.createElement("strong");
  name.textContent = person.name;
  const handle = document.createElement("span");
  handle.textContent = `@${person.handle}`;
  copy.append(name, handle);
  settingsCurrentPersonSummary.appendChild(copy);
  settingsDefaultPersonFilter.disabled = false;
  settingsDefaultPersonFilter.value = person.preferences?.defaultSessionPersonFilter === "mine" ? "mine" : "all";
}

async function renderPeopleSettings({ refresh = false } = {}) {
  if (!settingsPeopleList) return;
  if (refresh) {
    try {
      await requestPeople();
    } catch (error) {
      setPeopleStatus(error?.message || t("settings.people.loadFailed"), { error: true });
    }
  }
  const people = getPeopleDirectory();
  renderCurrentPersonSettings(people);
  renderVoiceShortcutSettings(people);
  if (!document.getElementById("settings-people")?.open) return;
  const search = document.getElementById("settingsPeopleSearch")?.value.trim().toLocaleLowerCase().replace(/^@/, "") || "";
  const expanded = new Set([...settingsPeopleList.querySelectorAll("details[open]")].map(card => card.dataset.personId));
  const visiblePeople = people
    .filter(person => person.system !== true && [person.name, person.handle].some(value => String(value || "").toLocaleLowerCase().includes(search)))
    .sort((left, right) => {
      if (left.id === currentPerson?.id) return -1;
      if (right.id === currentPerson?.id) return 1;
      return String(left.name || "").localeCompare(String(right.name || ""));
    });
  settingsPeopleList.replaceChildren(...visiblePeople.map(person => {
    const card = buildPersonCard(person);
    card.dataset.personId = person.id;
    card.open = expanded.has(person.id);
    return card;
  }));
  document.getElementById("settingsPeopleEmpty").hidden = visiblePeople.length > 0;
}

function setPersonCreateExpanded(expanded) {
  if (!settingsPersonCreatePanel || !settingsPersonCreateToggle) return;
  settingsPersonCreatePanel.hidden = !expanded;
  settingsPersonCreateToggle.setAttribute("aria-expanded", expanded ? "true" : "false");
  if (expanded) settingsPersonName?.focus();
}

function resetPersonCreateForm() {
  if (settingsPersonName) settingsPersonName.value = "";
  if (settingsPersonUsername) settingsPersonUsername.value = "";
}

function initPeopleSettings() {
  if (!settingsPeopleList) return;
  document.getElementById("settingsPeopleSearch")?.addEventListener("input", () => void renderPeopleSettings());
  document.getElementById("settings-people")?.addEventListener("toggle", event => {
    if (event.currentTarget.open) void renderPeopleSettings({ refresh: true });
  });
  settingsPersonCreateToggle?.addEventListener("click", () => {
    setPersonCreateExpanded(settingsPersonCreatePanel?.hidden !== false);
  });
  settingsPersonCreateCancel?.addEventListener("click", () => {
    resetPersonCreateForm();
    setPersonCreateExpanded(false);
  });
  settingsDefaultPersonFilter?.addEventListener("change", async () => {
    const person = getPeopleDirectory().find((entry) => entry.id === currentPerson?.id);
    if (!person) return;
    settingsDefaultPersonFilter.disabled = true;
    try {
      await requestPeople(`/api/people/${encodeURIComponent(person.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ defaultSessionPersonFilter: settingsDefaultPersonFilter.value }),
      });
      renderCurrentPersonSettings();
    } catch (error) {
      setPeopleStatus(error?.message || t("settings.people.saveFailed"), { error: true });
      renderCurrentPersonSettings();
    }
  });
  settingsPersonCreate?.addEventListener("click", async () => {
    const name = settingsPersonName?.value.trim() || "";
    if (!name) return setPeopleStatus(t("settings.people.nameRequired"), { error: true });
    settingsPersonCreate.disabled = true;
    setPeopleStatus("");
    try {
      const result = await requestPeople("/api/people", {
        method: "POST",
        body: JSON.stringify({
          name,
          handle: settingsPersonUsername?.value || "",
          credentialType: "none",
        }),
      });
      resetPersonCreateForm();
      setPersonCreateExpanded(false);
      setPeopleStatus(result.issuedToken
        ? `${t("settings.people.copyToken")}: ${result.issuedToken}`
        : t("settings.people.added"));
      await renderPeopleSettings();
    } catch (error) {
      setPeopleStatus(error?.message || t("settings.people.saveFailed"), { error: true });
    } finally {
      settingsPersonCreate.disabled = false;
    }
  });
  void renderPeopleSettings();
}
function getCodexAuthCopy() {
  const isChinese = String(document.documentElement.lang || "").toLowerCase().startsWith("zh");
  return isChinese ? {
    title: "公共 Codex 账号",
    scopeNote: "新增账号登录后默认开启使用。暂时禁用保留登录；移出会从公共账号池移除。正在运行的任务继续执行。",
    routingOn: "已开启使用", routingOff: "已暂时禁用",
    routingStart: "开启使用", routingStop: "暂时禁用", remove: "移出",
    removeConfirm: "移出此公共账号？后续请求不再使用它，正在运行的任务继续执行。需要时可重新添加。",
    loginHint: "点击“开启使用”完成登录",
    routingLoginRequired: "请先登录", routingUnavailable: "需重新登录",
    routingEmpty: "暂无已开启的公共账号，后续公共账号请求将无法启动。",
    routingNoFailover: "执行中发生限流或额度耗尽时会报错；下次请求仍会从可用账号重新分配。",
    routingStopLast: "这是最后一个已开启的公共账号。禁用后，后续公共账号请求将无法启动；正在运行的任务继续执行。仍要禁用吗？",
    checking: "检测中…",
    authenticated: "已登录",
    awaiting: "等待登录",
    loggedOut: "未登录",
    unavailable: "未安装 Codex",
    failed: "登录异常",
    check: "检查状态",
    start: "获取登录码",
    retry: "重新获取",
    open: "打开登录页",
    copy: "复制验证码",
    copied: "已复制",
    switchAccount: "添加账号",
    switching: "正在切换…",
    recentFailure: "最近失败",
    concurrency: "并发上限", unlimited: "不限", priority: "优先级（数字越小越优先）", saveAllocation: "保存分流设置",
    allocationInvalid: "并发上限须为正整数或留空不限，优先级须为非负整数",
    occupied: "当前占用", waiting: "等待账号名额", readyAccounts: "可分配订阅",
    skipFreePlan: "自动跳过 Free 账号",
    routingStates: { ready: "可接新任务", at_capacity: "并发已满", occupancy_unknown: "占用状态无法确认", rate_limited: "限流冷却", quota_exhausted: "额度耗尽",
      signed_out: "未登录", disabled_or_credentials: "停用或授权异常", identity_changed: "登录身份已改变", free_plan: "Free 套餐，自动暂停分流" },
    autoSwitch: "执行中账号耗尽或限流后自动换号续接",
    balanceSessions: "新 Session 按负载分配账号，正常续聊沿用账号",
    select: "切换", current: "当前", signIn: "登录", reauthorize: "重新登录", unknownQuota: "额度待查询",
    logoutFailed: "Codex 退出失败",
    switchTimedOut: "切换请求超时，正在重新读取登录状态…",
    account: "默认账号",
    accountUnknown: "账号信息未提供",
    apiKey: "API Key 登录",
    usageChecking: "额度检测中…",
    usageIdle: "点击“检查状态”获取额度",
    usageUnavailable: "额度暂时无法获取，点击“检查状态”重试",
    usageUnsupported: "此登录方式未提供 Codex 订阅额度",
    updated: "额度更新于",
    reset: "重置",
    refreshDue: "已到重置时间，请检查状态",
    quota: "额度",
    remaining: "剩余",
    day: "天", hour: "小时", minute: "分钟",
  } : {
    title: "Shared Codex accounts",
    scopeNote: "New accounts are enabled after sign-in. Temporary disable keeps the login; remove takes the account out of the shared pool. Running tasks continue.",
    routingOn: "Enabled", routingOff: "Temporarily disabled",
    routingStart: "Enable use", routingStop: "Temporarily disable", remove: "Remove",
    removeConfirm: "Remove this shared account? Subsequent requests will not use it; running tasks continue. You can add it again later.",
    loginHint: "Choose Enable use to complete sign-in",
    routingLoginRequired: "Sign-in required", routingUnavailable: "Sign in again",
    routingEmpty: "No shared accounts are enabled. Subsequent shared-account requests cannot start.",
    routingNoFailover: "Failed work will stop on rate limits or exhaustion. The next request can still use another enabled account.",
    routingStopLast: "This is the last enabled shared account. Disabling it prevents subsequent shared-account requests from starting; running tasks continue. Disable it?",
    checking: "Checking…",
    authenticated: "Signed in",
    awaiting: "Waiting for sign-in",
    loggedOut: "Signed out",
    unavailable: "Codex is not installed",
    failed: "Login issue",
    check: "Check status",
    start: "Get login code",
    retry: "Get a new code",
    open: "Open login page",
    copy: "Copy code",
    copied: "Copied",
    switchAccount: "Add account",
    switching: "Switching…",
    recentFailure: "Last failure",
    concurrency: "Concurrency limit", unlimited: "Unlimited", priority: "Priority (lower first)", saveAllocation: "Save routing settings",
    allocationInvalid: "Concurrency must be a positive integer or blank for unlimited; priority must be a non-negative integer",
    occupied: "Active executions", waiting: "Waiting for an account", readyAccounts: "Assignable subscriptions",
    skipFreePlan: "Skip Free accounts automatically",
    routingStates: { ready: "Ready", at_capacity: "Concurrency full", occupancy_unknown: "Occupancy unconfirmed", rate_limited: "Cooling down", quota_exhausted: "Quota exhausted",
      signed_out: "Signed out", disabled_or_credentials: "Disabled or credential issue", identity_changed: "Login identity changed", free_plan: "Free plan — routing automatically paused" },
    autoSwitch: "Automatically continue failed work on another account after exhaustion or rate limits",
    balanceSessions: "Balance new Sessions across accounts; prefer the same account for healthy turns",
    select: "Switch", current: "Current", signIn: "Sign in", unknownQuota: "Usage not checked",
    logoutFailed: "Codex logout failed",
    switchTimedOut: "Account switch timed out. Reloading login status…",
    account: "Default account",
    accountUnknown: "Account details not provided",
    apiKey: "API key sign-in",
    usageChecking: "Checking usage…",
    usageIdle: "Check status to load usage.",
    usageUnavailable: "Usage temporarily unavailable. Check status to retry.",
    usageUnsupported: "Codex subscription limits are not provided for this sign-in method.",
    updated: "Usage updated",
    reset: "Resets",
    refreshDue: "Reset time reached. Check status to refresh.",
    quota: "limit",
    remaining: "Remaining",
    day: "d", hour: "h", minute: "min",
  };
}

function canManageSharedCodexFromUi() {
  return (typeof currentPerson !== "undefined" ? currentPerson : window.__REMOTELAB_BOOTSTRAP__?.auth?.person)?.administrator === true;
}

function ensureCodexAuthSection() {
  if (!settingsPanel || !canManageSharedCodexFromUi()) return null;
  let section = document.getElementById("settingsCodexAuthSection");
  if (section) return section;
  section = document.createElement("div");
  section.className = "settings-section";
  section.id = "settingsCodexAuthSection";
  section.innerHTML = `
    <div class="settings-section-title" id="settingsCodexAuthTitle"></div>
    <p class="settings-section-note" id="settingsCodexScopeNote"></p>
    <div class="settings-connector-status">
      <span class="settings-connector-pill pending" id="settingsCodexAuthPill"></span>
    </div>
    <div class="settings-codex-account" id="settingsCodexAuthAccount" hidden></div>
    <div class="settings-app-empty settings-codex-usage" id="settingsCodexAuthUsage" aria-live="polite" hidden></div>
    <p class="settings-section-note" id="settingsCodexRoutingNote" aria-live="polite" hidden></p>
    <div id="settingsCodexAccountList" hidden></div>
    <label class="settings-app-empty" id="settingsCodexAutoSwitchLabel" hidden>
      <input id="settingsCodexAutoSwitch" type="checkbox"><span id="settingsCodexAutoSwitchText"></span>
    </label>
    <label class="settings-app-empty" id="settingsCodexBalanceSessionsLabel" hidden>
      <input id="settingsCodexBalanceSessions" type="checkbox"><span id="settingsCodexBalanceSessionsText"></span>
    </label>
    <div class="settings-app-actions">
      <button class="settings-app-btn" id="settingsCodexAuthCheckBtn" type="button"></button>
      <button class="settings-app-btn" id="settingsCodexAuthLoginBtn" type="button"></button>
      <button class="settings-app-btn" id="settingsCodexAuthSwitchBtn" type="button" hidden></button>
    </div>
    <div class="settings-app-card" id="settingsCodexAuthDevice" hidden>
      <div class="settings-app-name" id="settingsCodexAuthCode"></div>
      <div class="settings-app-actions">
        <a class="settings-app-btn" id="settingsCodexAuthLink" target="_blank" rel="noopener noreferrer"></a>
        <button class="settings-app-btn" id="settingsCodexAuthCopyBtn" type="button"></button>
      </div>
    </div>
    <div class="settings-app-empty inline-status" id="settingsCodexAuthError" hidden></div>
  `;
  const mount = document.getElementById("settingsCodexAuthMount");
  if (mount) mount.append(section);
  else settingsPanel.prepend(section);
  document.getElementById("settingsCodexAuthCheckBtn")?.addEventListener("click", () => {
    void refreshCodexAuthStatus({ force: true });
  });
  document.getElementById("settingsCodexAuthLoginBtn")?.addEventListener("click", () => {
    void startCodexDeviceLogin();
  });
  document.getElementById("settingsCodexAuthSwitchBtn")?.addEventListener("click", () => {
    void switchCodexAccount();
  });
  for (const [id, field] of [["settingsCodexAutoSwitch", "autoSwitch"], ["settingsCodexBalanceSessions", "balanceSessions"]]) {
    document.getElementById(id)?.addEventListener("change", async (event) => {
      const checkbox = event.currentTarget; checkbox.disabled = true;
      try {
        const data = await fetchJsonOrRedirect("/api/codex-auth/accounts/policy", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ [field]: checkbox.checked }), revalidate: false,
        });
        codexAuthState.accountList = data.accountList; renderCodexSavedAccounts();
      } catch (error) { checkbox.checked = !checkbox.checked; if (typeof showToast === "function") showToast(error.message); }
      finally { checkbox.disabled = false; }
    });
  }
  document.getElementById("settingsCodexAuthCopyBtn")?.addEventListener("click", async (event) => {
    const code = String(codexAuthState?.userCode || "");
    if (!code) return;
    if (typeof copyText === "function") await copyText(code);
    else await navigator.clipboard.writeText(code);
    const copy = getCodexAuthCopy();
    temporarilyUpdateButtonLabel(event.currentTarget, copy.copied, { resetLabel: copy.copy });
  });
  return section;
}

function stopCodexAuthPolling() {
  if (codexAuthPollTimer) window.clearInterval(codexAuthPollTimer);
  codexAuthPollTimer = null;
}

function startCodexAuthPolling() {
  if (codexAuthPollTimer) return;
  codexAuthPollTimer = window.setInterval(() => {
    void refreshCodexAuthStatus({ silent: true });
  }, 2500);
}

function renderCodexAuthPanel({ checking = false } = {}) {
  if (!ensureCodexAuthSection()) return;
  const copy = getCodexAuthCopy();
  const state = codexAuthState || {};
  const title = document.getElementById("settingsCodexAuthTitle");
  const scopeNote = document.getElementById("settingsCodexScopeNote");
  if (scopeNote) scopeNote.textContent = copy.scopeNote;
  const pill = document.getElementById("settingsCodexAuthPill");
  const checkBtn = document.getElementById("settingsCodexAuthCheckBtn");
  const loginBtn = document.getElementById("settingsCodexAuthLoginBtn");
  const switchBtn = document.getElementById("settingsCodexAuthSwitchBtn");
  const device = document.getElementById("settingsCodexAuthDevice");
  const code = document.getElementById("settingsCodexAuthCode");
  const link = document.getElementById("settingsCodexAuthLink");
  const copyBtn = document.getElementById("settingsCodexAuthCopyBtn");
  const error = document.getElementById("settingsCodexAuthError");
  const accountInfo = document.getElementById("settingsCodexAuthAccount");
  const usageInfo = document.getElementById("settingsCodexAuthUsage");
  const awaiting = !state.loggedIn && state.deviceLoginActive && state.userCode;
  renderCodexSavedAccounts();

  title.textContent = copy.title;
  checkBtn.textContent = copy.check;
  loginBtn.textContent = awaiting ? copy.retry : copy.start;
  loginBtn.hidden = state.loggedIn === true;
  loginBtn.disabled = checking || state.available === false;
  switchBtn.textContent = copy.switchAccount;
  switchBtn.hidden = state.loggedIn !== true;
  switchBtn.disabled = checking || state.available === false;
  checkBtn.disabled = checking;

  let statusLabel = copy.loggedOut;
  let tone = "pending";
  if (checking) statusLabel = copy.checking;
  else if (state.loggedIn) {
    statusLabel = copy.authenticated;
    tone = "ready";
  } else if (awaiting) statusLabel = copy.awaiting;
  else if (state.available === false) statusLabel = copy.unavailable;
  else if (state.phase === "failed") statusLabel = copy.failed;
  pill.className = `settings-connector-pill ${tone}`;
  pill.textContent = statusLabel;

  device.hidden = !awaiting;
  code.textContent = awaiting ? state.userCode : "";
  link.textContent = copy.open;
  link.href = awaiting ? state.verificationUri : "";
  copyBtn.textContent = copy.copy;
  error.hidden = !state.error;
  error.textContent = state.error || "";
  accountInfo.hidden = !state.loggedIn;
  usageInfo.hidden = !state.loggedIn;
  const account = state.account || {};
  const identity = [account.name, account.email].filter(Boolean).join(" · ");
  accountInfo.textContent = state.loggedIn
    ? `${copy.account}：${identity || (account.type === "apiKey" ? copy.apiKey : copy.accountUnknown)}${account.planType ? ` · ${account.planType}` : ""}` : "";
  usageInfo.textContent = state.loggedIn ? formatCodexUsage(state.usage, copy) : "";

  if (awaiting) startCodexAuthPolling();
  else stopCodexAuthPolling();
}

function formatCodexUsage(usage, copy) {
  if (usage?.status === "idle") return copy.usageIdle;
  if (!usage || usage.status === "checking") return copy.usageChecking;
  if (usage.status === "unsupported") return copy.usageUnsupported;
  if (usage.status !== "ready" || !usage.buckets?.length) return copy.usageUnavailable;
  const locale = document.documentElement.lang || undefined;
  const date = value => new Date(value).toLocaleString(locale, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const lines = [];
  for (const bucket of usage.buckets) {
    for (const window of [bucket.primary, bucket.secondary]) {
      if (!window) continue;
      const mins = window.windowDurationMins;
      const duration = !mins ? "" : mins % 1440 === 0 ? `${mins / 1440}${copy.day}`
        : mins % 60 === 0 ? `${mins / 60}${copy.hour}` : `${mins}${copy.minute}`;
      const prefix = usage.buckets.length > 1 || bucket.id !== "codex" ? `${bucket.name || bucket.id} · ` : "";
      const resetAt = Date.parse(window.resetsAt || "");
      const quota = Number.isFinite(resetAt) && resetAt <= Date.now() ? copy.refreshDue
        : `${copy.remaining} ${Number(window.remainingPercent.toFixed(1))}%${Number.isFinite(resetAt) ? ` · ${copy.reset} ${date(resetAt)}` : ""}`;
      lines.push(`${prefix}${duration} ${copy.quota}：${quota}`);
    }
  }
  if (usage.checkedAt) lines.push(`${copy.updated} ${date(usage.checkedAt)}`);
  return lines.join("\n");
}

function renderCodexSavedAccounts() {
  const list = document.getElementById("settingsCodexAccountList");
  const label = document.getElementById("settingsCodexAutoSwitchLabel");
  const balanceLabel = document.getElementById("settingsCodexBalanceSessionsLabel");
  const note = document.getElementById("settingsCodexRoutingNote");
  const data = canManageSharedCodexFromUi() ? codexAuthState?.accountList : null;
  if (note) note.hidden = !data;
  if (!list || !data) { if (list) list.hidden = true; if (label) label.hidden = true; if (balanceLabel) balanceLabel.hidden = true; return; }
  const copy = getCodexAuthCopy();
  list.hidden = false; label.hidden = false;
  const selected = account => data.disabledAccountIds != null ? !data.disabledAccountIds.includes(account.id)
    : data.routingAccountIds == null || data.routingAccountIds.includes(account.id);
  const anyEnabled = (data.accounts || []).some(selected);
  if (note) {
    const ready = new Set((data.accounts || []).filter(a => selected(a) && a.routingState === "ready").map(a => a.identityId || a.id)).size;
    note.textContent = `${copy.readyAccounts}: ${ready} · ${copy.waiting}: ${data.waitingCount || 0}`
      + (data.skipFreePlan ? ` · ${copy.skipFreePlan}` : "")
      + (!anyEnabled ? ` · ${copy.routingEmpty}` : data.autoSwitch ? "" : ` · ${copy.routingNoFailover}`);
    note.hidden = false;
  }
  if (balanceLabel) balanceLabel.hidden = true;
  document.getElementById("settingsCodexBalanceSessions").checked = data.balanceSessions === true;
  document.getElementById("settingsCodexBalanceSessionsText").textContent = copy.balanceSessions;
  document.getElementById("settingsCodexAutoSwitch").checked = data.autoSwitch === true;
  document.getElementById("settingsCodexAutoSwitchText").textContent = copy.autoSwitch;
  list.replaceChildren();
  for (const account of data.accounts || []) {
    const row = document.createElement("div"); row.className = "settings-app-card";
    const name = document.createElement("div"); name.className = "settings-app-name";
    name.textContent = [account.label, account.account?.email].filter((value, index, all) => value && all.indexOf(value) === index).join(" · ");
    const usage = document.createElement("div"); usage.className = "settings-app-empty";
    const bucket = account.usage?.buckets?.find(item => item.id === "codex");
    const remaining = [bucket?.primary, bucket?.secondary].filter(Boolean)
      .filter(item => Number.isFinite(item.remainingPercent)).map(item => item.remainingPercent);
    const quota = account.availability === "unknown" || !remaining.length
      ? copy.unknownQuota : `${copy.remaining} ${Math.min(...remaining)}%`;
    usage.textContent = `${account.account?.planType || "Codex"} · ${quota}`;
    const enabled = selected(account);
    const needsLogin = !account.account || !!account.credentialIssue;
    const status = document.createElement("div"); status.className = "settings-app-empty";
    const autoPaused = account.routingState === "free_plan";
    status.textContent = enabled && autoPaused ? copy.routingStates.free_plan
      : `${enabled ? copy.routingOn : copy.routingOff}${needsLogin ? ` · ${account.credentialIssue || copy.routingLoginRequired} · ${copy.loginHint}` : ""}`;
    row.append(name, usage, status);
    const allocationStatus = document.createElement("div"); allocationStatus.className = "settings-app-empty";
    allocationStatus.textContent = `${copy.occupied}: ${account.activeExecutions || 0} / ${account.maxConcurrent ?? copy.unlimited}`
      + (enabled && autoPaused ? "" : ` · ${copy.routingStates[account.routingState] || ""}`);
    const allocationForm = document.createElement("form"); allocationForm.className = "settings-codex-allocation";
    const limitLabel = document.createElement("label"); limitLabel.textContent = copy.concurrency;
    const limit = document.createElement("input"); limit.type = "number"; limit.min = "1"; limit.step = "1";
    limit.placeholder = copy.unlimited; limit.value = account.maxConcurrent ?? "";
    limit.dataset.codexConcurrency = account.id; limit.setAttribute("aria-label", `${copy.concurrency} · ${account.label}`);
    const priorityLabel = document.createElement("label"); priorityLabel.textContent = copy.priority;
    const priority = document.createElement("input"); priority.type = "number"; priority.min = "0"; priority.step = "1";
    priority.required = true; priority.value = account.priority ?? 10;
    priority.dataset.codexPriority = account.id; priority.setAttribute("aria-label", `${copy.priority} · ${account.label}`);
    limit.disabled = priority.disabled = codexRoutingPending;
    limitLabel.append(limit); priorityLabel.append(priority);
    const save = document.createElement("button"); save.type = "submit"; save.className = "settings-app-btn";
    save.textContent = copy.saveAllocation; save.disabled = codexRoutingPending;
    save.dataset.codexAllocationSave = account.id;
    allocationForm.append(limitLabel, priorityLabel, save);
    allocationForm.addEventListener("submit", async event => {
      event.preventDefault();
      const maxConcurrent = String(limit.value).trim() === "" ? null : Number(limit.value);
      const order = Number(priority.value);
      if ((maxConcurrent !== null && (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1))
        || String(priority.value).trim() === "" || !Number.isSafeInteger(order) || order < 0) {
        if (typeof showToast === "function") showToast(copy.allocationInvalid);
        return;
      }
      await setCodexAccountRouting(account.id, undefined, { maxConcurrent, priority: order });
    });
    row.append(allocationStatus, allocationForm);
    const failure = account.lastFailure;
    if (failure) {
      const detail = document.createElement("div"); detail.className = "settings-app-empty";
      detail.textContent = `${copy.recentFailure}: ${failure.kind} · ${failure.model || "Codex"} · ${failure.at} · ID: ${account.id}`;
      row.append(detail);
    }
    for (const [action, title, disabled] of [
      ["enable", copy.routingStart, enabled && !needsLogin],
      ["disable", copy.routingStop, !enabled],
      ["remove", copy.remove, false],
    ]) {
      const button = document.createElement("button"); button.className = "settings-app-btn"; button.type = "button";
      button.dataset.codexRoutingAccount = account.id; button.dataset.codexAccountAction = action;
      button.textContent = title; button.setAttribute("aria-label", `${title} · ${account.label}`);
      button.disabled = codexRoutingPending || disabled;
      button.addEventListener("click", async () => {
        if (action === "remove") return removeCodexAccount(account.id);
        const saved = await setCodexAccountRouting(account.id, action === "enable");
        if (saved && action === "enable" && needsLogin) await startCodexDeviceLogin(account.id);
      });
      row.append(button);
    }
    list.append(row);
  }
}

async function setCodexAccountRouting(accountId, enabled, allocation = {}) {
  if (!canManageSharedCodexFromUi() || codexRoutingPending) return;
  const data = codexAuthState?.accountList;
  if (!data) return;
  const copy = getCodexAuthCopy();
  const enabledAccounts = (data.accounts || []).filter(account => data.disabledAccountIds != null
    ? !data.disabledAccountIds.includes(account.id) : data.routingAccountIds == null || data.routingAccountIds.includes(account.id));
  const readyAccounts = enabledAccounts.filter(account => account.routingState === "ready");
  const disablesLast = enabledAccounts.length === 1 && enabledAccounts[0].id === accountId
    || readyAccounts.length === 1 && readyAccounts[0].id === accountId;
  if (enabled === false && disablesLast
      && !window.confirm(copy.routingStopLast)) return;
  codexRoutingPending = true;
  ++codexAuthRequestId; // Ignore reads started before this write.
  renderCodexSavedAccounts();
  try {
    const saved = await fetchJsonOrRedirect("/api/codex-auth/accounts/routing", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId, ...(enabled !== undefined ? { enabled } : {}), ...allocation }), revalidate: false,
    });
    if (codexAuthState) codexAuthState.accountList = saved.accountList;
    return true;
  } catch (error) {
    if (typeof showToast === "function") showToast(error.message);
  } finally {
    // Read back even after an uncertain response; never retry a write blindly.
    await refreshCodexAuthStatus({ silent: true, includeUsage: false });
    codexRoutingPending = false;
    renderCodexSavedAccounts();
  }
}

async function removeCodexAccount(accountId) {
  if (!canManageSharedCodexFromUi() || codexRoutingPending) return;
  const account = codexAuthState?.accountList?.accounts?.find(a => a.id === accountId);
  if (!account || !window.confirm(`${account.label}\n${getCodexAuthCopy().removeConfirm}`)) return;
  codexRoutingPending = true;
  ++codexAuthRequestId;
  renderCodexSavedAccounts();
  try {
    const saved = await fetchJsonOrRedirect("/api/codex-auth/accounts/remove", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId }), revalidate: false,
    });
    if (codexAuthState) codexAuthState.accountList = saved.accountList;
  } catch (error) {
    if (typeof showToast === "function") showToast(error.message);
  } finally {
    await refreshCodexAuthStatus({ silent: true, includeUsage: false });
    codexRoutingPending = false;
    renderCodexSavedAccounts();
  }
}

async function refreshCodexUsage(requestId, { force = false } = {}) {
  if (!codexAuthState?.loggedIn || requestId !== codexAuthRequestId) return;
  try {
    const data = await fetchJsonOrRedirect(`/api/codex-auth/rate-limits${force ? "?refresh=1" : ""}`, { cache: "no-store", revalidate: false });
    if (force && requestId === codexAuthRequestId) {
      const saved = await fetchJsonOrRedirect("/api/codex-auth/accounts?refresh=1", { cache: "no-store", revalidate: false });
      if (requestId === codexAuthRequestId && saved?.accountList) codexAuthState.accountList = saved.accountList;
    }
    if (requestId !== codexAuthRequestId) return;
    const usage = data?.codexUsage;
    codexAuthState.usage = usage?.accountRevision === codexAuthState.accountRevision ? usage : { status: "unavailable" };
  } catch {
    if (requestId !== codexAuthRequestId) return;
    codexAuthState.usage = { status: "unavailable" };
  }
  renderCodexAuthPanel();
}

async function refreshCodexAuthStatus({ silent = false, force = false, includeUsage = true } = {}) {
  if (!canManageSharedCodexFromUi()) return;
  const requestId = ++codexAuthRequestId;
  renderCodexAuthPanel({ checking: !silent });
  try {
    const data = await fetchJsonOrRedirect("/api/codex-auth/status", {
      cache: "no-store",
      revalidate: false,
    });
    if (requestId !== codexAuthRequestId) return;
    codexAuthState = data?.codexAuth || {};
    if (!includeUsage) codexAuthState.usage = { status: "idle" };
  } catch (error) {
    if (requestId !== codexAuthRequestId) return;
    codexAuthState = { phase: "failed", error: error?.message || "Codex status check failed" };
  }
  renderCodexAuthPanel();
  if (includeUsage) await refreshCodexUsage(requestId, { force });
}

async function startCodexDeviceLogin(accountId) {
  const requestId = ++codexAuthRequestId;
  const loginBtn = document.getElementById("settingsCodexAuthLoginBtn");
  if (loginBtn) loginBtn.disabled = true;
  try {
    const data = await fetchJsonOrRedirect("/api/codex-auth/device-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ restart: true, ...(accountId ? { accountId } : {}) }),
      revalidate: false,
    });
    if (requestId !== codexAuthRequestId) return;
    codexAuthState = data?.codexAuth || {};
  } catch (error) {
    if (requestId !== codexAuthRequestId) return;
    codexAuthState = { phase: "failed", error: error?.message || "Codex login failed" };
  }
  renderCodexAuthPanel();
  await refreshCodexUsage(requestId);
}

async function switchCodexAccount(accountId) {
  const copy = getCodexAuthCopy();
  const requestId = ++codexAuthRequestId;
  stopCodexAuthPolling();
  codexAuthState = null;
  renderCodexAuthPanel({ checking: true });
  const switchBtn = document.getElementById("settingsCodexAuthSwitchBtn");
  if (switchBtn) {
    switchBtn.disabled = true;
    switchBtn.textContent = copy.switching;
  }
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), CODEX_AUTH_MUTATION_TIMEOUT_MS);
  try {
    const data = await fetchJsonOrRedirect("/api/codex-auth/switch-account", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(accountId ? { accountId } : {}),
      signal: controller.signal,
      revalidate: false,
    });
    if (requestId !== codexAuthRequestId) return;
    codexAuthState = data?.codexAuth || {};
    renderCodexAuthPanel();
  } catch (error) {
    if (requestId !== codexAuthRequestId) return;
    codexAuthState = {
      phase: "failed",
      error: controller.signal.aborted ? copy.switchTimedOut : (error?.message || copy.logoutFailed),
    };
    renderCodexAuthPanel();
    await refreshCodexAuthStatus({ force: true, includeUsage: false });
  } finally {
    window.clearTimeout(timeout);
  }
}

function getPiAuthCopy() {
  const isChinese = String(document.documentElement.lang || "").toLowerCase().startsWith("zh");
  return isChinese ? {
    title: "Pi · OpenAI 登录",
    note: "供 Pi 中的 GPT / Codex 模型使用，与 Codex CLI 登录相互独立。",
    checking: "检测中…",
    authenticated: "已登录",
    awaiting: "等待登录",
    loggedOut: "未登录",
    unavailable: "未安装 Pi 或 Codex",
    failed: "登录异常",
    check: "检查状态",
    start: "获取登录码",
    retry: "重新获取",
    open: "打开登录页",
    copy: "复制验证码",
    copied: "已复制",
    switchAccount: "更换账号",
    switching: "正在退出…",
    switchConfirm: "将清除 Pi 的 OpenAI 登录，并立即生成新的登录码。确定继续吗？",
    logoutFailed: "Pi 退出失败",
  } : {
    title: "Pi · OpenAI login",
    note: "Used by GPT / Codex models in Pi. This is separate from the Codex CLI login.",
    checking: "Checking…",
    authenticated: "Signed in",
    awaiting: "Waiting for sign-in",
    loggedOut: "Signed out",
    unavailable: "Pi or Codex is not installed",
    failed: "Login issue",
    check: "Check status",
    start: "Get login code",
    retry: "Get a new code",
    open: "Open login page",
    copy: "Copy code",
    copied: "Copied",
    switchAccount: "Switch account",
    switching: "Signing out…",
    switchConfirm: "This clears Pi's OpenAI login and immediately generates a new login code. Continue?",
    logoutFailed: "Pi logout failed",
  };
}

function ensurePiAuthSection() {
  if (!settingsPanel || !canManageInstanceSettingsFromUi()) return null;
  let section = document.getElementById("settingsPiAuthSection");
  if (section) return section;
  section = document.createElement("div");
  section.className = "settings-section";
  section.id = "settingsPiAuthSection";
  section.innerHTML = `
    <div class="settings-section-title" id="settingsPiAuthTitle"></div>
    <div class="settings-section-note" id="settingsPiAuthNote"></div>
    <div class="settings-connector-status">
      <span class="settings-connector-pill pending" id="settingsPiAuthPill"></span>
    </div>
    <div class="settings-app-actions">
      <button class="settings-app-btn" id="settingsPiAuthCheckBtn" type="button"></button>
      <button class="settings-app-btn" id="settingsPiAuthLoginBtn" type="button"></button>
      <button class="settings-app-btn" id="settingsPiAuthSwitchBtn" type="button" hidden></button>
    </div>
    <div class="settings-app-card" id="settingsPiAuthDevice" hidden>
      <div class="settings-app-name" id="settingsPiAuthCode"></div>
      <div class="settings-app-actions">
        <a class="settings-app-btn" id="settingsPiAuthLink" target="_blank" rel="noopener noreferrer"></a>
        <button class="settings-app-btn" id="settingsPiAuthCopyBtn" type="button"></button>
      </div>
    </div>
    <div class="settings-app-empty inline-status" id="settingsPiAuthError" hidden></div>
  `;
  const mount = document.getElementById("settingsPiAuthMount");
  if (mount) mount.append(section);
  else settingsPanel.prepend(section);
  document.getElementById("settingsPiAuthCheckBtn")?.addEventListener("click", () => {
    void refreshPiAuthStatus({ force: true });
  });
  document.getElementById("settingsPiAuthLoginBtn")?.addEventListener("click", () => {
    void startPiDeviceLogin();
  });
  document.getElementById("settingsPiAuthSwitchBtn")?.addEventListener("click", () => {
    void switchPiAccount();
  });
  document.getElementById("settingsPiAuthCopyBtn")?.addEventListener("click", async (event) => {
    const code = String(piAuthState?.userCode || "");
    if (!code) return;
    if (typeof copyText === "function") await copyText(code);
    else await navigator.clipboard.writeText(code);
    const copy = getPiAuthCopy();
    temporarilyUpdateButtonLabel(event.currentTarget, copy.copied, { resetLabel: copy.copy });
  });
  return section;
}

function stopPiAuthPolling() {
  if (piAuthPollTimer) window.clearInterval(piAuthPollTimer);
  piAuthPollTimer = null;
}

function startPiAuthPolling() {
  if (piAuthPollTimer) return;
  piAuthPollTimer = window.setInterval(() => {
    void refreshPiAuthStatus({ silent: true });
  }, 2500);
}

function renderPiAuthPanel({ checking = false } = {}) {
  if (!ensurePiAuthSection()) return;
  const copy = getPiAuthCopy();
  const state = piAuthState || {};
  const title = document.getElementById("settingsPiAuthTitle");
  const note = document.getElementById("settingsPiAuthNote");
  const pill = document.getElementById("settingsPiAuthPill");
  const checkBtn = document.getElementById("settingsPiAuthCheckBtn");
  const loginBtn = document.getElementById("settingsPiAuthLoginBtn");
  const switchBtn = document.getElementById("settingsPiAuthSwitchBtn");
  const device = document.getElementById("settingsPiAuthDevice");
  const code = document.getElementById("settingsPiAuthCode");
  const link = document.getElementById("settingsPiAuthLink");
  const copyBtn = document.getElementById("settingsPiAuthCopyBtn");
  const error = document.getElementById("settingsPiAuthError");
  const awaiting = !state.loggedIn && state.deviceLoginActive && state.userCode;

  title.textContent = copy.title;
  note.textContent = copy.note;
  checkBtn.textContent = copy.check;
  loginBtn.textContent = awaiting ? copy.retry : copy.start;
  loginBtn.hidden = state.loggedIn === true;
  loginBtn.disabled = checking || state.available === false;
  switchBtn.textContent = copy.switchAccount;
  switchBtn.hidden = state.loggedIn !== true;
  switchBtn.disabled = checking || state.available === false;
  checkBtn.disabled = checking;

  let statusLabel = copy.loggedOut;
  let tone = "pending";
  if (checking) statusLabel = copy.checking;
  else if (state.loggedIn) {
    statusLabel = copy.authenticated;
    tone = "ready";
  } else if (awaiting) statusLabel = copy.awaiting;
  else if (state.available === false) statusLabel = copy.unavailable;
  else if (state.phase === "failed") statusLabel = copy.failed;
  pill.className = `settings-connector-pill ${tone}`;
  pill.textContent = statusLabel;

  device.hidden = !awaiting;
  code.textContent = awaiting ? state.userCode : "";
  link.textContent = copy.open;
  link.href = awaiting ? state.verificationUri : "";
  copyBtn.textContent = copy.copy;
  error.hidden = !state.error;
  error.textContent = state.error || "";

  if (state.deviceLoginActive) startPiAuthPolling();
  else stopPiAuthPolling();
}

async function refreshPiAuthStatus({ silent = false } = {}) {
  renderPiAuthPanel({ checking: !silent });
  try {
    const data = await fetchJsonOrRedirect("/api/pi-auth/status", {
      cache: "no-store",
      revalidate: false,
    });
    piAuthState = data?.piAuth || {};
  } catch (error) {
    piAuthState = { phase: "failed", error: error?.message || "Pi status check failed" };
  }
  renderPiAuthPanel();
}

async function startPiDeviceLogin() {
  const loginBtn = document.getElementById("settingsPiAuthLoginBtn");
  if (loginBtn) loginBtn.disabled = true;
  try {
    const data = await fetchJsonOrRedirect("/api/pi-auth/device-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ restart: true }),
      revalidate: false,
    });
    piAuthState = data?.piAuth || {};
  } catch (error) {
    piAuthState = { phase: "failed", error: error?.message || "Pi login failed" };
  }
  renderPiAuthPanel();
}

async function switchPiAccount() {
  const copy = getPiAuthCopy();
  if (!window.confirm(copy.switchConfirm)) return;
  const switchBtn = document.getElementById("settingsPiAuthSwitchBtn");
  if (switchBtn) {
    switchBtn.disabled = true;
    switchBtn.textContent = copy.switching;
  }
  try {
    const data = await fetchJsonOrRedirect("/api/pi-auth/logout", {
      method: "POST",
      revalidate: false,
    });
    piAuthState = data?.piAuth || {};
    renderPiAuthPanel();
    await startPiDeviceLogin();
  } catch (error) {
    piAuthState = { phase: "failed", error: error?.message || copy.logoutFailed };
    renderPiAuthPanel();
  }
}

function getClaudeAuthCopy() {
  const isChinese = String(document.documentElement.lang || "").toLowerCase().startsWith("zh");
  return isChinese ? {
    title: "Claude Code 登录",
    note: "使用 Claude Code 官方登录。当前 API Key 若仍在，Claude 运行会继续优先使用 API Key；登录本身不会切换计费方式。",
    checking: "检测中…",
    authenticated: "Claude 账号已登录",
    awaiting: "等待网页登录或授权码",
    verifying: "正在验证授权码…",
    loggedOut: "未登录 Claude 账号",
    unavailable: "未安装 Claude Code",
    failed: "登录异常",
    apiKeyOverride: "当前运行使用 API Key",
    check: "检查状态",
    start: "登录 Claude 账号",
    retry: "重新获取登录链接",
    open: "打开 Claude 登录页",
    codePlaceholder: "网页提示时，在这里粘贴授权码",
    submitCode: "提交授权码",
    logout: "退出 Claude 账号",
    logoutConfirm: "退出这台机器上的 Claude Code 账号登录？API Key 不会被删除。",
  } : {
    title: "Claude Code login",
    note: "Uses Claude Code's official sign-in. An existing API key still takes priority for Claude runs; signing in does not switch billing.",
    checking: "Checking…",
    authenticated: "Claude account signed in",
    awaiting: "Waiting for browser sign-in or code",
    verifying: "Verifying code…",
    loggedOut: "Claude account signed out",
    unavailable: "Claude Code is not installed",
    failed: "Login issue",
    apiKeyOverride: "Runs currently use an API key",
    check: "Check status",
    start: "Sign in to Claude",
    retry: "Get a new login link",
    open: "Open Claude sign-in",
    codePlaceholder: "Paste the authorization code here if prompted",
    submitCode: "Submit code",
    logout: "Sign out of Claude",
    logoutConfirm: "Sign out of Claude Code on this machine? The API key will remain available.",
  };
}

function ensureClaudeAuthSection() {
  if (!settingsPanel || !canManageInstanceSettingsFromUi()) return null;
  let section = document.getElementById("settingsClaudeAuthSection");
  if (section) return section;
  section = document.createElement("div");
  section.className = "settings-section";
  section.id = "settingsClaudeAuthSection";
  section.innerHTML = `
    <div class="settings-section-title" id="settingsClaudeAuthTitle"></div>
    <div class="settings-section-note" id="settingsClaudeAuthNote"></div>
    <div class="settings-connector-status">
      <span class="settings-connector-pill pending" id="settingsClaudeAuthPill"></span>
    </div>
    <div class="settings-app-empty inline-status" id="settingsClaudeAuthOverride" hidden></div>
    <div class="settings-app-actions">
      <button class="settings-app-btn" id="settingsClaudeAuthCheckBtn" type="button"></button>
      <button class="settings-app-btn" id="settingsClaudeAuthLoginBtn" type="button"></button>
      <button class="settings-app-btn" id="settingsClaudeAuthLogoutBtn" type="button" hidden></button>
    </div>
    <div class="settings-app-card" id="settingsClaudeAuthDevice" hidden>
      <div class="settings-app-actions">
        <a class="settings-app-btn" id="settingsClaudeAuthLink" target="_blank" rel="noopener noreferrer"></a>
      </div>
      <div class="settings-inline-form settings-inline-form--narrow">
        <input class="settings-inline-input" id="settingsClaudeAuthCode" type="text" autocomplete="one-time-code" />
        <button class="settings-app-btn settings-inline-primary" id="settingsClaudeAuthCodeBtn" type="button"></button>
      </div>
    </div>
    <div class="settings-app-empty inline-status" id="settingsClaudeAuthError" hidden></div>
  `;
  const mount = document.getElementById("settingsClaudeAuthMount");
  if (mount) mount.append(section);
  else settingsPanel.prepend(section);
  document.getElementById("settingsClaudeAuthCheckBtn")?.addEventListener("click", () => { void refreshClaudeAuthStatus(); });
  document.getElementById("settingsClaudeAuthLoginBtn")?.addEventListener("click", () => { void startClaudeLogin(); });
  document.getElementById("settingsClaudeAuthLogoutBtn")?.addEventListener("click", () => { void logoutClaude(); });
  document.getElementById("settingsClaudeAuthCodeBtn")?.addEventListener("click", () => { void submitClaudeLoginCode(); });
  document.getElementById("settingsClaudeAuthCode")?.addEventListener("input", () => { renderClaudeAuthPanel(); });
  return section;
}

function renderClaudeAuthPanel({ checking = false } = {}) {
  if (!ensureClaudeAuthSection()) return;
  const copy = getClaudeAuthCopy();
  const state = claudeAuthState || {};
  const awaiting = state.loginActive && !!state.verificationUri;
  const pill = document.getElementById("settingsClaudeAuthPill");
  const loginBtn = document.getElementById("settingsClaudeAuthLoginBtn");
  const logoutBtn = document.getElementById("settingsClaudeAuthLogoutBtn");
  const codeInput = document.getElementById("settingsClaudeAuthCode");
  const codeBtn = document.getElementById("settingsClaudeAuthCodeBtn");
  const link = document.getElementById("settingsClaudeAuthLink");
  document.getElementById("settingsClaudeAuthTitle").textContent = copy.title;
  document.getElementById("settingsClaudeAuthNote").textContent = copy.note;
  document.getElementById("settingsClaudeAuthCheckBtn").textContent = copy.check;
  loginBtn.textContent = awaiting ? copy.retry : copy.start;
  loginBtn.hidden = state.loggedIn === true;
  loginBtn.disabled = checking || state.available === false;
  logoutBtn.textContent = copy.logout;
  logoutBtn.hidden = state.loggedIn !== true;
  logoutBtn.disabled = checking;
  const label = checking ? copy.checking : state.loginActive
    ? (state.phase === "verifying" ? copy.verifying : copy.awaiting)
    : state.loggedIn ? copy.authenticated
      : state.available === false ? copy.unavailable
        : state.phase === "failed" ? copy.failed : copy.loggedOut;
  pill.className = `settings-connector-pill ${state.loggedIn ? "ready" : "pending"}`;
  pill.textContent = label;
  const override = document.getElementById("settingsClaudeAuthOverride");
  override.hidden = state.apiKeyOverride !== true;
  override.textContent = state.apiKeyOverride ? copy.apiKeyOverride : "";
  const device = document.getElementById("settingsClaudeAuthDevice");
  device.hidden = !awaiting;
  link.textContent = copy.open;
  link.href = awaiting ? state.verificationUri : "";
  codeInput.placeholder = copy.codePlaceholder;
  codeInput.disabled = state.phase === "verifying";
  codeBtn.textContent = copy.submitCode;
  codeBtn.disabled = state.phase === "verifying" || !codeInput.value.trim();
  if (!awaiting) codeInput.value = "";
  const error = document.getElementById("settingsClaudeAuthError");
  error.hidden = !state.error;
  error.textContent = state.error || "";
  if (state.loginActive && !claudeAuthPollTimer) {
    claudeAuthPollTimer = window.setInterval(() => { void refreshClaudeAuthStatus({ silent: true }); }, 2500);
  } else if (!state.loginActive && claudeAuthPollTimer) {
    window.clearInterval(claudeAuthPollTimer);
    claudeAuthPollTimer = null;
  }
}

async function refreshClaudeAuthStatus({ silent = false } = {}) {
  if (!canManageInstanceSettingsFromUi()) return;
  const requestId = ++claudeAuthRequestId;
  renderClaudeAuthPanel({ checking: !silent });
  try {
    const data = await fetchJsonOrRedirect("/api/claude-auth/status", { cache: "no-store", revalidate: false });
    if (requestId !== claudeAuthRequestId) return;
    claudeAuthState = data?.claudeAuth || {};
  } catch (error) {
    if (requestId !== claudeAuthRequestId) return;
    claudeAuthState = { phase: "failed", error: error?.message || "Claude status check failed" };
  }
  renderClaudeAuthPanel();
}

async function startClaudeLogin() {
  const requestId = ++claudeAuthRequestId;
  renderClaudeAuthPanel({ checking: true });
  try {
    const data = await fetchJsonOrRedirect("/api/claude-auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ restart: true }), revalidate: false,
    });
    if (requestId !== claudeAuthRequestId) return;
    claudeAuthState = data?.claudeAuth || {};
  } catch (error) {
    if (requestId !== claudeAuthRequestId) return;
    claudeAuthState = { phase: "failed", error: error?.message || "Claude login failed" };
  }
  renderClaudeAuthPanel();
}

async function submitClaudeLoginCode() {
  const input = document.getElementById("settingsClaudeAuthCode");
  const code = String(input?.value || "").trim();
  if (!code) return;
  const requestId = ++claudeAuthRequestId;
  if (input) input.disabled = true;
  try {
    const data = await fetchJsonOrRedirect("/api/claude-auth/code", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }), revalidate: false,
    });
    if (requestId !== claudeAuthRequestId) return;
    claudeAuthState = data?.claudeAuth || {};
  } catch (error) {
    if (requestId !== claudeAuthRequestId) return;
    claudeAuthState = { ...(claudeAuthState || {}), error: error?.message || "Claude code verification failed" };
  }
  renderClaudeAuthPanel();
}

async function logoutClaude() {
  if (!window.confirm(getClaudeAuthCopy().logoutConfirm)) return;
  const requestId = ++claudeAuthRequestId;
  renderClaudeAuthPanel({ checking: true });
  try {
    const data = await fetchJsonOrRedirect("/api/claude-auth/logout", { method: "POST", revalidate: false });
    if (requestId !== claudeAuthRequestId) return;
    claudeAuthState = data?.claudeAuth || {};
  } catch (error) {
    if (requestId !== claudeAuthRequestId) return;
    claudeAuthState = { ...(claudeAuthState || {}), error: error?.message || "Claude logout failed" };
  }
  renderClaudeAuthPanel();
}

function temporarilyUpdateButtonLabel(button, label, {
  resetLabel = "",
  durationMs = 1600,
  keepDisabled = false,
} = {}) {
  if (!button) return;
  const previousLabel = resetLabel || button.textContent || "";
  button.textContent = label;
  button.disabled = keepDisabled;
  window.setTimeout(() => {
    button.textContent = previousLabel;
    button.disabled = false;
  }, durationMs);
}

function renderUiLanguageOptions(selectEl, selectedValue = "auto") {
  if (!selectEl) return;
  const options = typeof window.remotelabGetUiLanguageOptions === "function"
    ? window.remotelabGetUiLanguageOptions()
    : [
      { value: "auto", label: t("settings.language.optionAuto") },
      { value: "zh-CN", label: t("settings.language.optionZhCN") },
      { value: "en", label: t("settings.language.optionEn") },
    ];
  selectEl.innerHTML = "";
  for (const optionData of options) {
    const option = document.createElement("option");
    option.value = optionData.value;
    option.textContent = optionData.label;
    selectEl.appendChild(option);
  }
  selectEl.value = options.some((option) => option.value === selectedValue) ? selectedValue : "auto";
}

function syncUiLanguageSelect() {
  renderUiLanguageOptions(
    uiLanguageSelect,
    typeof window.remotelabGetUiLanguagePreference === "function"
      ? window.remotelabGetUiLanguagePreference()
      : "auto",
  );
}

function initUiLanguageSettings() {
  if (!uiLanguageSelect) {
    return;
  }
  syncUiLanguageSelect();
  if (uiLanguageSelect.dataset.bound === "true") {
    return;
  }
  uiLanguageSelect.addEventListener("change", () => {
    const value = uiLanguageSelect.value || "auto";
    if (typeof window.remotelabSetUiLanguagePreference === "function") {
      window.remotelabSetUiLanguagePreference(value, { reload: true });
    }
  });
  uiLanguageSelect.dataset.bound = "true";
}

function renderThemeOptions(selectEl, selectedValue = "system") {
  if (!selectEl) return;
  const options = typeof window.remotelabGetThemeOptions === "function"
    ? window.remotelabGetThemeOptions()
    : [
      { value: "system", label: t("settings.theme.optionSystem") },
      { value: "amber", label: t("settings.theme.optionAmber") },
    ];
  selectEl.innerHTML = "";
  for (const optionData of options) {
    const option = document.createElement("option");
    option.value = optionData.value;
    option.textContent = optionData.label;
    selectEl.appendChild(option);
  }
  selectEl.value = options.some((option) => option.value === selectedValue) ? selectedValue : "system";
}

function syncThemeSelect() {
  const uiThemeSelect = document.getElementById("uiThemeSelect");
  if (!uiThemeSelect) return;
  const currentPreference = typeof window.remotelabGetThemePreference === "function"
    ? window.remotelabGetThemePreference()
    : "system";
  renderThemeOptions(uiThemeSelect, currentPreference);
}

function initThemeSettings() {
  const uiThemeSelect = document.getElementById("uiThemeSelect");
  if (!uiThemeSelect) {
    return;
  }
  syncThemeSelect();
  if (uiThemeSelect.dataset.bound === "true") {
    return;
  }
  uiThemeSelect.addEventListener("change", () => {
    const value = uiThemeSelect.value || "system";
    if (typeof window.remotelabSetThemePreference === "function") {
      window.remotelabSetThemePreference(value);
    }
    syncThemeSelect();
  });
  uiThemeSelect.dataset.bound = "true";
}

function renderThinkingBlockDisplayOptions(selectEl, selectedValue = "collapsed") {
  if (!selectEl) return;
  const options = typeof window.remotelabGetThinkingBlockDisplayOptions === "function"
    ? window.remotelabGetThinkingBlockDisplayOptions()
    : [
      { value: "expanded", label: t("settings.thinkingBlocks.optionExpanded") },
      { value: "collapsed", label: t("settings.thinkingBlocks.optionCollapsed") },
    ];
  selectEl.innerHTML = "";
  for (const optionData of options) {
    const option = document.createElement("option");
    option.value = optionData.value;
    option.textContent = optionData.label;
    selectEl.appendChild(option);
  }
  selectEl.value = options.some((option) => option.value === selectedValue) ? selectedValue : "collapsed";
}

function syncThinkingBlockDisplaySelect() {
  if (!thinkingBlockDisplaySelect) return;
  const currentMode = typeof window.remotelabGetThinkingBlockDisplayMode === "function"
    ? window.remotelabGetThinkingBlockDisplayMode()
    : "collapsed";
  renderThinkingBlockDisplayOptions(thinkingBlockDisplaySelect, currentMode);
}

function initThinkingBlockDisplaySettings() {
  if (!thinkingBlockDisplaySelect) {
    return;
  }
  syncThinkingBlockDisplaySelect();
  if (thinkingBlockDisplaySelect.dataset.bound === "true") {
    return;
  }
  thinkingBlockDisplaySelect.addEventListener("change", () => {
    const value = thinkingBlockDisplaySelect.value || "collapsed";
    if (typeof window.remotelabSetThinkingBlockDisplayMode === "function") {
      window.remotelabSetThinkingBlockDisplayMode(value);
    }
    syncThinkingBlockDisplaySelect();
  });
  thinkingBlockDisplaySelect.dataset.bound = "true";
}

function renderVoiceInputLanguageOptions(selectEl, selectedValue = "zh-CN") {
  if (!selectEl) return;
  const options = typeof window.remotelabGetVoiceInputLanguageOptions === "function"
    ? window.remotelabGetVoiceInputLanguageOptions()
    : [
      { value: "zh-CN", label: "zh-CN" },
      { value: "en-US", label: "en-US" },
    ];
  selectEl.innerHTML = "";
  for (const optionData of options) {
    const option = document.createElement("option");
    option.value = optionData.value;
    option.textContent = optionData.label;
    selectEl.appendChild(option);
  }
  selectEl.value = options.some((option) => option.value === selectedValue) ? selectedValue : "zh-CN";
}

function getVoiceInputClusterOptions() {
  return typeof window.remotelabGetVoiceInputClusterOptions === "function"
    ? window.remotelabGetVoiceInputClusterOptions()
    : [
      { value: "volc.seedasr.sauc.duration", label: "volc.seedasr.sauc.duration" },
      { value: "volc.seedasr.sauc.concurrent", label: "volc.seedasr.sauc.concurrent" },
      { value: "volc.bigasr.sauc.duration", label: "volc.bigasr.sauc.duration" },
      { value: "volc.bigasr.sauc.concurrent", label: "volc.bigasr.sauc.concurrent" },
      { value: "__custom__", label: "Custom", isCustom: true },
    ];
}

function getVoiceInputCustomClusterOptionValue() {
  const customOption = getVoiceInputClusterOptions().find((option) => option?.isCustom);
  return customOption?.value || "__custom__";
}

function isGatewayDirectVoiceProvider(provider = "") {
  return String(provider || "").trim() === "doubao_gateway_direct";
}

function getVoiceInputProviderOptions() {
  return [
    {
      value: "doubao",
      label: t("settings.voice.provider.optionRelay"),
    },
    {
      value: "doubao_gateway_direct",
      label: t("settings.voice.provider.optionDirect"),
    },
  ];
}

function renderVoiceInputProviderOptions(selectedProvider = "doubao") {
  if (!voiceInputProviderSelect) return;
  const options = getVoiceInputProviderOptions();
  const normalizedProvider = isGatewayDirectVoiceProvider(selectedProvider)
    ? "doubao_gateway_direct"
    : "doubao";
  voiceInputProviderSelect.innerHTML = "";
  for (const optionData of options) {
    const option = document.createElement("option");
    option.value = optionData.value;
    option.textContent = optionData.label;
    voiceInputProviderSelect.appendChild(option);
  }
  voiceInputProviderSelect.value = options.some((option) => option.value === normalizedProvider)
    ? normalizedProvider
    : "doubao";
}

function renderVoiceInputClusterOptions(selectedCluster = "") {
  if (!voiceInputClusterPresetSelect || !voiceInputCluster) return;
  const options = getVoiceInputClusterOptions();
  const customValue = getVoiceInputCustomClusterOptionValue();
  const recommendedOption = options.find((option) => option && !option.isCustom);
  const normalizedCluster = typeof selectedCluster === "string" ? selectedCluster.trim() : "";
  const matchesPreset = options.some((option) => !option?.isCustom && option?.value === normalizedCluster);
  const nextPresetValue = matchesPreset
    ? normalizedCluster
    : normalizedCluster
      ? customValue
      : (recommendedOption?.value || customValue);

  voiceInputClusterPresetSelect.innerHTML = "";
  for (const optionData of options) {
    const option = document.createElement("option");
    option.value = optionData.value;
    option.textContent = optionData.label;
    voiceInputClusterPresetSelect.appendChild(option);
  }
  voiceInputClusterPresetSelect.value = options.some((option) => option.value === nextPresetValue)
    ? nextPresetValue
    : (recommendedOption?.value || customValue);

  if (nextPresetValue === customValue) {
    voiceInputCluster.hidden = false;
    voiceInputCluster.disabled = false;
    voiceInputCluster.value = normalizedCluster;
    voiceInputCluster.dataset.lastCustomValue = normalizedCluster;
    return;
  }

  if (voiceInputCluster.value.trim()) {
    voiceInputCluster.dataset.lastCustomValue = voiceInputCluster.value.trim();
  }
  voiceInputCluster.hidden = true;
  voiceInputCluster.disabled = true;
  voiceInputCluster.value = "";
}

function getSelectedVoiceInputClusterValue() {
  if (!voiceInputClusterPresetSelect) {
    return voiceInputCluster?.value?.trim?.() || "";
  }
  const selectedValue = voiceInputClusterPresetSelect.value || "";
  if (selectedValue === getVoiceInputCustomClusterOptionValue()) {
    return voiceInputCluster?.value?.trim?.() || "";
  }
  return selectedValue.trim();
}

function syncVoiceInputClusterPresetVisibility() {
  if (!voiceInputClusterPresetSelect || !voiceInputCluster) return;
  if (isGatewayDirectVoiceProvider(voiceInputProviderSelect?.value)) {
    voiceInputCluster.hidden = true;
    voiceInputCluster.disabled = true;
    return;
  }
  const customValue = getVoiceInputCustomClusterOptionValue();
  if (voiceInputClusterPresetSelect.value === customValue) {
    voiceInputCluster.hidden = false;
    voiceInputCluster.disabled = false;
    voiceInputCluster.value = voiceInputCluster.dataset.lastCustomValue || voiceInputCluster.value || "";
    return;
  }
  if (voiceInputCluster.value.trim()) {
    voiceInputCluster.dataset.lastCustomValue = voiceInputCluster.value.trim();
  }
  voiceInputCluster.hidden = true;
  voiceInputCluster.disabled = true;
}

function syncVoiceInputProviderVisibility() {
  const gatewayDirect = isGatewayDirectVoiceProvider(voiceInputProviderSelect?.value);
  if (voiceInputAppId) voiceInputAppId.hidden = gatewayDirect;
  if (voiceInputAccessToken) voiceInputAccessToken.hidden = gatewayDirect;
  if (voiceInputClusterPresetSelect) voiceInputClusterPresetSelect.hidden = gatewayDirect;
  if (voiceInputCluster) {
    voiceInputCluster.hidden = gatewayDirect || voiceInputClusterPresetSelect?.value !== getVoiceInputCustomClusterOptionValue();
    voiceInputCluster.disabled = gatewayDirect || voiceInputCluster.hidden;
  }
  if (voiceInputGatewayApiKey) {
    voiceInputGatewayApiKey.hidden = !gatewayDirect;
    voiceInputGatewayApiKey.disabled = !gatewayDirect;
  }
  if (voiceInputGatewayUrl) {
    voiceInputGatewayUrl.hidden = !gatewayDirect;
    voiceInputGatewayUrl.disabled = !gatewayDirect;
  }
  if (voiceInputGatewayModel) {
    voiceInputGatewayModel.hidden = !gatewayDirect;
    voiceInputGatewayModel.disabled = !gatewayDirect;
  }
}

function setVoiceInputStatus(message, { hidden = false } = {}) {
  if (!voiceInputStatus) return;
  voiceInputStatus.hidden = hidden;
  voiceInputStatus.textContent = hidden ? "" : message;
}

function canManageInstanceSettingsFromUi() {
  return typeof window.remotelabCanManageInstanceSettings === "function"
    ? window.remotelabCanManageInstanceSettings()
    : true;
}

function getCurrentVoiceInputSettings() {
  if (typeof window.remotelabGetVoiceInputInstanceSettings === "function") {
    return window.remotelabGetVoiceInputInstanceSettings();
  }
  if (typeof window.remotelabGetVoiceInputConfig === "function") {
    return window.remotelabGetVoiceInputConfig();
  }
  return {
    provider: "doubao",
    appId: "",
    accessToken: "",
    resourceId: "",
    cluster: "",
    gatewayApiKey: "",
    gatewayUrl: "wss://ai-gateway.vei.volces.com/v1/realtime",
    gatewayModel: "bigmodel",
    gatewayAuthMode: "subprotocol",
    language: "zh-CN",
    configured: false,
    clientReady: false,
  };
}

function setVoiceInputControlsDisabled(disabled) {
  for (const control of [
    voiceInputProviderSelect,
    voiceInputAppId,
    voiceInputAccessToken,
    voiceInputClusterPresetSelect,
    voiceInputCluster,
    voiceInputGatewayApiKey,
    voiceInputGatewayUrl,
    voiceInputGatewayModel,
    voiceInputLanguageSelect,
  ]) {
    if (!control) continue;
    control.disabled = disabled || control.hidden === true;
  }
}

function getVoiceInputStatusMessage(config, {
  loading = false,
  saving = false,
  loadFailed = false,
  saveFailed = false,
} = {}) {
  if (loading) return t("settings.voice.statusLoading");
  if (saving) return t("settings.voice.statusSaving");
  if (loadFailed) return t("settings.voice.statusLoadFailed");
  if (saveFailed) return t("settings.voice.statusSaveFailed");
  return config?.configured === true
    ? t("settings.voice.statusStored")
    : t("settings.voice.statusIncomplete");
}

function syncVoiceInputSettings() {
  if (
    !voiceInputProviderSelect
    || !voiceInputAppId
    || !voiceInputAccessToken
    || !voiceInputClusterPresetSelect
    || !voiceInputCluster
    || !voiceInputGatewayApiKey
    || !voiceInputGatewayUrl
    || !voiceInputGatewayModel
    || !voiceInputLanguageSelect
  ) {
    return;
  }
  const config = getCurrentVoiceInputSettings();
  renderVoiceInputProviderOptions(config.provider || "doubao");
  voiceInputAppId.value = config.appId || "";
  voiceInputAccessToken.value = config.accessToken || "";
  renderVoiceInputClusterOptions(config.cluster || "");
  voiceInputGatewayApiKey.value = config.gatewayApiKey || "";
  voiceInputGatewayUrl.value = config.gatewayUrl || "";
  voiceInputGatewayModel.value = config.gatewayModel || "";
  renderVoiceInputLanguageOptions(voiceInputLanguageSelect, config.language || "zh-CN");
  syncVoiceInputProviderVisibility();
  setVoiceInputControlsDisabled(!canManageInstanceSettingsFromUi());
  setVoiceInputStatus(getVoiceInputStatusMessage(config));
}

async function refreshVoiceInputSettings({ force = false } = {}) {
  syncVoiceInputSettings();
  if (typeof window.remotelabFetchInstanceSettings !== "function") {
    voiceInputSettingsLoaded = true;
    return;
  }
  setVoiceInputStatus(getVoiceInputStatusMessage(getCurrentVoiceInputSettings(), { loading: true }));
  try {
    await window.remotelabFetchInstanceSettings({ force });
    voiceInputSettingsLoaded = true;
    syncVoiceInputSettings();
  } catch (error) {
    voiceInputSettingsLoaded = true;
    syncVoiceInputSettings();
    setVoiceInputStatus(error?.message || getVoiceInputStatusMessage(getCurrentVoiceInputSettings(), { loadFailed: true }));
  }
}

async function persistVoiceInputSettings() {
  if (!canManageInstanceSettingsFromUi()) {
    syncVoiceInputSettings();
    return;
  }
  if (typeof window.remotelabUpdateInstanceSettings !== "function") {
    return;
  }
  const patch = {
    voiceInput: {
      provider: voiceInputProviderSelect.value || "doubao",
      appId: voiceInputAppId.value,
      accessToken: voiceInputAccessToken.value,
      resourceId: getSelectedVoiceInputClusterValue(),
      cluster: getSelectedVoiceInputClusterValue(),
      gatewayApiKey: voiceInputGatewayApiKey.value,
      gatewayUrl: voiceInputGatewayUrl.value,
      gatewayModel: voiceInputGatewayModel.value,
      gatewayAuthMode: "subprotocol",
      language: voiceInputLanguageSelect.value || "zh-CN",
    },
  };
  setVoiceInputStatus(getVoiceInputStatusMessage(getCurrentVoiceInputSettings(), { saving: true }));
  try {
    await window.remotelabUpdateInstanceSettings(patch);
    syncVoiceInputSettings();
  } catch (error) {
    syncVoiceInputSettings();
    setVoiceInputStatus(error?.message || getVoiceInputStatusMessage(getCurrentVoiceInputSettings(), { saveFailed: true }));
  }
}

async function initVoiceInputSettings() {
  if (
    !voiceInputProviderSelect
    || !voiceInputAppId
    || !voiceInputAccessToken
    || !voiceInputClusterPresetSelect
    || !voiceInputCluster
    || !voiceInputGatewayApiKey
    || !voiceInputGatewayUrl
    || !voiceInputGatewayModel
    || !voiceInputLanguageSelect
  ) {
    return;
  }
  await refreshVoiceInputSettings();
  if (voiceInputAppId.dataset.bound === "true") {
    return;
  }

  for (const input of [
    voiceInputAppId,
    voiceInputAccessToken,
    voiceInputCluster,
    voiceInputGatewayApiKey,
    voiceInputGatewayUrl,
    voiceInputGatewayModel,
  ]) {
    input.addEventListener("input", () => {
      void persistVoiceInputSettings();
    });
  }
  voiceInputProviderSelect.addEventListener("change", () => {
    syncVoiceInputProviderVisibility();
    setVoiceInputControlsDisabled(!canManageInstanceSettingsFromUi());
    void persistVoiceInputSettings();
  });
  voiceInputClusterPresetSelect.addEventListener("change", () => {
    syncVoiceInputClusterPresetVisibility();
    void persistVoiceInputSettings();
  });
  voiceInputLanguageSelect.addEventListener("change", () => {
    void persistVoiceInputSettings();
  });
  const currentConfig = getCurrentVoiceInputSettings();
  if (
    canManageInstanceSettingsFromUi()
    && currentConfig
    && !isGatewayDirectVoiceProvider(currentConfig.provider)
    && !currentConfig.resourceId
    && !currentConfig.cluster
    && typeof window.remotelabUpdateInstanceSettings === "function"
  ) {
    await window.remotelabUpdateInstanceSettings({
      voiceInput: {
        ...currentConfig,
        provider: currentConfig.provider || "doubao",
        resourceId: getSelectedVoiceInputClusterValue(),
        cluster: getSelectedVoiceInputClusterValue(),
        language: voiceInputLanguageSelect.value || currentConfig.language || "zh-CN",
      },
    });
  }
  voiceInputAppId.dataset.bound = "true";
}

let voiceShortcutRecording = false;
let voiceShortcutCandidate = "";
let voiceShortcutOptionTaps = 0;
let voiceShortcutOptionDown = false;
let voiceShortcutLastOptionRelease = 0;
let voiceShortcutShiftTaps = 0;
let voiceShortcutShiftDown = false;
let voiceShortcutLastShiftRelease = 0;
const voiceShortcutPressedModifiers = new Set();
let voiceShortcutAttemptId = "";
let voiceShortcutAttemptStartedAt = 0;
let voiceShortcutObservedEvents = [];
let voiceShortcutDraft = null;
let voiceShortcutDraftPersonId = "";
let voiceShortcutEditVersion = 0;
let voiceShortcutSavePromise = null;

function getCurrentVoiceShortcutPreference(people = getPeopleDirectory()) {
  if (voiceShortcutDraft && voiceShortcutDraftPersonId === currentPerson?.id) return voiceShortcutDraft;
  return people.find((person) => person.id === currentPerson?.id)?.preferences?.voiceShortcut
    || { enabled: false, binding: "" };
}

function renderVoiceShortcutSettings(people = getPeopleDirectory()) {
  if (!voiceShortcutEnabled || !voiceShortcutBinding) return;
  const hasPerson = people.some((person) => person.id === currentPerson?.id);
  const preference = getCurrentVoiceShortcutPreference(people);
  const conflict = window.RemoteLabVoiceShortcut?.getBindingConflict(preference.binding);
  voiceShortcutEnabled.checked = preference.enabled === true;
  voiceShortcutEnabled.disabled = !hasPerson;
  voiceShortcutBinding.textContent = t("settings.voiceShortcut.current", {
    binding: preference.binding
      ? window.RemoteLabVoiceShortcut?.formatBinding(preference.binding) || preference.binding
      : t("settings.voiceShortcut.notSet"),
  }) + (conflict ? ` ${t(`settings.voiceShortcut.conflict.${conflict}`)}` : "");
  voiceShortcutRecordBtn.disabled = !hasPerson;
  voiceShortcutClearBtn.disabled = !hasPerson || !preference.binding;
  voiceShortcutTripleOptionBtn.disabled = !hasPerson;
  voiceShortcutRecordBtn.textContent = t(voiceShortcutRecording
    ? "settings.voiceShortcut.finishRecording"
    : "settings.voiceShortcut.record");
  voiceShortcutRecordBtn.setAttribute("aria-pressed", voiceShortcutRecording ? "true" : "false");
}

function saveVoiceShortcutPreference(patch) {
  const person = getPeopleDirectory().find((entry) => entry.id === currentPerson?.id);
  if (!person) return Promise.resolve(false);
  voiceShortcutDraft = { ...getCurrentVoiceShortcutPreference(), ...patch };
  voiceShortcutDraftPersonId = person.id;
  voiceShortcutEditVersion += 1;
  renderVoiceShortcutSettings();
  if (voiceShortcutStatus) voiceShortcutStatus.hidden = true;
  if (voiceShortcutSavePromise) return voiceShortcutSavePromise;

  voiceShortcutSavePromise = (async () => {
    let saved = true;
    while (voiceShortcutDraft && voiceShortcutDraftPersonId === person.id) {
      const version = voiceShortcutEditVersion;
      const preference = { ...voiceShortcutDraft };
      try {
        await requestPeople(`/api/people/${encodeURIComponent(person.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ voiceShortcut: preference }),
        });
      } catch (error) {
        if (voiceShortcutStatus) {
          voiceShortcutStatus.hidden = false;
          voiceShortcutStatus.textContent = error?.message || t("settings.voiceShortcut.saveFailed");
        }
        voiceShortcutDraft = null;
        saved = false;
        break;
      }
      if (voiceShortcutEditVersion === version) {
        voiceShortcutDraft = null;
        break;
      }
    }
    voiceShortcutSavePromise = null;
    renderVoiceShortcutSettings();
    return saved;
  })();
  return voiceShortcutSavePromise;
}

function showVoiceShortcutStatus(key, vars) {
  if (!voiceShortcutStatus) return;
  voiceShortcutStatus.hidden = false;
  voiceShortcutStatus.textContent = t(key, vars);
}

function formatRecordedVoiceShortcut(binding) {
  return window.RemoteLabVoiceShortcut?.formatBinding(binding) || binding;
}

function showRecordedVoiceShortcut(binding) {
  const conflict = window.RemoteLabVoiceShortcut?.getBindingConflict(binding);
  if (conflict === "newSession") {
    voiceShortcutStatus.hidden = false;
    voiceShortcutStatus.textContent = `${formatRecordedVoiceShortcut(binding)}: ${t("settings.voiceShortcut.conflict.newSession")}`;
    return;
  }
  const warning = conflict ? ` ${t(`settings.voiceShortcut.conflict.${conflict}`)}` : "";
  showVoiceShortcutStatus("settings.voiceShortcut.detected", {
    binding: `${formatRecordedVoiceShortcut(binding)}${warning}`,
  });
}

function resetVoiceShortcutTapCounts() {
  voiceShortcutOptionTaps = 0;
  voiceShortcutOptionDown = false;
  voiceShortcutLastOptionRelease = 0;
  voiceShortcutShiftTaps = 0;
  voiceShortcutShiftDown = false;
  voiceShortcutLastShiftRelease = 0;
}

function sendVoiceShortcutRecordingDiagnostic(phase, outcome = "") {
  if (!voiceShortcutAttemptId || typeof fetch !== "function") return;
  void fetch("/api/voice-shortcut/recording-diagnostic", {
    method: "POST",
    credentials: "same-origin",
    keepalive: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      attemptId: voiceShortcutAttemptId,
      phase,
      outcome,
      events: phase === "stop" ? voiceShortcutObservedEvents : [],
    }),
  }).catch(() => {});
}

function observeVoiceShortcutRecordingEvent(event, type) {
  if (voiceShortcutObservedEvents.length >= 24) return;
  voiceShortcutObservedEvents.push({
    type,
    modifier: window.RemoteLabVoiceShortcut?.modifierFromEvent(event) || "Other",
    alt: event.altKey === true,
    shift: event.shiftKey === true,
    ctrl: event.ctrlKey === true,
    meta: event.metaKey === true,
    atMs: Date.now() - voiceShortcutAttemptStartedAt,
  });
}

function stopVoiceShortcutRecording(outcome = "changed") {
  sendVoiceShortcutRecordingDiagnostic("stop", outcome);
  voiceShortcutAttemptId = "";
  voiceShortcutObservedEvents = [];
  voiceShortcutRecording = false;
  voiceShortcutCandidate = "";
  resetVoiceShortcutTapCounts();
  voiceShortcutPressedModifiers.clear();
  window.RemoteLabVoiceShortcut?.setRecording(false);
  window.removeEventListener("keydown", recordVoiceShortcutKeydown, true);
  window.removeEventListener("keyup", recordVoiceShortcutKeyup, true);
  renderVoiceShortcutSettings();
}

function recordVoiceShortcutKeyup(event) {
  observeVoiceShortcutRecordingEvent(event, "up");
  const modifier = window.RemoteLabVoiceShortcut?.modifierFromEvent(event);
  if (modifier) voiceShortcutPressedModifiers.delete(modifier);
  if (modifier === "Alt") {
    voiceShortcutOptionDown = false;
    voiceShortcutLastOptionRelease = Date.now();
  }
  if (modifier === "Shift") {
    voiceShortcutShiftDown = false;
    voiceShortcutLastShiftRelease = Date.now();
  }
}

function recordVoiceShortcutKeydown(event) {
  observeVoiceShortcutRecordingEvent(event, "down");
  if (event.code === "Escape" && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
    event.preventDefault();
    event.stopPropagation();
    stopVoiceShortcutRecording("cancelled");
    showVoiceShortcutStatus("settings.voiceShortcut.cancelled");
    return;
  }
  if (event.repeat || event.isComposing) return;
  const modifier = window.RemoteLabVoiceShortcut?.modifierFromEvent(event);
  if (modifier) voiceShortcutPressedModifiers.add(modifier);
  else voiceShortcutPressedModifiers.clear();
  const modifierChord = window.RemoteLabVoiceShortcut?.modifierChordFromEvent(event, voiceShortcutPressedModifiers);
  if (modifierChord) {
    event.preventDefault();
    event.stopPropagation();
    resetVoiceShortcutTapCounts();
    voiceShortcutCandidate = modifierChord;
    showRecordedVoiceShortcut(modifierChord);
    return;
  }
  if (modifier === "Alt"
    && !event.ctrlKey && !event.shiftKey && !event.metaKey) {
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || voiceShortcutOptionDown) return;
    if (voiceShortcutLastOptionRelease && Date.now() - voiceShortcutLastOptionRelease > 650) voiceShortcutOptionTaps = 0;
    if (voiceShortcutOptionTaps === 0) {
      voiceShortcutCandidate = "";
      showVoiceShortcutStatus("settings.voiceShortcut.received", { binding: "Option" });
    }
    voiceShortcutOptionDown = true;
    voiceShortcutOptionTaps += 1;
    if (voiceShortcutOptionTaps === 3) {
      voiceShortcutCandidate = "Alt*3";
      voiceShortcutOptionTaps = 0;
      showRecordedVoiceShortcut(voiceShortcutCandidate);
    }
    return;
  }
  if (modifier === "Shift"
    && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || voiceShortcutShiftDown) return;
    if (voiceShortcutLastShiftRelease && Date.now() - voiceShortcutLastShiftRelease > 650) voiceShortcutShiftTaps = 0;
    if (voiceShortcutShiftTaps === 0) {
      voiceShortcutCandidate = "";
      showVoiceShortcutStatus("settings.voiceShortcut.received", { binding: "Shift" });
    }
    voiceShortcutShiftDown = true;
    voiceShortcutShiftTaps += 1;
    if (voiceShortcutShiftTaps === 2) {
      voiceShortcutCandidate = "Shift*2";
      voiceShortcutShiftTaps = 0;
      showRecordedVoiceShortcut(voiceShortcutCandidate);
    }
    return;
  }
  resetVoiceShortcutTapCounts();
  if (modifier) {
    event.preventDefault();
    event.stopPropagation();
    voiceShortcutCandidate = "";
    showVoiceShortcutStatus("settings.voiceShortcut.received", { binding: formatRecordedVoiceShortcut(modifier) });
    return;
  }
  const binding = window.RemoteLabVoiceShortcut?.bindingFromEvent(event);
  if (!binding) {
    if (!event.repeat && !["ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "MetaLeft", "MetaRight"].includes(event.code)) {
      event.preventDefault();
      event.stopPropagation();
      voiceShortcutCandidate = "";
      showVoiceShortcutStatus("settings.voiceShortcut.unsupportedKey");
    }
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  voiceShortcutCandidate = binding;
  showRecordedVoiceShortcut(binding);
}

function initVoiceShortcutSettings() {
  if (!voiceShortcutEnabled || voiceShortcutEnabled.dataset.bound === "true") return;
  renderVoiceShortcutSettings();
  voiceShortcutEnabled.addEventListener("change", () => {
    if (!voiceShortcutEnabled.checked && voiceShortcutRecording) stopVoiceShortcutRecording("disabled");
    void saveVoiceShortcutPreference({ enabled: voiceShortcutEnabled.checked });
  });
  voiceShortcutRecordBtn.addEventListener("click", () => {
    if (voiceShortcutRecording) {
      const binding = voiceShortcutCandidate;
      const observedCount = voiceShortcutObservedEvents.length;
      if (window.RemoteLabVoiceShortcut?.getBindingConflict(binding) === "newSession") {
        showVoiceShortcutStatus("settings.voiceShortcut.conflict.newSession");
        return;
      }
      stopVoiceShortcutRecording(binding ? "confirmed" : "empty");
      if (!binding) {
        showVoiceShortcutStatus(observedCount
          ? "settings.voiceShortcut.incomplete"
          : "settings.voiceShortcut.noEvents");
        return;
      }
      showVoiceShortcutStatus("settings.voiceShortcut.saving");
      void saveVoiceShortcutPreference({ binding, enabled: true }).then((saved) => {
        if (saved && getCurrentVoiceShortcutPreference().binding === binding) {
          const conflict = window.RemoteLabVoiceShortcut?.getBindingConflict(binding);
          const warning = conflict ? ` ${t(`settings.voiceShortcut.conflict.${conflict}`)}` : "";
          showVoiceShortcutStatus("settings.voiceShortcut.saved", { binding: `${formatRecordedVoiceShortcut(binding)}${warning}` });
        }
      });
      return;
    }
    voiceShortcutRecording = true;
    voiceShortcutCandidate = "";
    resetVoiceShortcutTapCounts();
    voiceShortcutPressedModifiers.clear();
    voiceShortcutAttemptId = window.crypto?.randomUUID?.()
      || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    voiceShortcutAttemptStartedAt = Date.now();
    voiceShortcutObservedEvents = [];
    sendVoiceShortcutRecordingDiagnostic("start");
    window.RemoteLabVoiceShortcut?.setRecording(true);
    window.addEventListener("keydown", recordVoiceShortcutKeydown, true);
    window.addEventListener("keyup", recordVoiceShortcutKeyup, true);
    renderVoiceShortcutSettings();
    showVoiceShortcutStatus("settings.voiceShortcut.waiting");
  });
  voiceShortcutClearBtn.addEventListener("click", () => {
    if (voiceShortcutRecording) stopVoiceShortcutRecording();
    void saveVoiceShortcutPreference({ binding: "" });
  });
  voiceShortcutTripleOptionBtn.addEventListener("click", () => {
    if (voiceShortcutRecording) stopVoiceShortcutRecording();
    void saveVoiceShortcutPreference({ binding: "Alt*3", enabled: true });
  });
  window.addEventListener("remotelab:localechange", () => renderVoiceShortcutSettings());
  window.addEventListener("blur", () => {
    if (voiceShortcutRecording) {
      stopVoiceShortcutRecording("blurred");
      showVoiceShortcutStatus("settings.voiceShortcut.interrupted");
    }
  });
  voiceShortcutEnabled.dataset.bound = "true";
}

let pushNotificationPermissionPending = false;
let pushNotificationPermissionError = "";

function supportsBrowserPushSettings() {
  return "Notification" in window && "PushManager" in window
    && Boolean(navigator.serviceWorker) && window.isSecureContext !== false;
}

function renderPushNotificationSettings() {
  const section = document.getElementById("settingsPushSection");
  const button = document.getElementById("settingsPushEnableBtn");
  const statusEl = document.getElementById("settingsPushStatus");
  if (!section || !button || !statusEl) return;
  section.hidden = !isPushFeatureEnabled();
  if (section.hidden) return;

  const supported = supportsBrowserPushSettings();
  const permission = supported ? Notification.permission : "default";
  const state = typeof getPushNotificationSetupState === "function"
    ? getPushNotificationSetupState()
    : { status: "idle", error: "" };
  const busy = pushNotificationPermissionPending || state.status === "registering";
  button.disabled = !supported || permission === "denied" || busy;
  button.textContent = t(busy ? "settings.push.enabling"
    : permission === "granted" ? "settings.push.reconnect" : "settings.push.enable");

  let statusKey = "settings.push.statusDefault";
  if (!supported) statusKey = "settings.push.statusUnsupported";
  else if (permission === "denied") statusKey = "settings.push.statusDenied";
  else if (pushNotificationPermissionPending && permission !== "granted") statusKey = "settings.push.statusRequesting";
  else if (pushNotificationPermissionError) statusKey = "settings.push.statusFailed";
  else if (permission === "granted") {
    statusKey = state.status === "subscribed" ? "settings.push.statusSubscribed"
      : state.status === "registering" ? "settings.push.statusRegistering"
      : state.status === "failed" ? "settings.push.statusFailed"
      : "settings.push.statusGranted";
  }
  statusEl.textContent = t(statusKey, { error: pushNotificationPermissionError || state.error });
}

async function enablePushNotificationsFromSettings() {
  if (!isPushFeatureEnabled() || !supportsBrowserPushSettings() || pushNotificationPermissionPending) return;
  pushNotificationPermissionPending = true;
  pushNotificationPermissionError = "";
  renderPushNotificationSettings();
  try {
    // Keep requestPermission in the click's activation stack, before any network/SW await.
    const permission = Notification.permission === "default"
      ? await Notification.requestPermission()
      : Notification.permission;
    if (permission === "granted") await setupPushNotifications();
  } catch (error) {
    pushNotificationPermissionError = error?.message || String(error);
  } finally {
    pushNotificationPermissionPending = false;
    renderPushNotificationSettings();
  }
}

function initPushNotificationSettings() {
  const button = document.getElementById("settingsPushEnableBtn");
  if (!button) return;
  renderPushNotificationSettings();
  if (button.dataset.bound !== "true") {
    button.addEventListener("click", enablePushNotificationsFromSettings);
    button.dataset.bound = "true";
  }
}

function renderInstallSettingsPanel() {
  const installBtn = document.getElementById("settingsInstallAppBtn");
  const statusEl = document.getElementById("settingsInstallStatus");
  if (!installBtn || !statusEl) return;

  const state = typeof window.remotelabGetInstallFlowState === "function"
    ? window.remotelabGetInstallFlowState()
    : { promptReady: false, standalone: false, mobileEligible: false };

  installBtn.disabled = false;
  installBtn.textContent = state.promptReady
    ? t("settings.install.promptReady")
    : t("settings.install.open");

  if (state.standalone) {
    statusEl.textContent = t("settings.install.statusStandalone");
  } else if (state.promptReady) {
    statusEl.textContent = t("settings.install.statusPromptReady");
  } else if (state.mobileEligible) {
    statusEl.textContent = t("settings.install.statusFallback");
  } else {
    statusEl.textContent = t("settings.install.statusDesktop");
  }
  statusEl.hidden = false;
}

function initInstallSettings() {
  const installBtn = document.getElementById("settingsInstallAppBtn");
  if (!installBtn) return;

  renderInstallSettingsPanel();

  if (installBtn.dataset.bound !== "true") {
    installBtn.addEventListener("click", async () => {
      installBtn.disabled = true;
      try {
        if (typeof window.remotelabOpenInstallFlow === "function") {
          await window.remotelabOpenInstallFlow({ source: "settings_button" });
        }
      } finally {
        installBtn.disabled = false;
        renderInstallSettingsPanel();
      }
    });
    installBtn.dataset.bound = "true";
  }
}

function canManageConnectorSurfacesFromUi() {
  return true;
}

function resolveConnectorSurfaceUrl(entryUrl) {
  const normalized = typeof entryUrl === "string" ? entryUrl.trim() : "";
  if (!normalized) return "";
  if (typeof window.remotelabResolveProductUrl === "function") {
    return window.remotelabResolveProductUrl(normalized);
  }
  return new URL(normalized, window.location.origin).toString();
}

function getConnectorSurfaceCapabilityTone(surface) {
  return surface?.surface?.capabilityState === "ready" ? "ready" : "pending";
}

function getConnectorSurfaceCapabilityLabel(surface) {
  return surface?.surface?.capabilityState === "ready"
    ? t("settings.connectors.connected")
    : t("settings.connectors.needsAction");
}

function describeConnectorSurface(surface) {
  const statusMessage = typeof surface?.surface?.message === "string"
    ? surface.surface.message.trim()
    : "";
  if (statusMessage) return statusMessage;
  const fallbackDescription = typeof surface?.description === "string"
    ? surface.description.trim()
    : "";
  return fallbackDescription || t("settings.connectors.defaultDescription");
}

async function fetchConnectorSurfaces() {
  if (!canManageConnectorSurfacesFromUi()) return [];
  const data = typeof fetchJsonOrRedirect === "function"
    ? await fetchJsonOrRedirect("/api/connectors/surfaces")
    : await fetch("/api/connectors/surfaces").then((response) => response.json());
  const surfaces = Array.isArray(data?.surfaces)
    ? data.surfaces.filter((surface) => surface && typeof surface === "object")
    : [];
  connectorSurfacesCache = surfaces;
  connectorSurfacesLoaded = true;
  return surfaces;
}

function buildConnectorSurfaceCard(surface) {
  const card = document.createElement("div");
  card.className = "settings-app-card";

  const header = document.createElement("div");
  header.className = "settings-app-card-header";

  const name = document.createElement("div");
  name.className = "settings-app-name";
  name.textContent = surface?.title || surface?.connectorId || t("settings.connectors.untitled");
  header.appendChild(name);

  const kind = document.createElement("div");
  kind.className = "settings-app-kind";
  kind.textContent = surface?.surfaceType || surface?.connectorId || "";
  header.appendChild(kind);
  card.appendChild(header);

  const description = document.createElement("div");
  description.className = "settings-app-description";
  description.textContent = describeConnectorSurface(surface);
  card.appendChild(description);

  const status = document.createElement("div");
  status.className = "settings-connector-status";

  const pill = document.createElement("span");
  pill.className = `settings-connector-pill ${getConnectorSurfaceCapabilityTone(surface)}`;
  pill.textContent = getConnectorSurfaceCapabilityLabel(surface);
  status.appendChild(pill);

  const detail = document.createElement("span");
  detail.className = "settings-app-meta";
  detail.textContent = t("settings.connectors.status", {
    status: surface?.surface?.status || surface?.surface?.capabilityState || surface?.surfaceType || t("settings.connectors.unknownStatus"),
  });
  status.appendChild(detail);
  card.appendChild(status);

  const actions = document.createElement("div");
  actions.className = "settings-app-actions";

  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "settings-app-btn";
  openBtn.textContent = t("settings.connectors.open");
  openBtn.addEventListener("click", () => {
    const targetUrl = resolveConnectorSurfaceUrl(surface?.entryUrl);
    if (!targetUrl) return;
    const opened = window.open(targetUrl, "_blank", "noopener,noreferrer");
    if (!opened) {
      window.location.href = targetUrl;
    }
  });
  actions.appendChild(openBtn);

  const canEmbed = surface?.allowEmbed === true && !!resolveConnectorSurfaceUrl(surface?.entryUrl);
  if (canEmbed) {
    const embedBtn = document.createElement("button");
    embedBtn.type = "button";
    embedBtn.className = "settings-app-btn";
    embedBtn.textContent = expandedConnectorSurfaceId === surface.connectorId
      ? t("settings.connectors.hideHere")
      : t("settings.connectors.showHere");
    embedBtn.addEventListener("click", () => {
      expandedConnectorSurfaceId = expandedConnectorSurfaceId === surface.connectorId
        ? ""
        : surface.connectorId;
      renderSettingsConnectorsPanel();
    });
    actions.appendChild(embedBtn);
  }

  card.appendChild(actions);

  if (canEmbed && expandedConnectorSurfaceId === surface.connectorId) {
    const frameWrap = document.createElement("div");
    frameWrap.className = "settings-connector-frame-wrap";

    const iframe = document.createElement("iframe");
    iframe.className = "settings-connector-frame";
    iframe.loading = "lazy";
    iframe.src = resolveConnectorSurfaceUrl(surface.entryUrl);
    iframe.title = surface?.title || surface?.connectorId || t("settings.connectors.untitled");
    frameWrap.appendChild(iframe);
    card.appendChild(frameWrap);
  }

  return card;
}

async function renderSettingsConnectorsPanel({ force = false } = {}) {
  if (!settingsConnectorsList) return;

  if (force || !connectorSurfacesLoaded) {
    settingsConnectorsList.innerHTML = `<div class="settings-app-empty">${t("settings.connectors.loading")}</div>`;
    try {
      await fetchConnectorSurfaces();
    } catch (error) {
      settingsConnectorsList.innerHTML = `<div class="settings-app-empty">${error?.message || t("settings.connectors.loadingFailed")}</div>`;
      return;
    }
  }

  const visibleSurfaces = [...connectorSurfacesCache].sort((left, right) => {
    const leftTitle = String(left?.title || left?.connectorId || "");
    const rightTitle = String(right?.title || right?.connectorId || "");
    return leftTitle.localeCompare(rightTitle);
  });

  if (!expandedConnectorSurfaceId) {
    const recommendedSurface = visibleSurfaces.find((surface) => surface?.allowEmbed === true && surface?.surface?.capabilityState !== "ready");
    if (recommendedSurface) {
      expandedConnectorSurfaceId = recommendedSurface.connectorId || "";
    }
  } else if (!visibleSurfaces.some((surface) => surface?.connectorId === expandedConnectorSurfaceId)) {
    expandedConnectorSurfaceId = "";
  }

  settingsConnectorsList.innerHTML = "";
  if (visibleSurfaces.length === 0) {
    settingsConnectorsList.innerHTML = `<div class="settings-app-empty">${t("settings.connectors.none")}</div>`;
    return;
  }
  for (const surface of visibleSurfaces) {
    settingsConnectorsList.appendChild(buildConnectorSurfaceCard(surface));
  }
}

function resolveManagedSessionEntryMode(session) {
  return session?.entryMode === "read" ? "read" : "resume";
}

function renderManagedSessionEntryModeOptions(selectEl, selectedValue = "resume") {
  if (!selectEl) return;
  const options = [
    { value: "resume", label: t("settings.sessionPresentation.entryMode.resume") },
    { value: "read", label: t("settings.sessionPresentation.entryMode.read") },
  ];
  selectEl.innerHTML = "";
  for (const optionData of options) {
    const option = document.createElement("option");
    option.value = optionData.value;
    option.textContent = optionData.label;
    selectEl.appendChild(option);
  }
  selectEl.value = options.some((option) => option.value === selectedValue) ? selectedValue : "resume";
}

function getManagedSettingsSession() {
  if (typeof getCurrentSession === "function") {
    return getCurrentSession();
  }
  return Array.isArray(sessions)
    ? sessions.find((session) => session?.id === currentSessionId) || null
    : null;
}

function renderSettingsSessionPresentationPanel() {
  if (!settingsSessionPresentationList) return;
  const session = getManagedSettingsSession();
  settingsSessionPresentationList.innerHTML = "";
  if (!session?.id) {
    settingsSessionPresentationList.innerHTML = `<div class="settings-app-empty">${t("settings.sessionPresentation.noSession")}</div>`;
    return;
  }

  const card = document.createElement("div");
  card.className = "settings-app-card";

  const header = document.createElement("div");
  header.className = "settings-app-card-header";

  const name = document.createElement("div");
  name.className = "settings-app-name";
  name.textContent = typeof getSessionDisplayName === "function"
    ? getSessionDisplayName(session)
    : (session.name || t("session.defaultName"));
  header.appendChild(name);

  const kind = document.createElement("div");
  kind.className = "settings-app-kind";
  kind.textContent = t("settings.sessionPresentation.currentSession");
  header.appendChild(kind);
  card.appendChild(header);

  const modeSelect = document.createElement("select");
  modeSelect.className = "settings-inline-select";
  modeSelect.setAttribute("aria-label", t("settings.sessionPresentation.entryModeAriaLabel"));

  let currentEntryMode = resolveManagedSessionEntryMode(session);
  renderManagedSessionEntryModeOptions(modeSelect, currentEntryMode);

  const editor = document.createElement("div");
  editor.className = "settings-app-editor";
  editor.appendChild(modeSelect);

  const inlineStatus = document.createElement("div");
  inlineStatus.className = "settings-app-empty inline-status";
  inlineStatus.hidden = true;
  editor.appendChild(inlineStatus);

  modeSelect.addEventListener("change", async () => {
    const nextEntryMode = modeSelect.value === "read" ? "read" : "resume";
    if (nextEntryMode === currentEntryMode) {
      inlineStatus.hidden = true;
      inlineStatus.textContent = "";
      return;
    }
    modeSelect.disabled = true;
    inlineStatus.hidden = false;
    inlineStatus.textContent = t("settings.sessionPresentation.saving");
    try {
      const updated = typeof updateSessionRecord === "function"
        ? await updateSessionRecord(session.id, { entryMode: nextEntryMode })
        : null;
      currentEntryMode = resolveManagedSessionEntryMode(updated || session);
      modeSelect.value = currentEntryMode;
      inlineStatus.hidden = true;
      inlineStatus.textContent = "";
    } catch (error) {
      modeSelect.value = currentEntryMode;
      inlineStatus.hidden = false;
      inlineStatus.textContent = error?.message || t("settings.sessionPresentation.saveFailed");
    } finally {
      modeSelect.disabled = false;
    }
  });

  card.appendChild(editor);
  settingsSessionPresentationList.appendChild(card);
}

initUiLanguageSettings();
initSettingsNavigation();
ensureCodexAuthSection();
ensurePiAuthSection();
ensureClaudeAuthSection();
initThemeSettings();
initThinkingBlockDisplaySettings();
initSessionAutoArchiveSettings();
initPeopleSettings();
void initVoiceInputSettings();
initVoiceShortcutSettings();
initInstallSettings();
initPushNotificationSettings();
void renderSettingsConnectorsPanel();
renderSettingsSessionPresentationPanel();

for (const [provider, refresh] of [["codex", () => refreshCodexAuthStatus({ force: true })], ["pi", refreshPiAuthStatus], ["claude", refreshClaudeAuthStatus]]) {
  settingsPanel?.querySelector(`details[data-account-public="${provider}"]`)?.addEventListener("toggle", event => {
    if (event.currentTarget.open) void refresh();
  });
}

if (tabSettings && tabSettings.dataset.connectorsBound !== "true") {
  tabSettings.addEventListener("click", () => {
    renderPushNotificationSettings();
    if (document.getElementById("settings-people")?.open) void renderPeopleSettings({ refresh: true });
    void renderSettingsConnectorsPanel({ force: true });
  });
  tabSettings.dataset.connectorsBound = "true";
}

window.addEventListener("remotelab:localechange", () => {
  renderCodexAuthPanel();
  renderPiAuthPanel();
  renderClaudeAuthPanel();
  if (uiLanguageSelect) {
    syncUiLanguageSelect();
  }
  syncThemeSelect();
  syncThinkingBlockDisplaySelect();
  syncSessionAutoArchiveSettings();
  void renderPeopleSettings();
  if (voiceInputSettingsLoaded) {
    syncVoiceInputSettings();
  }
  renderInstallSettingsPanel();
  renderPushNotificationSettings();
  void renderSettingsConnectorsPanel();
  renderSettingsSessionPresentationPanel();
});

window.addEventListener("remotelab:pushstatechange", renderPushNotificationSettings);
window.addEventListener("focus", renderPushNotificationSettings);

window.addEventListener("remotelab:themechange", () => {
  syncThemeSelect();
});

window.addEventListener("remotelab:thinkingblockdisplaychange", () => {
  syncThinkingBlockDisplaySelect();
});

window.addEventListener("remotelab:instancesettingschange", () => {
  syncSessionAutoArchiveSettings();
  syncVoiceInputSettings();
});

window.remotelabSetVoiceInputRuntimeStatus = function remotelabSetVoiceInputRuntimeStatus(message, { hidden = false } = {}) {
  setVoiceInputStatus(message, { hidden });
};
