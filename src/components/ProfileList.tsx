// Profile list with search and browser filtering
import { useState, useMemo, useRef, useEffect, type PointerEvent } from 'react'
import type { ProfileWithStatus, BrowserType } from '../types/profile'
import { ProfileCard } from './ProfileCard'
import { SearchBar } from './SearchBar'
import { profileKey } from '../lib/profileOrder'
import { defaultStyle, displayNameFor, matchesProfile } from '../lib/organization'
import type { useOrganization } from '../hooks/useOrganization'
import { AppearanceModal, GroupManager } from './ProfileOrganization'

interface ProfileListProps {
  profiles: ProfileWithStatus[]
  organization: ReturnType<typeof useOrganization>
  loading: boolean
  error: string | null
  selectedBrowser: BrowserType | 'all'
  onRefresh: () => void
  onReorder: (visible: string[], from: string, to: string) => void
  onForgetOrder: (key: string) => void
  isOperating?: boolean
  onRename?: (browser: string, profileId: string, newName: string) => void
}

interface ProfileDrag {
  key: string
  pointerId: number
  x: number
  y: number
}

function dropTarget(grid: HTMLElement | null, x: number, y: number): string | null {
  if (!grid || !grid.contains(document.elementFromPoint(x, y))) return null
  const bounds = grid.getBoundingClientRect()
  if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return null
  let closest: string | null = null
  let distance = Infinity
  // Include the gaps between cards so dropping between rows works too.
  for (const item of grid.querySelectorAll<HTMLElement>('[data-profile-key]')) {
    const rect = item.getBoundingClientRect()
    const dx = Math.max(rect.left - x, 0, x - rect.right)
    const dy = Math.max(rect.top - y, 0, y - rect.bottom)
    const nextDistance = dx * dx + dy * dy
    if (nextDistance < distance) {
      closest = item.dataset.profileKey ?? null
      distance = nextDistance
    }
  }
  return closest
}

