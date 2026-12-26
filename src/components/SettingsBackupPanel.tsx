import { useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { open, save } from '@tauri-apps/plugin-dialog'
import { readTextFile, writeTextFile, stat } from '@tauri-apps/plugin-fs'
import { maxBackupBytes, parseBackup, type SettingsBackup } from '../lib/settingsBackup'
import type { useOrganization } from '../hooks/useOrganization'
import type { useProfiles } from '../hooks/useProfiles'
import type { useEdgeDock, DockPosition } from '../hooks/useEdgeDock'
import type { useAppUpdate } from '../hooks/useAppUpdate'

export function SettingsBackupPanel({ organization, profiles, dock, update, onStartupRestored }: {
  organization: ReturnType<typeof useOrganization>
  profiles: ReturnType<typeof useProfiles>
  dock: ReturnType<typeof useEdgeDock>
  update: ReturnType<typeof useAppUpdate>
  onStartupRestored: (enabled: boolean) => void
}) {
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [failed, setFailed] = useState(false)

  async function snapshot(): Promise<SettingsBackup> {
    return parseBackup({
      format: 'mprofile-settings', version: 1, exportedAt: new Date().toISOString(),
      organization: organization.value, order: profiles.order,
      dock: { enabled: dock.enabled, pinned: dock.pinned, alwaysOnTop: dock.alwaysOnTop },
      dockPosition: await invoke<DockPosition | null>('get_saved_dock_position'),
      launchAtLogin: await invoke<boolean>('get_launch_at_login'),
      autoCheckUpdates: update.autoCheck,
    })
  }
  async function apply(data: SettingsBackup) {
    // Only the mprofile allowlist is applied; no Chromium files are touched.
    await dock.restoreSettings(data.dock, data.dockPosition)
    await invoke('set_launch_at_login', { enabled: data.launchAtLogin })
    onStartupRestored(data.launchAtLogin)
    organization.replace(data.organization)
    profiles.restoreOrder(data.order)
    update.setAutoCheck(data.autoCheckUpdates)
  }
  async function backup() {
    if (!isTauri() || busy) return
    setBusy(true); setStatus(''); setFailed(false)
    try {
      const path = await save({ title: '保存 mprofile 设置备份', defaultPath: 'mprofile-settings-' + new Date().toISOString().slice(0, 10) + '.json', filters: [{ name: 'mprofile 设置备份', extensions: ['json'] }] })
      if (!path) return
      const text = JSON.stringify(await snapshot(), null, 2)
      if (new TextEncoder().encode(text).length > maxBackupBytes) throw new Error('备份过大，请减少自定义图片。')
      await writeTextFile(path, text)
      setStatus('设置备份已保存：' + path)
    } catch (err) { setFailed(true); setStatus(String(err)) } finally { setBusy(false) }
  }
  async function restore() {
    if (!isTauri() || busy) return
    setBusy(true); setStatus(''); setFailed(false)
    try {
      const path = await open({ title: '选择 mprofile 设置备份', multiple: false, filters: [{ name: 'mprofile 设置备份', extensions: ['json'] }] })
      if (typeof path !== 'string') return
      const info = await stat(path)
      if (info.size > maxBackupBytes || !info.isFile) throw new Error('备份文件无效或超过 8 MB。')
      const data = parseBackup(JSON.parse(await readTextFile(path)))
      if (!confirm('恢复此备份？\n分组 ' + data.organization.groups.length + ' 个，账号个性化 ' + Object.keys(data.organization.accounts).length + ' 个。\n将替换当前 mprofile 管理设置，不会修改浏览器账号数据。')) return
      const old = await snapshot()
      try {
        await apply(data)
      } catch (err) {
        // Best effort rollback if a native operation or local storage write fails.
        try { await apply(old) } catch (rollback) { throw new Error('恢复失败，且回滚未完全成功：' + String(err) + '；' + String(rollback)) }
        throw new Error('恢复失败，已回滚原设置：' + String(err))
      }
      setStatus('设置已恢复。其他电脑上的浏览器配置需具有相同配置标识才能匹配样式。')
    } catch (err) { setFailed(true); setStatus(String(err)) } finally { setBusy(false) }
  }
  return <section data-dock-hold={busy ? true : undefined} className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
    <h2 className="font-medium">设置备份与恢复</h2>
    <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">备份分组、图标、颜色、排序、吸附位置、开机自启和更新设置。不会备份 Cookie、密码或浏览器账号文件。</p>
    <div className="mt-3 flex flex-wrap gap-2">
      <button className="toolbar-button" disabled={busy || dock.busy || update.installing} onClick={() => void backup()}>备份设置</button>
      <button className="toolbar-button" disabled={busy || dock.busy || update.installing} onClick={() => void restore()}>恢复设置</button>
    </div>
    {status && <p role={failed ? 'alert' : 'status'} className={'mt-2 break-all text-sm ' + (failed ? 'text-red-600' : 'text-blue-600')}>{status}</p>}
  </section>
}
