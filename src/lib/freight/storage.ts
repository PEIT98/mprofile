import type {Table} from './zones.ts'
import {normalize} from './quote.ts'
import type {Channel} from './rates.ts'
export type Quote=Channel & {version:string;updated:number;source:string}
export type Saved={key:string;active:Quote;previous?:Quote}

function open(){
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('mprofile-freight',3)
    request.onupgradeneeded=e=>{
      if(e.oldVersion<1)request.result.createObjectStore('channels',{keyPath:'key'})
      if(e.oldVersion<2)request.result.createObjectStore('zones')
      request.result.createObjectStore('preferences')
    }
    request.onerror=()=>reject(Error('无法打开本地报价库'))
    request.onsuccess=()=>resolve(request.result)
  })
}
export async function loadQuotes():Promise<Saved[]>{
  const db=await open()
  try{
    return await new Promise<Saved[]>((resolve,reject)=>{
      const request=db.transaction('channels').objectStore('channels').getAll()
      request.onsuccess=()=>{
        try{
          resolve(request.result.map((s:Saved)=>({...s,active:normalize(s.active),
            previous:s.previous?normalize(s.previous):undefined})))
        }catch(e){reject(e)}
      }
      request.onerror=()=>reject(Error('本地报价读取失败'))
    })
  }finally{db.close()}
}
export function revised(active:Channel,source:string,previous?:Quote):Saved{
  const key=active.key
  return {key,active:{...active,version:crypto.randomUUID(),updated:Date.now(),source},previous}
}
export async function loadZones():Promise<Table[]>{
  const db=await open()
  try{
    return await new Promise<Table[]>((resolve,reject)=>{
      const request=db.transaction('zones').objectStore('zones').get('yuntu')
      request.onsuccess=()=>resolve(request.result??[])
      request.onerror=()=>reject(Error('邮编分区读取失败'))
    })
  }finally{db.close()}
}
// One atomic transaction per selection. A stale preview cannot overwrite a newer edit.
export async function commit(changes:Saved[],snapshot:Saved[],remove=false,zones?:Table[]){
  const db=await open()
  try{
    await new Promise<void>((resolve,reject)=>{
      const transaction=db.transaction(zones?['channels','zones']:['channels'],'readwrite')
      if(zones)transaction.objectStore('zones').put(zones,'yuntu')
      const table=transaction.objectStore('channels')
      let message='本地空间不足或写入失败，未保存本次修改'
      transaction.oncomplete=()=>resolve()
      transaction.onabort=()=>reject(Error(message))
      for(const item of changes){
        const current=table.get(item.key)
        current.onsuccess=()=>{
          if(current.result?.active.version!==snapshot.find(v=>v.key===item.key)?.active.version){
            message='数据已在其他窗口更新，请重新打开物流报价'
            transaction.abort()
          }else if(remove)table.delete(item.key)
          else table.put(item)
        }
      }
    })
  }finally{db.close()}
}

