import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import type { ProfileWithStatus } from '../types/profile'
import { canPrintLabel, labelStatusText, showLabelStatus, showOrderActions, type Row } from '../lib/orderSearch'
import { confirmLabel, printLabel, shipPackage } from '../lib/queryOrders'
import { useLabelPrinter } from '../lib/labelPrinter'
import { waitForLabel } from '../lib/labelJobs'
import { profileKey } from '../lib/profileOrder'

type Point = { x:number; y:number }

function LabelTip({point,text,hide}:{point:Point; text:string; hide:()=>void}) {
  const ref=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    const tip=ref.current!
    const {width,height}=tip.getBoundingClientRect()
    const margin=8, gap=12
    const left=Math.max(margin,Math.min(point.x-width/2,document.documentElement.clientWidth-width-margin))
    const above=point.y-height-gap
    const below=above<margin
    tip.style.left=left+'px'
    tip.style.top=(below ? point.y+gap : above)+'px'
    tip.dataset.below=String(below)
    tip.style.setProperty('--arrow-x',Math.max(10,Math.min(width-10,point.x-left))+'px')
  },[point,text])
  useEffect(()=>{
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')hide()}
    window.addEventListener('scroll',hide,true)
    window.addEventListener('resize',hide)
    window.addEventListener('blur',hide)
    window.addEventListener('keydown',escape)
    return ()=>{
      window.removeEventListener('scroll',hide,true)
      window.removeEventListener('resize',hide)
      window.removeEventListener('blur',hide)
      window.removeEventListener('keydown',escape)
    }
  },[hide])
  // Render outside the order card's clipped scroll area.
  return createPortal(<div ref={ref} className="label-tip" role="tooltip">{text}</div>,document.body)
}

export function LabelMark({row}:{row:Row}) {
  const [point,setPoint]=useState<Point>()
  const hide=useCallback(()=>setPoint(undefined),[])
  if (!showLabelStatus(row)) return null
  const text=labelStatusText(row)
  const show=(e:MouseEvent)=>setPoint({x:e.clientX,y:e.clientY})
  return <span role="img" aria-label={text} className="label-mark" data-printed={!!row.isPrintMd}
    onMouseEnter={show} onMouseMove={show} onMouseLeave={hide} onMouseDown={hide}>
    <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
      <path d="M2 3h1v10H2zm2 0h2v10H4zm3.5 0h1v10h-1zM10 3h2.5v10H10zm4 0h.8v10H14zm2 0h1v10h-1zM3 14.5h13V16H3z"/>
    </svg>
    {point && <LabelTip point={point} text={text} hide={hide}/>}
  </span>
}

type Props = {
  row: Row; profile: ProfileWithStatus; acquire: (key: string) => Promise<() => void>
  pending: Set<string>; onShipped: () => void; onPrinted:(key:string,job:Row)=>void
}

export function sendLabel(profile:ProfileWithStatus,row:Row,printer:string|null,acquire:Props['acquire'],signal:AbortSignal) {
  const task=acquire(profileKey(profile)).then(async release=>{
    try {
      if(signal.aborted) throw Error('已停止，未发送面单')
      return await printLabel(profile,row,printer || null,signal)
    } finally { release() }
  })
  // Also allow leaving during an account login check. Late acquisitions
  // release their lease without starting a print.
  return waitForLabel(task,signal,210000)
}

