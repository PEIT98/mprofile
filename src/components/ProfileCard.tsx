// Profile card component with toggle action menu
import { useState } from 'react'
import type { ProfileWithStatus, BrowserType } from '../types/profile'
import { launchProfile, launchProfileIncognito, exportProfile, deleteProfile, createProfileShortcut } from '../lib/tauri'
import { open } from '@tauri-apps/plugin-dialog'

// Browser icon paths
const browserIcons: Record<BrowserType, string> = {
  Chrome: '/icons/chrome.png',
  Edge: '/icons/edge.png',
}

// Browser display names
const browserNames: Record<BrowserType, string> = {
  Chrome: 'Chrome',
  Edge: 'Microsoft Edge',
}

interface ProfileCardProps {
  profile: ProfileWithStatus
  onCopyBookmarks: () => void
  onLaunched?: () => void
  onExported?: (path: string) => void
  onDeleted?: () => void
  isOperating?: boolean
  onRename?: (browser: string, profileId: string, newName: string) => void
}

export function ProfileCard({ profile, onCopyBookmarks, onLaunched, onExported, onDeleted, isOperating, onRename }: ProfileCardProps) {
  const [showMenu, setShowMenu] = useState(false)
  const [creatingShortcut, setCreatingShortcut] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const iconSrc = browserIcons[profile.browser as BrowserType]

  const handleLaunch = async () => {
    try {
      await launchProfile(profile.browser.toLowerCase(), profile.id)
      onLaunched?.()
    } catch (err) {
      setStatus(`启动失败：${err}`)
    }
  }

  const handleIncognito = async () => {
    try {
      await launchProfileIncognito(profile.browser.toLowerCase(), profile.id)
      onLaunched?.()
      setShowMenu(false)
    } catch (err) {
      setShowMenu(false)
      setStatus(`启动无痕窗口失败：${err}`)
    }
  }

  const handleShortcut = async (forTaskbar: boolean) => {
    setShowMenu(false)
    setCreatingShortcut(true)
    try {
      await createProfileShortcut(profile.browser.toLowerCase(), profile.id, forTaskbar)
      setStatus(forTaskbar
        ? '右键新建的快捷方式 → 显示更多选项 → 固定到任务栏'
        : '已创建桌面快捷方式')
    } catch (err) {
      setStatus(String(err))
    } finally {
      setCreatingShortcut(false)
    }
  }

  const handleExport = async () => {
    try {
      const destination = await open({
        directory: true,
        title: '选择导出目录',
      })
      if (destination) {
        setStatus('正在导出…')
        const exportedPath = await exportProfile(
          profile.browser.toLowerCase(),
          profile.id,
          destination
        )
        setStatus('导出完成')
        onExported?.(exportedPath)
        setTimeout(() => setStatus(null), 2000)
      }
      setShowMenu(false)
    } catch (err) {
      setStatus(`操作失败：${err}`)
      setTimeout(() => setStatus(null), 3000)
    }
  }

  const handleDelete = async () => {
    const browserName = browserNames[profile.browser as BrowserType]
    const confirmMessage = `删除「${profile.name}」？\n\n此操作会关闭所有 ${browserName} 窗口，并永久删除这个配置及其文件。`

    if (!confirm(confirmMessage)) {
      return
    }
    try {
      setStatus(`正在关闭 ${browserName}…`)
      await deleteProfile(profile.browser.toLowerCase(), profile.id, true)
      setStatus('已删除')
      onDeleted?.()
      setShowMenu(false)
    } catch (err) {
      setStatus(`操作失败：${err}`)
      setTimeout(() => setStatus(null), 3000)
    }
  }

  const handleRename = () => {
    if (profile.id === 'Default') return
    const browserName = browserNames[profile.browser as BrowserType]
    const newName = prompt(
      `为「${profile.name}」输入新名称。\n\n此操作会关闭所有 ${browserName} 窗口。`,
      profile.name
    )
    if (newName && newName.trim() && newName.trim() !== profile.name) {
      onRename?.(profile.browser, profile.id, newName.trim())
    }
    setShowMenu(false)
  }

  return (
    <div className="flex items-center gap-3 p-3 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-xs hover:border-blue-500 dark:hover:border-blue-500 transition-colors">
      {/* Browser icon */}
      <div className="w-8 h-8 flex-shrink-0">
        <img src={iconSrc} alt={profile.browser} className="w-8 h-8" />
      </div>

      {/* Profile info */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="font-medium text-gray-900 dark:text-white truncate">
            {profile.name}
          </span>
          <span
            title={profile.probably_running ? '仅检测到一个浏览器窗口，按最近使用的配置推断'
              : profile.is_running ? '根据窗口进程启动参数识别'
              : profile.browser_running ? '有浏览器窗口，无法确认属于哪个配置'
              : profile.background_only ? '没有浏览器窗口，仍有后台进程' : '未检测到浏览器进程'}
            className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${(profile.is_running || profile.probably_running)
              ? 'bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300'
              : 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300'}`}
          >
            {profile.probably_running ? '运行中（推测）' : profile.is_running ? '运行中'
              : profile.browser_running ? '配置待确认' : profile.background_only ? '仅后台' : '未运行'}
          </span>
        </div>
        {profile.user_email && (
          <p className="text-sm text-gray-500 dark:text-gray-400 truncate">
            {profile.user_email}
          </p>
        )}
        {status && (
          <p role="status" className="text-xs text-blue-600 dark:text-blue-400">{status}</p>
        )}
      </div>

      {/* Actions */}
      <div className="flex gap-1 items-center">
        {/* Launch button (always visible) */}
        <button
          onClick={handleLaunch}
          disabled={isOperating}
          className="p-2 text-gray-600 hover:text-blue-600 dark:text-gray-400 dark:hover:text-blue-400 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          title="启动"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        </button>

        {/* More actions dropdown */}
        <div className="relative" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setShowMenu(false)
        }} onKeyDown={event => {
          if (event.key === 'Escape') {
            event.currentTarget.querySelector('button')?.focus()
            setShowMenu(false)
          }
        }}>
          <button
            onClick={() => setShowMenu(!showMenu)}

            className="p-2 text-gray-600 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
            title="更多操作"
            aria-label="更多操作"
            aria-expanded={showMenu}
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 5v.01M12 12v.01M12 19v.01M12 6a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2z" />
            </svg>
          </button>

          {showMenu && (
            <div className="absolute right-0 top-full mt-1 w-48 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg z-10">
              <button
                onClick={handleIncognito}
                className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700 rounded-t-lg"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
                </svg>
                无痕启动
              </button>
              <button
                onClick={handleExport}
                className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                </svg>
                导出
              </button>
              <button
                onClick={() => { setShowMenu(false); onCopyBookmarks() }}
                disabled={isOperating}
                className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
              >
                复制收藏到…
              </button>
              <button
                onClick={() => void handleShortcut(false)}
                disabled={isOperating || creatingShortcut}
                className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
              >
                创建桌面快捷方式
              </button>
              <button
                onClick={() => void handleShortcut(true)}
                disabled={isOperating || creatingShortcut}
                className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
              >
                固定到任务栏…
              </button>
              {profile.id !== 'Default' && (
                <button
                  onClick={handleRename}
                  disabled={isOperating}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                  </svg>
                  重命名
                </button>
              )}
              {profile.id !== 'Default' && (
                <button
                  onClick={handleDelete}
                  disabled={isOperating}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-b-lg disabled:opacity-50"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                  删除
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
