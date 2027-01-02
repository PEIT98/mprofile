import {FreightTabs} from '../src/components/FreightTabs'
function Workspace(){
  const [page,select]=React.useState('freight')
  return React.createElement(React.Fragment,null,
    React.createElement('header',null,React.createElement(FreightTabs,{current:page,select})),
    React.createElement(Freight,{calculator:page==='calculator'}))
}
import React from 'react'
import {createRoot} from 'react-dom/client'
import {Freight} from '../src/components/Freight'
import {replaceLocal,commit,revised,loadCompanies,loadDefaults,loadZones,loadQuotes} from '../src/lib/freight/storage'

async function run(){
  const root=createRoot(document.querySelector('main'))
  window.confirm=()=>true
  const find=s=>document.querySelector(s)
  async function wait(selector){
    for(let i=0;i<400;i++){
      const el=find(selector)
      if(el)return el
      if(find('[role=alert]'))throw Error(find('[role=alert]').textContent)
      await new Promise(r=>setTimeout(r,25))
    }
    throw Error('missing '+selector)
  }
  const setInput=(selector,value)=>{
    const el=find(selector)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value)
    el.dispatchEvent(new Event('input',{bubbles:true}))
  }
  root.render(React.createElement(Workspace))
  if(location.search==='?manual'){
    await wait('input[type=file]:enabled')
    const click=async name=>{
      const btn=[...document.querySelectorAll('button')].find(el=>el.textContent===name)
      if(!btn||btn.disabled)throw Error('disabled '+name)
      btn.click()
      await new Promise(resolve=>setTimeout(resolve,60))
    }
    const fill=async(selector,v)=>{
      await wait(selector)
      setInput(selector,v)
      await new Promise(resolve=>setTimeout(resolve,25))
    }
    await click('新建物流商')
    await fill('.fr-company input','样例快运')
    await click('保存并建表')
    await fill('.fr-manual-meta input','普货快线')
    const place=await wait('[aria-label="第 1 行国家"]')
    if(place.hasAttribute('list'))throw Error('native country suggestions are active')
    place.focus()
    await fill('[aria-label="第 1 行国家"]','GB')
    const suggestion=await wait('.fr-manual .fr-options [role=option]')
    if(suggestion.querySelector('strong').textContent!=='GB'||!suggestion.textContent.includes('英国'))throw Error('country results')
    if(suggestion.getBoundingClientRect().top<place.getBoundingClientRect().bottom)throw Error('country list not below input')
    suggestion.click()
    await new Promise(resolve=>setTimeout(resolve,40))
    if(place.value!=='英国')throw Error('country code was not resolved')
    await fill('[aria-label="第 1 行结束重量"]','500')
    await fill('[aria-label="第 1 行公斤价"]','80')
    await fill('[aria-label="第 1 行每票费"]','15')
    await click('报价计算')
    await wait('.fr-calc')
    await click('运费管理')
    if(find('[aria-label="第 1 行每票费"]').value!=='15')throw Error('lost manual draft')
    await click('下一段')
    await fill('[aria-label="第 2 行结束重量"]','2000')
    await fill('[aria-label="第 2 行公斤价"]','65')
    await fill('[aria-label="第 2 行每票费"]','18')
    await click('保存报价表')
    await wait('.fr-grid')
    await click('编辑表格')
    await fill('[aria-label="第 2 行每票费"]','19')
    await click('保存报价表')
    await wait('.fr-grid')
    const c=(await loadQuotes()).find(s=>s.active.manual)?.active
    if((await loadCompanies())[0]!=='样例快运'||c?.carrier!=='样例快运'||c.rates[1]?.fromG!==501||
      c.rates[1]?.fee!==19)throw Error('manual table persistence')
    let schema,stored
    window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
      if(cmd==='vika_credentials'){stored=args.token;return true}
      if(cmd!=='vika_request'||args.token!=='sample-key')throw Error('transient key missing')
      if(args.action==='spaces')return {spaces:[{id:'spcSample',name:'测试'}]}
      if(args.action==='nodes')return {nodes:[]}
      if(args.action==='create'){schema=args.payload.fields;return {id:'dstSample'}}
      if(args.action==='fields')return {fields:schema}
      if(args.action==='list')return {total:0,records:[]}
      throw Error('unexpected action')
    }}
    await click('连接维格表')
    await fill('.fr-sync input[type=password]','Bearer sample-key')
    await click('连接并同步')
    await wait('.fr-sync-now:enabled')
    if(stored!=='sample-key'||JSON.stringify(localStorage).includes('sample-key'))throw Error('credential persistence')
    document.body.dataset.check='pass'
    return
  }
  if(location.search==='?reopen'){
    await wait('.fr-item')
    const items=await loadQuotes()
    const edited=items.find(x=>x.active.code==='sheet4')?.active.rates[1]
    if(edited?.adjusted!==19.5||edited?.adjustedFee!==0)throw Error('lost manual prices on restart')
    Array.from(document.querySelectorAll('header button')).find(b=>b.textContent==='报价计算').click()
    await wait('.fr-calc')
    const defaultsOk=()=>find('[aria-label="汇率"]').value==='7'&&find('[aria-label="利润百分比"]').value==='20'
    if(!defaultsOk())throw Error('defaults not restored on restart')
    setInput('[aria-label="包裹重量"]','501')
    await wait('.fr-offer:nth-child(3)')
    const [a,b,c]=Array.from(document.querySelectorAll('.fr-offer')).map(el=>el.getBoundingClientRect())
    if(a.top!==b.top||b.left<=a.left||a.left!==c.left||c.top<=a.top)throw Error('expected two quotes per row')
    if(find('.fr-shipping').textContent!=='¥9.77')throw Error('adjusted price not used')
    Array.from(document.querySelectorAll('.fr-calc button')).find(el=>el.textContent==='重置').click()
    await new Promise(resolve=>setTimeout(resolve,50))
    if(!defaultsOk()||find('[aria-label="包裹重量"]').value)throw Error('reset did not preserve defaults')
    setInput('[aria-label="利润百分比"]','')
    await new Promise(resolve=>setTimeout(resolve,50))
    const cleared=await loadDefaults()
    if(cleared.margin!==''||cleared.exchange!=='7')throw Error('manual clear did not persist')
    const zones=await loadZones()
    const newDefaults={exchange:'6.91',margin:'0'}
    const updated=[{...items[0].active,version:'downloaded'}]
    let blocked=false
    try{await replaceLocal(updated,[],newDefaults,items.slice(0,1),zones,cleared)}catch{blocked=true}
    if(!blocked||(await loadQuotes()).length!==3)throw Error('stale replacement accepted')
    await replaceLocal(updated,[],newDefaults,items,zones,cleared)
    const synced=await loadQuotes(),fx=await loadDefaults()
    if(synced.length!==1||synced[0].active.version!=='downloaded'||(await loadZones()).length||
       fx.exchange!=='6.91'||fx.margin!=='0')throw Error('incomplete snapshot')
    document.body.dataset.check='pass'
    return
  }
  const upload=await wait('input[type=file]:enabled')
  const data=new DataTransfer()
  data.items.add(new File([Uint8Array.from(atob(window.mockBook),c=>c.charCodeAt(0))],'mock.xlsx'))
  upload.files=data.files
  upload.dispatchEvent(new Event('change',{bubbles:true}))
  const first=await wait('.fr-item input')
  if(first.checked||document.querySelectorAll('.fr-item').length!==2)throw Error('selection defaults')
  first.click()
  ;(await wait('.fr-import .fr-primary:enabled')).click()
  const row=await wait('tbody input')
  const initial=await loadQuotes()
  if((await loadZones()).length!==1)throw Error('postal persistence')
  if(initial.length!==1||initial[0].active.code!=='sheet4')throw Error('unselected rates imported')
  row.click()
  const value=await wait('.fr-bulk input')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(value,'2')
  value.dispatchEvent(new Event('input',{bubbles:true}))
  ;(await wait('.fr-bulk button:enabled')).click()
  await wait('.fr-table del')
  const [changed]=await loadQuotes()
  if(changed.active.rates[0].adjusted!==22||changed.active.rates[1].adjusted!=null||changed.previous.rates[0].price!==20)
    throw Error('incorrect adjustment')
  root.render(null)
  await new Promise(r=>setTimeout(r,40))
  root.render(React.createElement(Workspace))
  await wait('.fr-table del')
  if(!find('tbody').textContent.includes('1–500 g')||!find('tbody').textContent.includes('ITALY'))throw Error('country or band')
  find('[aria-label="渠道货物标签"]').click()
  const panel=await wait('.fr-tag-panel')
  Array.from(panel.querySelectorAll('button')).find(el=>el.textContent==='服装').click()
  await wait('.fr-tag-panel button[aria-pressed=true]')
  setInput('[aria-label="自定义标签"]','测试专线')
  ;(await wait('.fr-tag-panel .fr-primary:enabled')).click()
  await wait('.fr-item .fr-tag[data-tag="测试专线"]')
  await wait('.fr-item .fr-tag[data-tag="服装"]')
  const saved=await loadQuotes()
  if(saved[0].active.labels.join(',')!=='服装,测试专线')throw Error('custom labels')
  Array.from(document.querySelectorAll('header button')).find(b=>b.textContent==='报价计算').click()
  await wait('.fr-calc')
  setInput('[aria-label="目的地"]','IT')
  find('[aria-label="目的地"]').focus()
  ;(await wait('[role=option]')).click()
  await new Promise(resolve=>setTimeout(resolve,40))
  if(find('[aria-label="目的地"]').value!=='意大利')throw Error('country dropdown')
  setInput('[aria-label="包裹重量"]','500')
  if((await wait('.fr-shipping')).textContent!=='¥17.00'||find('.fr-total'))throw Error('adjusted price at 500g')
  setInput('[aria-label="进货价"]','20.55')
  if((await wait('.fr-total')).textContent!=='¥37.55')throw Error('purchase')
  setInput('[aria-label="包裹重量"]','501')
  await new Promise(resolve=>setTimeout(resolve,50))
  if(find('.fr-shipping')?.textContent!=='¥17.52')throw Error('next band')
  setInput('[aria-label="进货价"]','52.48')
  setInput('[aria-label="汇率"]','7')
  setInput('[aria-label="利润百分比"]','20')
  if((await wait('.fr-sale')).textContent!=='12.00'||find('.fr-profit').textContent!=='2.00'||find('.fr-total').textContent!=='10.00')throw Error('exchange and profit')
  if(find('.fr-kg').textContent!=='¥21'||find('.fr-ticket').textContent!=='¥7')throw Error('price breakdown')
  const pause=()=>new Promise(resolve=>setTimeout(resolve,50))
  const done=async()=>{
    for(let i=0;i<100;i++){
      await pause()
      if(find('[role=alert]'))throw Error(find('[role=alert]').textContent)
      if(!find('dialog[open]')&&!find('input[type=file]').disabled)return
    }
    throw Error('manual edit timed out')
  }
  Array.from(document.querySelectorAll('header button')).find(b=>b.textContent==='运费管理').click()
  const kg='.fr-price[aria-label="第 5 行公斤价"]'
  const fee='.fr-price[aria-label="第 5 行每票费"]'
  await wait('fieldset:not([hidden]) .fr-grid '+kg)
  if(find(kg).value!=='21'||find(fee).value!=='7')throw Error('management price sync')
  find(kg).focus()
  setInput(kg,'19.5')
  await pause()
  find(fee).focus()
  setInput(fee,'0')
  await pause()
  find(fee).dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Enter'}))
  await done()
  const [edited]=await loadQuotes()
  const [one,two]=edited.active.rates
  if(one.adjusted!==22||two.adjusted!==19.5||two.adjustedFee!==0||two.price!==21||two.fee!==7)throw Error('editing across columns lost an edit')
  find(kg).focus()
  setInput(kg,'123')
  await pause()
  find(kg).dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Escape'}))
  await pause()
  find(kg).blur()
  await done()
  if(find(kg).value!=='19.5'||(await loadQuotes())[0].active.version!==edited.active.version)throw Error('cancelled edit was saved')
  const restored=await loadDefaults()
  if(restored.exchange!=='7'||restored.margin!=='20')throw Error('quote defaults were not written')
  const copies=['B','C'].map(id=>revised({...edited.active,code:id,key:id,name:'样例'+id,
    rates:edited.active.rates.map(r=>({...r,adjusted:100}))},'mock.xlsx'))
  await commit(copies,[edited])
  document.body.dataset.check='pass'
}
run().catch(e=>document.body.dataset.check=e.message).finally(()=>fetch('/done'))
