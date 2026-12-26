import { useEffect, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { invoke, isTauri } from '@tauri-apps/api/core'

export interface EdgeDockSettings {
  enabled: boolean
  pinned: boolean
  alwaysOnTop: boolean
}

export interface DockPosition { edge_x: number; y: number; left: boolean; attached?: boolean; x?: number; enabled?: boolean }
const settingsKey = 'mprofile.edgeDock'

function readSettings(): EdgeDockSettings {
  try {
    const settings = JSON.parse(localStorage.getItem(settingsKey) ?? '{}')
    return { enabled: settings.enabled === true, pinned: settings.pinned === true, alwaysOnTop: settings.alwaysOnTop === true }
  } catch {
    return { enabled: false, pinned: false, alwaysOnTop: false }
  }
}

export function useEdgeDock() {
  const [settings, setSettings] = useState(readSettings)
  const [attached, setAttached] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!isTauri()) return
    const saved = readSettings()
    let disposed = false
    const subscription = listen<boolean>('mprofile-dock-attached', event => {
      if (!disposed) setAttached(event.payload)
    })
    void subscription.catch(err => { if (!disposed) setError(String(err)) })
    setBusy(true)
    void (async () => {
      // Keep the feature switch and attachment state consistent even on forced exit.
      const position = await invoke<DockPosition | null>('get_saved_dock_position')
      if (disposed) return
      const next = { ...saved, enabled: position?.enabled ?? saved.enabled }
      const result = await invoke<boolean>('set_edge_dock', { ...next, restore: true })
      if (!disposed) {
        setSettings(next)
        setAttached(result)
      }
    })().catch(err => {
      if (disposed) return
      setError(String(err))
      setSettings({ ...saved, enabled: false, alwaysOnTop: false })
    }).finally(() => { if (!disposed) setBusy(false) })
    return () => {
      disposed = true
      void subscription.then(unlisten => unlisten()).catch(() => {})
    }
  }, [])

  useEffect(() => {
    if (!settings.enabled || !isTauri()) return
    let lastHold: boolean | undefined
    const updateHold = () => {
      const hold = Boolean(document.querySelector('[data-dock-hold]:not(dialog), dialog[data-dock-hold][open], details.toolbar-menu[open], [data-dock-menu][aria-expanded="true"]'))
      if (lastHold === hold) return
      lastHold = hold
      void invoke('hold_edge_dock', { hold }).catch(console.error)
    }
    const observer = new MutationObserver(updateHold)
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open', 'aria-expanded', 'data-dock-hold'],
    })
    updateHold()
    return () => {
      observer.disconnect()
      void invoke('hold_edge_dock', { hold: false }).catch(console.error)
    }
  }, [settings.enabled])

  async function change(next: EdgeDockSettings) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (!isTauri()) throw new Error('请在 Windows 桌面版中使用贴边功能')
      setAttached(await invoke<boolean>('set_edge_dock', { ...next, restore: false }))
      setSettings(next)
      localStorage.setItem(settingsKey, JSON.stringify(next))
    } catch (err) {
      setError(String(err))
    } finally {
      setBusy(false)
    }
  }

  async function restoreSettings(next: EdgeDockSettings, position: DockPosition | null) {
    if (busy) throw new Error('贴边设置正在修改，请稍后再试')
    if (!isTauri()) throw new Error('请在桌面版恢复配置')
    setBusy(true)
    try {
      setAttached(await invoke<boolean>('set_edge_dock', { enabled: false, pinned: false, alwaysOnTop: false, restore: false }))
      await invoke('restore_saved_dock_position', { position })
      setAttached(await invoke<boolean>('set_edge_dock', { ...next, restore: true }))
      localStorage.setItem(settingsKey, JSON.stringify(next))
      setSettings(next)
      setError('')
    } catch (err) {
      setError(String(err))
      throw err
    } finally { setBusy(false) }
  }

  return {
    ...settings, attached, restoreSettings,
    error,
    busy,
    setEnabled: (enabled: boolean) => change({ ...settings, enabled, pinned: enabled && settings.pinned }),
    setAlwaysOnTop: (alwaysOnTop: boolean) => change({ ...settings, alwaysOnTop }),
    togglePinned: () => change({ ...settings, pinned: !settings.pinned }),
  }
}
