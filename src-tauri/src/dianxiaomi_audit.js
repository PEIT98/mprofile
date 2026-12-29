// Submit only once. Success rows can have empty IDs, so refresh the list after the operation.
(async () => {
  if (location.origin !== 'https://www.dianxiaomi.com') return;
  const { accountKey, requestId, packageIds } = __MPROFILE_QUERY__;
  const result = { accountKey };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch('/api/package/batchAudit.json', {
      method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'manual',
      signal: controller.signal,
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ packageIds: packageIds.join(',') }),
    });
    if (response.type === 'opaqueredirect' || response.status === 401) {
      result.error = '请重新登录该账号后核对订单';
    } else if (!response.ok) {
      result.error = '审核结果未确认，HTTP ' + response.status;
    } else {
      const json = await response.json();
      const data = json?.data;
      if (String(json?.code) !== '0' || !Array.isArray(data?.successList) || !Array.isArray(data?.failList)
          || data.successList.length + data.failList.length > packageIds.length) {
        result.error = String(json?.code) !== '0' && json?.msg ? String(json.msg).slice(0, 200) : '审核结果异常，请核对订单';
      } else {
        result.success = data.successList.length;
        result.failed = data.failList.length;
        result.unknown = packageIds.length - result.success - result.failed;
        result.reason = data.failList.slice(0, 3).map(f => [f?.id, f?.msg].filter(Boolean).join(' '))
          .filter(Boolean).join('，').slice(0, 240);
      }
    }
  } catch {
    result.error = '未收到审核确认，请核对订单';
  } finally { clearTimeout(timer); }
  await window.__TAURI__.event.emitTo('main', 'dxm-orders-' + requestId, result);
})();
