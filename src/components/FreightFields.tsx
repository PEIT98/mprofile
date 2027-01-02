import {useLayoutEffect,useId,useRef,useState} from 'react'
import {countryKey,destination,type Country} from '../lib/freight/countries'
import {labelsOf} from '../lib/freight/quote'
import type {Channel} from '../lib/freight/rates'

export function CountryField({places,value,onChange,row}:{row?:number;places:Country[];value:string;onChange:(v:string)=>void}){
  const [open,setOpen]=useState(false)
  const [index,setIndex]=useState(0)
  const id=useId()
  const input=useRef<HTMLInputElement>(null)
  const list=useRef<HTMLDivElement>(null)
  const q=countryKey(value),exact=destination(value)
  const options=!open?[]:places.filter(p=>!q||p.code===exact?.code||[p.countryCh,p.countryEn,p.code].some(t=>countryKey(t).includes(q)))
  if(exact)options.sort((a,b)=>Number(b.code===exact.code)-Number(a.code===exact.code))
  if(open&&!q&&!row)options.unshift({code:'',countryCh:'全部目的地',countryEn:''})
  function select(i:number){
    const p=options[i]
    if(p)onChange(p.code?p.countryCh:'')
    setOpen(false)
  }
  useLayoutEffect(()=>{
    if(!open||!row)return
    const el=input.current!,panel=list.current!
    // Anchor to the cell outside the table's scroll clipping area.
    function position(){
      const rect=el.getBoundingClientRect()
      const table=el.closest('.fr-table')?.getBoundingClientRect()
      if(!rect.width||table&&(rect.bottom<table.top||rect.top>table.bottom||rect.right<table.left||rect.left>table.right)){
        setOpen(false);return
      }
      const below=innerHeight-rect.bottom-12,above=rect.top-12
      const up=below<155&&above>below
      Object.assign(panel.style,{position:'fixed',zIndex:'80',
        left:Math.max(6,Math.min(rect.left,innerWidth-panel.offsetWidth-8))+'px',
        top:up?'auto':rect.bottom+5+'px',bottom:up?innerHeight-rect.top+5+'px':'auto',
        maxHeight:Math.max(60,Math.min(275,up?above:below))+'px'})
    }
    position()
    window.addEventListener('scroll',position,true)
    window.addEventListener('resize',position)
    return ()=>{window.removeEventListener('scroll',position,true);window.removeEventListener('resize',position)}
  },[open,row])
  useLayoutEffect(()=>{
    const panel=list.current,el=panel?.children[index] as HTMLElement|undefined
    if(!panel||!el)return
    if(!index)panel.scrollTop=0
    else if(el.offsetTop<panel.scrollTop)panel.scrollTop=el.offsetTop
    else if(el.offsetTop+el.offsetHeight>panel.scrollTop+panel.clientHeight)
      panel.scrollTop=el.offsetTop+el.offsetHeight-panel.clientHeight
  },[open,index,value])
  return <div className="fr-country" onBlur={e=>{
    if(e.currentTarget.contains(e.relatedTarget))return
    if(row&&exact&&value!==exact.countryCh)onChange(exact.countryCh)
    setOpen(false)
  }}>
    {!row&&<label htmlFor={id}>目的国家 / 地区</label>}
    <input ref={input} id={id} type="search" role="combobox" autoComplete="off" aria-label={row?'第 '+row+' 行国家':'目的地'} aria-expanded={open}
      aria-controls={id+'-list'} aria-autocomplete="list" aria-activedescendant={open&&options[index]?id+'-'+index:undefined}
      value={value} placeholder={row?'中文 / 英文 / 代码':'中文、英文或国家代码'}
      onFocus={e=>{e.target.select();setOpen(true);setIndex(0)}} onClick={()=>setOpen(true)}
      onChange={e=>{onChange(e.target.value);setOpen(true);setIndex(0)}}
      onKeyDown={e=>{
        if(e.nativeEvent.isComposing)return
        if(e.key==='Escape'&&open){setOpen(false);e.preventDefault()}
        if(e.key==='Enter'&&open){select(index);e.preventDefault()}
        if(e.key==='ArrowDown'||e.key==='ArrowUp'){
          e.preventDefault();setOpen(true)
          setIndex(open?Math.max(0,Math.min(options.length-1,index+(e.key==='ArrowDown'?1:-1))):0)
        }
      }}/>
    {open&&<div className="fr-options" ref={list} id={id+'-list'} role="listbox" onMouseDown={e=>e.preventDefault()}>
      {options.map((p,i)=><div role="option" aria-selected={index===i} id={id+'-'+i} key={p.code} onClick={()=>select(i)}>
        <b>{p.countryCh}</b><small>{p.countryEn}</small><strong>{p.code}</strong>
      </div>)}
      {!options.length&&<p>{row?'未找到国家或地区':'已导入的渠道中没有此目的地'}</p>}
    </div>}
  </div>
}
export function LabelEditor({channel,options,save,busy}:{channel:Channel;options:string[];save:(labels:string[])=>void;busy:boolean}){
  const [editing,setEditing]=useState(false)
  const [draft,setDraft]=useState<string[]>([])
  const [custom,setCustom]=useState('')
  const current=labelsOf(channel)
  function toggle(v:string){
    if(draft.includes(v))setDraft(draft.filter(t=>t!==v))
    else setDraft(v==='待确认'?[v]:[...draft.filter(t=>t!=='待确认'),v])
  }
  function add(){
    const val=custom.trim()
    if(!val)return
    if(!draft.includes(val))toggle(val)
    setCustom('')
  }
  return <div className="fr-edit-labels">
    <button aria-label="渠道货物标签" disabled={busy} aria-expanded={editing} onClick={()=>{
      setDraft(current);setCustom('');setEditing(!editing)
    }}>{current.join(' / ')}　编辑标签</button>
    {editing&&<div className="fr-tag-panel" onKeyDown={e=>{if(e.key==='Escape')setEditing(false)}}>
      <b>货物分类 · 可多选</b>
      <div>{[...new Set([...options,...draft])].map(t=><button key={t} aria-pressed={draft.includes(t)}
        onClick={()=>toggle(t)}>{draft.includes(t)?'✓ ':''}{t}</button>)}</div>
      <div><input aria-label="自定义标签" maxLength={24} value={custom} placeholder="输入自定义标签"
        onChange={e=>setCustom(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing)add()}}/>
        <button disabled={!custom.trim()} onClick={add}>添加</button></div>
      <div><button onClick={()=>setEditing(false)}>取消</button>
        <button className="fr-primary" disabled={busy||(!draft.length&&!custom.trim())} onClick={()=>{
          const v=custom.trim()
          save(v?v==='待确认'?[v]:[...draft.filter(t=>t!=='待确认'),v]:draft)
          setEditing(false)
        }}>保存标签</button></div>
    </div>}
  </div>
}
