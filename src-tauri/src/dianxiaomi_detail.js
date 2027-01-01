// Run inside the selected profile. Never return the shop, agent or authorization objects.
(async () => {
  if (location.origin !== 'https://www.dianxiaomi.com') return;
  const { accountKey, requestId, packageId, action, fields } = __MPROFILE_QUERY__;
  const result = { accountKey, packageId };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 27000);
  const text = v => typeof v === 'string' || typeof v === 'number' ? String(v) : '';
  const yes = v => v === true || v === 1 || v === '1';
  const array = v => Array.isArray(v) ? v : [];
  const pick = (o, keys) => Object.fromEntries(keys.map(k => [k,text(o?.[k])]));
  const attributes = ['nameCh','nameEn','weight','declaredValue','exportDeclaredValue','material','purpose',
    'hsCode','inHsCode','mid','cpscTemplateId','cpscTemplateName','mpid','nspid','spid','eudrCode','eudrRef',
    'isBattery','isAneroidMarkup','isSpecialGoods'];
  function form(cf) {
    const values = pick(cf, attributes);
    for (const key of ['isBattery','isAneroidMarkup','isSpecialGoods']) values[key] ||= yes(cf?.[key]) ? '1' : '0';
    values.exportDeclaredValue ||= '0';
    return values;
  }
  function detail(d) {
    const o = d?.parentOrder;
    if (!o || text(o.idStr || o.id) !== packageId) throw Error('详情与所选包裹不符，请刷新列表');
    const a = d.address || o.dxmPackageAddr;
    const keys = ['contactPerson','phoneNumber','mobile','email','companyName','taxNumber','country',
      'province','city','district','zip','detailAddress','address2','apartmentNumber','shortAddress'];
    const address = pick(a, keys);
    address.email = text(d.buyerEmail) || address.email;
    const complete = !!a && (a.id == null || text(a.idStr || a.id) === packageId) && !yes(a.hasAsterisk)
      && keys.every(k => ((k === 'email' && typeof d.buyerEmail === 'string') || Object.hasOwn(a,k))
        && (a[k] == null || ['number','string'].includes(typeof a[k])));
    const orders = [o,...array(o.subOrderList),...array(d.subOrderList)];
    const owners = new Map();
    const byPackage = new Map();
    for (const order of orders) {
      const id=text(order.idStr || order.id);
      if (byPackage.has(id)) continue;
      byPackage.set(id,order);
      for (const p of array(order.productList).length ? order.productList : array(order.cancelProductList)) {
        const pid=text(p.idStr || p.id);
        if (pid) owners.set(pid,order);
      }
    }
    const source = array(d.productList).length ? d.productList : [...byPackage.values()]
      .flatMap(x => array(x.productList).length ? x.productList : array(x.cancelProductList));
    const goods = source.map(p => {
      const owner = owners.get(text(p.idStr || p.id)) || byPackage.get(text(p.childId)) || byPackage.get(text(p.dxmOrderId)) || byPackage.get(text(p.orderId));
      const cf = p.customsForm;
      return { id:text(p.idStr || p.id), source:text(owner?.idStr || owner?.id), orderId:text(owner?.orderId),
        sku:text(p.productSku || cf?.sku || p.sku),
        subSku:text(p.productSubSku ?? cf?.subSku), displaySku:text(p.displaySku || p.productDisplaySku || cf?.displaySku || p.productSku),
        name:text(p.productName || p.pname), quantity:text(p.quantity ?? p.productCount),
        price:text(p.price ?? p.priceStr), unit:text(p.currency || o.orderUnit), form:form(cf),
        attrs:array(p.attrList).map(a => [text(a.pName),text(a.pValue)].filter(Boolean).join('：')).filter(Boolean),
        image:text(p.productImg || p.oriProductImg).replace(/^\/\//,'https://'),
        original:text(p.oriProductImg || p.productImg).replace(/^\/\//,'https://') };
    });
    const pack = d.packCf;
    const manual = pack && typeof pack === 'object' ? {...form(pack),declaredCurr:text(pack.declaredCurr ?? pack.quantity) || '1'} : null;
    return {
      ...pick(o,['orderId','orderState','packageNumber','orderAmount','orderUnit','buyerName','buyerAccount','shopId',
        'buyerSelectProvider','agentProviderName','trackingNumber','newTrackingNumber','agentTrackNum',
        'logisticFee','logisticFeeErr','applyTrackNumStatus','commitPlatformStatus']),
      orderAmount:text(d.totalPrice ?? o.orderAmount),
      platform:text(o.shopPlatform || o.platform || d.platform), shop:text(d.wishShop?.name),
      provider:text(d.apAuth?.providerName), agent:text(d.agent?.agentName), address, complete,
      submitted:!!(Number(o.commitPlatformTime) || text(o.commitPlatformTimeStr).trim().replace(/^(0|--?)$/,'')),
      voided:yes(o.isVoided), removed:yes(o.isRemoved),
      progress:[!!Number(o.approvedTime),!!Number(o.processedTime),o.applyTrackNumStatus === 'success' || !!o.trackingNumber,
        yes(o.isPrintPl),yes(o.isPrintMd),!!Number(o.shippedTime) || o.orderState === 'shipped'],
      goods, manual, manualActive:pack?.isUsed != null ? yes(pack.isUsed) : yes(d.isCustom) || !!manual,
    };
  }
  try {
    if (!/^[1-9]\d{0,31}$/.test(packageId)) throw Error('包裹编号无效');
    let url, body;
    if (action === 'detail') {
      url = '/api/package/detail.json';
      body = new URLSearchParams({packageId,history:''});
    } else if (action === 'templates') {
      url = '/api/package/getDefaultCFList.json';
    } else {
      const product = action === 'product';
      if (!product && action !== 'manual' && action !== 'cancel') throw Error('未知报关操作');
      url = '/api/customsForm/' + (product ? 'updateCustomForm' : action === 'manual' ? 'updatePackCustomForm' : 'updatePackCfUsed') + '.json';
      body = new URLSearchParams({orderId:packageId});
      if (action !== 'cancel') {
        const keys = product ? ['sku','subSku','displaySku','isAddProduct',...attributes] : [...attributes,'declaredCurr'];
        if (keys.some(k => typeof fields[k] !== 'string') ||
          (product && (!fields.sku || !['0','1'].includes(fields.isAddProduct))) ||
          (!product && !/^[1-9]\d*$/.test(fields.declaredCurr)) ||
          !fields.nameCh.trim() || !fields.nameEn.trim() || !['0','1','2'].includes(fields.isBattery)
          || !['0','1'].includes(fields.isAneroidMarkup) || !['0','1'].includes(fields.isSpecialGoods)
          || ['weight','declaredValue','exportDeclaredValue'].some(k => !/^\d+(\.\d+)?$/.test(fields[k]) || !Number.isFinite(Number(fields[k])))
          || Number(fields.weight) <= 0 || Number(fields.declaredValue) <= 0) throw Error('请检查报关信息');
        for (const k of keys) body.append(k,fields[k]);
      }
    }
    const response = await fetch(url, {method:body ? 'POST' : 'GET', body, credentials:'include', cache:'no-store',
      redirect:'manual', signal:controller.signal, headers:{Accept:'application/json','X-Requested-With':'XMLHttpRequest'}});
    if (response.type === 'opaqueredirect' || response.status === 401) throw Error('请重新登录该店小秘账号');
    if (!response.ok) throw Error('请求失败 HTTP ' + response.status);
    const json = JSON.parse(await response.text(), (_, v, ctx) =>
      typeof v === 'number' && Number.isInteger(v) && !Number.isSafeInteger(v) && ctx?.source ? ctx.source : v);
    if (String(json?.code) !== '0' || (json.data?.code != null && String(json.data.code) !== '0'))
      throw Error(text(json?.data?.msg || json?.msg) || '店小秘未确认操作');
    if (action === 'detail') result.detail = detail(json.data);
    else if (action === 'templates') {
      if (!Array.isArray(json.data)) throw Error('未读取到报关模板');
      result.templates = json.data.map(t => ({ name:text(t.cfName || t.nameCh), form:form(t) }));
    } else result.saved = true;
  } catch (e) {
    result.error = e instanceof SyntaxError || controller.signal.aborted ? '未收到有效响应，请核对订单' :
      String(e?.message || '操作未确认，请重新核对').slice(0,200);
  } finally { clearTimeout(timer); }
  await window.__TAURI__.event.emitTo('main', 'dxm-orders-' + requestId, result);
})();
