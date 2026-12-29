// One profile and one raw order state per request. Every field has the same row order.
(async () => {
  if (location.origin !== 'https://www.dianxiaomi.com') return;
  const { accountKey, requestId, orderState, items } = __MPROFILE_QUERY__;
  const result = { accountKey };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const body = new URLSearchParams();
    const single = orderState === 'single';
    const email = orderState === 'email';
    if ((email || single) && items.length !== 1) throw Error('Expected one package');
    if (email) {
      body.append('packageId', items[0].id);
      body.append('buyerEmail', items[0].contact.email);
    } else if (single) {
      const { id, contact: c } = items[0];
      const fields = {
        packageId: id, zip: c.zip, phone: c.phoneNumber, country: c.country,
        province: c.province, city: c.city, contact: c.contactPerson, mobile: c.mobile,
        detailAddr: c.detailAddress, address2: c.address2, companyName: c.companyName,
        apartmentNumber: c.apartmentNumber, taxNumber: c.taxNumber,
        district: c.district, shortAddress: c.shortAddress,
      };
      for (const [name, value] of Object.entries(fields)) body.append(name, value);
    } else {
      if (!['paid', 'approved'].includes(orderState)) throw Error('Invalid batch state');
      for (const item of items) body.append('orderIds', item.id);
      const columns = {
        detailAddresses: 'detailAddress', contactPersons: 'contactPerson', address2s: 'address2',
        cities: 'city', provinces: 'province', countries: 'country', zips: 'zip',
        phoneNumbers: 'phoneNumber', mobiles: 'mobile', taxNumber: 'taxNumber',
        apartmentNumber: 'apartmentNumber', companyName: 'companyName', emails: 'email',
        orderState: null, districts: 'district', shortAddresses: 'shortAddress',
      };
      for (const [name, field] of Object.entries(columns)) {
        if (!field) body.append(name, orderState);
        else for (const item of items) body.append(name, item.contact[field]);
      }
    }
    const endpoint = email ? '/api/package/updateBuyerEmail.json'
      : single ? '/api/dxmPackageAddr/update.json' : '/api/order/batchUpdateContactMsg.json';
    const response = await fetch(endpoint, {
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
      const json = await response.json();
      const data = json?.data;
      if (single || email) {
        const saved = String(json?.code) === '0';
        result.results = [{ number: items[0].number, saved,
          message: saved ? '' : String(json?.msg || '未确认保存，请重新查询核对').slice(0, 180) }];
      } else if (String(json?.code) !== '0' || !Array.isArray(data?.successList) || !Array.isArray(data?.failList)) {
        result.error = String(json?.msg || '店小秘未确认保存，请重新查询核对').slice(0, 180);
      } else {
        const ok = new Set(data.successList.map(x => String(x.id)));
        const errors = new Map(data.failList.map(x => [String(x.id), String(x.msg || '保存失败').slice(0, 180)]));
        result.results = items.map(({ number }) => {
          const saved = ok.has(number) && !errors.has(number);
          return { number, saved, message: saved ? '' : errors.get(number) || '结果未确认，请重新查询核对' };
        });
      }
    }
  } catch {
    result.error = '未收到保存确认，请重新查询核对';
  } finally { clearTimeout(timer); }
  await window.__TAURI__.event.emitTo('main', 'dxm-orders-' + requestId, result);
})();
