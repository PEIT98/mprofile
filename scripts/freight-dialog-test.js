import React from 'react'
import {createRoot} from 'react-dom/client'
import {Freight} from '../src/components/Freight'
import {loadZones,loadQuotes} from '../src/lib/freight/storage'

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
  root.render(React.createElement(Freight))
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
  root.render(React.createElement(Freight))
  await wait('.fr-table del')
  if(!find('tbody').textContent.includes('1–500 g')||!find('tbody').textContent.includes('ITALY'))throw Error('country or band')
  const setInput=(selector,value)=>{
    const el=find(selector)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value)
    el.dispatchEvent(new Event('input',{bubbles:true}))
  }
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
  document.body.dataset.check='pass'
}
run().catch(e=>document.body.dataset.check=e.message).finally(()=>fetch('/done'))
