import {FreightManual,type ManualMode} from './FreightManual'
import {FreightSync} from './FreightSync'
import {PriceField,type UpdatePrice} from './FreightPrices'
import {editPrice} from '../lib/freight/prices'
import {attachZones,type Table} from '../lib/freight/zones'
import {FreightCalculator,CargoTag,chargeInfo} from './FreightCalculator'
import {LabelEditor} from './FreightFields'
import {countryMatches,grams,allLabels,labelsOf,withLabels,weightInput} from '../lib/freight/quote'
import ImportWorker from '../lib/freight/import.worker?worker&inline'
import {useEffect,useRef,useState} from 'react'
import {adjust,carriers,type Channel,type Rate} from '../lib/freight/rates'
import {commit,loadCompanies,saveCompanies,loadQuotes,loadZones,revised,loadDefaults,saveDefault,type Defaults,type Saved} from '../lib/freight/storage'
import './freight.css'

const number=(value:number)=>Number(value.toFixed(6)).toString()
const message=(e:unknown)=>e instanceof Error?e.message:String(e)
const label=(c:Channel)=>c.carrier+' · '+c.name
const matches=(s:string,q:string)=>s.toLowerCase().includes(q.trim().toLowerCase())
const places=(c:Channel)=>new Set(c.rates.map(r=>r.code||r.country)).size
const valid=(c:Channel)=>!!c.rates.length&&!c.issues.length
type Preview={name:string;items:Channel[];tables:Table[]}
type Method='set'|'add'|'percent'|'reset'

