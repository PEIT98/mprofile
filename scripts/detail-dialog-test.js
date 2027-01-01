import {testSources} from './source-dialog-test.js'
import {testPrintDialog} from './print-dialog-test.js'
import React from 'react'
import {createRoot} from 'react-dom/client'
import {OrderDetail} from '../src/components/OrderDetail'
import {contactLabels} from '../src/lib/batchContacts'
const address=Object.fromEntries(Object.keys(contactLabels).map(k=>[k,'']))
Object.assign(address,{contactPerson:'Test',country:'GB',city:'Old',detailAddress:'Road'})
const root=createRoot(document.querySelector('main'))
const pause=()=>new Promise(r=>setTimeout(r,20))
const el=s=>document.querySelector(s)
const wait=async(s)=>{for(let i=0;i<60;i++){if(el(s))return el(s);await pause()}throw Error(s)}
const edit=(i,text)=>{
  const field=document.querySelectorAll('.detail-fields input')[i]
  field.focus()
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,text)
  field.dispatchEvent(new Event('input',{bubbles:true}))
  field.blur()
}
const run=async()=>{
  let state='approved',closed=false,fail=false,active=false,overlap=false
  const calls=[], shipments=[], updates=[], numberUpdates=[]
  let packageNumber='XM',generation=0,shopId='7'
  const products=['11','12','13'].map((packageId,i)=>({packageId,child:i>0,orderId:i===2?'B':'A',
    subNumber:'XM'+i,productRowId:'P'+i,sku:'same',quantity:'1',price:'10',unit:'USD',attrs:[]}))
  const goods=[2,1].map(i=>({id:'P'+i,sku:'same',source:products[i].packageId,quantity:'1',
    form:{nameCh:'item'+i,weight:'10',declaredValue:'2'}}))
  window.mockRequest=async(profile,command,args)=>{
    if(args.action==='detail') return {packageId:'11',detail:{packageNumber,shopId,trackingNumber:packageNumber==='XM'?'':'NEW',orderState:state,
      orderAmount:'12',orderUnit:'USD',address,complete:true,goods,commitPlatformStatus:state==='shipped'?'success':'uncommit',progress:[true,false,false,true,false]}}
    if(command==='list_dianxiaomi_providers')return {providers:[{agent:'Test',id:'900',name:'Fast'}]}
    if(command==='transition_dianxiaomi_packages'||command==='edit_dianxiaomi_order_data'){
      shipments.push(args)
      await pause()
      return args.edit ? {saved:true,trackNum:'NEW'} : {success:1,failed:0,unknown:0}
    }
    if(active)overlap=true
    active=true
    calls.push(args)
    await pause()
    active=false
    if(fail)throw Error('denied')
    return {results:[{number:packageNumber,saved:true}]}
  }
  const open=async(expected='dialog[open] .detail-fields')=>{
    closed=false
    root.render(React.createElement(OrderDetail,{key:++generation,profile:{browser:'edge',id:'test'},
      row:{number:'XM',packageId:'11',hasParent:true,shopId:'7',state,childCount:2,products},product:i=>React.createElement('input',{'data-index':i}),acquire:async()=>()=>{},countries:[],
      applied:()=>{},logisticsSaved:(key,id,value)=>(value.number ? numberUpdates : updates).push({key,id,...value}),close:()=>{closed=true}}))
    await pause()
    await wait(expected)
  }
  const close=async()=>{
    el('.detail-footer button').click()
    for(let i=0;i<50&&!closed;i++)await pause()
    if(!closed||active)throw Error('close')
  }
  await open()
  const rows=[...document.querySelectorAll('.detail-product')]
  if(rows.length!==3 || rows.map(r=>r.querySelector('.detail-order').textContent).join(',')!=='A,A,B'
    || rows.some((r,i)=>r.querySelector('input').dataset.index!==String(i))
    || rows[0].textContent.includes('item') || !rows[1].textContent.includes('item1')
    || !rows[2].textContent.includes('item2'))throw Error('merged lines')
  edit(1,'111')
  edit(2,'222')
  el('.detail-tabs button:last-child').click()
  await close()
  if(overlap||calls.length!==2||calls[0].orderState!=='approved'||calls[0].items[0].contact.mobile||
    calls[1].items[0].contact.mobile!=='222')throw Error('snapshots')
  state='allocated_has'
  await open()
  fail=true
  edit(1,'333')
  el('.detail-footer button').click()
  await wait('[role=alert] button')
  if(closed||calls[2].orderState!=='single')throw Error('single')
  fail=false
  el('[role=alert] button').click()
  await close()
  if(calls.length!==4)throw Error('retry')
  for (const next of ['paid','approved','processed','shipped']){
    state=next
    await open()
    if(el('.detail-steps').children.length!==5||el('.detail-steps').textContent.includes('已打拣货单'))throw Error('steps')
    el('.detail-tabs button:last-child').click()
    const toggle=await wait('.detail-provider .provider-toggle')
    toggle.click()
    const channel=await wait('.detail-provider .provider-list button')
    channel.click()
    const submit=await wait('.detail-provider .solid:enabled')
    const saveOnly=state==='approved'||state==='paid'
    const expected=saveOnly?'保存':state==='shipped'?'变更并提交':'变更并申请单号'
    if(submit.textContent!==expected || shipments.length!==updates.length)throw Error('mode')
    submit.click()
    submit.click()
    await wait('.detail-provider [data-success=true]')
    const data=shipments.at(-1), update=updates.at(-1)
    if(shipments.length!==updates.length||update.key!=='edge:test'||update.id!=='11'||update.authId!=='900'||
      update.shipping!=='Fast'||(saveOnly ? update.tracking!==undefined : update.tracking!=='NEW'))throw Error('update')
    if(saveOnly){
      if(data.action!=='saveProvider'||data.provider.orderState!==state||data.provider.saveType!=='0'||
        data.provider.authId!=='900'||data.packageIds.join()!=='11')throw Error('save')
    }else if(data.edit.packageId!=='11'||data.edit.authId!=='900'||data.edit.committed!==(state==='shipped'))throw Error('reapply')
    await close()
    if(!saveOnly){
      const before=shipments.length
      packageNumber='XMC'+before
      await open()
      const sync=numberUpdates.at(-1)
      if(!el('.detail-title b').textContent.includes(packageNumber) || sync?.number!==packageNumber ||
         sync.key!=='edge:test' || sync.id!=='11')throw Error('package renumber')
      el('.detail-tabs button:last-child').click()
      const info=await wait('.detail-logistics')
      if(!info.textContent.includes('NEW') || shipments.length!==before)throw Error('reopen tracking')
      await close()
      packageNumber='XM'
    }
  }
  shopId='8'
  packageNumber='XMOTHER'
  await open('dialog[open] [role=alert]')
  if(el('.detail-fields') || !el('[role=alert]').textContent.includes('店铺') || numberUpdates.length!==2)throw Error('shop guard')
  if(shipments.length!==4)throw Error('duplicate')
  await testPrintDialog(root,wait,pause)
  await testSources(root,wait,pause)
  document.body.dataset.check='pass'
}
run().catch(e=>document.body.dataset.check=e.message)
