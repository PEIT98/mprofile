// A single ordered form per profile. Only explicit acknowledgments count as saved.
(async () => {
  if (location.origin !== 'https://www.dianxiaomi.com') return;
  const { accountKey, requestId, items } = __MPROFILE_QUERY__;
  const result = { accountKey };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const body = new URLSearchParams();
    for (const field of ['packageId', 'content', 'color']) {
      for (const item of items) body.append(field, item[field]);
    }
    const response = await fetch('/api/dxmPackageComment/batchUpdateComment.json', {
      method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'manual',
      signal: controller.signal, body,
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (response.type === 'opaqueredirect' || response.status === 401) {
      result.error = '请重新登录该账号后再保存';
    } else if (!response.ok) {
      result.error = '未确认保存，HTTP ' + response.status;
    } else {
      const json = JSON.parse(await response.text(), (_, value, context) =>
        typeof value === 'number' && !Number.isSafeInteger(value) && context?.source ? context.source : value);
      const data = json?.data, bor = data?.bor;
      if (String(json?.code) !== '0' || String(data?.code) !== '0' ||
          !Array.isArray(bor?.successList) || !Array.isArray(bor?.failList)) {
        result.error = String(data?.msg || json?.msg || '店小秘未确认批量保存，请重新查询核对').slice(0, 180);
      } else {
        const ok = new Set(bor.successList.map(x => String(x.id)));
        const failed = new Map(bor.failList.map(x => [String(x.id), String(x.msg || '保存失败').slice(0, 180)]));
        result.results = items.map(({ packageId: id }) => {
          const saved = ok.has(id) && !failed.has(id);
          return { id, saved, message: saved ? '' : failed.get(id) || '未收到该包裹的确认，请重新查询核对' };
        });
      }
    }
  } catch {
    result.error = '未收到批量保存确认，请重新查询核对';
  } finally {
    clearTimeout(timer);
  }
  await window.__TAURI__.event.emitTo('main', 'dxm-orders-' + requestId, result);
})();
