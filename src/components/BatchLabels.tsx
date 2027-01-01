import { useEffect, useRef, useState } from 'react'
import type { ProfileWithStatus } from '../types/profile'
import type { Hit } from '../lib/orderDesk'
import { labelGroups } from '../lib/labelJobs'
import { useLabelPrinter } from '../lib/labelPrinter'
import { labelStatusText, type Row } from '../lib/orderSearch'
import { confirmLabel } from '../lib/queryOrders'
import { sendLabel } from './PrintLabel'

type Props = {
  hits: Hit[]
  profiles: Map<string,ProfileWithStatus>
  acquire: (key:string)=>Promise<()=>void>
  pending: Set<string>
  title: (key:string)=>string
  onPrinted: (key:string,row:Row)=>void
  close: ()=>void
}
type Status='ready'|'sending'|'queued'|'check'|'saving'|'saved'|'retry'
type Job=Hit & {status:Status; selected:boolean; note?:string}
const labels={ready:'待发送',sending:'发送中',queued:'已发送',check:'需核对',saving:'更新中',saved:'已更新',retry:'更新失败'}

export function BatchLabels({hits,profiles,acquire,pending,title,onPrinted,close}:Props){
  const dialog=useRef<HTMLDialogElement>(null)
  const printer=useLabelPrinter()
  const [jobs,setJobs]=useState<Job[]>(()=>labelGroups(hits).flat().map(hit=>({
    ...hit,status:'ready',selected:!hit.row.isPrintMd,
  })))
  const [phase,setPhase]=useState<'select'|'print'|'verify'|'confirm'>('select')
  const busy=phase==='print'||phase==='confirm'
  const select=phase==='select'
  const lock=useRef(false)
  const stop=useRef(false)
  const active=useRef<AbortController | undefined>(undefined)
  const [stopping,setStopping]=useState(false)
  const [destination,setDestination]=useState('')
  const [progress,setProgress]=useState('')
  useEffect(()=>{
    const el=dialog.current!
    el.showModal()
    return ()=>{el.close();stop.current=true;active.current?.abort()}
  },[])
  function patch(i:number,delta:Partial<Job>){
    setJobs(old=>old.map((j,k)=>i===k ? {...j,...delta} : j))
  }
  const eligible=(job:Job)=>select ? job.status==='ready' : ['queued','retry'].includes(job.status)
  const indices=jobs.flatMap((j,i)=>j.selected && eligible(j) ? [i] : [])
  const repeats=indices.filter(i=>jobs[i].row.isPrintMd).length
  async function run(){
    if(lock.current || busy || !indices.length || (select && printer===null)) return
    lock.current=true
    stop.current=false
    setStopping(false)
    pending.add('batch-labels')
    setPhase(select?'print':'confirm')
    let success=0,failed=0
    const update=()=>setProgress((select?'已发送 ':'已更新 ')+success+' · '+(select?'需核对 ':'失败 ')+failed+' · 剩余 '+(indices.length-success-failed))
    update()
    try {
      // Only one physical printer. Each submission retains the account, auth
      // and tracking snapshot captured before starting the batch.
      for(const index of indices){
        if(stop.current) break
        const {key,row}=jobs[index]
        patch(index,{status:select?'sending':'saving',note:''})
        try {
          const profile=profiles.get(key)
          if(!profile) throw Error('账号未启用')
          if(select){
            active.current=new AbortController()
            const name=await sendLabel(profile,row,printer,acquire,active.current.signal)
            setDestination(name)
            patch(index,{status:'queued'})
          } else {
            const release=await acquire(key)
            try {await confirmLabel(profile,row)} finally {release()}
            onPrinted(key,row)
            patch(index,{status:'saved',selected:false})
          }
          success++
        } catch(e){
          failed++
          patch(index,{status:select?'check':'retry',note:e instanceof Error?e.message:String(e)})
          if(select) stop.current=true
        } finally { active.current=undefined;update() }
      }
    } finally {
      pending.delete('batch-labels')
      setPhase('verify')
      lock.current=false
    }
  }
  const skipped=hits.length-jobs.length
  const retry=indices.some(i=>jobs[i].status==='retry')
  return <dialog ref={dialog} data-dock-hold className="batch-picking batch-labels" aria-label="批量打印面单"
    onCancel={e=>{e.preventDefault();if(!lock.current) close()}}>
    <div className="batch-head"><h2>{select?'批量打印面单':'打印信息'}</h2>
      <span>{destination||printer||'Windows 默认打印机'} · 可打印 {jobs.length} 单{skipped>0 && ' · 跳过重复或不支持 '+skipped+' 单'}</span>
      <button disabled={busy} onClick={close} aria-label="关闭">×</button>
    </div>
    <div className="label-instructions">
      {select ? '按账号和物流授权分组，依次发送。已打印的面单默认跳过。' :
        phase==='print' ? '停止等待不会取消已交给 Windows 的任务。' :
        '请核对实际出纸，取消勾选未出纸的包裹。仅为勾选项更新状态，不会重新打印。'}
      {select && !!repeats && <b role="alert"> 将重打 {repeats} 单</b>}
      {select && printer===null && <b role="alert"> 无法读取打印设置</b>}
    </div>
    <div className="batch-scroll"><table>
      <thead><tr><th>选择</th><th>账号 / 授权 ID</th><th>订单 / 包裹</th><th>物流单号</th><th>状态</th></tr></thead>
      <tbody>{jobs.map((job,i)=>{
        const {key,row,status}=job
        return <tr key={key+'/'+row.packageId}>
          <td><input type="checkbox" aria-label={'选择 '+(row.number||row.packageId)} disabled={busy||!eligible(job)}
            checked={job.selected && (select||!['ready','check'].includes(status))}
            onChange={e=>patch(i,{selected:e.target.checked})}/></td>
          <td>{title(key)}<br/>{row.authId}</td>
          <td>{row.orderId}<br/>{row.number||row.packageId}</td><td>{row.tracking}</td>
          <td data-step={status}>{select?labelStatusText(row):status==='ready'?'未发送':labels[status]}
            {job.note && <p role="alert">{job.note}</p>}</td>
        </tr>
      })}</tbody>
    </table></div>
    <div className="batch-foot"><span role="status">{select?'已选 '+indices.length+' 单':progress}</span>
      {phase==='print' && <>
        <button className="toolbar-button" disabled={stopping} onClick={()=>{stop.current=true;setStopping(true)}}>{stopping?'即将停止':'本单后停止'}</button>
        <button className="toolbar-button" onClick={()=>{stop.current=true;active.current?.abort()}}>停止等待</button>
      </>}
      {!busy && <><button className="toolbar-button" onClick={close}>{select?'取消':'关闭'}</button>
        {!!indices.length && <button className="primary-button" disabled={select && printer===null} onClick={()=>void run()}>
          {select?'开始打印':retry?'重试更新状态':'打印完成'}（{indices.length}）</button>}</>}
    </div>
  </dialog>
}
