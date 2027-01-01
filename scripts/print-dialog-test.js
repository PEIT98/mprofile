import { Orders } from '../src/components/Orders'
import { BatchLabels } from '../src/components/BatchLabels'
import React from 'react'
import { PackageActions, LabelMark } from '../src/components/PrintLabel'

export async function testPrintDialog(root,wait,pause) {
  const pending=new Set()
  let prints=0,updates=0,confirmed=0,failPrint=false
  const row={packageId:'11',number:'XM1',authId:'900',state:'shipped',tracking:'ABC',hasParent:true,applyTrackNumStatus:'success'}
  window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
    if(command!=='print_dianxiaomi_label'||args.packageId!=='11'||args.authId!=='900')throw Error('wrong print job')
    prints++
    if(failPrint)throw Error('printer offline')
    return 'Test Printer'
  }}
  window.mockRequest=async(profile,command,args)=>{
    if(command!=='edit_dianxiaomi_order_data'||args.edit.kind!=='confirmLabel'||args.edit.authId!=='900'||
      args.edit.packageId!=='11'||profile.id!=='test')throw Error('wrong confirmation')
    updates++
    await pause()
    if(updates===1) throw Error('not confirmed')
    return {saved:true,packageId:'11'}
  }
  const render=r=>root.render(React.createElement('article',null,
    React.createElement(LabelMark,{row:r}),
    React.createElement(PackageActions,{profile:{browser:'edge',id:'test'},row:r,pending,acquire:async()=>()=>{},
      onPrinted:(key,job)=>{
        if(key!=='edge:test'||job.packageId!==r.packageId)throw Error('account')
        confirmed++
        render({...r,isPrintMd:true,mdSignTimeStr:'2027-01-01 21:43'})
      },onShipped:()=>{throw Error('unexpected ship')}})))
  render(row)
  const print=await wait('article .label-operation > button:enabled')
  if(print.textContent!=='打印面单'||document.querySelector('article .label-operation').textContent.includes('发货'))throw Error('shipped actions')
  const mark=await wait('.label-mark')
  if(mark.hasAttribute('title')||getComputedStyle(mark).cursor!=='default')throw Error('native tooltip or cursor')
  const move=(x,y)=>mark.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX:x,clientY:y}))
  move(200,150)
  const tip=await wait('.label-tip')
  const box=tip.getBoundingClientRect()
  if(tip.textContent!=='未打印面单'||box.bottom>=150||Math.abs(box.left+box.width/2-200)>1||
    getComputedStyle(tip).pointerEvents!=='none'||tip.parentElement!==document.body)throw Error('tooltip above')
  move(innerWidth-2,5)
  await pause()
  const corner=tip.getBoundingClientRect()
  if(corner.right>innerWidth||corner.top<=5)throw Error('tooltip edge')
  window.dispatchEvent(new Event('scroll'))
  await pause()
  if(document.querySelector('.label-tip'))throw Error('tooltip scroll')
  print.click()
  print.click()
  const dialog=await wait('dialog.print-info[open]')
  if(!dialog.textContent.includes('Test Printer')||prints!==1||updates!==0)throw Error('queued')
  dialog.querySelector('.toolbar-button').click()
  await pause()
  if(updates||confirmed||document.querySelector('dialog.print-info[open]'))throw Error('cancel')
  print.click()
  const done=await wait('dialog.print-info[open] .primary-button')
  if(done.textContent!=='打印完成')throw Error('button')
  done.click()
  done.click()
  await wait('dialog.print-info [role=alert]')
  if(updates!==1||confirmed||prints!==2)throw Error('failed update')
  done.click()
  await wait('.label-mark[data-printed=true]')
  if(updates!==2||confirmed!==1||prints!==2||pending.size)throw Error('retry')
  move(2,150)
  const printed=await wait('.label-tip')
  if(printed.textContent!=='已打印面单\n2027-01-01 21:43'||printed.getBoundingClientRect().left<0||
    printed.getBoundingClientRect().bottom>=150)throw Error('printed status and time')
  mark.dispatchEvent(new MouseEvent('mouseout',{bubbles:true,relatedTarget:document.body}))
  await pause()
  if(document.querySelector('.label-tip'))throw Error('tooltip leave')
  failPrint=true
  print.click()
  const reprint=await wait('dialog[aria-label=确认重打][open] .primary-button')
  if(prints!==2)throw Error('reprint before consent')
  reprint.click()
  await wait('.label-operation > [role=alert]')
  if(prints!==3||updates!==2||document.querySelector('dialog.print-info[open]'))throw Error('print failure')

  let late
  window.__TAURI_INTERNALS__.invoke=()=>new Promise(resolve=>{late=resolve})
  print.click()
  ;(await wait('dialog[aria-label=确认重打][open] .primary-button')).click()
  const stop=await wait('[data-pending=print] > button:enabled')
  await pause()
  if(!late||!pending.size||stop.textContent!=='停止等待')throw Error('missing print stop')
  stop.click()
  await wait('.label-operation > [role=alert]')
  if(pending.size)throw Error('order navigation locked')
  late('late printer')
  await pause()
  if(document.querySelector('dialog[open]')||updates!==2)throw Error('stale print')
  const sent=[],saved=[]
  const profiles=new Map(['a','b','c'].map(id=>['edge:'+id,{browser:'edge',id}]))
  const hits=['a','b','a','c','a','c'].map((id,i)=>({key:'edge:'+id,row:{...row,
    packageId:String(i+1),authId:i===2?'901':'900',number:'X'+i,isPrintMd:i===5}}))
  window.__TAURI_INTERNALS__.invoke=async(command,args)=>{
    sent.push([args.profileId,args.authId,args.packageId].join('/'))
    await pause()
    return 'Test Printer'
  }
  window.mockRequest=async(p,cmd,{edit})=>{
    saved.push([p.id,edit.authId,edit.packageId].join('/'))
    if(edit.packageId==='3'&&saved.length<5)throw Error('retry only status')
    return {saved:true,packageId:edit.packageId}
  }
  root.render(React.createElement(BatchLabels,{hits,profiles,pending,acquire:async()=>()=>{},
    onPrinted:()=>{},title:k=>k,close:()=>{}}))
  const start=await wait('dialog.batch-labels[open] .primary-button')
  start.click()
  start.click()
  await wait('td[data-step=queued]')
  const doneBatch=await wait('.batch-labels .primary-button')
  const expected='a/900/1,a/900/5,b/900/2,a/901/3,c/900/4'
  if(sent.join()!==expected||saved.length||pending.size)throw Error('batch sequence '+sent)
  document.querySelector('input[aria-label="选择 X1"]').click()
  await pause()
  doneBatch.click()
  await wait('[data-step=retry]')
  ;(await wait('.batch-labels .primary-button')).click()
  await wait('.batch-labels .batch-foot .toolbar-button')
  await pause()
  if(saved.join()!=='a/900/1,a/900/5,a/901/3,c/900/4,a/901/3'||sent.join()!==expected||pending.size)throw Error('batch confirmation '+saved)

  const views=[],writes=[],copied=[]
  const accounts=['desk1','desk2'].map(id=>({id,name:id,browser:'Edge'}))
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async v=>{copied.push(v)}}})
  window.mockRequest=async(profile,cmd,args)=>{
    if(cmd==='transition_dianxiaomi_packages'){
      writes.push(profile.id+'='+args.packageIds.join())
      await new Promise(resolve=>setTimeout(resolve,80))
      return writes.length===1 ? {success:1,failed:1,unknown:0,failedIds:['XM42']} : {success:1,failed:0,unknown:0}
    }
    if(args.filters.mode==='catalog')return {shops:[],shopGroups:[],counts:{},account:profile.id,warnings:[]}
    views.push(profile.id)
    const ids=profile.id==='desk1'?['41','42'].slice(writes.length):['43']
    return {rows:ids.map(id=>({...row,packageId:id,id,state:'paid',number:'XM'+id,orderId:'O'+id,orderAmount:'1',orderUnit:'USD',products:[],comments:[],times:[]})),total:ids.length,pages:1}
  }
  root.render(React.createElement(Orders,{profiles:accounts,active:true,org:{accounts:{'edge:desk1':{dianxiaomi:true},'edge:desk2':{dianxiaomi:true}}},acquire:async()=>()=>{}}))
  const check=id=>wait('input[aria-label="选择订单 O'+id+'"]')
  const retained=await check('43')
  for(const id of ['41','42'])(await check(id)).click()
  for(const label of ['订单号 O41','包裹号 XM41','物流单号 ABC'])(await wait('button[aria-label="复制'+label+'"]')).click()
  if(copied.join()!=='O41,XM41,ABC')throw Error('copy '+copied)
  ;(await wait('.audit-button:enabled')).click()
  ;(await wait('dialog.audit-dialog[open] .primary-button')).click()
  await wait('dialog[open] progress')
  const retryButton=await wait('.batch-actions > .toolbar-button')
  if(retained!==await check('43') || retained.checked || !(await check('42')).checked || views.length!==3)throw Error('partial refresh '+views)
  retryButton.click()
  ;(await wait('dialog.audit-dialog[open] .primary-button')).click()
  await wait('dialog[open] progress')
  await wait('.order-results[aria-busy=false] article:only-of-type')
  if(writes.join('/')!=='desk1=41,42/desk1=42'||views.length!==4)throw Error('retry '+writes)
}
