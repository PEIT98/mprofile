import { EnvironmentSettings } from './EnvironmentSettings'
import type { useBuyer } from '../hooks/useBuyer'
import { useState, useEffect } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { getVersion } from '@tauri-apps/api/app'
import { open } from '@tauri-apps/plugin-shell'
import type { useEdgeDock } from '../hooks/useEdgeDock'
import type { useOrganization } from '../hooks/useOrganization'
import type { useProfiles } from '../hooks/useProfiles'
import type { useAppUpdate } from '../hooks/useAppUpdate'
import { LabelPrinterSettings } from './LabelPrinterSettings'
import { SettingsBackupPanel } from './SettingsBackupPanel'

interface SettingsPageProps {
  buyer:ReturnType<typeof useBuyer>
  onBack: () => void
  dock: ReturnType<typeof useEdgeDock>
  organization: ReturnType<typeof useOrganization>
  profiles: ReturnType<typeof useProfiles>
  update: ReturnType<typeof useAppUpdate>
}

export function SettingsPage({ buyer, onBack, dock, organization, profiles, update }: SettingsPageProps) {
  const [appVersion, setAppVersion] = useState<string>('...')
  const [launchAtLogin, setLaunchAtLogin] = useState(false)
  const [startupBusy, setStartupBusy] = useState(true)
  const [startupError, setStartupError] = useState('')

  useEffect(() => {
    if (!isTauri()) return
    void invoke<boolean>('get_launch_at_login')
      .then(setLaunchAtLogin)
      .catch(error => setStartupError(String(error)))
      .finally(() => setStartupBusy(false))
  }, [])

  async function changeStartup(enabled: boolean) {
    setStartupBusy(true)
    setStartupError('')
    try {
      await invoke('set_launch_at_login', { enabled })
      setLaunchAtLogin(enabled)
    } catch (error) {
      setStartupError(String(error))
    } finally {
      setStartupBusy(false)
    }
  }

  useEffect(() => {
    getVersion().then(setAppVersion).catch(() => setAppVersion('—'))
  }, [])

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900" data-dock-hold={update.installing ? true : undefined}>
      {/* Header */}
      <header className="sticky top-0 z-10 bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 px-4 py-3">
        <div className="flex items-center gap-3">
          <button
            onClick={onBack}
            aria-label="返回首页"
            className="p-2 text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <h1 className="text-lg font-semibold text-gray-900 dark:text-white">
            设置
          </h1>
        </div>
      </header>

      {/* Content */}
      <main className="p-4 max-w-2xl mx-auto space-y-4">
        <section className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
          <label className="flex items-center justify-between gap-3 font-medium">
            贴边自动隐藏
            <input type="checkbox" checked={dock.enabled} disabled={dock.busy}
              onChange={event => void dock.setEnabled(event.target.checked)} />
          </label>
          <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
            拖近屏幕左右边缘或部分拖出屏幕，松开后即可吸附。拖回中间解除吸附，重启后恢复上次状态和位置。
          </p>
          {dock.enabled && dock.attached && (
            <button type="button" className="toolbar-button mt-3"
              aria-pressed={dock.pinned} disabled={dock.busy} onClick={() => void dock.togglePinned()}>
              {dock.pinned ? '取消固定' : '固定面板'}
            </button>
          )}
          <label className="mt-4 flex items-center justify-between gap-3 border-t border-gray-200 pt-3 text-sm dark:border-gray-700">
            普通窗口也保持置顶
            <input type="checkbox" checked={dock.alwaysOnTop} disabled={dock.busy}
              onChange={event => void dock.setAlwaysOnTop(event.target.checked)} />
          </label>
          {dock.error && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{dock.error}</p>}
        </section>

        <section className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
          <label className="flex items-center justify-between gap-3 font-medium">
            开机自启
            <input type="checkbox" checked={launchAtLogin} disabled={startupBusy}
              onChange={event => void changeStartup(event.target.checked)} />
          </label>
          <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">登录 Windows 后自动启动 mprofile。</p>
          {startupError && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{startupError}</p>}
        </section>

        <EnvironmentSettings buyer={buyer} organization={organization} profiles={profiles.profiles}/>

        <LabelPrinterSettings />

        <SettingsBackupPanel organization={organization} profiles={profiles} dock={dock} update={update} onStartupRestored={setLaunchAtLogin}/>

        {/* About Section */}
        <section className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4">
          <h2 className="text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-3">
            关于
          </h2>

          <div className="space-y-3">
            {/* App Info */}
            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium text-gray-900 dark:text-white">mprofile</p>
                <p className="text-sm text-gray-500 dark:text-gray-400">浏览器多开管理</p>
              </div>
              <span className="text-sm font-mono bg-gray-100 dark:bg-gray-700 px-2 py-1 rounded text-gray-700 dark:text-gray-300">
                v{appVersion}
              </span>
            </div>

            {/* Divider */}
            <div className="border-t border-gray-200 dark:border-gray-700" />

            <label className="flex items-center justify-between gap-3 text-sm">
              启动时自动检查更新
              <input type="checkbox" checked={update.autoCheck} disabled={update.installing}
                onChange={e => { try { update.setAutoCheck(e.target.checked) } catch { /* local storage unavailable */ } }}/>
            </label>
            <label className="flex flex-wrap items-center justify-between gap-2 text-sm">
              更新下载线路
              <select value={update.route} disabled={update.installing || update.checking}
                className="max-w-full rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm dark:border-gray-600 dark:bg-gray-800"
                onChange={e => update.chooseRoute(e.target.value)}>
                {Object.entries(update.routes).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            {update.route === 'auto' && <p className="text-xs leading-5 text-gray-500 dark:text-gray-400">
              安装包优先直连 GitHub，5 秒未完成或直连失败时自动尝试加速源。
            </p>}
            {update.available && (
              <div className="rounded-lg bg-blue-50 p-3 dark:bg-blue-950/60">
                <p className="font-semibold text-blue-800 dark:text-blue-300">可更新到 v{update.available.version}</p>
                {update.available.notes && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-gray-700 dark:text-gray-300">{update.available.notes}</p>}
                <p className="mt-2 text-xs text-gray-500">{(update.available.size / 1024 / 1024).toFixed(1)} MB</p>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <button className="toolbar-button" disabled={update.checking || update.installing} onClick={() => void update.check()}>
                {update.checking ? '检查中…' : '检查更新'}
              </button>
              {update.available && <button className="primary-button" disabled={update.checking || update.installing}
                onClick={() => void update.install()}>{update.installing ? '下载更新中…' : '立即更新'}</button>}
            </div>
            {update.installing && Object.values(update.progress).map(item => (
              <div className="text-xs" key={item.source}>
                <div className="flex justify-between gap-2">
                  <span>{item.source}</span>
                  <span>{item.failed ? '该线路未成功' : Math.floor(item.downloaded * 100 / Math.max(1, item.total)) + '%'}</span>
                </div>
                {!item.failed && <progress className="mt-1 h-2 w-full" value={item.downloaded} max={item.total}/>}
              </div>
            ))}
            {update.status && <p role="status" className="break-words text-sm text-gray-600 dark:text-gray-300">{update.status}</p>}
            <p className="text-xs text-gray-500">检查更新时优先读取 GitHub 发布清单，失败或超时自动切换到官方 API。第三方加速源只下载公开安装包，大小或 SHA-256 不符时不会安装。</p>
          </div>
        </section>

        {/* Links Section */}
        <section className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4">
          <h2 className="text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-3">
            项目链接
          </h2>

          <div className="space-y-2">
            <button
              onClick={() => open('https://github.com/PEIT98/mprofile')}
              className="flex items-center justify-between w-full p-2 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors text-left"
            >
              <span className="text-gray-700 dark:text-gray-300">GitHub 仓库</span>
              <svg className="w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
              </svg>
            </button>
            <button
              onClick={() => open('https://github.com/PEIT98/mprofile/releases')}
              className="flex items-center justify-between w-full p-2 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors text-left"
            >
              <span className="text-gray-700 dark:text-gray-300">版本下载</span>
              <svg className="w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
              </svg>
            </button>
          </div>
        </section>
      </main>
    </div>
  )
}
