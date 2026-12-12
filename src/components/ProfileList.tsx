// Profile list with search and browser filtering
import { useState, useMemo } from 'react'
import type { ProfileWithStatus, BrowserType } from '../types/profile'
import { ProfileCard } from './ProfileCard'
import { SearchBar } from './SearchBar'
import { copyProfileBookmarks, exportBookmarksForImport, openBookmarkManager } from '../lib/tauri'
import { save } from '@tauri-apps/plugin-dialog'

interface ProfileListProps {
  profiles: ProfileWithStatus[]
  loading: boolean
  error: string | null
  selectedBrowser: BrowserType | 'all'
  onRefresh: () => void
  isOperating?: boolean
  onRename?: (browser: string, profileId: string, newName: string) => void
}

export function ProfileList({ profiles, loading, error, selectedBrowser, onRefresh, isOperating, onRename }: ProfileListProps) {
  const [search, setSearch] = useState('')
  const [source, setSource] = useState<ProfileWithStatus | null>(null)
  const [targetKey, setTargetKey] = useState('')
  const [copying, setCopying] = useState(false)
  const [copyMessage, setCopyMessage] = useState('')
  const profileKey = (profile: ProfileWithStatus) => JSON.stringify([profile.browser, profile.id])
  const targets = source ? profiles.filter(profile => profileKey(profile) !== profileKey(source)) : []
  const target = targets.find(profile => profileKey(profile) === targetKey)

  const copyBookmarks = async () => {
    if (!source || !target || copying) return
    setCopying(true)
    setCopyMessage('')
    try {
      const count = await copyProfileBookmarks(source, target)
      setCopyMessage(count
        ? `已复制 ${count} 个收藏到 ${target.name} 的「其他收藏」`
        : '没有可复制的新收藏，已有相同网址会跳过')
      setSource(null)
      onRefresh()
    } catch (err) {
      setCopyMessage(String(err))
    } finally {
      setCopying(false)
    }
  }


  const importThroughBrowser = async () => {
    if (!source || !target || copying) return
    setCopying(true)
    setCopyMessage('')
    try {
      const destination = await save({
        title: '保存要导入的收藏 HTML',
        defaultPath: 'mprofile-bookmarks.html',
        filters: [{ name: '收藏 HTML', extensions: ['html'] }],
      })
      if (!destination) return
      const count = await exportBookmarksForImport(source, target, destination)
      if (!count) {
        setCopyMessage('没有可导出的新收藏')
        return
      }
      setSource(null)
      const instruction = `已保存 ${count} 个收藏到 ${destination}。在 ${target.name} 的收藏管理页面点「导入收藏」，选择此 HTML 文件。`
      try {
        await openBookmarkManager(target)
        setCopyMessage(instruction)
      } catch {
        setCopyMessage(`${instruction} 无法自动打开目标配置，请从浏览器打开。`)
      }
    } catch (err) {
      setCopyMessage(String(err))
    } finally {
      setCopying(false)
    }
  }

  const filtered = useMemo(() => {
    let result = profiles

    // Filter by browser tab
    if (selectedBrowser !== 'all') {
      result = result.filter((p) => p.browser === selectedBrowser)
    }

    // Filter by search
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      result = result.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.user_email?.toLowerCase().includes(q)
      )
    }

    return result
  }, [profiles, selectedBrowser, search])

  // Count for current browser filter
  const browserFilteredCount = selectedBrowser === 'all'
    ? profiles.length
    : profiles.filter((p) => p.browser === selectedBrowser).length

  if (loading) {
    return (
      <div role="status" aria-label="正在读取配置" className="flex items-center justify-center h-48">
        <div className="animate-spin w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="text-center p-4">
        <p className="text-red-500 mb-2">读取浏览器配置失败：{error}</p>
        <button
          onClick={onRefresh}
          className="px-4 py-2 bg-blue-500 text-white rounded-lg hover:bg-blue-600"
        >
          重试
        </button>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <div className="flex-1">
          <SearchBar value={search} onChange={setSearch} />
        </div>
        <button
          onClick={onRefresh}
          className="p-2 text-gray-600 hover:text-blue-600 dark:text-gray-400 dark:hover:text-blue-400 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
          title="刷新"
          aria-label="刷新"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
        </button>
      </div>

      {profiles.length === 0 ? (
        <p className="text-center text-gray-500 dark:text-gray-400 py-8">
          未检测到浏览器配置
        </p>
      ) : filtered.length === 0 ? (
        <p className="text-center text-gray-500 dark:text-gray-400 py-8">
          没有符合「{search.trim()}」的配置
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {filtered.map((profile) => (
            <ProfileCard
              key={`${profile.browser}-${profile.id}`}
              profile={profile}
              onCopyBookmarks={() => {
                setSource(profile)
                setTargetKey('')
                setCopyMessage('')
              }}
              onLaunched={onRefresh}
              onDeleted={onRefresh}
              isOperating={isOperating}
              onRename={onRename}
            />
          ))}
        </div>
      )}

      {source ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="copy-bookmarks-title"
            className="w-full max-w-md space-y-4 rounded-xl bg-white p-5 shadow-xl dark:bg-gray-800">
            <h2 id="copy-bookmarks-title" className="font-semibold">复制收藏</h2>
            <p className="text-sm">来源：{source.browser} · {source.name}</p>
            <label className="block space-y-1 text-sm">
              <span>目标配置</span>
              <select value={targetKey} onChange={event => setTargetKey(event.target.value)}
                disabled={copying} className="w-full rounded-lg border border-gray-300 p-2 dark:border-gray-600 dark:bg-gray-900">
                <option value="">选择另一份配置</option>
                {targets.map(profile => (
                  <option key={profileKey(profile)} value={profileKey(profile)}>
                    {profile.browser} · {profile.name} ({profile.id})
                  </option>
                ))}
              </select>
            </label>
            <p className="text-sm text-gray-600 dark:text-gray-300">
              直接复制会将收藏放到目标的「其他收藏」。目标浏览器仍有窗口或后台进程时，可用 HTML 导入，浏览器可以保持打开。
            </p>
            {copyMessage && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{copyMessage}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button className="toolbar-button" disabled={copying} onClick={() => { setSource(null); setCopyMessage('') }}>取消</button>
              <button className="toolbar-button" disabled={!target || copying || isOperating} onClick={() => void importThroughBrowser()}>
                保存 HTML 并打开目标
              </button>
              <button className="primary-button" disabled={!target || copying || isOperating} onClick={() => void copyBookmarks()}>
                {copying ? '正在复制…' : '复制收藏'}
              </button>
            </div>
          </div>
        </div>
      ) : copyMessage && (
        <p role="status" className="text-sm text-blue-700 dark:text-blue-300">{copyMessage}</p>
      )}

      <p className="text-center text-xs text-gray-400 dark:text-gray-500">
        显示 {filtered.length} / {browserFilteredCount} 个配置
        {selectedBrowser !== 'all' && ` (${selectedBrowser})`}
      </p>
    </div>
  )
}
