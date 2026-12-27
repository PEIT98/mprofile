// A single confirmed shipment. Do not repeat a write if its outcome is unknown.
(async () => {
  if (location.origin !== 'https://www.dianxiaomi.com') return;
  const { accountKey, requestId, packageId } = __MPROFILE_QUERY__;
  const result = { accountKey, packageId, shipped: false, uncertain: true };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch('/api/package/shipGoods.json', {
      method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'manual',
      signal: controller.signal,
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ packageId }),
    });
    if (response.status === 401 || response.type === 'opaqueredirect') {
      result.message = '请检查该账号登录状态并重新查询订单';
    } else if (!response.ok) {
      result.message = '发货结果未确认，HTTP ' + response.status + '，请重新查询';
    } else {
      const json = await response.json();
      if (json?.code === 0 || json?.code === '0') {
        result.shipped = true;
        result.uncertain = false;
      } else if (json?.code != null) {
        result.uncertain = false;
        result.message = String(json.msg || json.message || '发货失败').slice(0, 160);
      }
    }
  } catch {
    result.message = '发货结果未确认，请重新查询订单，避免重复发货';
  } finally {
    clearTimeout(timeout);
  }
  await window.__TAURI__.event.emitTo('main', 'dxm-orders-' + requestId, result);
})();
