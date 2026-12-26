import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

export interface UpdateInfo {
  version: string
  notes: string
  size: number
  url: string
}
interface Progress { downloaded: number; total: number }
const autoKey = 'mprofile.autoCheckUpdates'

export function useAppUpdate() {
  const [autoCheck, setAutoCheckState] = useState(() => {
    try { return localStorage.getItem(autoKey) !== 'false' } catch { return true }
  })
  const [available, setAvailable] = useState<UpdateInfo | null>(null)
  const [status, setStatus] = useState('')
  const [checking, setChecking] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [progress, setProgress] = useState<Progress | null>(null)
  const busy = useRef(false)
  const autoStarted = useRef(false)
  const setAutoCheck = useCallback((enabled: boolean) => {
    localStorage.setItem(autoKey, String(enabled))
    setAutoCheckState(enabled)
  }, [])
  const check = useCallback(async (manual = true) => {
    if (!isTauri() || busy.current) return
    busy.current = true
    setChecking(true)
    if (manual) setStatus('')
    try {
      const result = await invoke<UpdateInfo | null>('check_update')
      setAvailable(result)
      setStatus(result ? '发现新版本 v' + result.version : '已是最新版本')
    } catch (err) {
      if (manual) setStatus(String(err))
    } finally {
      busy.current = false
      setChecking(false)
    }
  }, [])
  useEffect(() => {
    if (!autoCheck || autoStarted.current || !isTauri()) return
    const timer = window.setTimeout(() => { autoStarted.current = true; void check(false) }, 2500)
    return () => window.clearTimeout(timer)
  }, [autoCheck, check])
  useEffect(() => {
    if (!isTauri()) return
    let cancelled = false
    let unlisten: (() => void) | undefined
    void listen<Progress>('update-progress', event => setProgress(event.payload)).then(fn => {
      if (cancelled) fn()
      else unlisten = fn
    }).catch(console.error)
    return () => { cancelled = true; unlisten?.() }
  }, [])
  async function install() {
    if (!available || busy.current || !isTauri()) return
    if (!confirm('更新到 v' + available.version + '？下载校验完成后，mprofile 将自动退出、覆盖升级并重新打开。浏览器窗口不会关闭。')) return
    busy.current = true
    setInstalling(true)
    setProgress(null)
    setStatus('正在下载安装包…')
    try {
      await invoke('install_update', { version: available.version })
      setStatus('已启动安装程序…')
    } catch (err) {
      setStatus(String(err))
    } finally {
      busy.current = false
      setInstalling(false)
    }
  }
  return { autoCheck, setAutoCheck, available, status, checking, installing, progress, check, install }
}