export function ProfileList({ profiles, organization, loading, error, selectedBrowser, onRefresh, onReorder, onForgetOrder, isOperating, onRename }: ProfileListProps) {
  const [search, setSearch] = useState('')
  const [showGroups, setShowGroups] = useState(false)
  const [editingProfile, setEditingProfile] = useState<ProfileWithStatus | null>(null)
  const groupOf = (key: string) => organization.value.accounts[key]?.groupId ?? null

  const grid = useRef<HTMLDivElement>(null)
  const drag = useRef<ProfileDrag | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)

  const filtered = useMemo(() => {
    let result = profiles

    // Filter by browser tab
    if (selectedBrowser !== 'all') {
      result = result.filter((p) => p.browser === selectedBrowser)
    }

    // Filter by search
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      result = result.filter(p => matchesProfile(p, organization.value.accounts[profileKey(p)], q))
    }

    return result
  }, [profiles, selectedBrowser, search, organization.value.accounts])

  const sections = [
    ...organization.value.groups.map(group => ({ id: group.id, name: group.name, collapsed: group.collapsed && !search.trim(), profiles: filtered.filter(p => groupOf(profileKey(p)) === group.id) })),
    { id: null, name: '未分组', collapsed: false, profiles: filtered.filter(p => !groupOf(profileKey(p))) },
  ].filter(section => section.profiles.length || (section.id && selectedBrowser === 'all' && !search.trim()))
  const visibleKeys = filtered.filter(p => sections.some(s => !s.collapsed && s.id === groupOf(profileKey(p)))).map(profileKey)
  const moveProfile = (from: string, target: string) => {
    const fromGroup = groupOf(from)
    const targetGroup = groupOf(target)
    if (from === target) return
    try {
      if (fromGroup !== targetGroup) {
        organization.setStyle(from, { ...(organization.value.accounts[from] ?? defaultStyle), groupId: targetGroup })
        onReorder(visibleKeys, from, target)
      } else {
        onReorder(visibleKeys.filter(key => groupOf(key) === fromGroup), from, target)
      }
    } catch { /* Hook exposes a persistence error. */ }
  }

  function beginDrag(event: PointerEvent<HTMLButtonElement>, key: string) {
    if (event.button !== 0 || drag.current || !grid.current || isOperating) return
    event.preventDefault()
    grid.current.setPointerCapture(event.pointerId)
    drag.current = { key, pointerId: event.pointerId, x: event.clientX, y: event.clientY }
    setDragging(key)
    setHovered(key)
  }

  function updateDrag(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    current.x = event.clientX
    current.y = event.clientY
    setHovered(dropTarget(grid.current, current.x, current.y))
  }

  function endDrag(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    const target = commit && !isOperating ? dropTarget(grid.current, event.clientX, event.clientY) : null
    drag.current = null
    setDragging(null)
    setHovered(null)
    if (grid.current?.hasPointerCapture(event.pointerId)) {
      grid.current.releasePointerCapture(event.pointerId)
    }
    if (target) moveProfile(current.key, target)
  }

  useEffect(() => {
    if (!dragging) return
    let frame = 0
    const scroll = () => {
      const current = drag.current
      if (!current) return
      const threshold = Math.min(100, window.innerHeight / 4)
      const delta = current.y < threshold ? -10 : current.y > window.innerHeight - threshold ? 10 : 0
      if (delta) {
        window.scrollBy(0, delta)
        setHovered(dropTarget(grid.current, current.x, current.y))
      }
      frame = requestAnimationFrame(scroll)
    }
    frame = requestAnimationFrame(scroll)
    return () => cancelAnimationFrame(frame)
  }, [dragging])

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
        <button type="button" className="toolbar-button shrink-0" onClick={() => setShowGroups(true)} disabled={isOperating}>分组</button>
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
        <div ref={grid}
          data-dock-hold={dragging ? true : undefined}
          className={`space-y-4 ${dragging ? 'select-none cursor-grabbing' : ''}`}
          onPointerMove={updateDrag}
          onPointerUp={event => endDrag(event, true)}
          onPointerCancel={event => endDrag(event, false)}
          onLostPointerCapture={event => endDrag(event, false)}
        >
          {sections.map(section => (
            <section key={section.id ?? 'ungrouped'} className="space-y-2">
              {(organization.value.groups.length > 0 || section.id) && (
                <div className="flex items-center justify-between gap-2">
                  {section.id ? <button type="button" className="flex min-w-0 items-center gap-2 rounded-md px-1 py-1 text-sm font-semibold text-gray-700 dark:text-gray-200"
                    aria-expanded={!section.collapsed} onClick={() => { try { organization.toggleGroup(section.id!) } catch { /* error is shown */ } }}>
                    <span aria-hidden="true">{section.collapsed ? '▸' : '▾'}</span><span className="truncate">{section.name}</span>
                    <span className="text-xs font-normal text-gray-500">({section.profiles.length})</span>
                  </button> : <span className="px-1 text-sm text-gray-600 dark:text-gray-400">{section.name} ({section.profiles.length})</span>}
                </div>
              )}
              {!section.collapsed && <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {section.profiles.length === 0 && <p className="px-2 text-xs text-gray-400">通过账号的更多菜单添加到此分组</p>}
              {section.profiles.map((profile, index) => {
            const key = profileKey(profile)
            return (
              <div key={key} data-profile-key={key}
                className={`min-w-0 rounded-xl ${dragging === key ? 'opacity-50' :
                  dragging && hovered === key ? 'ring-2 ring-blue-500 ring-offset-1' : ''}`}>
                <ProfileCard
                  profile={profile}
                  appearance={organization.value.accounts[key]}
                  onSetEdgeName={name => {
                    organization.setEdgeName(key, name)
                    setSearch(previous => previous.trim() && !matchesProfile(profile,
                      name ? { ...defaultStyle, displayName: name } : undefined, previous) ? '' : previous)
                  }}
                  onCustomize={() => setEditingProfile(profile)}
                  onLaunched={onRefresh}
                  onDeleted={() => {
                    onForgetOrder(key)
                    onRefresh()
                  }}
                  isOperating={isOperating}
                  onRename={onRename}
                  sortHandle={filtered.length > 1 && (
                    <button type="button"
                      className="shrink-0 -ml-1 px-1 py-2 rounded text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 cursor-grab active:cursor-grabbing touch-none"
                      aria-label={`拖动排序：${displayNameFor(profile, organization.value.accounts[key])}`}
                      title="拖动排序，也可以拖到其他分组的账号上"
                      disabled={isOperating}
                      onPointerDown={event => beginDrag(event, key)}
                      onKeyDown={event => {
                        if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
                        event.preventDefault()
                        const offset = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1
                        const target = section.profiles[index + offset]
                        if (target) moveProfile(key, profileKey(target))
                      }}
                    >
                      <svg className="h-5 w-4" viewBox="0 0 16 20" fill="currentColor" aria-hidden="true">
                        <circle cx="5" cy="5" r="1.5" /><circle cx="11" cy="5" r="1.5" />
                        <circle cx="5" cy="10" r="1.5" /><circle cx="11" cy="10" r="1.5" />
                        <circle cx="5" cy="15" r="1.5" /><circle cx="11" cy="15" r="1.5" />
                      </svg>
                    </button>
                  )}
                />
              </div>
            )
              })}
              </div>}
            </section>
          ))}
        </div>
      )}

      {organization.error && <p role="alert" className="text-sm text-red-600">{organization.error}</p>}
      {showGroups && <GroupManager organization={organization} profiles={profiles} onClose={() => setShowGroups(false)}/>}
      {editingProfile && <AppearanceModal profile={editingProfile} groups={organization.value.groups}
        current={organization.value.accounts[profileKey(editingProfile)]} onClose={() => setEditingProfile(null)}
        onSave={style => organization.setStyle(profileKey(editingProfile), style)}/>}
      <p className="text-center text-xs text-gray-400 dark:text-gray-500">
        显示 {filtered.length} / {browserFilteredCount} 个配置
        {selectedBrowser !== 'all' && ` (${selectedBrowser})`}
      </p>
    </div>
  )
}
