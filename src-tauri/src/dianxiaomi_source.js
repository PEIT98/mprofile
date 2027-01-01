(async()=>{
  if(location.origin!=='https://www.dianxiaomi.com') return;
  const {accountKey,requestId,source}=__MPROFILE_QUERY__;
  const {orderProductId,goodsId,platform,change}=source;
  const result={accountKey,orderProductId};
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),26000);
  async function post(path,params){
    const response=await fetch(path,{method:'POST',credentials:'include',cache:'no-store',redirect:'manual',
      headers:{Accept:'application/json','X-Requested-With':'XMLHttpRequest'},signal:controller.signal,
      body:new URLSearchParams(params)});
    if(!response.ok) throw Error('商品来源请求失败，请确认店小秘登录状态');
    const json=JSON.parse(await response.text(),(_,v,ctx)=>
      typeof v==='number' && Number.isInteger(v) && !Number.isSafeInteger(v) && ctx?.source ? ctx.source : v);
    if(!['0','200'].includes(String(json?.code)) || (json.data?.code!=null && String(json.data.code)!=='0'))
      throw Error(String(json?.data?.msg||json?.msg||'来源操作未确认').slice(0,160));
    return json.data;
  }
  try{
    const data=await post('/api/order/getProductAndGoodsSourceUrl.json',{orderProductId,goodsId,platform});
    const rawId=data?.platformProductIdStr || data?.platformProductId;
    const id=String(rawId||'');
    if(!/^[1-9]\d{0,31}$/.test(id) || (typeof rawId==='number'&&!Number.isSafeInteger(rawId)))
      throw Error('未取得平台产品 ID，请先在店小秘同步该商品后重试');
    const raw=data.productSourceUrl??'';
    if(typeof raw!=='string') throw Error('来源格式异常，请先在店小秘核对');
    if(change){
      // Recheck the binding on the same account immediately before writing.
      if(change.id!==id || (change.previous!==raw && change.sourceUrl!==raw))
        throw Error('来源或商品已变化，请重新读取后再编辑');
      if(raw!==change.sourceUrl) await post('/api/comm/updateAllSourceUrl.json',{id,sourceUrl:change.sourceUrl,platform});
      result.saved=true;
    }
    result.id=id;
    result.raw=change?change.sourceUrl:raw;
  }catch(e){
    result.error=e.name==='AbortError'||e.name==='SyntaxError'?'未能确认来源，请重新读取核对':String(e.message||'来源操作失败').slice(0,200);
  }finally{clearTimeout(timer);}
  await window.__TAURI__.event.emitTo('main','dxm-orders-'+requestId,result);
})();
