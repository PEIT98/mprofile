// Submit only once. Success rows can have empty IDs, so refresh the list after the operation.
(async () => {
  if (location.origin !== 'https://www.dianxiaomi.com') return;
  const { accountKey, requestId, action, packageIds, provider } = __MPROFILE_QUERY__;
  const result = { accountKey };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const endpoints = {
      audit: '/api/package/batchAudit.json',
      applyTracking: '/api/package/batchMoveProcessed.json',
      saveProvider: '/api/order/batchUpdateProvider.json',
      moveAllocated: '/api/package/batchMoveAllocated.json',
      setVoided: '/api/package/batchSetVoided.json?extralGroupItem=',
      recovery: '/api/package/batchRecovery.json',
    };
    if (!Object.hasOwn(endpoints, action)) throw Error('Unsupported action');
    const moving = action === 'moveAllocated';
    const logistics = action === 'applyTracking' || action === 'saveProvider';
    const byPackageId = logistics || action === 'setVoided' || action === 'recovery';
    const endpoint = endpoints[action];
    const body = new URLSearchParams({ packageIds: packageIds.join(',') });
    if (moving) body.append('fieldType', '1');
    if (action === 'saveProvider') {
      if (!/^[1-9]\d{0,31}$/.test(provider?.authId) || !['0', '1'].includes(provider?.saveType)) throw Error('Invalid provider');
      body.append('authId', provider.authId);
      const state = provider.orderState ?? 'approved';
      if (!['paid','approved'].includes(state) || (state === 'paid' && provider.saveType !== '0')) throw Error('Invalid order state');
      body.append('orderState', state);
      body.append('saveType', provider.saveType);
      body.append('isAll', '0');
    }
    const response = await fetch(endpoint, {
      method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'manual',
      signal: controller.signal,
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (response.type === 'opaqueredirect' || response.status === 401) {
      result.error = '请重新登录该账号后核对订单';
    } else if (!response.ok) {
      result.error = '操作结果未确认，HTTP ' + response.status;
    } else {
      const json = await response.json();
      const data = logistics || moving || action === 'recovery' ? json?.data?.bor : json?.data;
      if (logistics && String(json?.code) === '0' && json?.data?.code != null && String(json.data.code) !== '0') {
        result.error = String(json.data.msg || '物流操作未成功，请核对订单').slice(0, 200);
      } else if (String(json?.code) !== '0' || !Array.isArray(data?.successList) || !Array.isArray(data?.failList)
          || (!byPackageId && data.successList.length + data.failList.length > packageIds.length)) {
        result.error = String(json?.code) !== '0' && json?.msg ? String(json.msg).slice(0, 200) : '操作结果异常，请核对订单';
      } else if (byPackageId) {
        // These endpoints return internal IDs, not package numbers. Never use the response order.
        const idOf = item => String(item?.id ?? '').trim();
        const ok = new Set(data.successList.map(idOf));
        const failed = new Map(data.failList.map(item => [idOf(item), item?.msg]));
        const failures = packageIds.filter(id => failed.has(id));
        result.failedIds = failures.filter(id => !ok.has(id));
        result.success = packageIds.filter(id => ok.has(id) && !failed.has(id)).length;
        result.failed = failures.length;
        result.unknown = packageIds.length - result.success - result.failed;
        const reasons = failures.map(id => id + ' ' + (failed.get(id) || '操作失败'));
        if (result.unknown) {
          const missing = packageIds.filter(id => !ok.has(id) && !failed.has(id));
          reasons.push('结果未确认：' + missing.join('、'));
        }
        result.reason = reasons.join('，').slice(0, 1600);
      } else {
        // Move results identify packages by number. Do not count empty or repeated IDs as successes.
        const failedIds = new Set(data.failList.map(f => String(f?.id || '')));
        const successIds = new Set(data.successList.map(s => String(s?.id || '').trim()));
        result.failedIds = [...failedIds].filter(id => id && !successIds.has(id));
        result.success = moving
          ? new Set(data.successList.map(s => String(s?.id || '').trim()).filter(id => id && !failedIds.has(id))).size
          : data.successList.length;
        result.failed = data.failList.length;
        result.unknown = packageIds.length - result.success - result.failed;
        result.reason = data.failList.map(f => [f?.id, f?.msg].filter(Boolean).join(' '))
          .filter(Boolean).join('，').slice(0, 1600);
      }
    }
  } catch {
    result.error = '未收到操作确认，请核对订单';
  } finally { clearTimeout(timer); }
  await window.__TAURI__.event.emitTo('main', 'dxm-orders-' + requestId, result);
})();