export async function loadCompanies():Promise<string[]>{
  const db=await open()
  try{
    return await new Promise<string[]>((resolve,reject)=>{
      const req=db.transaction('preferences').objectStore('preferences').get('companies')
      req.onsuccess=()=>resolve(req.result??[])
      req.onerror=()=>reject(Error('读取物流商失败'))
    })
  }finally{db.close()}
}
export async function saveCompanies(names:string[],expected:string[]){
  const db=await open()
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('preferences','readwrite',{durability:'strict'})
      const store=tx.objectStore('preferences'),req=store.get('companies')
      tx.oncomplete=()=>resolve()
      tx.onabort=()=>reject(Error('物流商保存失败，请重新打开报价库'))
      req.onsuccess=()=>{
        if(JSON.stringify(req.result??[])!==JSON.stringify(expected)){tx.abort();return}
        store.put(names,'companies')
      }
    })
  }finally{db.close()}
}
export type Defaults={exchange:string;margin:string}
let preferenceWrites=Promise.resolve()
const pendingKey=(key:keyof Defaults)=>'mprofile.freight.pending.'+key
export function acceptable(key:keyof Defaults,v:string){
  return v===''||Number.isFinite(Number(v))&&(key==='exchange'?Number(v)>=1e-8:Number(v)>=0&&Number(v)<=1e6)
}
export function saveDefault(key:keyof Defaults,v:string){
  if(!acceptable(key,v))return Promise.resolve()
  // Preserve the last keystroke even if WebView closes before IndexedDB commits.
  try{localStorage.setItem(pendingKey(key),v)}catch{/* IndexedDB remains available */}
  const job=preferenceWrites.then(async()=>{
    const db=await open()
    try{
      await new Promise<void>((resolve,reject)=>{
        const tx=db.transaction('preferences','readwrite',{durability:'strict'})
        tx.oncomplete=()=>resolve()
        tx.onabort=()=>reject(Error('写入报价设置失败'))
        tx.objectStore('preferences').put(v,key)
      })
      try{if(localStorage.getItem(pendingKey(key))===v)localStorage.removeItem(pendingKey(key))}catch{/* optional */}
    }finally{db.close()}
  })
  preferenceWrites=job.catch(()=>{})
  return job
}
export async function loadDefaults():Promise<Defaults>{
  await preferenceWrites
  const db=await open()
  const values:Defaults={exchange:'',margin:''}
  try{
    const store=db.transaction('preferences').objectStore('preferences')
    await Promise.all((['exchange','margin'] as const).map(key=>new Promise<void>((resolve,reject)=>{
      const req=store.get(key)
      req.onerror=()=>reject(Error('读取报价设置失败'))
      req.onsuccess=()=>{
        if(typeof req.result==='string'&&acceptable(key,req.result))values[key]=req.result
        let pending:string|null=null
        try{pending=localStorage.getItem(pendingKey(key))}catch{/* optional */}
        if(pending!==null&&acceptable(key,pending)){
          values[key]=pending
          void saveDefault(key,pending).catch(()=>{})
        }
        resolve()
      }
    })))
    return values
  }finally{db.close()}
}

// A single read/write transaction guards the full local replacement, including
// deletions. Never expose mixed revisions of zones, rates and calculator inputs.
export async function replaceLocal(quotes:Quote[],zones:Table[],defaults:Defaults,expected:Saved[],oldZones:Table[],old:Defaults,companies?:string[],oldCompanies?:string[]){
  await preferenceWrites
  const db=await open()
  const next=quotes.map(active=>({key:active.key,active:normalize(active),previous:expected.find(v=>v.key===active.key)?.active}))
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(['channels','zones','preferences'],'readwrite',{durability:'strict'})
      const channels=tx.objectStore('channels'),places=tx.objectStore('zones'),preferences=tx.objectStore('preferences')
      let message='写入本地报价库失败，原有数据未变'
      tx.onabort=()=>reject(Error(message))
      tx.oncomplete=()=>resolve()
      const current=channels.getAll(),maps=places.get('yuntu'),fx=preferences.get('exchange'),names=preferences.get('companies'),margin=preferences.get('margin')
      margin.onsuccess=()=>{
        const versions=new Map(expected.map(v=>[v.key,v.active.version]))
        if((oldCompanies&&JSON.stringify(names.result??[])!==JSON.stringify(oldCompanies))||
          current.result.length!==expected.length||current.result.some((v:Saved)=>versions.get(v.key)!==v.active.version)||
          JSON.stringify(maps.result??[])!==JSON.stringify(oldZones)||(fx.result??'')!==old.exchange||(margin.result??'')!==old.margin){
          message='本地数据已变化，请重新打开物流报价后再下载'
          tx.abort()
          return
        }
        channels.clear()
        for(const item of next)channels.put(item)
        places.put(zones,'yuntu')
        if(companies)preferences.put(companies,'companies')
        preferences.put(defaults.exchange,'exchange')
        preferences.put(defaults.margin,'margin')
      }
    })
    return next
  }finally{db.close()}
}