export function PackageActions({ row, profile, acquire, pending, onShipped, onPrinted }: Props) {
  const [busy, setBusy] = useState<'print' | 'ship' | 'confirm' | null>(null)
  const [job,setJob]=useState<{row:Row; printer:string; key:string}>()
  const [error, setError] = useState('')
  const [confirmError,setConfirmError]=useState('')
  const [uncertain, setUncertain] = useState(false)
  const controller=useRef<AbortController | undefined>(undefined)
  const repeat=useRef<HTMLDialogElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const info = useRef<HTMLDialogElement>(null)
  const running = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; controller.current?.abort() }
  }, [])
  useEffect(()=>{
    if (!job) return
    const el=info.current!
    el.showModal()
    return ()=>el.close()
  },[job])
  const key = profileKey(profile)
  const selectedPrinter = useLabelPrinter()
  const missing = !row.hasParent || !/^[1-9]\d{0,31}$/.test(row.packageId)
  const canShip=showOrderActions(row)
  const canPrint=canPrintLabel(row)
  const reason = missing ? '缺少主包裹编号' : canPrint && selectedPrinter === null ? '无法读取打印设置' : ''

  async function run(action: 'print' | 'ship' | 'confirm') {
    const token = 'package/' + key + '/' + row.packageId
    if (missing || running.current || pending.has(token) || uncertain) return
    if (action==='ship' ? !canShip : !canPrint) return
    if (action==='print' && reason) return
    if (action!=='confirm' && job) return
    if (action==='confirm' && (!job || job.key!==key || job.row.packageId!==row.packageId ||
        job.row.tracking!==row.tracking || job.row.authId!==row.authId)) {
      setConfirmError('包裹或物流信息已变化，请关闭并核对当前面单')
      return
    }
    running.current = true
    pending.add(token)
    setBusy(action); setError(''); setConfirmError('')
    try {
      if (action === 'print') {
        controller.current=new AbortController()
        const printer=await sendLabel(profile,row,selectedPrinter,acquire,controller.current.signal)
        if(mounted.current) setJob({printer,row,key})
        return
      }
      const release = await acquire(key)
      try {
        if (!mounted.current) return
        if (action === 'confirm') {
          if (!job) return
          await confirmLabel(profile,job.row)
          onPrinted(key,job.row)
          setJob(undefined)
        } else {
          try {
            const result = await shipPackage(profile, row)
            if (result.shipped === true) onShipped()
            else setError(result.message || '发货失败')
          } catch (e) {
            setUncertain(true)
            throw e
          }
        }
      } finally { release() }
    } catch (e) {
      const text=e instanceof Error ? e.message : String(e)
      if (action==='confirm') setConfirmError(text)
      else setError(text)
    } finally {
      controller.current=undefined
      pending.delete(token)
      running.current = false
      setBusy(null)
    }
  }
  if (!canShip && !canPrint && !job) return null
  return <div className="label-operation" data-pending={busy || undefined}>
    {canPrint && <button type="button" disabled={!!reason || !!busy || !!job || uncertain} title={reason || '发送到 ' + (selectedPrinter || 'Windows 默认打印机')}
      onClick={() => row.isPrintMd ? repeat.current?.showModal() : void run('print')}>{busy === 'print' ? '打印中…' : '打印面单'}</button>}
    {busy==='print' && <button type="button" title="不会取消 Windows 已接收的任务" onClick={()=>controller.current?.abort()}>停止等待</button>}
    {canPrint && row.isPrintMd && <dialog ref={repeat} className="ship-dialog" data-dock-hold aria-label="确认重打">
      <h3>确认重新打印？</h3><p>{row.number || row.packageId} · {labelStatusText(row)}</p>
      <div><button onClick={()=>repeat.current?.close()}>取消</button>
      <button className="primary-button" onClick={()=>{repeat.current?.close();void run('print')}}>确认重打</button></div>
    </dialog>}
    {canShip && <button type="button" disabled={missing || !!busy || !!job || uncertain}
      onClick={() => dialog.current?.showModal()}>{busy === 'ship' ? '发货中…' : '发货'}</button>}
    {reason && <small>{reason}</small>}
    {error && <p role="alert" className="break-all">{error}</p>}
    {job && <dialog ref={info} data-dock-hold className="ship-dialog print-info" aria-label="打印信息"
      onCancel={e=>{e.preventDefault();if(!running.current)setJob(undefined)}}>
      <header><h3>打印信息</h3><button type="button" aria-label="关闭打印信息" disabled={!!busy} onClick={()=>setJob(undefined)}>×</button></header>
      <section>
        <h4>面单打印状态确认</h4>
        <p>包裹 <b>{job.row.number || job.row.packageId}</b>　{job.row.tracking}</p>
        <p>1 张面单已发送至 <b>{job.printer || 'Windows 默认打印机'}</b></p>
        <p>请核对出纸结果。点击「打印完成」后才会更新店小秘的打印状态。</p>
        {confirmError && <p role="alert">{confirmError}。重试只更新状态，不会再次打印。</p>}
      </section>
      <div>
        <button type="button" className="toolbar-button" disabled={!!busy} onClick={()=>setJob(undefined)}>暂不更新</button>
        <button type="button" className="primary-button" disabled={!!busy} onClick={()=>void run('confirm')}>
          {busy==='confirm' ? '更新中…' : confirmError ? '重试更新状态' : '打印完成'}
        </button>
      </div>
    </dialog>}
    {canShip && <dialog ref={dialog} data-dock-hold className="ship-dialog" aria-label="确认发货">
      <h3>确认发货？</h3>
      <p>{row.shop} · {row.orderId}</p>
      <p>包裹 {row.number || row.packageId}</p>
      {row.tracking && <p>物流单号 {row.tracking}</p>}
      {row.childCount > 0 && <p>此操作将发出整个合并包裹，包含 {row.childCount} 个子单。</p>}
      <div>
        <button type="button" disabled={!!busy} onClick={() => dialog.current?.close()}>取消</button>
        <button type="button" className="primary-button" disabled={!!busy} onClick={() => {
          dialog.current?.close()
          void run('ship')
        }}>确认发货</button>
      </div>
    </dialog>}
  </div>
}
