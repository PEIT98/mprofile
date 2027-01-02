import type {BrowserProfile} from '../../types/profile'
import {profileKey} from '../profileOrder'
import {request,type Reply} from './transport'
import {runtime} from './runtime'

export type Target={orderProductId:string;platform:string;owner:string}
type Data={id:string;raw:string}
export type Source=Data & {session:symbol;query:string}
type Change={id:string;sourceUrl:string}

async function send(profile:BrowserProfile,target:Target,change?:Change):Promise<Data>{
  const data=await request<Reply&Data&{orderProductId:string;saved?:boolean}>(profile,'product_source',{source:{...target,change}})
  if(data.orderProductId!==target.orderProductId || typeof data.raw!=='string'||!data.id ||
    (change && (data.id!==change.id||!data.saved||data.raw!==change.sourceUrl)))throw Error('未确认商品来源，请重新读取核对')
  return {id:data.id,raw:data.raw}
}

export function loadSource(profile:BrowserProfile,target:Target){
  const key=profileKey(profile),query=JSON.stringify(target),session=runtime.session(key)
  return runtime.read(key,'sources',query,async()=>({...await send(profile,target),session,query}))
}

export function saveSource(profile:BrowserProfile,target:Target,original:Source,sourceUrl:string){
  const key=profileKey(profile),query=JSON.stringify(target)
  return runtime.write(key,[],async()=>{
    if(original.session!==runtime.session(key)||original.query!==query)
      throw Error('账号或商品已变化，请重新读取后再编辑')
    // Other order rows can refer to the same platform product.
    runtime.invalidate(key,['sources'])
    const data=await send(profile,target,{id:original.id,sourceUrl})
    if(original.session!==runtime.session(key))throw Error('账号状态已改变，请重新读取核对')
    const updated={...original,...data}
    runtime.remember(key,'sources',query,updated)
    return updated
  },['source/'+target.platform+'/'+original.id])
}
