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
  await wait('.label-operation > [role=alert]')
  if(prints!==3||updates!==2||document.querySelector('dialog.print-info[open]'))throw Error('print failure')
}
