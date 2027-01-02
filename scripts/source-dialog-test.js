import {BuyerOffer} from '../src/hooks/useBuyer'
import React from 'react'
import {ProductSource} from '../src/components/ProductSource'
import {EnvironmentSettings} from '../src/components/EnvironmentSettings'

export async function testSources(root,wait,pause){
  const profiles=[{browser:'Edge',id:'s1',name:'A'},{browser:'Edge',id:'s2',name:'B'}]
  let selected=''
  const organization={value:{accounts:{'edge:s1':{dianxiaomi:true,displayName:'First'}}},setStyle:(key,style)=>{if(style.dianxiaomi)selected=key}}
  const buyer={options:{auto:true,recover:true},choices:[profiles[0]],key:'',configure:()=>{},act:()=>{}}
  root.render(React.createElement(EnvironmentSettings,{profiles,organization,buyer}))
  const enabled=await wait('input[aria-label="启用店小秘 First"]')
  if(document.body.textContent.includes('导入来源配置'))throw Error('manual source import')
  if(!enabled.checked||document.querySelectorAll('select option').length!==2)throw Error('store choices')
  ;(await wait('input[aria-label="启用店小秘 B"]')).click()
  if(selected!=='edge:s2')throw Error('wrong account toggle')
  const pending=new Set()
  const calls=[]
  let raw='{"price":"3","weight":"40"}|https://example.com/|https://detail.1688.com/offer/123.html|23.4'
  window.mockRequest=async(profile,cmd,{source})=>{
    if(profile.id!=='s1'||cmd!=='product_source'||source.orderProductId!=='81'||source.owner!=='11'||source.platform!=='shopify')throw Error('source context')
    calls.push(source)
    if(source.change)raw=source.change.sourceUrl
    return {id:'91',orderProductId:'81',saved:!!source.change,raw}
  }
  root.render(React.createElement(BuyerOffer.Provider,{value:async id=>({id,prices:[10,15],shipping:2,weights:[0.6,0.68]})},
    React.createElement(ProductSource,{order:{countryCode:'AU',postal:'0800'},profile:profiles[0],owner:'11',pending,acquire:async()=>()=>{},
    item:{name:'Product',sku:'test',productRowId:'81',platform:'shopify'}})))
  const button=await wait('.source-button')
  if(calls.length)throw Error('eager source reads')
  Object.assign(button.style,{position:'fixed',top:'16px',right:'30px',width:'62px'})
  button.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}))
  await wait('.source-preview .source-quick')
  const preview=document.querySelector('.source-preview')
  const edit=preview.querySelector('.source-preview-head button')
  const rect=button.getBoundingClientRect(), popup=preview.getBoundingClientRect()
  if(Math.abs(rect.right-popup.right)>1||popup.top<rect.bottom||popup.left>=rect.left)throw Error('source lower left')
  const center=el=>{const r=el.getBoundingClientRect();return (r.left+r.right)/2}
  if(Math.abs(center(button)-center(edit))>15)throw Error('source edit reach')
  Object.assign(button.style,{top:'auto',bottom:'10px',left:'3px',right:'auto'})
  window.dispatchEvent(new Event('resize'))
  const flipped=preview.getBoundingClientRect()
  if(flipped.left<0||flipped.bottom>button.getBoundingClientRect().top||
      flipped.bottom-edit.getBoundingClientRect().bottom>18)throw Error('source edge placement '+[flipped.left,flipped.bottom,button.getBoundingClientRect().top,edit.getBoundingClientRect().bottom,preview.className].join('/'))
  button.dispatchEvent(new MouseEvent('mouseout',{bubbles:true,relatedTarget:preview}))
  preview.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}))
  await new Promise(resolve=>setTimeout(resolve,250))
  edit.click()
  const price=await wait('.source-editor[open] .source-meta input')
  if(price.value!=='3')throw Error('incorrect source')
  if(!document.querySelector('.sq-order').textContent.includes('0800'))throw Error('source postcode')
  ;(await wait('.sq-query')).click()
  ;(await wait('.sq-ref button')).click()
  await pause()
  const amounts=document.querySelectorAll('.sq-fields input')
  if(amounts[0].value!=='澳大利亚'||amounts[1].value!=='0800'||amounts[2].value!=='0.68'||amounts[3].value!=='17.00')throw Error('source quote input')
  if(price.value!=='3'||calls.length!==1||pending.size)throw Error('quote wrote source')
  price.focus()
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(price,'8')
  price.dispatchEvent(new Event('input',{bubbles:true}))
  await pause()
  price.blur()
  await pause()
  if(!raw.endsWith('|23.4')||!raw.includes('"price":"8"')||pending.size||calls.length!==2)throw Error('source save')
  ;(await wait('.source-editor footer .primary-button')).click()
  await pause()
  if(document.querySelector('.source-editor[open]'))throw Error('source close')
  button.click()
  const again=await wait('.source-editor[open] .source-meta input')
  if(calls.length!==2||again.value!=='8'||calls[1].change.id!=='91')throw Error('source cache after save')
  ;(await wait('.source-editor footer .primary-button')).click()
  await pause()
}
