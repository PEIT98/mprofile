import {useEffect,useRef,useState} from 'react'
import {invoke,isTauri} from '@tauri-apps/api/core'
import {listSpaces,type Space,decode,head,readSheet,summary,type RequestVika,type Snapshot} from '../lib/freight/vika'
import {connectFile,fileName,latest,loadFile,publishFile,type FileConnection} from '../lib/freight/vikaFile'
import {defaultPrefix,readGroup,type Group} from '../lib/freight/vikaGroup'
import {replaceLocal,type Saved} from '../lib/freight/storage'
import './freightSync.css'

const key='mprofile.vika.freight.v1'
const initial={file:null as FileConnection|null,group:null as Group|null,sheet:'',auto:false,version:'',time:'',local:''}
function config(){
  try{return {...initial,...JSON.parse(localStorage.getItem(key)||'{}')} as typeof initial}
  catch{return initial}
}
const credential=(token?:string)=>invoke<boolean>('vika_credentials',{token:token??null})
const delay=(n:number)=>new Promise(resolve=>setTimeout(resolve,n))
let syncing=false
let available=0
function api(id:string):RequestVika{
  return async(action,payload={})=>{
    if(action==='download')return invoke('vika_request',{id,action,payload})
    for(let i=0;i<4;i++){
      await delay(Math.max(0,available-Date.now()))
      available=Date.now()+560
      try{return await invoke('vika_request',{id,action,payload})}
      catch(e){
        if(String(e)!=='VIKA_429')throw e
        await delay(1000*2**i+Math.random()*900)
      }
    }
    throw Error('维格表操作频繁，请稍后重试')
  }
}
async function fingerprint(data:Snapshot){
  const raw=JSON.stringify([data.quotes.map(q=>[q.key,q.version,q.tag,q.labels,q.rates.map(r=>[r.adjusted,r.adjustedFee])]).sort(),data.defaults.exchange,data.defaults.margin,data.zones,data.companies])
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))
  return Array.from(new Uint8Array(bytes)).join('-')
}
type Props={busy:boolean;visible:boolean;saved:Saved[];data:Snapshot;lock:(v:boolean)=>void;apply:(list:Saved[],data:Snapshot)=>void}
export function FreightSync({busy,visible,saved,data,lock,apply}:Props){
  const [options,setOptions]=useState(config)
  const [open,setOpen]=useState(false)
  const [edit,setEdit]=useState(!options.file)
  const [space,setSpace]=useState(options.file?.space||options.group?.space||'')
  const [prefix,setPrefix]=useState(options.file?.prefix||options.group?.prefix||defaultPrefix)
  const [spaces,setSpaces]=useState<Space[]>([])
  const [token,setToken]=useState('')
  const [exists,setExists]=useState(false)
  const [progress,setProgress]=useState('')
  const [error,setError]=useState('')
  const [running,setRunning]=useState(false)
  const once=useRef(false)
  useEffect(()=>{if(isTauri())void credential().then(setExists).catch(()=>setExists(false))},[])
  function remember(next:typeof initial){
    localStorage.setItem(key,JSON.stringify(next))
    setOptions(next)
  }
  async function run(job:()=>Promise<unknown>){
    if(busy||running)return
    if(syncing){setError('上次同步仍在进行，请稍后重新打开物流报价');return}
    syncing=true;setRunning(true);lock(true);setProgress('正在连接维格表…');setError('')
    try{await job()}
    catch(e){setError(e instanceof Error?e.message:String(e));setProgress('')}
    finally{syncing=false;lock(false);setRunning(false)}
  }
  async function saveToken(){
    if(!exists&&!token.trim())throw Error('请填写维格表 API Token')
    if(token.trim()){
      setExists(await credential(token.trim().replace(/^Bearer\s+/i,'')))
      setToken('')
    }
  }
  async function detect(){
    await saveToken()
    const found=await listSpaces(api(''))
    setSpaces(found)
    const selected=found.length===1?found[0].id:found.find(s=>s.id===space.trim())?.id||''
    setSpace(selected)
    setProgress(selected?'已选择空间站「'+found.find(s=>s.id===selected)?.name+'」':'请选择要使用的空间站')
    return selected
  }
  async function bind(){
    if(space.trim())await saveToken()
    const selected=space.trim()||await detect()
    if(!selected)return
    const file=await connectFile(api,selected,prefix,t=>confirm(t))
    if(!file){setProgress('已取消建表');return}
    const same=options.file?.id===file.id
    remember({...(same?options:initial),file})
    setPrefix(file.prefix)
    setEdit(false)
    setProgress('已连接「'+fileName(file.prefix)+'」。首次由有报价的电脑上传，其他电脑点「同步到本地」。')
  }
  async function disconnect(){
    if(!confirm('移除本机保存的维格表 Token 和连接设置？云端和本地报价都会保留。')){setProgress('');return}
    await credential('')
    setExists(false);setToken('');setSpace('');setPrefix(defaultPrefix);setSpaces([]);remember(initial);setEdit(true);setProgress('已断开连接')
  }
  async function upload(){
    const file=options.file
    if(!file)return
    const fields=await publishFile(api(file.id),data,t=>confirm(fileName(file.prefix)+'\n'+t),setProgress)
    if(!fields){setProgress('已取消上传');return}
    remember({...options,version:fields.校验值,time:fields.发布时间,local:await fingerprint(data)})
    setProgress('已上传最新附件 · '+summary(data))
  }
  async function restore(remote:Snapshot,auto:boolean){
    if(!auto&&!confirm('将用云端报价完全替换本机报价库、物流商、汇率和利润率。\n云端 '+summary(remote)+'\n本地 '+summary(data)+'\n仅本机存在的渠道和修改将被移除，继续下载？')){
      setProgress('已取消下载');return false
    }
    const next=await replaceLocal(remote.quotes,remote.zones,remote.defaults,saved,data.zones,data.defaults,remote.companies,data.companies)
    apply(next,remote)
    setProgress('已下载并保存到本机 · '+summary(remote))
    return true
  }
  async function legacyDownload(){
    const rows=options.group?await readGroup(api,options.group,setProgress):await readSheet(api(options.sheet))
    if(!head(rows)?.fields.发布版本)throw Error('旧表尚未发布报价')
    await restore(await decode(rows),false)
  }
  async function download(auto=false){
    if(!options.file)return
    const request=api(options.file.id)
    const entry=await latest(request)
    if(!entry)throw Error('云端暂无附件，请先在有报价的电脑上传')
    const info=entry.fields
    const unchanged=info.校验值===options.version
    if(unchanged&&auto){setProgress('');return}
    const sameLocal=await fingerprint(data)===options.local
    if(unchanged&&sameLocal){setProgress('已是最新报价，无需下载');return}
    if(auto&&!sameLocal&&(data.companies?.length||saved.length||data.zones.length||data.defaults.exchange||data.defaults.margin)){
      setError('云端有新版，本机也有修改。请手动选择上传或下载。');setProgress('');return
    }
    setProgress('正在下载并校验报价附件…')
    const remote=await loadFile(request,entry)
    if(await restore(remote,auto))remember({...options,version:info.校验值,time:info.发布时间,local:await fingerprint(remote)})
  }
  function resetEdit(){
    setToken('')
    setPrefix(options.file?.prefix||options.group?.prefix||defaultPrefix)
    setSpace(options.file?.space||options.group?.space||'')
    setSpaces([])
  }
  useEffect(()=>{
    if(!visible){once.current=false;return}
    if(busy||running||once.current)return
    once.current=true
    if(options.file&&options.auto)void run(()=>download(true))
  },[visible,busy,running,options])
  const disabled=busy||running
  return <>
    <button disabled={disabled} className="fr-sync-button" aria-expanded={open}
      onClick={()=>{setOpen(!open);resetEdit();setEdit(!options.file)}}>{running?'同步中…':'维格表同步'}</button>
    {(open||progress||error)&&<section className="fr-sync" aria-label="维格表同步">
      {open&&<>
        <div className="fr-tools"><h3>维格表同步</h3>
          {options.file&&<button disabled={disabled} onClick={()=>{setEdit(!edit);resetEdit()}}>{edit?'返回':'连接设置'}</button>}
          <button disabled={disabled} onClick={()=>{setToken('');setOpen(false)}}>收起</button>
        </div>
        {edit?<fieldset disabled={disabled}>
          <label>API Token<input type="password" autoComplete="off" value={token} placeholder={exists?'已保存，留空沿用':'用户中心 → 开发者配置'} onChange={e=>{setToken(e.target.value);setSpaces([]);setSpace('')}}/>
            <button onClick={()=>void run(detect)}>获取空间站</button></label>
          <label>空间站{spaces.length?<select value={space} onChange={e=>setSpace(e.target.value)}>
            <option value="">请选择空间站</option>{spaces.map(s=><option key={s.id} value={s.id}>{s.name} · {s.id}</option>)}</select>:
            <input value={space} placeholder="自动获取，也可填写空间站 ID" onChange={e=>setSpace(e.target.value)}/>}
          </label>
          <label>表名前缀<input maxLength={30} value={prefix} placeholder={defaultPrefix} onChange={e=>setPrefix(e.target.value)}/>
            <button className="fr-primary" onClick={()=>void run(bind)}>连接附件表</button></label>
          <p>同一空间站、同一前缀共用一份报价。首次连接可自动创建「{fileName(prefix.trim()||defaultPrefix)}」。</p>
          {options.sheet&&<div className="fr-tools"><span>旧版表格已保留。若有在线修改，请在切换前下载。</span>
            <button onClick={()=>void run(legacyDownload)}>下载旧表报价</button></div>}
          {exists&&<button onClick={()=>void run(disconnect)}>移除本机凭据</button>}
        </fieldset>:<>
          <div className="fr-tools"><b>{fileName(options.file?.prefix||defaultPrefix)}</b>
            <span>{options.time?'最近同步版本发布于 '+new Date(options.time).toLocaleString():'尚未同步'}</span>
          </div>
          <p>本机　{summary(data)}</p>
          <div className="fr-tools">
            <button className="fr-primary" disabled={disabled} onClick={()=>void run(()=>download())}>同步到本地</button>
            <button disabled={disabled||!saved.length} onClick={()=>void run(upload)}>上传报价附件</button>
            <label><input type="checkbox" disabled={disabled} checked={options.auto} onChange={e=>remember({...options,auto:e.target.checked})}/> 进入物流报价时自动下载新版</label>
          </div>
          <p>请在本地改价。上传会用一份新附件替换云端报价，包含分区、货物标签、汇率和利润率。</p>
        </>}
      </>}
      {progress&&<p role="status">{progress}</p>}
      {error&&<p role="alert">{error}</p>}
      {!open&&!running&&<button onClick={()=>{setError('');setProgress('')}}>关闭提示</button>}
    </section>}
  </>
}
