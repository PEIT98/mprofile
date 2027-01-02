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
function api(id:string,token:string|null=null):RequestVika{
  return async(action,payload={})=>{
    if(action==='download')return invoke('vika_request',{id,action,payload,token})
    for(let i=0;i<4;i++){
      await delay(Math.max(0,available-Date.now()))
      available=Date.now()+560
      try{return await invoke('vika_request',{id,action,payload,token})}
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
    if(syncing){setError('上次同步仍在进行，请稍后重试');return}
    syncing=true;setRunning(true);lock(true);setProgress('正在连接维格表…');setError('')
    try{await job()}
    catch(e){setError(e instanceof Error?e.message:String(e));setProgress('')}
    finally{syncing=false;lock(false);setRunning(false)}
  }
  const empty=!saved.length&&!data.companies?.length&&!data.zones.length&&!data.defaults.exchange&&!data.defaults.margin
  async function bind(chosen?:string){
    const key=token.trim().replace(/^Bearer\s+/i,'').trim()
    if(!exists&&!key)throw Error('请粘贴维格表 API 密钥')
    const client=(id:string)=>api(id,key||null)
    let selected=chosen
    if(!selected){
      const found=await listSpaces(client(''))
      setSpaces(found)
      selected=found.length===1?found[0].id:found.find(s=>s.id===space)?.id
      if(!selected){setProgress('请选择存放运费的空间站');return}
    }
    const file=await connectFile(client,selected,prefix.trim()||defaultPrefix,t=>confirm(t))
    if(!file){setProgress('已取消建表');return}
    const entry=await latest(client(file.id))
    const next={...(options.file?.id===file.id?options:initial),file}
    if(key)setExists(await credential(key))
    setToken('');setSpaces([]);setSpace(selected);setPrefix(file.prefix)
    remember(next);setEdit(false)
    if(!entry){
      setProgress(saved.length?'连接成功，请点「上传报价」发布本机数据。':'连接成功，云端暂无附件。请先在有报价的电脑上传。')
    }else if(empty){
      setProgress('已连接，正在下载最新报价…')
      const remote=await loadFile(api(file.id),entry)
      if(await restore(remote,true)){
        remember({...next,version:entry.fields.校验值,time:entry.fields.发布时间,local:await fingerprint(remote)})
        setOpen(false)
      }
    }else setProgress('已连接，云端有 '+entry.fields.渠道数+' 个渠道。本机已有数据，请选择同步方向。')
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
    if(await restore(remote,auto||empty||sameLocal))remember({...options,version:info.校验值,time:info.发布时间,local:await fingerprint(remote)})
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
    if(options.file&&options.auto&&!open)void run(()=>download(true))
  },[visible,busy,running,options])
  const disabled=busy||running
  return <>
    {options.file&&<button className="fr-sync-now" disabled={disabled||open&&edit} onClick={()=>void run(()=>download())}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M20 5v6h-6M4 19v-6h6M20 11a8 8 0 0 0-15-3m-1 5a8 8 0 0 0 15 3"/></svg>
      {running?'同步中…':'同步到本地'}</button>}
    <button disabled={disabled} className="fr-sync-button" aria-expanded={open}
      onClick={()=>{setOpen(!open);resetEdit();setEdit(!options.file);setProgress('');setError('')}}>{options.file?'同步设置':'连接维格表'}</button>
    {(open||progress||error)&&<section className="fr-sync" aria-label="维格表同步">
      {open&&<>
        <div className="fr-tools"><h3>维格表同步</h3>
          {options.file&&<button disabled={disabled} onClick={()=>{setEdit(!edit);resetEdit();setSpace('');setProgress('');setError('')}}>{edit?'返回':'更换密钥或空间站'}</button>}
          <button disabled={disabled} onClick={()=>{setToken('');setOpen(false)}}>收起</button>
        </div>
        {edit?<fieldset disabled={disabled}>
          <label>API 密钥<input type="password" autoComplete="off" value={token}
            placeholder={exists?'已安全保存，留空沿用':'粘贴维格表 API Token'}
            onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing)void run(()=>bind())}}
            onChange={e=>{setToken(e.target.value);setSpaces([]);setSpace('');setError('')}}/>
            <button className="fr-primary" onClick={()=>void run(()=>bind())}>连接并同步</button></label>
          <p>在维格表「用户中心 → 开发者配置」复制密钥。连接成功后保存在本机 Windows 凭据管理器。</p>
          {spaces.length>1&&<div className="fr-tools"><b>选择空间站</b>{spaces.map(s=>
            <button key={s.id} title={s.id} aria-pressed={space===s.id} onClick={()=>void run(()=>bind(s.id))}>{s.name}</button>)}</div>}
          <details><summary>高级设置 · {fileName(prefix.trim()||defaultPrefix)}</summary>
            <label>表名前缀<input maxLength={30} value={prefix} placeholder={defaultPrefix} onChange={e=>setPrefix(e.target.value)}/></label>
            <p>使用其他前缀时，所有电脑都要填相同的值。</p>
          </details>
          {options.sheet&&<div className="fr-tools"><span>旧版表格已保留。若有在线修改，请在切换前下载。</span>
            <button onClick={()=>void run(legacyDownload)}>下载旧表报价</button></div>}
          {exists&&<button onClick={()=>void run(disconnect)}>移除本机凭据</button>}
        </fieldset>:<>
          <div className="fr-tools"><b>{fileName(options.file?.prefix||defaultPrefix)}</b>
            <span>{options.time?'最近同步版本发布于 '+new Date(options.time).toLocaleString():'尚未同步'}</span>
          </div>
          <p>本机　{summary(data)}</p>
          <div className="fr-tools">
            <button disabled={disabled||!saved.length} onClick={()=>void run(upload)}>上传报价</button>
            <label><input type="checkbox" disabled={disabled} checked={options.auto} onChange={e=>remember({...options,auto:e.target.checked})}/> 进入运费管理或报价计算时自动下载新版</label>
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
