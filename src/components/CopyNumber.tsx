import { useEffect, useRef, useState } from 'react'

export function CopyNumber({label,value}:{label:string;value:string}){
  const [notice,setNotice]=useState('')
  const timer=useRef<number | undefined>(undefined)
  useEffect(()=>()=>window.clearTimeout(timer.current),[])
  async function copy(){
    let ok=false
    try {await navigator.clipboard.writeText(value);ok=true}
    catch {
      const input=document.createElement('textarea')
      input.value=value
      input.style.cssText='position:fixed;left:-9999px;top:0'
      const focus=document.activeElement
      document.body.append(input)
      try {input.select();ok=document.execCommand('copy')} catch { /* WebView policy */ }
      finally {input.remove();if(focus instanceof HTMLElement)focus.focus({preventScroll:true})}
    }
    setNotice(ok?'已复制':'复制失败')
    window.clearTimeout(timer.current)
    timer.current=window.setTimeout(()=>setNotice(''),1300)
  }
  return <button type="button" className="copy-number" aria-label={'复制'+label+' '+value} title={'点击复制'+label}
    onClick={()=>void copy()}>{value}{notice && <span role="status">{notice}</span>}</button>
}
