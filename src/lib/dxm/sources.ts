import type {BrowserProfile} from '../../types/profile'
import {profileKey} from '../profileOrder'
import {request,type Reply} from './transport'
import {runtime} from './runtime'
import {mapping} from '../sources'

export type Target={orderProductId:string;platform:string;goodsId:string}
export type Source={id:string;raw:string}
type Change={id:string;previous:string;sourceUrl:string}
export function sourceTarget(owner:string,orderProductId:string,platform:string,goodsId:string):Target{
  return {orderProductId,platform,goodsId:mapping()[owner]||(/^[1-9]\d{0,31}$/.test(goodsId)?goodsId:'')}
}
async function send(profile:BrowserProfile,target:Target,change?:Change):Promise<Source>{
  const data=await request<Reply&Source&{orderProductId:string;saved?:boolean}>(profile,'product_source',{source:{...target,change}})
  if(data.orderProductId!==target.orderProductId || typeof data.raw!=='string'||!data.id ||
    (change && (data.id!==change.id||!data.saved||data.raw!==change.sourceUrl)))throw Error('未确认商品来源，请重新读取核对')
  return {id:data.id,raw:data.raw}
}
export function loadSource(profile:BrowserProfile,target:Target){
  return runtime.read(profileKey(profile),'sources',JSON.stringify(target),()=>send(profile,target))
}
export function saveSource(profile:BrowserProfile,target:Target,change:Change){
  return runtime.write(profileKey(profile),['sources'],()=>send(profile,target,change),['source/'+target.platform+'/'+change.id])
}
