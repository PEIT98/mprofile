import { useState, useEffect } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { getVersion } from '@tauri-apps/api/app'
import { open } from '@tauri-apps/plugin-shell'
import type { useEdgeDock } from '../hooks/useEdgeDock'

interface SettingsPageProps {
  onBack: () => void
  dock: ReturnType<typeof useEdgeDock>
}

export function SettingsPage({ onBack, dock }: SettingsPageProps) {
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
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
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
            拖动标题栏靠近屏幕左侧或右侧即可吸附，可上下调整位置。移到灰色窄边展开，移开后约半秒收回。
          </p>
          {dock.enabled && (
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

            <p className="text-sm text-gray-600 dark:text-gray-300">
              在发布页面查看并下载安装新版本。
            </p>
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
