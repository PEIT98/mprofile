(async () => {
  if (location.origin !== 'https://www.dianxiaomi.com') return;
  const { accountKey, requestId } = __MPROFILE_QUERY__;
  const result = { accountKey };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch('/api/providerAuth/getList.json', {
      method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'manual',
      signal: controller.signal,
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: '0' }),
    });
    if (response.type === 'opaqueredirect' || response.status === 401) {
      result.error = '请重新登录该账号';
    } else if (!response.ok) {
      result.error = '获取物流方式失败，HTTP ' + response.status;
    } else {
      const json = await response.json();
      const data = json?.data;
      if (String(json?.code) !== '0' || (data?.code != null && String(data.code) !== '0') || !Array.isArray(data?.authList)) {
        result.error = String(data?.msg || json?.msg || '物流列表异常，请检查登录状态').slice(0, 200);
      } else {
        // Keep the rest of the provider authorization record inside its profile.
        const providers = new Map();
        for (const item of data.authList) {
          if (Number(item?.isEnable) !== 1 || Number(item.isDelete ?? 0) !== 0) continue;
          const id = String(item.idStr || item.id || '').trim();
          const name = String(item.providerName || '').trim();
          if (/^[1-9]\d{0,31}$/.test(id) && name && (item.idStr || typeof item.id === 'string' || Number.isSafeInteger(item.id))) {
            const agent = String(item.agentName || '').trim();
            providers.set(id, agent ? { id, name, agent } : { id, name });
          }
        }
        result.providers = [...providers.values()];
      }
    }
  } catch {
    result.error = '未能读取物流方式，请检查网络和登录状态';
  } finally { clearTimeout(timer); }
  await window.__TAURI__.event.emitTo('main', 'dxm-orders-' + requestId, result);
})();
