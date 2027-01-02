import React from 'react'
import {createRoot} from 'react-dom/client'
import {Freight} from '../src/components/Freight'
import {loadQuotes} from '../src/lib/freight/storage'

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
  ;(await wait('.fr-import button:enabled')).click()
  const row=await wait('tbody input')
  const initial=await loadQuotes()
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
  document.body.dataset.check='pass'
}
run().catch(e=>document.body.dataset.check=e.message).finally(()=>fetch('/done'))
