import {useContext,useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {open} from '@tauri-apps/plugin-shell'
import {SourceCalculator} from './SourceCalculator'
import {offerId,orderCountry,reference} from '../lib/sourceQuote'
import './sourceQuote.css'
import {BuyerOffer,BuyerLink} from '../hooks/useBuyer'
import type {ProfileWithStatus} from '../types/profile'
import type {Product,Row} from '../lib/orderSearch'
import {profileKey} from '../lib/profileOrder'
import {parseSource,encodeSource,sourceLink,type SourceDraft} from '../lib/sources'
import {loadSource,saveSource,type Target,type Source} from '../lib/dxm/sources'
import {runtime} from '../lib/dxm/runtime'

type Props={
  order?:Pick<Row,'countryCode'|'country'|'postal'|'contact'|'orderId'>;item:Product;owner:string;profile:ProfileWithStatus;acquire:(key:string)=>Promise<()=>void>
  children:ReactNode;pending:Set<string>
}
const message=(e:unknown)=>e instanceof Error?e.message:String(e)

export function ProductSource({order,item,owner,profile,acquire,children,pending}:Props){
  const buyer=useContext(BuyerLink)
  const fetchOffer=useContext(BuyerOffer)
  const country=orderCountry(order?.countryCode,order?.country||order?.contact?.country)
  const postal=order?.contact?.zip||order?.postal||''
  const [offers,setOffers]=useState<Record<string,ReturnType<typeof reference>>>({})
  const [loading,setLoading]=useState('')
  const [selected,setSelected]=useState('')
  const button=useRef<HTMLButtonElement>(null)
  const preview=useRef<HTMLDivElement>(null)
  const dialog=useRef<HTMLDialogElement>(null)
  const timer=useRef<number|undefined>(undefined)
  const generation=useRef(0)
  const editing=useRef(false)
  const baseline=useRef<{target:Target;data:Source}|undefined>(undefined)
  const saving=useRef(false)
  const dirty=useRef(false)
  const revision=useRef(0)
  const queued=useRef<SourceDraft|undefined>(undefined)
  const [draft,setDraft]=useState<SourceDraft>()
  const [mode,setMode]=useState<'preview'|'edit'>()
  const [count,setCount]=useState<number>()
  const [error,setError]=useState('')
  const [linkError,setLinkError]=useState('')
  const [busy,setBusy]=useState(false)
  const key=profileKey(profile)
  const token='source/'+key+'/'+item.productRowId
  const unavailable=!item.productRowId || !/^[1-9]\d{0,31}$/.test(item.productRowId)
  useLayoutEffect(()=>()=>{
    clearTimeout(timer.current)
    generation.current++
    pending.delete(token)
  },[pending,token])
  useLayoutEffect(()=>{
    if(mode==='edit'){
      const el=dialog.current!
      el.showModal()
      return ()=>el.close()
    }
  },[mode])
  useLayoutEffect(()=>{
    if(mode==='preview'){
      const el=preview.current!,trigger=button.current!
      el.showPopover?.()
      const place=()=>{
        const rect=trigger.getBoundingClientRect()
        const width=el.offsetWidth
        const left=Math.max(6,Math.min(rect.right-width,document.documentElement.clientWidth-width-6))
        // Measure the normal layout before choosing a side. The bottom header
        // changes spacing, so measure again after moving it.
        el.classList.remove('source-above')
        const above=rect.bottom+el.offsetHeight+10>innerHeight && rect.top>innerHeight-rect.bottom
        el.style.left=left+'px'
        el.classList.toggle('source-above',above)
        el.style.setProperty('--edit-inset',Math.max(0,left+width-rect.right)+'px')
        el.style.top=Math.max(6,above?rect.top-el.offsetHeight-4:rect.bottom+4)+'px'
      }
      place()
      const hide=()=>{if(!editing.current)setMode(undefined)}
      window.addEventListener('scroll',hide,true)
      window.addEventListener('resize',place)
      return ()=>{
        if(el.isConnected && el.matches(':popover-open'))el.hidePopover?.()
        window.removeEventListener('scroll',hide,true)
        window.removeEventListener('resize',place)
      }
    }
  },[mode,draft,error,linkError])

  async function load(reload=false){
    setOffers({});setLoading('');setSelected('')
    const turn=++generation.current
    const target={owner,orderProductId:item.productRowId||'',platform:item.platform||''}
    setError('');setLinkError('');setDraft(undefined);baseline.current=undefined
    if(!target.platform){setError('缺少商品平台，请刷新订单');return}
    if(reload)runtime.invalidate(key,['sources'])
    try{
      const release=await acquire(key)
      try{
        if(turn!==generation.current)return
        const data=await loadSource(profile,target)
        if(turn!==generation.current)return
        baseline.current={target,data}
        const value=parseSource(data.raw)
        setDraft(value);setCount(value.links.filter(Boolean).length)
      }finally{release()}
    }catch(e){if(turn===generation.current){setError(message(e));setCount(undefined)}}
  }
  function hover(){
    if(unavailable || editing.current)return
    clearTimeout(timer.current)
    timer.current=window.setTimeout(()=>{setMode('preview');void load()},300)
  }
  function leave(){
    clearTimeout(timer.current)
    if(!editing.current)timer.current=window.setTimeout(()=>{if(!editing.current){generation.current++;setMode(undefined)}},220)
  }
  function edit(){
    clearTimeout(timer.current)
    if(editing.current||unavailable)return
    editing.current=true
    setMode('edit')
    if(mode!=='preview')void load()
  }
  function update(next:SourceDraft){
    queued.current=undefined
    revision.current++
    dirty.current=true
    pending.add(token)
    setDraft(next);setError('');setLinkError('')
  }
  async function save(next=draft){
    const original=baseline.current
    if(!next || !original || !dirty.current)return
    if(saving.current){queued.current=next;return}
    const sequence=revision.current
    let raw:string
    try{raw=encodeSource(next)}catch(e){setError(message(e));return}
    if(raw===encodeSource(parseSource(original.data.raw))){
      dirty.current=false;pending.delete(token);setError('');return
    }
    saving.current=true;setBusy(true);setError('')
    try{
      const release=await acquire(key)
      try{
        original.data=await saveSource(profile,original.target,original.data,raw)
        if(sequence===revision.current){dirty.current=false;pending.delete(token)}
        setCount(next.links.filter(v=>v.trim()).length)
      }finally{release()}
    }catch(e){queued.current=undefined;setError(message(e))}
    finally{
      saving.current=false;setBusy(false)
      const follow=queued.current
      queued.current=undefined
      if(follow)void save(follow)
    }
  }
  async function close(){
    if(saving.current)return
    if(dirty.current)await save()
    if(dirty.current)return
    generation.current++
    editing.current=false;setMode(undefined)
  }
  function reload(){
    if(dirty.current&&!confirm('放弃当前未保存的修改，重新读取来源？'))return
    dirty.current=false;pending.delete(token)
    void load(true)
  }
  async function visit(value:string){
    const link=sourceLink(value)
    if(!link)return
    setLinkError('')
    try{if(link.buyer)await buyer(link.url);else await open(link.url)}
    catch(e){setLinkError(message(e))}
  }
  const picked=draft?.links.some(s=>offerId(s)===selected)?offers[selected]:undefined
  async function lookup(id:string){
    if(!id||loading)return
    const turn=generation.current
    setLoading(id);setLinkError('')
    try{
      const info=reference(await fetchOffer(id),id)
      if(turn!==generation.current)return
      setOffers(list=>({...list,[id]:info}))
    }catch(e){if(turn===generation.current)setLinkError(message(e))}
    finally{if(turn===generation.current)setLoading('')}
  }
  const label=count===undefined?(error?'重试':'来源'):count?'来源 '+count:'无来源'
  const mount=document.querySelector('.workspace')||document.body
  return <>
    <h3 onMouseEnter={hover} onMouseLeave={leave}>{item.name||'未命名商品'}</h3>
    <div>{children}
      <button type="button" className="source-button" data-kind={count===undefined?(error?'error':'idle'):count?'found':'empty'}
        ref={button} disabled={unavailable} onClick={edit} onMouseEnter={hover} onMouseLeave={leave}
        aria-label={'产品来源 '+item.name} title={unavailable?'缺少订单产品编号':'查看和编辑来源'}>{label}</button>
    </div>
    {mode==='preview' && createPortal(<div popover="manual" data-dock-hold ref={preview} className="source-preview"
      onMouseEnter={()=>clearTimeout(timer.current)} onMouseLeave={leave}>
      <div className="source-preview-head"><b>产品来源</b><button type="button" onClick={edit}>编辑</button></div>
      {draft ? <>
        <p>采购价（含运费） {draft.price||'—'}　重量 {draft.weight||'—'}</p>
        {draft.links.filter(Boolean).slice(0,3).map((v,i)=><button key={i} className="source-quick" disabled={!sourceLink(v)} onClick={()=>void visit(v)}>{v}</button>)}
        {!count && <p>暂无来源，点击编辑添加</p>}
      </>:<p>{error||'正在读取…'}</p>}
      {linkError&&<p role="alert">{linkError}</p>}
    </div>,mount)}
    {mode==='edit' && createPortal(<dialog ref={dialog} data-dock-hold className="source-editor" aria-label="产品来源"
      onCancel={e=>{e.preventDefault();e.stopPropagation();void close()}} onKeyDown={e=>e.stopPropagation()}>
      <header><b>产品来源</b><button type="button" aria-label="关闭来源" disabled={busy} onClick={()=>void close()}>×</button></header>
      <div className="sq-order"><b>{item.orderId||order?.orderId}</b><span>{country||'国家未提供'}　邮编 {postal||'未提供'}</span>
        <span>{item.name} · {item.sku}</span></div>
      <div className="sq-body">
      <section className="sq-source">
        <div className="sq-title"><b>采购信息</b><span>店小秘来源</span></div>
        {!draft && !error && <p>正在读取…</p>}
        {draft && <fieldset onBlur={e=>{
          if(e.target instanceof HTMLInputElement && !e.relatedTarget?.closest('[data-source-control]'))void save()
        }}>
          <div className="source-meta">
            <label>采购价（含运费）<input inputMode="decimal" value={draft.price} onChange={e=>update({...draft,price:e.target.value})}/></label>
            <label>重量 (kg)<input inputMode="decimal" value={draft.weight} onChange={e=>update({...draft,weight:e.target.value})}/></label>
          </div>
          {draft.links.map((v,i)=>{
            const id=offerId(v),info=offers[id]
            return <div key={i} className="sq-link"><div className="source-row">
            <input aria-label={'来源链接 '+(i+1)} placeholder="来源链接" value={v}
              onChange={e=>update({...draft,links:draft.links.map((s,n)=>i===n?e.target.value:s)})}/>
            {id&&<button disabled={!!loading} className="sq-query" onClick={()=>void lookup(id)}>{loading===id?'获取中…':info?'刷新':'1688 查价'}</button>}
            <button data-source-control disabled={!sourceLink(v)} onClick={()=>{void save();void visit(v)}}>打开</button>
            <button data-source-control className="source-delete" aria-label={'删除来源 '+(i+1)} onClick={()=>{
              const next={...draft,links:draft.links.length===1?['']:draft.links.filter((_,n)=>n!==i)}
              update(next);void save(next)
            }}>移除</button>
          </div>
          {info&&<div className="sq-ref">
            <b>1688 参考 · {info.fallback?'备用价格':'SKU'}</b>
            <p>货价 {info.price==null?'—':'¥'+(info.low!==info.price?info.low+'–':'')+info.price}　国内运费 {info.shipping==null?'未知':'¥'+info.shipping}</p>
            <p>参考进价 <b>{info.purchase?'¥'+info.purchase:'—'}</b>　重量 <b>{info.weight?info.weight+' kg':'—'}</b></p>
            {info.multiple&&<p>按最高价和最大重量估算，可能来自不同规格。</p>}
            {info.shipping==null&&<p>未提供国内运费，参考进价不含该费用。</p>}
            {(!info.purchase||!info.weight)&&<p>缺少的数值沿用左侧采购信息。</p>}
            <button aria-pressed={picked===info} onClick={()=>setSelected(picked===info?'':id)}>{picked===info?'恢复来源试算':'用此参考值试算'}</button>
          </div>}
          </div>})}
          <button data-source-control onClick={()=>{setDraft({...draft,links:[...draft.links,'']});void save()}}>＋ 添加来源链接</button>
        </fieldset>}
        {error && <p role="alert">{error}</p>}
        {linkError && <p role="alert">{linkError}</p>}
      </section>
      {draft&&<SourceCalculator country={country} postal={postal}
        price={picked?.purchase||draft.price} weight={picked?.weight?String(picked.weight):draft.weight}
        source={picked?'1688 · '+picked.id:'来源采购信息'}/>}
      </div>
      <footer><span role="status">{busy?'保存中…':error?'请核对后重试':'左侧修改后失焦保存 · 右侧仅供试算'}</span>
        <button data-source-control disabled={busy} onClick={reload}>重新读取</button>
        {dirty.current&&error&&<button data-source-control onClick={()=>void save()}>重试保存</button>}
        <button data-source-control disabled={busy} className="primary-button" onClick={()=>void close()}>关闭</button>
      </footer>
    </dialog>,mount)}
  </>
}
