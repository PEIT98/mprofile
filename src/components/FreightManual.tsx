import {useState} from 'react'
import {countryList,destination} from '../lib/freight/countries'
import {buildManual,companyName,draft,newEntry,type Entry,type ManualDraft} from '../lib/freight/manual'
import {carriers,type Channel} from '../lib/freight/rates'
import type {Saved} from '../lib/freight/storage'
import './freightManual.css'

export type ManualMode={companyOnly?:boolean;carrier:string;original?:Channel}
type Props={
  mode:ManualMode;companies:string[];saved:Saved[];options:string[];busy:boolean;cancel:()=>void
  register:(name:string)=>Promise<void>;save:(channel:Channel)=>Promise<void>
}
export function FreightManual({mode,companies,saved,options,busy,cancel,register,save}:Props){
  const all=saved.map(s=>s.active)
  const names=[...new Set([...companies,...all.map(c=>c.carrier),...carriers])]
  const [form,setForm]=useState(()=>draft(mode.carrier,mode.original))
  const [creating,setCreating]=useState(!!mode.companyOnly)
  const [company,setCompany]=useState('')
  const [custom,setCustom]=useState('')
  const [error,setError]=useState('')
  const [dirty,setDirty]=useState(false)
  const stepped=form.stepped
  function patch(changes:Partial<ManualDraft>){
    setDirty(true);setError('');setForm({...form,...changes})
  }
  function update(i:number,changes:Partial<Entry>){
    patch({rows:form.rows.map((row,n)=>n===i?{...row,...changes}:row)})
  }
  function insert(i:number,next:Entry){
    const rows=form.rows.slice()
    rows.splice(i+1,0,next)
    patch({rows})
  }
  function toggle(tag:string){
    const labels=form.labels.includes(tag)?form.labels.filter(t=>t!==tag):
      tag==='待确认'?[tag]:[...form.labels.filter(t=>t!=='待确认'),tag]
    patch({labels})
  }
  function switchBilling(next:boolean){
    if(next===stepped)return
    if(form.rows.some(r=>r.price||r.fee)&&!confirm('切换计费方式将清空本次编辑中的价格并重置计重参数，继续？'))return
    const {minimum,increment}=newEntry(next)
    patch({stepped:next,rows:form.rows.map(r=>({...r,price:'',fee:'',minimum,increment,original:undefined}))})
  }
  async function create(continueEditing:boolean){
    try{
      const name=companyName(company,names)
      await register(name)
      if(!continueEditing){cancel();return}
      patch({carrier:name})
      setCompany('');setCreating(false)
    }catch(e){setError(e instanceof Error?e.message:String(e))}
  }
  async function submit(){
    try{
      const labels=custom.trim()?[...form.labels.filter(t=>t!=='待确认'),custom.trim()]:form.labels
      await save(buildManual({...form,labels},all,mode.original))
    }catch(e){setError(e instanceof Error?e.message:String(e))}
  }
  function input(row:Entry,i:number,key:Exclude<keyof Entry,'original'>,label:string,placeholder='',numeric=false){
    return <input value={row[key]} aria-label={'第 '+(i+1)+' 行'+label} placeholder={placeholder}
      inputMode={numeric?'decimal':undefined} list={key==='country'?'fr-destinations':undefined}
      onChange={e=>update(i,{[key]:e.target.value})} maxLength={key==='note'?300:80}
      onBlur={e=>{
        if(key==='country'){
          const dest=destination(e.target.value)
          if(dest&&dest.countryCh!==row.country)update(i,{country:dest.countryCh})
        }
      }}/>
  }
  return <section className="fr-detail fr-manual">
    <div className="fr-tools"><h3>{creating?'新建物流商':mode.original?'编辑手工报价表':'手动建表'}</h3>
      <button disabled={busy} onClick={()=>{
        if(creating&&!mode.companyOnly){setCreating(false);setError('');return}
        if(!dirty||confirm('放弃本次未保存的表格修改？已保存的物流商会保留。'))cancel()
      }}>取消</button>
      {!creating&&<button className="fr-primary" disabled={busy} onClick={()=>void submit()}>保存报价表</button>}
    </div>
    {error&&<p role="alert">{error}</p>}
    {creating?<div className="fr-tools fr-company">
      <label>物流商名称<input autoFocus value={company} maxLength={60} placeholder="输入公司名称"
        onChange={e=>{setCompany(e.target.value);setError('')}}/></label>
      {!dirty&&mode.companyOnly&&<button disabled={busy} onClick={()=>void create(false)}>仅保存公司</button>}
      <button className="fr-primary" disabled={busy} onClick={()=>void create(true)}>{mode.companyOnly&&!dirty?'保存并建表':'保存并选用'}</button>
    </div>:<>
      <div className="fr-tools fr-manual-meta">
        <label>物流商<select value={form.carrier} onChange={e=>patch({carrier:e.target.value})}>
          <option value="">选择公司</option>{names.map(n=><option key={n}>{n}</option>)}
        </select></label>
        <button onClick={()=>{setCreating(true);setError('')}}>＋ 新建物流商</button>
        <label>渠道表名称<input placeholder="例如 经济小包" value={form.name} maxLength={100} onChange={e=>patch({name:e.target.value})}/></label>
        <label>渠道代码<input placeholder="选填" value={form.code} maxLength={40} onChange={e=>patch({code:e.target.value})}/></label>
        <label>生效日期<input type="date" value={form.date} onChange={e=>patch({date:e.target.value})}/></label>
      </div>
      <div className="fr-tools fr-manual-labels"><b>货物标签</b>
        {[...new Set([...options,...form.labels])].map(t=><button key={t} aria-pressed={form.labels.includes(t)} onClick={()=>toggle(t)}>{t}</button>)}
        <input aria-label="自定义货物标签" placeholder="自定义标签" value={custom} maxLength={24} onChange={e=>setCustom(e.target.value)}/>
        <button disabled={!custom.trim()} onClick={()=>{if(!form.labels.includes(custom.trim()))toggle(custom.trim());setCustom('')}}>添加</button>
      </div>
      <div className="fr-tools fr-bulk"><b>计费方式</b>
        <button aria-pressed={!stepped} onClick={()=>switchBilling(false)}>公斤价 ＋ 每票费</button>
        <button aria-pressed={stepped} onClick={()=>switchBilling(true)}>首重 ＋ 续重</button>
        <span>{stepped?'超出首重的部分按续重单位向上取整。':'按计费重计算公斤运费，再加每票费。固定票价可把公斤价填 0。'}</span>
      </div>
      <p>重量单位为克，区间含两端。例如 1–500、501–1000。分区可留空，澳大利亚和阿根廷可填 1区、2区。费用单位为元。</p>
      <datalist id="fr-destinations">{countryList.map(c=><option key={c.code} value={c.countryCh}>{c.code} · {c.countryEn}</option>)}</datalist>
      <div className="fr-table"><table><thead><tr>
        <th>行</th><th>国家 / 地区</th><th>分区</th><th>从 (g)</th><th>至 (g)</th>
        <th>{stepped?'首重 (g)':'起重 (g)'}</th><th>{stepped?'续重 (g)':'进位 (g)'}</th>
        <th>{stepped?'首重费':'公斤价'}</th><th>{stepped?'续重费':'每票费'}</th><th>时效</th><th>备注</th><th>操作</th>
      </tr></thead><tbody>{form.rows.map((r,i)=><tr key={i}>
        <td>{i+1}</td><td>{input(r,i,'country','国家','中文 / 代码')}</td><td>{input(r,i,'area','分区','选填')}</td>
        <td>{input(r,i,'from','起始重量','1',true)}</td><td>{input(r,i,'to','结束重量','500',true)}</td>
        <td>{input(r,i,'minimum',stepped?'首重':'起重','',true)}</td><td>{input(r,i,'increment',stepped?'续重':'进位','',true)}</td>
        <td>{input(r,i,'price',stepped?'首重费':'公斤价','0.00',true)}</td><td>{input(r,i,'fee',stepped?'续重费':'每票费','0.00',true)}</td>
        <td>{input(r,i,'eta','时效','选填')}</td><td>{input(r,i,'note','备注','选填')}</td>
        <td><button onClick={()=>insert(i,newEntry(stepped,r))}>下一段</button>
          <button onClick={()=>insert(i,{...r,original:undefined})}>复制</button>
          <button disabled={form.rows.length===1} onClick={()=>patch({rows:form.rows.filter((_,n)=>n!==i)})}>删除</button></td>
      </tr>)}</tbody></table></div>
      <div className="fr-tools"><button onClick={()=>insert(form.rows.length-1,newEntry(stepped))}>＋ 新增报价行</button>
        <span>共 {form.rows.length} 行　「下一段」会沿用国家、分区和计重规则。</span></div>
    </>}
  </section>
}
