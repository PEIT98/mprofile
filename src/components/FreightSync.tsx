import {useEffect,useRef,useState} from 'react'
import {invoke,isTauri} from '@tauri-apps/api/core'
import {initializeEmpty,sheetId,listSpaces,type Space,createSheet,decode,head,publish,readSheet,revision,summary,verifySheet,type RequestVika,type Snapshot} from '../lib/freight/vika'
import {connectGroup,defaultPrefix,publishGroup,readGroup,tableNames,type Group} from '../lib/freight/vikaGroup'
import {replaceLocal,type Saved} from '../lib/freight/storage'
import './freightSync.css'

const key='mprofile.vika.freight.v1'
const initial={group:null as Group|null,sheet:'',auto:false,version:'',time:'',local:''}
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
  const raw=JSON.stringify([data.quotes.map(q=>[q.key,q.version,q.rates.map(r=>[r.adjusted,r.adjustedFee])]).sort(),data.defaults.exchange,data.defaults.margin,data.zones])
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))
  return Array.from(new Uint8Array(bytes)).join('-')
}
type Props={busy:boolean;visible:boolean;saved:Saved[];data:Snapshot;lock:(v:boolean)=>void;apply:(list:Saved[],data:Snapshot)=>void}
export function FreightSync({busy,visible,saved,data,lock,apply}:Props){
  const [options,setOptions]=useState(config)
  const [open,setOpen]=useState(false)
  const [edit,setEdit]=useState(!options.sheet)
  const [sheet,setSheet]=useState(options.sheet)
  const [space,setSpace]=useState(options.group?.space||'')
  const [prefix,setPrefix]=useState(options.group?.prefix||defaultPrefix)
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
  async function bindGroup(){
    if(space.trim())await saveToken()
    const selected=space.trim()||await detect()
    if(!selected)return
    const group=await connectGroup(api,selected,prefix,t=>confirm(t),setProgress)
    if(!group){setProgress('已取消建表');return}
    const same=options.group?.ids.join()===group.ids.join()
    remember({...(same?options:initial),sheet:group.ids[0],group})
    setPrefix(group.prefix)
    setSheet('')
    setEdit(false)
    setProgress('已连接目录和五张明细表。首次发布请用有报价的电脑上传，其他电脑点「同步到本地」。')
  }
  async function bind(mode:'connect'|'create'|'init'){
    let id=sheetId(sheet)
    if(mode!=='create'&&!id)throw Error('请粘贴维格表链接或 dst 开头的表 ID')
    if(mode==='connect'||space.trim())await saveToken()
    if(mode!=='connect'){
      const selected=space.trim()||await detect()
      if(!selected)return
      if(!/^spc[A-Za-z0-9]+$/.test(selected))throw Error('请选择空间站或填写 spc 开头的空间站 ID')
      if(mode==='create'){
        if(!confirm('在 '+selected+' 新建「mprofile 物流报价」专用表？')){setProgress('');return}
        id=await createSheet(api(selected))
        setSheet(id)
      }else if(!await initializeEmpty(api(id),selected,t=>confirm('表 '+id+'\n'+t),setProgress)){
        setProgress('已取消初始化');return
      }
    }
    setSheet(id)
    const editable=await verifySheet(api(id))
    remember({...(options.sheet===id?options:initial),sheet:id,group:null})
    setEdit(false)
    setProgress(!editable?'已连接旧版表，仅支持下载。请创建新版专用表以便在线改价。':mode==='connect'?'已连接专用表':'专用表已就绪，请点击「上传并替换云端」')
  }
  async function disconnect(){
    if(!confirm('移除本机保存的维格表 Token 和连接设置？云端和本地报价都会保留。')){setProgress('');return}
    await credential('')
    setExists(false);setSheet('');setToken('');setSpace('');setPrefix(defaultPrefix);setSpaces([]);remember(initial);setEdit(true);setProgress('已断开连接')
  }
  async function upload(){
    const result=options.group?await publishGroup(api,options.group,data,t=>confirm(t),setProgress):
      await publish(api(options.sheet),data,text=>confirm('维格表 '+options.sheet+'\n'+text),setProgress)
    if(!result){setProgress('已取消上传');return}
    remember({...options,version:result.revision,time:result.fields.发布时间,local:await fingerprint(data)})
    setProgress('已用本地数据替换云端 · '+summary(data))
  }
  async function download(auto=false){
    const rows=options.group?await readGroup(api,options.group,setProgress):await readSheet(api(options.sheet))
    const info=head(rows)?.fields
    if(!info?.发布版本)throw Error('专用表尚未发布报价')
    const online=await revision(rows)
    if(auto&&online===options.version){setProgress('');return}
    if(auto&&(saved.length||data.zones.length||data.defaults.exchange||data.defaults.margin)&&await fingerprint(data)!==options.local){
      setError('云端有新版，本地有未同步的修改。请手动选择上传或下载。');setProgress('');return
    }
    setProgress('正在校验云端报价…')
    const remote=await decode(rows)
    if(!auto&&!confirm('将用云端报价完全替换本机报价库、汇率和利润率。\n云端 '+summary(remote)+'\n本地 '+summary(data)+'\n仅本机存在的渠道和修改将被移除，继续下载？')){
      setProgress('已取消下载');return
    }
    const next=await replaceLocal(remote.quotes,remote.zones,remote.defaults,saved,data.zones,data.defaults)
    apply(next,remote)
    remember({...options,version:online,time:info.发布时间,local:await fingerprint(remote)})
    setProgress('已下载并保存到本机 · '+summary(remote))
  }
  useEffect(()=>{
    if(!visible){once.current=false;return}
    if(busy||running||once.current)return
    once.current=true
    if(options.sheet&&options.auto)void run(()=>download(true))
  },[visible,busy,running,options])
  const disabled=busy||running
  return <>
    <button disabled={disabled} className="fr-sync-button" aria-expanded={open}
      onClick={()=>{setOpen(!open);setToken('');setEdit(!options.sheet)}}>{running?'同步中…':'维格表同步'}</button>
    {(open||progress||error)&&<section className="fr-sync" aria-label="维格表同步">
      {open&&<>
        <div className="fr-tools"><h3>维格表同步</h3>
          {options.sheet&&<button disabled={disabled} onClick={()=>{setEdit(!edit);setSheet(options.group?'':options.sheet);setToken('');setPrefix(options.group?.prefix||defaultPrefix);setSpace(options.group?.space||'');setSpaces([])}}>{edit?'返回':'连接设置'}</button>}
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
            <button className="fr-primary" onClick={()=>void run(bindGroup)}>连接或创建报价表</button></label>
          <p>同一空间站使用相同前缀即可连接。首次只创建缺少的表，请将这六张表保留在空间站最外层。</p>
          <div className="fr-sync-names">{tableNames(prefix.trim()||defaultPrefix).map(t=><span key={t}>{t}</span>)}</div>
          <details><summary>旧版单表连接</summary>
            <label>已有表格<input value={sheet} placeholder="粘贴表格链接或 dst 开头的 ID" onChange={e=>setSheet(e.target.value)}/>
              <div className="fr-tools"><button onClick={()=>void run(()=>bind('init'))}>初始化空表</button>
              <button onClick={()=>void run(()=>bind('connect'))}>保存并连接</button>
              <button onClick={()=>void run(()=>bind('create'))}>创建单表</button></div></label>
            <p>切换到多表前，如单表中有更新的报价，请先同步到本地。</p>
          </details>
          {exists&&<button onClick={()=>void run(disconnect)}>移除本机凭据</button>}
        </fieldset>:<>
          <div className="fr-tools">{options.group?<><b>{options.group.prefix}-00-目录</b>
            <span>云途 · 急速 · YWD · 顺丰 · 4PX</span></>:<><span>专用表</span><b>{options.sheet}</b>
            <button disabled={disabled} onClick={()=>void run(async()=>{await navigator.clipboard.writeText(options.sheet);setProgress('已复制表 ID')})}>复制表 ID</button></>}
            <span>云端发布时间　{options.time?new Date(options.time).toLocaleString():'尚未同步'}</span>
          </div>
          <p>本机　{summary(data)}</p>
          <div className="fr-tools">
            <button className="fr-primary" disabled={disabled} onClick={()=>void run(()=>download())}>同步到本地</button>
            <button disabled={disabled||!saved.length} onClick={()=>void run(upload)}>上传并替换云端</button>
            <label><input type="checkbox" disabled={disabled} checked={options.auto} onChange={e=>remember({...options,auto:e.target.checked})}/> 进入物流报价时自动下载新版</label>
          </div>
          <details><summary>如何在维格表里查看目录和改价？</summary>
            {options.group?<p>打开「{options.group.prefix}-00-目录」可修改汇率和利润率，也可查看每个渠道的报价条数和明细表名。按物流商打开相应的明细表即可改价。</p>:
              <p>按「记录类型」筛选。渠道目录可按物流商分组，查看渠道、货物标签和报价条数。</p>}
            <p>报价明细按国家和重量段列出。只修改已有金额的格子，公斤价和每票费或首重费和续重费均可填 0。</p>
            <p>计算设置可改汇率和利润率百分比，20 表示 20%。请勿修改同步数据或删除行。在线改完，其他电脑点「同步到本地」。</p>
          </details>
          <p>上传会清除云端旧数据，含未下载的在线修改。请勿同时上传或编辑。</p>
        </>}
      </>}
      {progress&&<p role="status">{progress}</p>}
      {error&&<p role="alert">{error}</p>}
      {!open&&!running&&<button onClick={()=>{setError('');setProgress('')}}>关闭提示</button>}
    </section>}
  </>
}
