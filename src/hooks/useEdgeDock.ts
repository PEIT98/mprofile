import { useEffect, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'

export interface EdgeDockSettings {
  enabled: boolean
  pinned: boolean
  alwaysOnTop: boolean
}

export interface DockPosition { edge_x: number; y: number; left: boolean }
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
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!isTauri()) return
    const saved = readSettings()
    if (saved.enabled || saved.alwaysOnTop) {
      void invoke('set_edge_dock', { ...saved }).catch(err => {
        setError(String(err))
        setSettings({ ...saved, enabled: false, alwaysOnTop: false })
      })
    }
  }, [])

  useEffect(() => {
    if (!settings.enabled || !isTauri()) return
    let lastHold: boolean | undefined
    const updateHold = () => {
      const hold = Boolean(document.querySelector('[data-dock-hold], details.toolbar-menu[open], [data-dock-menu][aria-expanded="true"]'))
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
      await invoke('set_edge_dock', { ...next })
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
      await invoke('set_edge_dock', { enabled: false, pinned: false, alwaysOnTop: false })
      await invoke('restore_saved_dock_position', { position })
      await invoke('set_edge_dock', { ...next })
      localStorage.setItem(settingsKey, JSON.stringify(next))
      setSettings(next)
      setError('')
    } catch (err) {
      setError(String(err))
      throw err
    } finally { setBusy(false) }
  }

  return {
    ...settings, restoreSettings,
    error,
    busy,
    setEnabled: (enabled: boolean) => change({ ...settings, enabled, pinned: enabled && settings.pinned }),
    setAlwaysOnTop: (alwaysOnTop: boolean) => change({ ...settings, alwaysOnTop }),
    togglePinned: () => change({ ...settings, pinned: !settings.pinned }),
  }
}
