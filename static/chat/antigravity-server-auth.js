(() => {
  const field = id => document.getElementById(id);
  const text = (tag, value) => { const el = document.createElement(tag); el.textContent = value; return el; };
  const phaseText = { starting: '正在取得 Google 授权链接…', authorize: '等待你在 Google 授权', verifying: '正在验证 SG 上的账号…' };
  const usageText = { available: '可用', reauthorize: '需要重新授权', ineligible: '未通过 Antigravity 资格校验', unknown: '状态未知' };
  const quotaText = { 'Gemini Models': 'Gemini 模型', 'Claude and GPT models': 'Claude / GPT 模型',
    'Weekly Limit Remaining': '周额度', 'Five Hour Limit Remaining': '5 小时额度' };
  const quotaLabel = key => Object.hasOwn(quotaText, key) ? quotaText[key] : key;
  const clock = value => new Date(value).toLocaleString();

  function mount(id, prefix, isPublic = false) {
    const panel = field(id);
    if (!panel) return null;
    const get = name => field(prefix + name);
    const [status, cancel, form, link, code] = ['Status', 'Cancel', 'Form', 'Link', 'Code'].map(get);
    const [start, disconnect, list, add, label, refresh] = ['Start', 'Disconnect', 'Accounts', 'Add', 'Label', 'Refresh'].map(get);
    const endpoint = '/api/antigravity-server-auth/' + (isPublic ? 'public/' : '');
    const [openAdd, readOnly] = ['OpenAdd', 'ReadOnly'].map(get);
    let busy = false, timer, lastRows, adding = false, lastData;
    function renderAdd() {
      const allowed = lastData?.canManage === true;
      const available = allowed && !lastData.login && !lastData.occupied;
      openAdd.disabled = !available;
      add.hidden = !available || !adding;
      openAdd.setAttribute('aria-expanded', String(!add.hidden));
      readOnly.hidden = !lastData || allowed;
    }
    const visible = () => !panel.hidden && !document.hidden && panel.getClientRects().length > 0;
    function renderAccounts(data, actionsAvailable) {
      const rows = data.accounts || [];
      const key = JSON.stringify([rows, data.canManage, data.canDisconnect, actionsAvailable]);
      if (key === lastRows) return;
      lastRows = key;
      const nodes = rows.map(({ id: accountId, revision, label: name, usage }) => {
        const row = document.createElement('section');
        row.className = 'settings-app-card';
        const header = document.createElement('div');
        header.className = 'settings-app-card-header';
        const title = text('div', name);
        title.className = 'settings-app-name';
        const state = text('span', usage.checkedAt != null ? usageText[usage.state] : '尚未检查');
        state.className = `settings-connector-pill ${usage.state === 'available' ? 'ready' : 'pending'}`;
        header.append(title, state);
        const detail = text('div', [usage.checkedAt != null ? `检查于 ${clock(usage.checkedAt)}` : '',
          usage.refreshing ? '正在检查' : ''].filter(Boolean).join(' · '));
        detail.className = 'settings-app-description';
        row.append(header, detail);
        if (usage.quotas.length) {
          const quotas = document.createElement('div');
          quotas.className = 'settings-app-description';
          for (const { group, name: window, remaining, resetAt } of usage.quotas) {
            const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(remaining);
            quotas.append(text('div', `${quotaLabel(group)} · ${quotaLabel(window)}：剩余 ${percent}${resetAt ? ` · ${clock(resetAt)} 重置` : ''}`));
          }
          row.append(quotas);
        } else if (usage.state === 'available') detail.append(' · Google 暂未返回额度');
        const body = { accountId, revision };
        const actions = document.createElement('div');
        actions.className = 'settings-app-actions';
        function button(action, handler) {
          const el = text('button', action);
          el.type = 'button'; el.className = 'settings-app-btn'; el.addEventListener('click', handler);
          el.setAttribute('aria-label', `${action} · ${name}`);
          actions.append(el);
        }
        if (data.canManage && actionsAvailable) button('重新授权', () => {
          if (window.confirm(`为「${name}」重新授权？请在 Google 选择同一个账号。要绑定另一个账号，请用「新增公用账号」。`)) void update('start', body);
        });
        if (data.canDisconnect && actionsAvailable) button('移出', () => {
          if (window.confirm(`移出「${name}」？后续飞书请求将不再使用此账号，其他公用号不受影响。`)) void update('disconnect', body);
        });
        if (actions.childElementCount) row.append(actions);
        return row;
      });
      list.replaceChildren(...nodes);
    }
    function render(data) {
      const login = data.login;
      const manageable = !isPublic || data.canManage === true;
      const actionsAvailable = !login && !data.occupied;
      const fallback = isPublic
        ? data.bound ? `已绑定 ${data.accounts.length} 个公用账号 · 页面打开时每分钟检查` : '尚未绑定公用号 · 飞书继续沿用原有 SG 登录'
        : data.bound ? '已绑定 · 选择 Antigravity 即可使用' : '未绑定';
      status.textContent = (data.occupied ? '另一位有绑定权限的人员正在授权' : '') || data.error || phaseText[login?.phase] || fallback;
      if (isPublic) {
        lastData = data;
        renderAdd();
        renderAccounts(data, actionsAvailable);
      } else {
        start.textContent = data.bound ? '重新绑定 Google 账号' : '绑定 Google 账号';
        start.hidden = !actionsAvailable;
        disconnect.hidden = !data.bound || !actionsAvailable;
      }
      cancel.hidden = !manageable || !login || login.phase === 'verifying';
      form.hidden = !manageable || login?.phase !== 'authorize' || !login.url;
      if (form.hidden) link.removeAttribute('href');
      else link.href = login.url;
      if (login || data.occupied || data.accounts?.some(account => account.usage.refreshing)) timer = setTimeout(() => update('status'), 1200);
      else if (isPublic) timer = setTimeout(() => update('status'), 60_000);
    }
    async function update(action, body) {
      if (!visible() || busy) return;
      const checking = action.startsWith('status');
      busy = true;
      clearTimeout(timer);
      try {
        const result = await fetchJsonOrRedirect(endpoint + action, {
          method: body ? 'POST' : 'GET', revalidate: false,
          ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
        });
        if (isPublic && action === 'start' && body?.label) { label.value = ''; adding = false; }
        render(result);
      } catch (error) {
        status.textContent = error.message || '无法读取 Antigravity 授权状态';
        if (!checking || isPublic) timer = setTimeout(() => update('status'), checking ? 60_000 : 5000);
      } finally {
        busy = false;
      }
    }
    start?.addEventListener('click', () => update('start', {}));
    disconnect?.addEventListener('click', () => update('disconnect', {}));
    refresh?.addEventListener('click', () => update('status?refresh=1'));
    openAdd?.addEventListener('click', () => {
      adding = !adding;
      renderAdd();
      if (adding) label.focus();
    });
    add?.addEventListener('submit', event => { event.preventDefault(); void update('start', { label: label.value.trim() }); });
    cancel.addEventListener('click', () => { code.value = ''; void update('cancel', {}); });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (busy) return;
      const value = code.value.trim();
      code.value = '';
      void update('submit', { code: value });
    });
    panel.closest('details[data-account-public]')?.addEventListener('toggle', () => update('status'));
    panel.closest('details.settings-account-provider')?.addEventListener('toggle', () => update('status'));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void update('status'); });
    return {
      init(auth) {
        panel.hidden = auth?.features?.serverAntigravityBinding !== true;
        if (!panel.hidden && location.hash === '#' + panel.id) {
          window.remotelabOpenSettingsTarget?.(panel.id);
          void update('status');
        }
      },
      shown() { void update('status'); },
    };
  }
  const panels = [mount('settings-server-antigravity', 'agyServer'), mount('settings-public-antigravity', 'agyPublic', true)].filter(Boolean);
  window.remotelabAntigravityServer = {
    init(auth) { for (const panel of panels) panel.init(auth); },
    shown() { for (const panel of panels) panel.shown(); },
  };
})();