export function Freight({visible:pageVisible=true}:{visible?:boolean}={}){
  const [syncing,lockSync]=useState(false)
  const [defaults,setDefaults]=useState<Defaults>({exchange:'',margin:''})
  const [preferenceError,setPreferenceError]=useState('')
  function changeDefault(key:keyof Defaults,value:string){
    setDefaults(previous=>({...previous,[key]:value}))
    saveDefault(key,value).then(()=>setPreferenceError('')).catch(()=>setPreferenceError('汇率或利润保存失败，请检查本机存储。'))
  }
  const [calculator,setCalculator]=useState(false)
  const [tag,setTag]=useState('')
  const [testWeight,setTestWeight]=useState('')
  const [tables,setTables]=useState<Table[]>([])
  const [manual,setManual]=useState<ManualMode>()
  const [companies,setCompanies]=useState<string[]>([])
  const [saved,showSaved]=useState<Saved[]>([])
  const latest=useRef<Saved[]>([])
  function setSaved(items:Saved[]){latest.current=items;showSaved(items)}
  const writes=useRef(Promise.resolve())
  const [pending,setPending]=useState(0)
  const [file,setFile]=useState<Preview>()
  const [selected,setSelected]=useState<string[]>([])
  const [focus,setFocus]=useState('')
  const [query,setQuery]=useState('')
  const [carrier,setCarrier]=useState('')
  const [region,setRegion]=useState('')
  const [step,setStep]=useState(false)
  const [marked,setMarked]=useState<number[]>([])
  const [method,setMethod]=useState<Method>('add')
  const [amount,setAmount]=useState('')
  const [fee,setFee]=useState(false)
  const [status,setStatus]=useState('')
  const [working,setBusy]=useState(true)
  const busy=working||pending>0||syncing
  const [error,setError]=useState('')
  const worker=useRef<Worker|null>(null)
  const table=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    let active=true
    Promise.all([loadQuotes(),loadZones(),loadDefaults(),loadCompanies()]).then(([list,stored,values,registered])=>{if(active){setCompanies(registered);setSaved(list);setTables(stored);setDefaults(values)}}).catch(e=>setError(message(e))).finally(()=>{if(active)setBusy(false)})
    return ()=>{active=false;worker.current?.terminate()}
  },[])
  const all=file?.items??saved.map(x=>x.active)
  const options=allLabels(file?[...all,...saved.map(s=>s.active)]:all)
  const visible=all.filter(c=>(!tag||labelsOf(c).includes(tag))&&(!carrier||c.carrier===carrier)&&matches(label(c)+' '+c.code,query))
  const channel=visible.find(c=>c.key===focus)??visible[0]
  const stored=saved.find(v=>v.key===channel?.key)
  const mixed=channel?.rates.some(r=>r.stepped!==channel.stepped)
  const stepped=mixed?step:channel?.stepped
  const g=weightInput(testWeight,false)
  const rows=channel?.rates.filter(r=>r.stepped===stepped&&(countryMatches(r,region)||matches(r.area,region))&&
    (!testWeight||(g>=r.fromG&&g<=r.toG)))??[]
  const choices=file?.items.filter(c=>selected.includes(c.key)&&valid(c))??[]
  const replaced=choices.filter(c=>saved.some(s=>s.key===c.key))
  const checked=rows.filter(r=>marked.includes(r.row))
  const field=fee?'adjustedFee':'adjusted'
  const first=stepped?'首重费':'公斤价'
  const second=stepped?'续重费':'每票费'
  const names=[...new Set([...all.map(c=>c.carrier),...(file?[]:companies)])]
  function beginManual(companyOnly=false,original?:Channel){
    setManual({companyOnly,carrier:carrier||channel?.carrier||companies[0]||'',original})
    setError('');setStatus('')
  }
  async function register(name:string){
    const next=[...companies,name]
    setBusy(true)
    try{
      await saveCompanies(next,companies)
      setCompanies(next)
      setStatus('已保存物流商「'+name+'」')
    }finally{setBusy(false)}
  }
  async function saveManual(next:Channel){
    if(!manual||busy)return
    const previous=manual.original?saved.find(s=>s.key===manual.original?.key)?.active:undefined
    const item=revised(next,'手动建表',previous)
    setBusy(true)
    try{
      await commit([item],saved)
      setSaved([item,...saved.filter(s=>s.key!==item.key)])
      mode(undefined,item.key)
      setManual(undefined)
      setStatus('已保存「'+label(next)+'」共 '+next.rates.length+' 条报价')
    }finally{setBusy(false)}
  }
  function reset(key=''){
    setFocus(key);setTestWeight('');setMarked([]);setRegion('');setStep(false);setAmount('');setFee(false)
    table.current?.scrollTo(0,0)
  }
  function mode(next?:Preview,key=''){
    setCalculator(false);setTag('');setFile(next);setSelected([]);setCarrier('');setQuery('');setStatus('');setError('');reset(key)
  }
  function read(input:File){
    if(busy)return
    setBusy(true);setError('');setStatus('正在本机识别渠道…')
    const stop=()=>{worker.current?.terminate();worker.current=null;setBusy(false);setStatus('')}
    try{
      const task=new ImportWorker()
      worker.current=task
      task.onmessage=({data})=>{
        stop()
        if(data.error)setError(data.error)
        else mode({name:input.name,tables:data.tables,items:data.channels.map((c:Channel)=>{
          const existing=saved.find(s=>s.key===c.key)?.active
          return existing?.customTag?withLabels(c,labelsOf(existing)):c
        })})
      }
      task.onerror=()=>{stop();setError('读取失败，请检查 Excel 文件格式')}
      task.postMessage(input)
    }catch(e){stop();setError(message(e))}
  }
  const newTables=file?.tables.length?[...tables.filter(t=>!file.tables.some(n=>n.code===t.code)),...file.tables]:undefined
  async function save(changes:Saved[],notice:string,remove=false){
    if(busy||(!changes.length&&!newTables))return
    setBusy(true);setError('');setStatus('')
    try{
      await commit(changes,saved,remove,newTables)
      if(newTables)setTables(newTables)
      const remaining=saved.filter(s=>!changes.some(v=>v.key===s.key))
      setSaved(remove?remaining:[...changes,...remaining])
      if(file)mode(undefined,changes[0]?.key)
      else reset(remove?'':changes[0].key)
      setStatus(notice)
    }catch(e){setError(message(e))}
    finally{setBusy(false)}
  }
  // Queue rapid Tab edits against the last committed version, without changing the
  // channel order, filter, selection or scroll position.
  const updatePrice:UpdatePrice=(key,row,patch)=>{
    setPending(n=>n+1);setError('');setStatus('')
    const job=writes.current.then(async()=>{
      const snapshot=latest.current
      const stored=snapshot.find(item=>item.key===key)
      if(!stored)throw Error('未找到渠道，请刷新报价库')
      const next=editPrice(stored,row,patch)
      if(next===stored)return
      await commit([next],snapshot)
      setSaved(snapshot.map(item=>item===stored?next:item))
      setStatus('已保存 '+next.active.name+' 第 '+row+' 行价格')
    }).finally(()=>setPending(n=>n-1))
    writes.current=job.catch(e=>{setStatus('');setError(message(e))})
    return job
  }
  function changeTag(labels:string[]){
    if(!channel||JSON.stringify(labels)===JSON.stringify(labelsOf(channel)))return
    setTag('');reset(channel.key)
    if(file)setFile({...file,items:file.items.map(c=>c===channel?withLabels(c,labels):c)})
    else if(stored)void save([revised(withLabels(stored.active,labels),stored.active.source,stored.active)],'已保存货物标签')
  }
  function updateMaps(){
    if(!newTables||!confirm('更新本机共享的云途邮编分区？不会导入或修改任何报价、调价及标签。'))return
    void save([],'已更新云途邮编分区，价格和标签保持不变')
  }
  function importSelected(){
    if(!file||!choices.length)return
    const count=choices.reduce((s,c)=>s+c.rates.length,0)
    const warning=replaced.length?'\n将替换以下渠道的当前价格（含手动调价），并保留上一个版本。\n'+replaced.map(c=>label(c)+' '+(c.date||'日期未标明')).join('\n'):''
    if(!confirm('确定导入 '+choices.length+' 个渠道、'+count+' 条报价？其他渠道报价保持不变。'+(newTables?'同时更新云途共享邮编表。':'')+warning))return
    void save(choices.map(c=>revised(c,file.name,saved.find(s=>s.key===c.key)?.active)),'已导入 '+choices.length+' 个渠道，共 '+count+' 条报价')
  }
  function change(r:Rate){
    if(method!=='reset'&&!amount.trim())throw Error('请输入调价金额')
    return adjust(r,field,method,Number(amount))
  }
  function adjustPrices(){
    if(!stored||!checked.length)return
    try{
      const rates=stored.active.rates.map(r=>checked.includes(r)?change(r):r)
      if(!confirm('确定调整「'+label(stored.active)+'」中 '+checked.length+' 行的'+(fee?second:first)+'？'))return
      void save([revised({...stored.active,rates},stored.active.source,stored.active)],'已保存 '+checked.length+' 行调价')
    }catch(e){setError(message(e))}
  }
  function previewPrice(r:Rate){
    try{
      const changed=change(r)
      return number(changed[field]??(fee?r.fee:r.price))
    }catch{return '—'}
  }
  function cell(r:Rate,isFee:boolean){
    const base=isFee?r.fee:r.price
    const current=isFee?r.adjustedFee:r.adjusted
    if(file||!channel)return <td className="fr-num">{number(current??base)}</td>
    const title='第 '+r.row+' 行'+(isFee?second:first)
    return <td className="fr-num fr-price-cell" data-adjusted={current!=null}>
      <PriceField key={channel.key} value={current??base} label={title} disabled={working}
        invalid={reason=>{setError(reason);setStatus('')}}
        save={v=>{void updatePrice(channel.key,r.row,isFee?{adjustedFee:v}:{adjusted:v})}}/>
      {current!=null&&<small>原 <del>{number(base)}</del></small>}
      {marked.includes(r.row)&&fee===isFee&&(amount||method==='reset')&&<strong> → {previewPrice(r)}</strong>}
    </td>
  }
  const enabled=visible.filter(valid).map(c=>c.key)
  const allVisible=!!enabled.length&&enabled.every(k=>selected.includes(k))
  return <main className="freight">
    <header><div><h2>物流报价</h2><span>本机报价库　{saved.length} 个渠道 · 原始报价与调价分开保存</span></div>
      <div className="fr-tools">
        {!file&&<FreightSync busy={busy||!!manual||!!preferenceError} visible={pageVisible} saved={saved} lock={lockSync}
          data={{quotes:saved.map(s=>s.active),zones:tables,defaults,companies}} apply={(items,remote)=>{
            setSaved(items);if(remote.companies)setCompanies(remote.companies);setTables(remote.zones);setDefaults(remote.defaults);mode()
          }}/>}
        {!manual&&<>
        {!file&&!calculator&&<>
          <button disabled={busy} onClick={()=>beginManual(true)}>新建物流商</button>
          <button disabled={busy} onClick={()=>beginManual()}>手动建表</button>
        </>}
        {!file&&saved.length>0&&<>
          <button aria-pressed={!calculator} onClick={()=>setCalculator(false)}>报价管理</button>
          <button aria-pressed={calculator} onClick={()=>setCalculator(true)}>报价计算</button>
        </>}
        {file&&<button disabled={busy} onClick={()=>mode()}>返回报价库</button>}
        <label className={'fr-file'+(busy?' busy':'')}>{file?'更换文件':'导入报价表'}
          <input disabled={busy} type="file" accept=".xlsx" aria-label="选择报价表" onChange={e=>{
            const input=e.target.files?.[0];e.target.value='';if(input)read(input)
          }}/></label>
        </>}
      </div>
    </header>
    <div className="fr-notice">{pending>0?<p role="status">正在保存价格…</p>:status&&<p role="status">{status}</p>}{error&&<p role="alert">{error}</p>}{preferenceError&&<p role="alert">{preferenceError}</p>}</div>
    <fieldset disabled={syncing||!!manual&&busy}>
    {manual?<FreightManual mode={manual} companies={companies} saved={saved} options={options}
      busy={busy} cancel={()=>setManual(undefined)} register={register} save={saveManual}/>:calculator&&!file&&saved.length?<FreightCalculator channels={attachZones(all,tables)} defaults={defaults} changeDefault={changeDefault}/>:!file&&!saved.length&&!busy?<section className="fr-empty">
      <h3>新建或导入报价表</h3>
      <p>没有 Excel 时，先新建物流商，再手动建表。同一家物流商可以保存多个渠道。已有 .xlsx 文件可直接导入。</p>
      <div>{[...companies,...carriers].map(v=><b key={v}>{v}</b>)}</div>
    </section>:<>
      {file&&<div className="fr-import"><div><b>导入预览　{file.name}</b>
        <p>识别出 {all.length} 个渠道，已选 {choices.length} 个，含 {replaced.length} 个已有渠道。{names.includes('顺丰')?'顺丰按每个工作表最新生效批次读取折后价。':''}</p></div>
        {newTables&&<button disabled={busy} onClick={updateMaps}>仅更新邮编</button>}
        <button className="fr-primary" disabled={busy||!choices.length} onClick={importSelected}>导入选中渠道（{choices.length}）</button>
      </div>}
      <div className="fr-grid">
        <aside>
          <div className="fr-tools">
            <select aria-label="物流公司" value={carrier} onChange={e=>{setCarrier(e.target.value);reset()}}>
              <option value="">全部公司</option>{names.map(c=><option key={c}>{c}</option>)}
            </select>
            <input type="search" placeholder="查找渠道或代码" value={query} onChange={e=>{setQuery(e.target.value);reset()}}/>
          </div>
          <div className="fr-filters">
            {['',...options].map(t=><button key={t} aria-pressed={tag===t} onClick={()=>{setTag(t);reset()}}>{t||'全部'}</button>)}
          </div>
          {file&&<label className="fr-all"><input type="checkbox" checked={allVisible} disabled={!enabled.length} onChange={()=>
            setSelected(allVisible?selected.filter(k=>!enabled.includes(k)):[...new Set([...selected,...enabled])])}/> 全选筛选结果（{enabled.length}）</label>}
          <div className="fr-list">
            {visible.map(c=><div key={c.key} className="fr-item" data-active={c.key===channel?.key}>
              {file&&<input type="checkbox" aria-label={'导入 '+c.name} disabled={!valid(c)||busy} checked={selected.includes(c.key)}
                onChange={()=>{setSelected(selected.includes(c.key)?selected.filter(k=>k!==c.key):[...selected,c.key]);reset(c.key)}}/>}
              <button onClick={()=>reset(c.key)}><b>{c.name}</b><small>{labelsOf(c).map(t=><CargoTag key={t} value={t}/>)} {c.carrier} · {c.rates.length} 条 · {c.date||'未标日期'}
                {!valid(c)?' · 待核对':file&&saved.some(v=>v.key===c.key)?' · 已有':''}</small></button>
            </div>)}
            {!visible.length&&<p>无匹配渠道</p>}
          </div>
        </aside>
        {!file&&!channel&&<section className="fr-detail"><p>{carrier||'当前筛选'}下暂无匹配的报价表。</p>
          <div className="fr-tools"><button disabled={busy} onClick={()=>beginManual()}>手动建表</button></div></section>}
        {channel&&<section className="fr-detail">
          <div className="fr-tools"><h3>{label(channel)}</h3>
            <LabelEditor key={channel.key} channel={channel} options={options} save={changeTag} busy={busy}/>
            {!file&&stored&&<>
              {channel.manual&&<button disabled={busy} onClick={()=>beginManual(false,channel)}>编辑表格</button>}
              {stored.previous&&<button disabled={busy} onClick={()=>{
                if(stored.previous&&confirm('恢复上次保存的版本？当前版本将成为可回退版本。'))void save([revised(stored.previous,stored.previous.source,stored.active)],'已恢复上个版本')
              }}>恢复上个版本</button>}
              <button disabled={busy} onClick={()=>{if(confirm('删除 '+label(channel)+' 及其本机历史版本？'))void save([stored],'已删除该渠道',true)}}>删除渠道</button>
            </>}
          </div>
          <p>{channel.code&&channel.code+' · '}{channel.date||'生效日期未标明'} · {places(channel)} 个目的地 · 工作表「{channel.sheet}」{(newTables??tables).length>0&&" · 云途邮编表已加载"}</p>
          {!file&&stored&&<p>来源　{stored.active.source}　·　{new Date(stored.active.updated).toLocaleString()}</p>}
          {!valid(channel)&&<p role="alert">本渠道暂缓导入。{channel.issues.slice(0,3).join('，')||'没有有效报价'}</p>}
          <div className="fr-tools">
            {mixed&&[false,true].map(v=><button key={String(v)} aria-pressed={v===step} onClick={()=>{setStep(v);setMarked([]);setAmount('')}}>{v?'首重 / 续重':'公斤价 / 每票费'}</button>)}
            <input type="search" placeholder="国家 / 英文 / 代码 / 分区" value={region} onChange={e=>{setRegion(e.target.value);setMarked([])}}/>
            <input className="fr-grams" aria-label="筛选重量" type="number" min="1" placeholder="按克数查区间" value={testWeight}
              onChange={e=>{setTestWeight(e.target.value);setMarked([])}}/>
            <span>{rows.length} 条</span>
            {!file&&<span>直接改价，回车或移开焦点保存，Esc 取消</span>}
          </div>
          {!file&&<div className="fr-tools fr-bulk">
            <b>已选 {checked.length} 行</b>
            <select aria-label="调价字段" value={fee?'fee':'price'} onChange={e=>setFee(e.target.value==='fee')}><option value="price">{first}</option><option value="fee">{second}</option></select>
            <select aria-label="调价方式" value={method} onChange={e=>{setMethod(e.target.value as Method);setAmount('')}}>
              <option value="add">增减金额</option><option value="percent">增减百分比</option><option value="set">指定价格</option><option value="reset">恢复原价</option>
            </select>
            {method!=='reset'&&<input type="number" step="any" aria-label="调整值" placeholder={method==='percent'?'例如 -5%':'例如 -2'} value={amount} onChange={e=>setAmount(e.target.value)}/>}
            <button className="fr-primary" disabled={busy||!checked.length||(method!=='reset'&&!amount)} onClick={adjustPrices}>确认调价</button>
          </div>}
          <div className="fr-table" ref={table}>
            <table><thead><tr>
              {!file&&<th><input type="checkbox" aria-label="选择当前筛选行" checked={!!rows.length&&checked.length===rows.length}
                onChange={e=>setMarked(e.target.checked?rows.map(r=>r.row):[])}/></th>}
              <th>原行</th><th>国家 / 地区</th><th>分区 / 末端</th><th>重量区间（克）</th>
              <th className="fr-num">{first} (元)</th><th className="fr-num">{second} (元)</th><th>起重 / 进位</th><th>时效</th><th>备注</th>
            </tr></thead><tbody>{rows.map(r=><tr key={channel.key+":"+r.row} data-mark={marked.includes(r.row)}>
              {!file&&<td><input aria-label={'选择第 '+r.row+' 行'} type="checkbox" checked={marked.includes(r.row)} onChange={()=>setMarked(marked.includes(r.row)?marked.filter(i=>i!==r.row):[...marked,r.row])}/></td>}
              <td>{r.row}</td><td title={'原表 '+r.country+' '+r.region}><b>{r.countryCh} · {r.code||'待匹配'}</b><small>{r.countryEn}</small>
                {r.warning&&<small className="fr-alert">{r.warning}</small>}</td>
              <td>{r.area||'—'}</td><td title={'原表 '+r.band}><b>{grams(r)}</b></td>{cell(r,false)}{cell(r,true)}
              <td title={chargeInfo(r)}>{r.blocked?'不可达':(r.minimum||r.increment)+' g / '+r.increment+' g'}</td>
              <td>{r.eta||'—'}</td><td>{r.note&&<details><summary>查看</summary>{r.note}</details>}</td>
            </tr>)}</tbody></table>
            {!rows.length&&<p>暂无匹配的报价</p>}
          </div>
          <p>重量区间含两端，悬停可查看原表写法。每票费含表内挂号费或操作费，特殊规则请核对原表。</p>
        </section>}
      </div>
    </>}
    </fieldset>
  </main>
}
