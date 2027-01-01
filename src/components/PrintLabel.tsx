import { useEffect, useRef, useState } from 'react'
import type { ProfileWithStatus } from '../types/profile'
import { showOrderActions, type Row } from '../lib/orderSearch'
import { printLabel, shipPackage } from '../lib/queryOrders'
import { useLabelPrinter } from '../lib/labelPrinter'
import { profileKey } from '../lib/profileOrder'

type Props = {
  row: Row; profile: ProfileWithStatus; acquire: (key: string) => Promise<() => void>
  pending: Set<string>; onShipped: () => void
}

export function PackageActions({ row, profile, acquire, pending, onShipped }: Props) {
  const [busy, setBusy] = useState<'print' | 'ship' | null>(null)
  const [printer, setPrinter] = useState('')
  const [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const running = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const key = profileKey(profile)
  const selectedPrinter = useLabelPrinter()
  const missing = !row.hasParent || !/^[1-9]\d{0,31}$/.test(row.packageId)
  const reason = missing ? '缺少主包裹编号' : !row.authId ? '缺少物流授权 ID' : selectedPrinter === null ? '无法读取打印设置' : ''

  async function run(action: 'print' | 'ship') {
    const token = 'package/' + key + '/' + row.packageId
    if (!showOrderActions(row) || missing || running.current || pending.has(token) || uncertain) return
    if (action === 'print' && reason) return
    running.current = true
    pending.add(token)
    setBusy(action); setError(''); setPrinter('')
    try {
      const release = await acquire(key)
      try {
        if (!mounted.current) return
        if (action === 'print') {
          const name = await printLabel(profile, row, selectedPrinter || null)
          setPrinter(name)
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
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally {
      pending.delete(token)
      running.current = false
      setBusy(null)
    }
  }
  if (!showOrderActions(row)) return null
  return <div className="label-operation" data-pending={busy || undefined}>
    <button type="button" disabled={!!reason || !!busy || uncertain} title={reason || '发送到 ' + (selectedPrinter || 'Windows 默认打印机')}
      onClick={() => void run('print')}>{busy === 'print' ? '打印中…' : '打印面单'}</button>
    <button type="button" disabled={missing || !!busy || uncertain}
      onClick={() => dialog.current?.showModal()}>{busy === 'ship' ? '发货中…' : '发货'}</button>
    {reason && <small>{reason}</small>}
    {printer && <small role="status" title={printer}>已提交队列</small>}
    {error && <p role="alert" className="break-all">{error}</p>}
    <dialog ref={dialog} data-dock-hold className="ship-dialog" aria-label="确认发货">
      <h3>确认发货？</h3>
      <p>{row.shop} · {row.orderId}</p>
      <p>包裹 {row.number || row.packageId}</p>
      {row.tracking && <p>物流单号 {row.tracking}</p>}
      {row.childCount > 0 && <p>此操作将发出整个合并包裹，包含 {row.childCount} 个子单。</p>}
      <div>
        <button type="button" onClick={() => dialog.current?.close()}>取消</button>
        <button type="button" className="primary-button" onClick={() => {
          dialog.current?.close()
          void run('ship')
        }}>确认发货</button>
      </div>
    </dialog>
  </div>
}
