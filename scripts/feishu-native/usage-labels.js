  // Injected inside the reviewed usage bar; shared Web/Mini sources are unchanged.
  function usageLabels(entry, personal, stale, now, mainWindow, windows, label, checkedAt) {
    const current = entry.runtime;
    const view = {
      runtime: current ? [current.harness || 'Harness 未知', current.model || '模型未知'].join(' · ') : 'Harness / 模型 · 暂不可用',
      runtimeTitle: current?.active ? '当前运行' : '当前话题设置',
      summary: '额度 · 暂不可用',
      detail: '此 Harness 没有可用的额度记录。',
      deadlines: [],
    };
    if (current?.harness === 'Claude Code') {
      const sample = Date.parse(personal?.checkedAt || '');
      const reset = Date.parse(personal?.resetsAt || '');
      const valid = measure => measure && ['used','limit','remaining'].every(key => Number.isSafeInteger(measure[key]) && measure[key] >= 0);
      if (!stale && personal?.tool === current.tool && now < reset && sample <= now + 60_000
          && now - sample < 10 * 60_000 && valid(personal.tokens) && valid(personal.messages)) {
        const n = value => value.toLocaleString('zh-CN');
        const short = value => value >= 10000 ? `${Number((value / 10000).toFixed(2))} 万` : n(value);
        const {tokens, messages} = personal;
        const resetTime = new Intl.DateTimeFormat('zh-CN', { timeZone: personal.timeZone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(reset);
        const tokenOnly = messages.limit === Number.MAX_SAFE_INTEGER;
        const messageBalance = tokenOnly ? '' : ` · ${n(messages.remaining)} / ${n(messages.limit)} 条`;
        const messageDetail = tokenOnly ? '消息条数不限' : `已用 ${n(messages.used)} / ${n(messages.limit)} 条，剩 ${n(messages.remaining)} 条`;
        view.summary = `我的今日额度 · 剩 ${short(tokens.remaining)} / ${short(tokens.limit)} Token${messageBalance}`;
        view.detail = `Claude 个人额度（${personal.timeZone === 'Asia/Shanghai' ? '北京时间' : personal.timeZone} ${resetTime}重置）已用 ${n(tokens.used)} / ${n(tokens.limit)} Token，剩 ${n(tokens.remaining)}。${messageDetail}。只计已入账用量，服务商账号余额另计。`;
        view.deadlines = [sample + 10 * 60_000, reset];
      } else {
        view.summary = '我的 Claude 额度 · 暂不可用';
        view.detail = '个人日额度没有可用记录或同步已过期；不会用其他账号额度代替。';
      }
    } else if (current?.harness === 'Codex') {
      const displayWindow = w => `${label(w)}剩余 ${Number(w.remainingPercent.toFixed(1))}%`;
      view.summary = mainWindow ? `实例账号 · ${displayWindow(mainWindow)}` : 'Codex 实例额度 · 暂不可用';
      view.detail = windows.length ? `当前实例 Codex 账号：${windows.map(w => `${displayWindow(w)}（重置 ${time(w.resetsAt)}）`).join('；')}。采样：${time(checkedAt)}。` : '当前实例 Codex 账号额度暂不可用或采样已过期。';
    }
    return view;
  }
