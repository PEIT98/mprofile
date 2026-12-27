import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import type { ProfileWithStatus } from '../types/profile'
import type { Row } from '../lib/orderSearch'
import { profileKey } from '../lib/profileOrder'

type Props = {
  row: Row; profile: ProfileWithStatus; acquire: (key: string) => Promise<() => void>; pending: Set<string>
}

export function PrintLabel({ row, profile, acquire, pending }: Props) {
  const [busy, setBusy] = useState(false)
  const [printer, setPrinter] = useState('')
  const [error, setError] = useState('')
  const running = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const key = profileKey(profile)
  const reason = !row.hasParent || !/^[1-9]\d*$/.test(row.packageId) ? '缺少主包裹编号'
    : !row.authId ? '缺少物流授权 ID' : ''

  async function print() {
    if (reason || running.current) return
    running.current = true
    const token = 'print/' + key + '/' + row.packageId
    pending.add(token)
    setBusy(true); setError(''); setPrinter('')
    try {
      const release = await acquire(key)
      try {
        if (!mounted.current) return
        const name = await invoke<string>('print_dianxiaomi_label', {
          browser: profile.browser, profileId: profile.id, packageId: row.packageId, authId: row.authId,
        })
        setPrinter(name)
      } finally { release() }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally {
      pending.delete(token)
      running.current = false
      setBusy(false)
    }
  }
  return <div className="label-operation" data-pending={busy || undefined}>
    <button type="button" disabled={!!reason || busy} title={reason || '发送到 Windows 默认打印机'}
      onClick={() => void print()}>{busy ? '打印中…' : '打印面单'}</button>
    {reason && <small>{reason}</small>}
    {printer && <small role="status" title={printer}>已提交队列</small>}
    {error && <p role="alert">{error}</p>}
  </div>
}
