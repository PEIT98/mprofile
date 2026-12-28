// Keep full account responses inside the originating webview.
(async () => {
  if (location.origin !== 'https://www.dianxiaomi.com') return;
  const { accountKey, requestId } = __MPROFILE_QUERY__;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  const out = { accountKey, shops: [], counts: {}, account: '', warnings: [] };
  async function read(path, body) {
    const response = await fetch(path, {
      method: body ? 'POST' : 'GET', body, credentials: 'include', cache: 'no-store', redirect: 'manual',
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, signal: controller.signal,
    });
    if (!response.ok) throw Error();
    const json = await response.json();
    if (!json?.data || (json.code != null && !['0','200'].includes(String(json.code)))) throw Error();
    return json.data;
  }
  const text = v => typeof v === 'string' ? v.trim().slice(0, 180) : '';
  try {
    await Promise.all([
      read('/api/userIn.json').then(data => {
        if (!data.shopMap || typeof data.shopMap !== 'object') throw Error();
        out.account = text(data.account) || text(data.accountAlias);
        for (const [key, shop] of Object.entries(data.shopMap)) {
          if (!shop || Number(shop.isDel) === 1) continue;
          const id = String(shop.idStr || shop.id || key);
          if (!/^[1-9]\d{0,31}$/.test(id)) continue;
          out.shops.push({ id, name: text(shop.name) || text(shop.account) || id, platform: text(shop.platform) });
        }
      }).catch(() => out.warnings.push('店铺加载失败')),
      read('/api/package/getStateCount.json', new URLSearchParams({ getType: '' })).then(data => {
        const counts = data.orderCount;
        if (!counts || typeof counts !== 'object') throw Error();
        for (const key of ['paidCount','approvedCount','processedCount','allocatedHasCount','allocatedOutCount',
          'commitFailNum','commitSuccessNum','riskControlCount','refoundCount','voidedCount']) {
          const n = counts[key];
          if (n != null && n !== '' && Number.isSafeInteger(+n) && +n >= 0) out.counts[key] = +n;
        }
      }).catch(() => out.warnings.push('分组数量加载失败')),
    ]);
  } finally {
    clearTimeout(timer);
    await window.__TAURI__.event.emitTo('main', 'dxm-orders-' + requestId, out);
  }
})();
