(() => {
  function mount(id, fieldPrefix, isPublic = false) {
    const panel = document.getElementById(id);
    if (!panel) return null;
    const field = name => document.getElementById(fieldPrefix + name);
    const [status, start, cancel, disconnect, form, link, code] = ['Status', 'Start', 'Cancel', 'Disconnect', 'Form', 'Link', 'Code'].map(field);
    const endpoint = '/api/antigravity-server-auth/' + (isPublic ? 'public/' : '');
    let busy = false, timer;
    function render(data) {
      const login = data.login;
      const manageable = !isPublic || data.canManage === true;
      const fallback = isPublic
        ? data.bound ? 'SG 飞书公用号已启用' : '尚未绑定公用号 · 继续沿用原有 SG 登录'
        : data.bound ? '已绑定 · 选择 Antigravity 即可使用' : '未绑定';
      status.textContent = (data.occupied ? '另一位有绑定权限的人员正在授权' : '') || data.error
        || ({ starting: '正在取得 Google 授权链接…', authorize: '等待你在 Google 授权', verifying: '正在验证 SG 上的账号…' })[login?.phase]
        || fallback;
      start.textContent = isPublic
        ? data.bound ? '更换飞书公用号' : '绑定飞书公用号'
        : data.bound ? '重新绑定 Google 账号' : '绑定 Google 账号';
      start.hidden = !manageable || Boolean(login || data.occupied);
      disconnect.hidden = (isPublic && data.canDisconnect !== true) || !data.bound || Boolean(login || data.occupied);
      cancel.hidden = !manageable || !login || login.phase === 'verifying';
      form.hidden = !manageable || login?.phase !== 'authorize' || !login.url;
      if (form.hidden) link.removeAttribute('href');
      else link.href = login.url;
      if (login || data.occupied) timer = setTimeout(() => update('status'), 1200);
    }
    async function update(action, body) {
      if (panel.hidden || busy) return;
      busy = true;
      clearTimeout(timer);
      try {
        const result = await fetchJsonOrRedirect(endpoint + action, {
          method: body ? 'POST' : 'GET', revalidate: false,
          ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
        });
        render(result);
      } catch (error) {
        status.textContent = error.message || '无法读取 Antigravity 授权状态';
        if (action !== 'status') timer = setTimeout(() => update('status'), 1200);
      } finally {
        busy = false;
      }
    }
    start.addEventListener('click', () => update('start', {}));
    cancel.addEventListener('click', () => { code.value = ''; void update('cancel', {}); });
    disconnect.addEventListener('click', () => {
      if (!isPublic || window.confirm('解除后，未绑定个人号的飞书请求会恢复使用原有 SG 登录。确定解除？')) void update('disconnect', {});
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (busy) return;
      const value = code.value.trim();
      code.value = '';
      void update('submit', { code: value });
    });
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
