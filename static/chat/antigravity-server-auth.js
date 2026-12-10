(() => {
  const panel = document.getElementById('settings-server-antigravity');
  if (!panel) return;
  const field = name => document.getElementById('agyServer' + name);
  const [status, start, cancel, disconnect, form, link, code] = ['Status', 'Start', 'Cancel', 'Disconnect', 'Form', 'Link', 'Code'].map(field);
  let busy = false, timer;
  function render(data) {
    const login = data.login;
    status.textContent = data.error || ({ starting: '正在取得 Google 授权链接…', authorize: '等待你在 Google 授权', verifying: '正在验证 SG 上的账号…' })[login?.phase]
      || (data.bound ? '已绑定 · 选择 Antigravity 即可使用' : '未绑定');
    start.textContent = data.bound ? '重新绑定 Google 账号' : '绑定 Google 账号';
    start.hidden = Boolean(login);
    disconnect.hidden = !data.bound || Boolean(login);
    cancel.hidden = !login;
    form.hidden = login?.phase !== 'authorize' || !login.url;
    if (form.hidden) link.removeAttribute('href');
    else link.href = login.url;
    if (login) timer = setTimeout(() => update('status'), 1200);
  }
  async function update(action, body) {
    if (panel.hidden || busy) return;
    busy = true;
    clearTimeout(timer);
    try {
      const result = await fetchJsonOrRedirect('/api/antigravity-server-auth/' + action, {
        method: body ? 'POST' : 'GET', revalidate: false,
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
      render(result);
    } catch (error) {
      status.textContent = error.message || '无法读取 Antigravity 授权状态';
    } finally {
      busy = false;
    }
  }
  start.addEventListener('click', () => update('start', {}));
  cancel.addEventListener('click', () => { code.value = ''; void update('cancel', {}); });
  disconnect.addEventListener('click', () => update('disconnect', {}));
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (busy) return;
    const value = code.value.trim();
    code.value = '';
    void update('submit', { code: value });
  });
  window.remotelabAntigravityServer = {
    init(auth) {
      panel.hidden = auth?.features?.serverAntigravityBinding !== true;
      if (!panel.hidden && location.hash === '#' + panel.id) {
        window.remotelabOpenSettingsTarget?.(panel.id);
        void update('status');
      }
    },
    shown() { void update('status'); },
  };
})();
