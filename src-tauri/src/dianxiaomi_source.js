(async()=>{
  if(location.origin!=='https://www.dianxiaomi.com') return;
  const {accountKey,requestId,source}=__MPROFILE_QUERY__;
  const {orderProductId,platform,change}=source;
  const result={accountKey,orderProductId};
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),26000);
  const validId=value=>typeof value==='string' && /^[1-9]\d{0,31}$/.test(value) ? value :
    Number.isSafeInteger(value) && value>0 ? String(value) : '';
  async function api(path,params){
    const response=await fetch(path,{method:params?'POST':'GET',credentials:'include',cache:'no-store',redirect:'manual',
      headers:{Accept:'application/json','X-Requested-With':'XMLHttpRequest'},signal:controller.signal,
      body:params?new URLSearchParams(params):undefined});
    if(!response.ok) throw Error('商品来源请求失败，请确认店小秘登录状态');
    const json=JSON.parse(await response.text(),(_,v,ctx)=>
      typeof v==='number' && Number.isInteger(v) && !Number.isSafeInteger(v) && ctx?.source ? ctx.source : v);
    if(!['0','200'].includes(String(json?.code)) || (json.data?.code!=null && String(json.data.code)!=='0')){
      const error=Error(String(json?.data?.msg||json?.msg||'来源操作未确认').slice(0,160));
      error.missingProduct=/配对商品(?:不存在|ID不能为空)/i.test(error.message);
      throw error;
    }
    return json.data;
  }

  async function readSource(){
    const owner=validId(source.owner)||validId((await api('/api/userIn.json'))?.puid);
    if(!owner)throw Error('无法确认店小秘账号，请刷新订单后重试');
    // Only the warehouse product ID persists. Keep simultaneous lookups in this webview.
    const key='mprofile.warehouseProduct.v1.'+accountKey+'.'+owner;
    const slots=window.__mprofileWarehouseSlots??=new Map();
    let slot=slots.get(key);
    if(!slot){
      slot={id:''};
      try{slot.id=validId(localStorage.getItem(key));}catch{}
      slots.set(key,slot);
    }
    function store(id){
      slot.id=id;
      try{if(id)localStorage.setItem(key,id);else localStorage.removeItem(key);}catch{}
    }
    async function discover(excluded){
      const data=await api('/api/dxmCommodityProduct/index.json',{id:''});
      for(const group of data?.page?.list||[]){
        for(const product of group?.dxmCommodityProductList||[]){
          if(!product || Number(product.isDel??0)!==0)continue;
          if(product.puid!=null && validId(product.puid)!==owner)continue;
          const id=validId(product.idStr)||validId(product.id);
          if(id && id!==excluded){store(id);return id;}
        }
      }
      throw Error('当前账号没有可用的仓库商品，请在店小秘添加商品后重试');
    }
    function resolveId(excluded=''){
      if(slot.id)return slot.id;
      return slot.pending??=discover(excluded).finally(()=>{delete slot.pending;});
    }
    let goodsId=await resolveId();
    for(let attempt=0;;attempt++){
      try{
        return await api('/api/order/getProductAndGoodsSourceUrl.json',{orderProductId,goodsId,platform});
      }catch(e){
        if(!e.missingProduct)throw e;
        // Another request may already have replaced the rejected ID.
        if(slot.id===goodsId)store('');
        if(attempt>0)throw e;
        goodsId=await resolveId(goodsId);
      }
    }
  }
  try{
    if(change){
      await api('/api/comm/updateAllSourceUrl.json',{id:change.id,sourceUrl:change.sourceUrl,platform});
      result.saved=true;
      result.id=change.id;
      result.raw=change.sourceUrl;
    }else{
      const data=await readSource();
      const id=validId(data?.platformProductIdStr)||validId(data?.platformProductId);
      if(!id)throw Error('未取得平台产品 ID，请先在店小秘同步该商品后重试');
      const raw=data.productSourceUrl??'';
      if(typeof raw!=='string') throw Error('来源格式异常，请先在店小秘核对');
      result.id=id;
      result.raw=raw;
    }
  }catch(e){
    result.error=e.name==='AbortError'||e.name==='SyntaxError'?'未能确认来源，请重新读取核对':String(e.message||'来源操作失败').slice(0,200);
  }finally{clearTimeout(timer);}
  await window.__TAURI__.event.emitTo('main','dxm-orders-'+requestId,result);
})();
