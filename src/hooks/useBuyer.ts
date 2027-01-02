import {createContext, useEffect, useRef, useState} from 'react'
import {invoke, isTauri} from '@tauri-apps/api/core'
import {listen} from '@tauri-apps/api/event'
import type {ProfileWithStatus} from '../types/profile'
import type {Organization} from '../lib/organization'
import {profileKey} from '../lib/profileOrder'

import type {OfferData} from '../lib/sourceQuote'
export const BuyerOffer=createContext<(id:string)=>Promise<OfferData>>(async()=>{throw Error('请先在设置中选择 1688 共享环境')})
const storage='mprofile.buyer.v1'
type Options={host:string; auto:boolean; recover:boolean}
type Report={state:'unchecked'|'online'|'offline'|'unknown'|'cleared';count:number;found:number;missing:string[]}
type Action='check'|'clear'|'status'|'open'|'close'
export const BuyerLink=createContext<(link:string)=>Promise<void>>(async()=>{throw Error('请先在设置中选择 1688 共享环境')})
function read():Options{
  try{
    const v=JSON.parse(localStorage.getItem(storage)||'{}')
    return {host:typeof v.host==='string'?v.host:'',auto:v.auto!==false,recover:v.recover!==false}
  }catch{return {host:'',auto:true,recover:true}}
}

export function useBuyer(profiles:ProfileWithStatus[],org:Organization){
  const [options,setOptions]=useState(read)
  const choices=profiles.filter(p=>org.accounts[profileKey(p)]?.dianxiaomi)
  const host=choices.find(p=>profileKey(p)===options.host)
  const key=host?profileKey(host):''
  const [busy,setBusy]=useState<Action>()
  const [error,setError]=useState('')
  const [last,setLast]=useState<{key:string;data:Report;time:number}>()
  const lock=useRef(false)
  const current=useRef(key)
  current.current=key
  async function run(action:Action,link?:string){
    if(!host || key!==current.current) throw Error('请先在设置中选择 1688 共享环境')
    if(lock.current) throw Error('正在处理 1688，请稍后再试')
    lock.current=true
    setBusy(action);setError('')
    try{
      const data=await invoke<Report|null>('buyer_session',{browser:host.browser,profileId:host.id,action,link:link||null,recover:options.recover})
      if(key===current.current && data) setLast({key,data,time:Date.now()})
    }catch(e){
      if(key===current.current){
        setError(String(e))
        if(action==='check'||action==='clear')setLast(undefined)
      }
      throw e
    }finally{lock.current=false;setBusy(undefined)}
  }
  const trigger=useRef(run)
  trigger.current=run
  const act=(action:Action)=>{void run(action).catch(e=>setError(String(e)))}
  async function configure(patch:Partial<Options>){
    if(lock.current)return
    const next={...options,...patch}
    try{
      if(key && next.host!==key)await run('close')
      localStorage.setItem(storage,JSON.stringify(next))
      setOptions(next);setError('')
      if(next.host!==options.host)setLast(undefined)
    }catch(e){setError(String(e))}
  }
  useEffect(()=>{
    if(!key || !isTauri())return
    let disposed=false, cancel:(()=>void)|undefined
    let delayed:number
    const refresh=(action:Action)=>{
      if(disposed || key!==current.current || lock.current)return
      void trigger.current(action).catch(()=>{})
    }
    const start=window.setTimeout(()=>refresh(options.auto?'check':'status'),500)
    const timer=options.auto?window.setInterval(()=>refresh('check'),30*60_000):undefined
    void listen<string>('buyer-visited',e=>{
      if(disposed || e.payload!==key)return
      clearTimeout(delayed)
      delayed=window.setTimeout(()=>refresh(options.auto?'check':'status'),1500)
    }).then(fn=>{if(disposed)fn();else cancel=fn}).catch(()=>{})
    return ()=>{disposed=true;cancel?.();clearTimeout(start);clearTimeout(delayed);clearInterval(timer)}
  },[key,options.auto])
  async function offer(offerId:string){
    if(!host||key!==current.current)throw Error('请先在设置中选择 1688 共享环境')
    if(lock.current)throw Error('正在处理 1688，请稍后再试')
    lock.current=true
    try{
      const result=await invoke<OfferData>('buyer_offer',{browser:host.browser,profileId:host.id,offerId})
      if(current.current!==key)throw Error('采购环境已切换，请重新获取')
      return result
    }finally{lock.current=false}
  }
  return {offer,choices,host,key,options,configure,act,open:(link:string)=>run('open',link),busy,error,last:last?.key===key?last:undefined}
}
