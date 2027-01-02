import ImportWorker from '../lib/freight/import.worker?worker&inline'
import {useEffect,useRef,useState} from 'react'
import {adjust,carriers,type Channel,type Rate} from '../lib/freight/rates'
import {commit,loadQuotes,revised,type Saved} from '../lib/freight/storage'
import './freight.css'

const number=(value:number)=>Number(value.toFixed(6)).toString()
const message=(e:unknown)=>e instanceof Error?e.message:String(e)
const label=(c:Channel)=>c.carrier+' · '+c.name
const matches=(s:string,q:string)=>s.toLowerCase().includes(q.trim().toLowerCase())
const places=(c:Channel)=>new Set(c.rates.map(r=>r.country)).size
const valid=(c:Channel)=>!!c.rates.length&&!c.issues.length
type Preview={name:string;items:Channel[]}
type Method='set'|'add'|'percent'|'reset'

export function Freight(){
  const [saved,setSaved]=useState<Saved[]>([])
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
  const [busy,setBusy]=useState(true)
  const [error,setError]=useState('')
  const worker=useRef<Worker|null>(null)
  const table=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    let active=true
    loadQuotes().then(list=>{if(active)setSaved(list)}).catch(e=>setError(message(e))).finally(()=>{if(active)setBusy(false)})
    return ()=>{active=false;worker.current?.terminate()}
  },[])
  const all=file?.items??saved.map(x=>x.active)
  const visible=all.filter(c=>(!carrier||c.carrier===carrier)&&matches(label(c)+' '+c.code,query))
  const channel=visible.find(c=>c.key===focus)??visible[0]
  const stored=saved.find(v=>v.key===channel?.key)
  const mixed=channel?.rates.some(r=>r.stepped!==channel.stepped)
  const stepped=mixed?step:channel?.stepped
  const rows=channel?.rates.filter(r=>r.stepped===stepped&&matches(r.country+' '+r.region,region))??[]
  const choices=file?.items.filter(c=>selected.includes(c.key)&&valid(c))??[]
  const replaced=choices.filter(c=>saved.some(s=>s.key===c.key))
  const checked=rows.filter(r=>marked.includes(r.row))
  const field=fee?'adjustedFee':'adjusted'
  const first=stepped?'首重费':'公斤价'
  const second=stepped?'续重费':'每票费'
  const names=[...new Set(all.map(c=>c.carrier))]
  function reset(key=''){
    setFocus(key);setMarked([]);setRegion('');setStep(false);setAmount('');setFee(false)
    table.current?.scrollTo(0,0)
  }
  function mode(next?:Preview,key=''){
    setFile(next);setSelected([]);setCarrier('');setQuery('');setStatus('');setError('');reset(key)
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
        else mode({name:input.name,items:data.channels})
      }
      task.onerror=()=>{stop();setError('读取失败，请检查 Excel 文件格式')}
      task.postMessage(input)
    }catch(e){stop();setError(message(e))}
  }
  async function save(changes:Saved[],notice:string,remove=false){
    if(busy||!changes.length)return
    setBusy(true);setError('');setStatus('')
    try{
      await commit(changes,saved,remove)
      const remaining=saved.filter(s=>!changes.some(v=>v.key===s.key))
      setSaved(remove?remaining:[...changes,...remaining])
      if(file)mode(undefined,changes[0].key)
      else reset(remove?'':changes[0].key)
      setStatus(notice)
    }catch(e){setError(message(e))}
    finally{setBusy(false)}
  }
  function importSelected(){
    if(!file||!choices.length)return
    const count=choices.reduce((s,c)=>s+c.rates.length,0)
    const warning=replaced.length?'\n将替换以下渠道的当前价格（含手动调价），并保留上一个版本。\n'+replaced.map(c=>label(c)+' '+(c.date||'日期未标明')).join('\n'):''
    if(!confirm('确定导入 '+choices.length+' 个渠道、'+count+' 条报价？其他渠道保持不变。'+warning))return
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
    return <td className="fr-num">{current!=null&&<del>{number(base)}</del>}{number(current??base)}
      {!file&&marked.includes(r.row)&&fee===isFee&&(amount||method==='reset')&&<strong> → {previewPrice(r)}</strong>}</td>
  }
  const enabled=visible.filter(valid).map(c=>c.key)
  const allVisible=!!enabled.length&&enabled.every(k=>selected.includes(k))
  return <main className="freight">
    <header><div><h2>物流报价</h2><span>本机报价库　{saved.length} 个渠道 · 原始报价与调价分开保存</span></div>
      <div className="fr-tools">
        {file&&<button disabled={busy} onClick={()=>mode()}>返回报价库</button>}
        <label className={'fr-file'+(busy?' busy':'')}>{file?'更换文件':'导入报价表'}
          <input disabled={busy} type="file" accept=".xlsx" aria-label="选择报价表" onChange={e=>{
            const input=e.target.files?.[0];e.target.value='';if(input)read(input)
          }}/></label>
      </div>
    </header>
    {status&&<p role="status">{status}</p>}{error&&<p role="alert">{error}</p>}
    {!file&&!saved.length&&!busy?<section className="fr-empty">
      <h3>从物流商的 Excel 报价表开始</h3>
      <p>选择一个 .xlsx 文件，核对价格后只勾选需要的渠道。报价表在本机读取。</p>
      <div>{carriers.map(v=><b key={v}>{v}</b>)}</div>
    </section>:<>
      {file&&<div className="fr-import"><div><b>导入预览　{file.name}</b>
        <p>识别出 {all.length} 个渠道，已选 {choices.length} 个，含 {replaced.length} 个已有渠道。{names.includes('顺丰')?'顺丰按每个工作表最新生效批次读取折后价。':''}</p></div>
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
          {file&&<label className="fr-all"><input type="checkbox" checked={allVisible} disabled={!enabled.length} onChange={()=>
            setSelected(allVisible?selected.filter(k=>!enabled.includes(k)):[...new Set([...selected,...enabled])])}/> 全选筛选结果（{enabled.length}）</label>}
          <div className="fr-list">
            {visible.map(c=><div key={c.key} className="fr-item" data-active={c.key===channel?.key}>
              {file&&<input type="checkbox" aria-label={'导入 '+c.name} disabled={!valid(c)||busy} checked={selected.includes(c.key)}
                onChange={()=>{setSelected(selected.includes(c.key)?selected.filter(k=>k!==c.key):[...selected,c.key]);reset(c.key)}}/>}
              <button onClick={()=>reset(c.key)}><b>{c.name}</b><small>{c.carrier} · {c.rates.length} 条 · {c.date||'未标日期'}
                {!valid(c)?' · 待核对':file&&saved.some(v=>v.key===c.key)?' · 已有':''}</small></button>
            </div>)}
            {!visible.length&&<p>无匹配渠道</p>}
          </div>
        </aside>
        {channel&&<section className="fr-detail">
          <div className="fr-tools"><h3>{label(channel)}</h3>
            {!file&&stored&&<>
              {stored.previous&&<button disabled={busy} onClick={()=>{
                if(stored.previous&&confirm('恢复上次保存的版本？当前版本将成为可回退版本。'))void save([revised(stored.previous,stored.previous.source,stored.active)],'已恢复上个版本')
              }}>恢复上个版本</button>}
              <button disabled={busy} onClick={()=>{if(confirm('删除 '+label(channel)+' 及其本机历史版本？'))void save([stored],'已删除该渠道',true)}}>删除渠道</button>
            </>}
          </div>
          <p>{channel.code&&channel.code+' · '}{channel.date||'生效日期未标明'} · {places(channel)} 个目的地 · 工作表「{channel.sheet}」</p>
          {!file&&stored&&<p>来源　{stored.active.source}　·　{new Date(stored.active.updated).toLocaleString()}</p>}
          {!valid(channel)&&<p role="alert">本渠道暂缓导入。{channel.issues.slice(0,3).join('，')||'没有有效报价'}</p>}
          <div className="fr-tools">
            {mixed&&[false,true].map(v=><button key={String(v)} aria-pressed={v===step} onClick={()=>{setStep(v);setMarked([]);setAmount('')}}>{v?'首重 / 续重':'公斤价 / 每票费'}</button>)}
            <input type="search" placeholder="国家、区域、末端商" value={region} onChange={e=>{setRegion(e.target.value);setMarked([])}}/>
            <span>{rows.length} 条</span>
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
              <th>原行</th><th>国家 / 地区</th><th>分区 / 末端</th><th>重量段 (kg)</th>
              <th className="fr-num">{first} (元)</th><th className="fr-num">{second} (元)</th><th>时效</th><th>备注</th>
            </tr></thead><tbody>{rows.map(r=><tr key={r.row} data-mark={marked.includes(r.row)}>
              {!file&&<td><input aria-label={'选择第 '+r.row+' 行'} type="checkbox" checked={marked.includes(r.row)} onChange={()=>setMarked(marked.includes(r.row)?marked.filter(i=>i!==r.row):[...marked,r.row])}/></td>}
              <td>{r.row}</td><td>{r.country}</td><td>{r.region||'—'}</td><td>{r.band}</td>{cell(r,false)}{cell(r,true)}
              <td>{r.eta||'—'}</td><td>{r.note&&<details><summary>查看</summary>{r.note}</details>}</td>
            </tr>)}</tbody></table>
            {!rows.length&&<p>暂无匹配的报价</p>}
          </div>
          <p>金额为原表基础报价。每票费指挂号费或操作费，附加费、税费、特殊分区和折扣规则请核对原表。</p>
        </section>}
      </div>
    </>}
  </main>
}
