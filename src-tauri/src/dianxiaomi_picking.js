// One explicit save, scoped to this store and the picking comment only. Never auto-retry writes.
(async () => {
  if (location.origin !== 'https://www.dianxiaomi.com') return;
  const { accountKey, requestId, packageId, content, color } = __MPROFILE_QUERY__;
  const result = { accountKey, packageId, saved: false };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch('/api/dxmPackageComment/add.json', {
      method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'manual',
      signal: controller.signal,
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ packageId, commentType: 'sys_picking', content, color, history: '' }),
    });
    if (response.type === 'opaqueredirect' || response.status === 401) {
      result.error = '请重新登录该账号后再保存';
    } else if (!response.ok) {
      result.error = '保存失败，HTTP ' + response.status;
    } else {
      const json = await response.json();
      const ok = json?.code == null ? json?.success === true : ['0', '200'].includes(String(json.code));
      result.saved = ok && json.success !== false && json.data !== false && json.data?.success !== false;
      if (!result.saved) result.error = String(json?.msg || json?.message || '店小秘未确认保存').slice(0, 160);
    }
  } catch {
    result.error = '未收到保存确认，请先核对店小秘中的备注';
  } finally {
    clearTimeout(timer);
  }
  await window.__TAURI__.event.emitTo('main', 'dxm-orders-' + requestId, result);
})();
