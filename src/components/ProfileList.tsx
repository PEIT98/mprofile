// Profile list with search and browser filtering
import { useState, useMemo } from 'react'
import type { ProfileWithStatus, BrowserType } from '../types/profile'
import { ProfileCard } from './ProfileCard'
import { SearchBar } from './SearchBar'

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
              onLaunched={onRefresh}
              onDeleted={onRefresh}
              isOperating={isOperating}
              onRename={onRename}
            />
          ))}
        </div>
      )}

      <p className="text-center text-xs text-gray-400 dark:text-gray-500">
        显示 {filtered.length} / {browserFilteredCount} 个配置
        {selectedBrowser !== 'all' && ` (${selectedBrowser})`}
      </p>
    </div>
  )
}
