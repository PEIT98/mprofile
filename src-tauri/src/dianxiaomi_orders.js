// Executes inside one store's webview. Only project fields used by the order UI.
(async () => {
  if (location.origin !== 'https://www.dianxiaomi.com') return;
  const { accountKey, requestId, searchType, orderSearchType, content, pageNo, filters } = __MPROFILE_QUERY__;
  // The site's remark search spans voided and removed packages as well as active ones.
  const browsing = filters?.mode === 'list';
  const byRemark = !browsing && searchType === 'sellerComment';
  const pageSize = filters?.pageSize || (browsing || byRemark ? 100 : 300);
  const group = browsing ? filters.state : '';
  const overrides = {
    '-1': { state: '', isVoided: '-1', isRemoved: '-1', isFree: '-1', isBatch: '-1' },
    processed: { applyStatus: filters?.applyStatus === 'fail' ? 'fail' : 'success', isOversea: '0' },
    ship_failed: { state: 'shipped', commitPlatform: 'fail', isFree: '-1', isBatch: '-1', behindTrack: '0' },
    shipped: { commitPlatform: 'success', isFree: '-1', isBatch: '-1' },
    refound: { isFree: '-1', isBatch: '-1' },
    voided: { state: '', isVoided: '1' },
  };
  const scope = byRemark ? '-1' : '0';
  // The browser sends isSearch=1 for newest first (down arrow).
  const isSearch = filters ? (filters.ascending ? '0' : '1') : byRemark ? '1' : '0';
  const body = new URLSearchParams(browsing ? {
    pageNo: String(pageNo), pageSize: String(pageSize), shopId: filters.shopId, state: filters.state,
    platform: '', isSearch, searchType: 'orderId', authId: '-1',
    startTime: group === '-1' ? '' : filters.startTime, endTime: group === '-1' ? '' : filters.endTime,
    country: filters.country, orderField: filters.orderField,
    isVoided: '0', isRemoved: '0', ruleId: '-1', sysRule: '', applyType: '', applyStatus: '',
    printJh: '-1', printMd: '-1', commitPlatform: '', productStatus: '', jhComment: '-1',
    storageId: '0', isOversea: '-1', isFree: '0', isBatch: '0', history: '', custom: '-1',
    timeOut: '0', refundStatus: '0', buyerAccount: '', forbiddenStatus: '-1', forbiddenReason: '0',
    behindTrack: '-1', orderId: '', axios_cancelToken: 'true',
    ...overrides[group],
  } : {
    pageNo: String(pageNo), pageSize: String(pageSize), state: '', shopId: filters?.shopId || '-1', history: '',
    searchType, content, isVoided: scope, isRemoved: scope, commitPlatform: '', platform: '',
    isGreen: '0', isYellow: '0', isOrange: '0', isRed: '0', isViolet: '0', isBlue: '0',
    cornflowerBlue: '0', pink: '0', teal: '0', turquoise: '0', unmarked: '0',
    isSearch, isFree: scope, isBatch: scope, isOversea: '-1', forbiddenStatus: '-1',
    forbiddenReason: '0', orderField: filters?.orderField || (byRemark ? 'order_create_time' : 'order_pay_time'), behindTrack: '-1', storageId: '0',
    timeOut: '0', orderSearchType, axios_cancelToken: 'true',
  });
  const list = items => Array.isArray(items) ? items.filter(v => v && typeof v === 'object') : [];
  const str = v => typeof v === 'string' || typeof v === 'number' ? String(v) : '';
  function product(p, unit) {
    return {
      productRowId: str(p.idStr || p.id), name: str(p.productName || p.pname), sku: str(p.displaySku || p.sku || p.skuCode || p.productSku),
      image: str(p.productImg || p.oriProductImg).replace(/^\/\//, 'https://'),
      original: str(p.oriProductImg || p.productImg).replace(/^\/\//, 'https://'),
      price: str(p.price ?? p.priceStr), unit: str(p.currency || unit),
      quantity: str(p.productCount ?? p.quantity),
      attrs: list(p.attrList).map(a => [str(a.pName), str(a.pValue)].filter(Boolean).join('：')).filter(Boolean),
    };
  }
  const idOf = item => str(item.idStr || item.id);
  function operationTimes(row) {
    // Use the platform's formatted timestamps first. Numeric fallbacks use China time.
    const fields = [
      ['下单','orderCreateTime'], ['付款','orderPayTime'], ['审核','approvedTime'],
      ['申请','applyTime'], ['提交','commitPlatformTime'], ['发货','shippedTime'],
      ['送达','latestDeliveryDate'], ['搁置','voidTime'], ['退款',row.refunedTime || row.refunedTimeStr ? 'refunedTime' : 'refundedTime'],
    ];
    const times = [];
    for (const [label, key] of fields) {
      let time = str(row[key + 'Str']).trim();
      if (time === '0' || time === '-' || time === '--') time = '';
      const ms = Number(row[key]);
      if (!time && ms > 0) {
        const date = new Date((ms < 1e11 ? ms * 1000 : ms) + 8 * 3600000);
        if (Number.isFinite(date.getTime())) time = date.toISOString().slice(0,16).replace('T',' ');
      }
      if (time) times.push({ label, time });
    }
    return times;
  }
  // Keep the form fields only. An incomplete address must never become a blank overwrite.
  function contactOf(row, id) {
    const a = row.dxmPackageAddr;
    if (!a || (a.id != null && idOf(a) !== id)) return;
    const keys = ['contactPerson','phoneNumber','mobile','email','companyName','taxNumber',
      'country','province','city','district','zip','detailAddress','address2','apartmentNumber','shortAddress'];
    if (!keys.every(k => Object.hasOwn(a, k) && (a[k] == null || typeof a[k] === 'string' || typeof a[k] === 'number'))) return;
    return Object.fromEntries(keys.map(k => [k, str(a[k])]));
  }
  function order(row) {
    const packageId = idOf(row);
    const parent = str(row.parentId);
    const target = parent && parent !== '0' ? parent : packageId;
    const products = [], comments = [], seen = new Set(), commentIds = new Set();
    const children = new Set();
    function add(item) {
      const source = idOf(item);
      if (item !== row && source) {
        if (children.has(source) || source === packageId) return;
        children.add(source);
      }
      // A fully refunded order can have all of its products in cancelProductList.
      // Do not append these to active products: GZ notes are keyed by row index.
      const items = Array.isArray(item.productList) && item.productList.length ? item.productList
        : Array.isArray(item.cancelProductList) ? item.cancelProductList : [];
      for (const [index, p] of items.entries()) {
        if (!p || typeof p !== 'object') continue;
        const id = idOf(p) && source + ':' + idOf(p);
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);
        products.push({ ...product(p, item.orderUnit || row.orderUnit),
          platform: str(item.platform || row.platform || p.platform ||
            (/^shopify/i.test(item.shopPlatform || row.shopPlatform) ? 'shopify' :
             /^woocommerce/i.test(item.shopPlatform || row.shopPlatform) ? 'woocomm' : '')),
          packageId: source, orderId: str(item.orderId), subNumber: str(item.packageNumber), child: item !== row, index });
      }
      for (const c of list(item.commentList)) {
        const id = str(c.idStr || c.id);
        if ((c.commentType !== 'sys_picking' && !str(c.content).trim()) || (id && commentIds.has(id))) continue;
        if (id) commentIds.add(id);
        comments.push({ packageId: str(c.packageId) || idOf(item), content: str(c.content), color: str(c.commentColor).replace(/^#/, ''),
          picking: c.commentType === 'sys_picking', operator: str(c.operatorName),
          time: Number(c.updateTime || c.createTime) || 0, orderId: str(item.orderId) });
      }
      list(item.subOrderList).forEach(add);
    }
    add(row);
    const times = operationTimes(row);
    let state = str(row.orderState);
    if (group === 'ship_failed' || (state === 'shipped' && row.commitPlatformStatus === 'fail')) state = 'ship_failed';
    else if (group === 'voided' || group === 'risk_control' || group === 'refound') state = group;
    const authId = [row.authIdStr, row.authId].map(str).find(id => /^[1-9]\d*$/.test(id)) || '';
    return { childCount: children.size, times, submitted: times.some(t => t.label === '提交'),
      postal: row.dxmPackageAddr && (row.dxmPackageAddr.id == null || idOf(row.dxmPackageAddr) === packageId)
        ? str(row.dxmPackageAddr.zip) : '',
      contact: contactOf(row, packageId), contactState: str(row.orderState),
      commitStatus: str(row.commitPlatformStatus).trim().toLowerCase(),
      isPrintMd: row.isPrintMd === true || String(row.isPrintMd) === '1' || row.isPrintMd === 'true',
      mdSignTimeStr: str(row.mdSignTimeStr).trim().replace(/^(0|--?)$/, ''),
      applyTrackNumStatus: str(row.applyTrackNumStatus).trim().toLowerCase(),
      authId, packageId: target, hasParent: target === packageId,
      state, voided: Number(row.isVoided) === 1, removed: Number(row.isRemoved) === 1, country: str(row.countryCN || row.buyerCountry),
      shipping: str(row.agentProviderName), tracking: str(row.trackingNumber || row.newTrackingNumber || row.agentTrackNum),
      shopId: str(row.shopId), countryCode: str(row.buyerCountry),
      order_create_time: Number(row.orderCreateTime) || 0, order_pay_time: Number(row.orderPayTime) || 0,
      order_timeout_time: Number(row.orderTimeoutTime) || 0,
      id: packageId, shipped_time: Number(row.shippedTime) || 0,
      refunded_time: Number(row.refunedTime || row.refundedTime) || 0,
      orderAmount: str(row.orderAmount), orderUnit: str(row.orderUnit),
      shop: str(row.shopPlatform), orderId: str(row.orderId), number: str(row.packageNumber), products, comments };
  }
  const result = { accountKey };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(browsing ? '/api/package/list.json' : '/api/package/searchPackage.json', {
      method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'manual',
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body, signal: controller.signal,
    });
    if (response.type === 'opaqueredirect' || response.status === 401) {
      result.error = '请重新登录店小秘后再试';
    } else if (!response.ok) {
      result.error = '查询失败，HTTP ' + response.status;
    } else {
      // Preserve long numeric order identifiers on WebView2 with JSON source support.
      const json = JSON.parse(await response.text(), (_, v, ctx) =>
        typeof v === 'number' && Number.isInteger(v) && !Number.isSafeInteger(v) && ctx?.source ? ctx.source : v);
      const page = json?.data?.page;
      if (!Array.isArray(page?.list) || (json.code != null && !['0','200'].includes(String(json.code)))) {
        result.error = str(json?.msg || json?.message).slice(0, 140) || '店小秘未返回订单列表，请检查登录状态';
      } else {
        const items = list(page.list);
        const parents = new Map(items.map(r => [idOf(r), r]));
        const roots = [];
        for (const row of items) {
          const parent = parents.get(str(row.parentId));
          if (parent && idOf(parent) && parent !== row && idOf(parent) !== idOf(row)) {
            if (!list(parent.subOrderList).some(sub => idOf(sub) === idOf(row))) {
              parent.subOrderList = [...list(parent.subOrderList), row];
            }
          } else roots.push(row);
        }
        result.rows = roots.map(order);
        result.pageSize = Number(page.pageSize) || pageSize;
        result.total = Math.max(Number(page.totalSize) || 0, result.rows.length);
        result.pages = Math.max(Number(page.totalPage) || 0, Math.ceil(result.total / (Number(page.pageSize) || pageSize)), 1);
      }
    }
  } catch (e) {
    result.error = e.name === 'AbortError' ? '查询超时，请重试' :
      e.name === 'SyntaxError' ? '返回内容异常，请检查登录状态' : '查询失败，请检查网络后重试';
  } finally {
    clearTimeout(timer);
  }
  await window.__TAURI__.event.emitTo('main', 'dxm-orders-' + requestId, result);
})();
