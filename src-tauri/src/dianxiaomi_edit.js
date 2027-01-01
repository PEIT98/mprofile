// One profile, one group mutation or one package. Never retry a write on timeout.
(async () => {
  if (location.origin !== 'https://www.dianxiaomi.com') return;
  const { accountKey, requestId, edit } = __MPROFILE_QUERY__;
  const result = { accountKey };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 31000);
  let step = '操作';
  async function post(path, fields) {
    const response = await fetch(path, {
      method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'manual',
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: new URLSearchParams(fields), signal: controller.signal,
    });
    if (response.type === 'opaqueredirect' || response.status === 401) throw Error('请重新登录店小秘');
    if (!response.ok) throw Error('HTTP ' + response.status + '，请核对结果');
    const json = await response.json();
    if (String(json?.code) !== '0' || (json.data?.code != null && String(json.data.code) !== '0')) {
      throw Error(String(json?.data?.msg || json?.msg || '操作失败').slice(0, 200));
    }
    return json.data;
  }
  try {
    if (edit.kind === 'reapply') {
      const { packageId, authId, committed } = edit;
      step = '读取包裹详情';
      await post('/api/package/showPackaegDetail.json', { packageId });
      step = '申请新单号';
      const data = await post('/api/order/reApply.json', {
        packageId, authId, n: committed ? '0' : '1', expressId: '-1', isBattery: '0',
      });
      const trackNum = String(data?.trackNum || '').trim();
      if (!trackNum) throw Error(data?.msg || '未获取到新单号');
      if (committed === true) {
        step = '已申请 ' + trackNum + '，回写并提交';
        await post('/api/package/updateTrackNum.json', {
          packageId, authId, trackNum, fCode: data.forwardOrderId || '', agentTrackNum: data.agentTrackNum || '', isCommit: '1',
        });
      }
      result.trackNum = trackNum;
    } else if (edit.kind === 'confirmLabel') {
      const { packageId, authId } = edit;
      step = '更新面单打印状态';
      const data = await post('/api/package/batchSetPrint.json?extralGroupItem=', {
        packageIds: packageId, type: '1', isPrint: '1', authId,
      });
      const ok = data?.successList, failures = data?.failList;
      if (!Array.isArray(failures) || failures.length || !Array.isArray(ok)
          || ok.length !== 1 || String(ok[0]?.id) !== packageId) {
        throw Error(failures?.[0]?.msg || '未确认当前包裹的打印状态，请刷新核对');
      }
      result.packageId = packageId;
    } else if (edit.kind === 'saveGroup') {
      step = '保存店铺组合';
      await post('/api/shopGroup/add.json', {
        id: edit.id, name: edit.name, shopIds: edit.shopIds.join(','), platform: '', type: '1',
      });
    } else if (edit.kind === 'deleteGroup') {
      step = '删除店铺组合';
      await post('/api/shopGroup/deleteById.json', { id: edit.id, type: '1' });
    } else throw Error('未知操作');
    result.saved = true;
  } catch (e) {
    result.error = step + '：' + (e.name === 'AbortError' ? '超时，请核对后再操作' : String(e.message).slice(0, 240));
  } finally { clearTimeout(timer); }
  await window.__TAURI__.event.emitTo('main', 'dxm-orders-' + requestId, result);
})();
