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
  const calls=[]
  const products=['11','12','13'].map((packageId,i)=>({packageId,child:i>0,orderId:i===2?'B':'A',
    subNumber:'XM'+i,productRowId:'P'+i,sku:'same',quantity:'1',price:'10',unit:'USD',attrs:[]}))
  const goods=[2,1].map(i=>({id:'P'+i,sku:'same',source:products[i].packageId,quantity:'1',
    form:{nameCh:'item'+i,weight:'10',declaredValue:'2'}}))
  window.mockRequest=async(profile,command,args)=>{
    if(args.action==='detail') return {packageId:'11',detail:{packageNumber:'XM',orderState:state,
      orderAmount:'12',orderUnit:'USD',address,complete:true,goods,commitPlatformStatus:'',progress:[]}}
    if(active)overlap=true
    active=true
    calls.push(args)
    await pause()
    active=false
    if(fail)throw Error('denied')
    return {results:[{number:'XM',saved:true}]}
  }
  const open=async()=>{
    closed=false
    root.render(React.createElement(OrderDetail,{key:state,profile:{browser:'edge',id:'test'},
      row:{number:'XM',packageId:'11',state,childCount:2,products},product:i=>React.createElement('input',{'data-index':i}),acquire:async()=>()=>{},countries:[],
      applied:()=>{},close:()=>{closed=true}}))
    await pause()
    await wait('dialog[open] .detail-fields')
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
  document.body.dataset.check='pass'
}
run().catch(e=>document.body.dataset.check=e.message)
