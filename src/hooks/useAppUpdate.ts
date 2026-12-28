import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

export interface UpdateInfo {
  version: string
  notes: string
  size: number
  url: string
}
interface Progress { source: string; downloaded: number; total: number; failed: boolean }
const routeKey = 'mprofile.updateRoute'
const routes: Record<string, string> = {
  auto: '自动切换（推荐）', github: 'GitHub 直连',
  'gh-proxy.org': '加速 1 · gh-proxy.org',
  'ghfast.top': '加速 2 · ghfast.top',
  'ghproxy.net': '加速 3 · ghproxy.net',
  'gh-proxy.com': '加速 4 · gh-proxy.com',
  'gh.acmsz.top': '加速 5 · gh.acmsz.top',
  'git.yylx.win': '加速 6 · git.yylx.win',
}
const autoKey = 'mprofile.autoCheckUpdates'

export function useAppUpdate() {
  const [autoCheck, setAutoCheckState] = useState(() => {
    try { return localStorage.getItem(autoKey) !== 'false' } catch { return true }
  })
  const [route, setRoute] = useState(() => {
    try {
      const value = localStorage.getItem(routeKey)
      if (value && Object.hasOwn(routes, value)) return value
    } catch { /* storage unavailable */ }
    return 'auto'
  })
  function chooseRoute(value: string) {
    if (!Object.hasOwn(routes, value) || busy.current) return
    setRoute(value)
    try { localStorage.setItem(routeKey, value) } catch { setStatus('下载线路仅本次生效') }
  }
  const [available, setAvailable] = useState<UpdateInfo | null>(null)
  const [status, setStatus] = useState('')
  const [checking, setChecking] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [progress, setProgress] = useState<Record<string, Progress>>({})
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
    void listen<Progress>('update-progress', event => {
      const item = event.payload
      setProgress(previous => ({ ...previous, [item.source]: item }))
    }).then(fn => {
      if (cancelled) fn()
      else unlisten = fn
    }).catch(console.error)
    return () => { cancelled = true; unlisten?.() }
  }, [])
  async function install() {
    if (!available || busy.current || !isTauri()) return
    const notice = route === 'github' ? '' : '可能通过第三方加速源下载公开安装包。'
    if (!confirm('更新到 v' + available.version + '？' + notice + '下载校验完成后，mprofile 将自动退出、覆盖升级并重新打开。浏览器窗口不会关闭。')) return
    busy.current = true
    setInstalling(true)
    setProgress({})
    setStatus('正在下载安装包…')
    try {
      await invoke('install_update', { version: available.version, mode: route })
      setStatus('已启动安装程序…')
    } catch (err) {
      setStatus(String(err))
    } finally {
      busy.current = false
      setInstalling(false)
    }
  }
  return { route, routes, chooseRoute, autoCheck, setAutoCheck, available, status, checking, installing, progress, check, install }
}
