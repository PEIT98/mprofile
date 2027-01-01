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
        render({...r,isPrintMd:true})
      },onShipped:()=>{throw Error('unexpected ship')}})))
  render(row)
  const print=await wait('article .label-operation > button:enabled')
  if(print.textContent!=='打印面单'||document.querySelector('article .label-operation').textContent.includes('发货'))throw Error('shipped actions')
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
  failPrint=true
  print.click()
  await wait('.label-operation > [role=alert]')
  if(prints!==3||updates!==2||document.querySelector('dialog.print-info[open]'))throw Error('print failure')
}
