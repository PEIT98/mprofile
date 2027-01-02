import type {Table} from './zones.ts'
import {normalize} from './quote.ts'
import type {Channel} from './rates.ts'
export type Quote=Channel & {version:string;updated:number;source:string}
export type Saved={key:string;active:Quote;previous?:Quote}

function open(){
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('mprofile-freight',2)
    request.onupgradeneeded=e=>{
      if(e.oldVersion<1)request.result.createObjectStore('channels',{keyPath:'key'})
      request.result.createObjectStore('zones')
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
