// Profile card component with toggle action menu
import { useSyncExternalStore, useEffect, useRef, useState, type ReactNode } from 'react'
import type { ProfileWithStatus, BrowserType } from '../types/profile'
import { launchProfile, launchProfileIncognito, exportProfile, deleteProfile, createProfileShortcut, openOrFocusProfile, focusProfileWindow, type ProfileWindowChoice } from '../lib/tauri'
import { open } from '@tauri-apps/plugin-dialog'
import { AccountIcon } from './ProfileOrganization'
import { displayNameFor, displayNameLimit, validDisplayName, type AccountStyle } from '../lib/organization'
import { listen } from '@tauri-apps/api/event'
import { getBadge, subscribeDxm, requestDxmCheck, setBadge } from '../lib/dianxiaomiAuto'
import { readDxmCheck, saveDxmCheck, updateDxmState, displayDxmStatus, type DxmState, type DxmCheck } from '../lib/dianxiaomiStatus'
import { openDianxiaomi, closeDianxiaomi as closeDianxiaomiWindow } from '../lib/tauri'

// Browser display names
const runningLabels = {
  running: ['运行中', '已检测到此配置的浏览器窗口'],
  likely_running: ['运行中（推测）', '已检测到浏览器窗口，按最近使用的配置推断'],
  no_window: ['未打开', '未发现此配置的窗口'],
  unknown: ['配置待确认', '已检测到浏览器窗口，无法确认窗口属于此配置'],
} as const

const browserNames: Record<BrowserType, string> = {
  Chrome: 'Chrome',
  Edge: 'Microsoft Edge',
}

interface ProfileCardProps {
  profile: ProfileWithStatus
  sortHandle?: ReactNode
  appearance?: AccountStyle
  onCustomize?: () => void
  onSetEdgeName: (name: string | null) => void
  onLaunched?: () => void
  onExported?: (path: string) => void
  onDeleted?: () => void
  isOperating?: boolean
  onRename?: (browser: string, profileId: string, newName: string) => void
}

export function ProfileCard({ profile, sortHandle, appearance, onSetEdgeName, onCustomize, onLaunched, onExported, onDeleted, isOperating, onRename }: ProfileCardProps) {
  const displayName = displayNameFor(profile, appearance)
  const edgeNameDialog = useRef<HTMLDialogElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState('')
  const [nameError, setNameError] = useState('')
  const [showMenu, setShowMenu] = useState(false)
  const [creatingShortcut, setCreatingShortcut] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const dxmKey = `${profile.browser.toLowerCase()}:${profile.id}`
  const [dxmState, setDxmState] = useState<DxmState>(() => ({ last: readDxmCheck(dxmKey), phase: 'idle' }))
  const autoBadge = useSyncExternalStore(subscribeDxm, () => getBadge(dxmKey))
  const dxmStatus = autoBadge === 'ready' || autoBadge === 'saved' ? 'logged_in'
    : autoBadge === 'expired' ? 'logged_out' : autoBadge === 'unconfirmed' ? 'unconfirmed'
    : typeof autoBadge === 'number' ? 'checking' : displayDxmStatus(dxmState)
  const badgeText = typeof autoBadge === 'number' ? '检测中 ' + autoBadge + '/3'
    : autoBadge === 'expired' ? '登录失效' : autoBadge === 'unconfirmed' ? '检测失败'
    : dxmStatus === 'logged_in' ? '已登录' : dxmStatus === 'logged_out' ? '未登录'
    : dxmStatus === 'checking' ? '检测中' : dxmStatus === 'unconfirmed' ? '待确认' : '未检测'
  const lastCheck = autoBadge ? readDxmCheck(dxmKey) : dxmState.last
  const hint = autoBadge === 'expired' ? '已检查 3 次，请手动打开店小秘重新登录'
    : autoBadge === 'unconfirmed' ? '未能确认登录状态，请检查网络后点击后台重新检测'
    : autoBadge === 'ready' ? '后台会话可用，空闲 20 分钟后释放'
    : autoBadge === 'saved' ? '子环境已关闭，显示上次检测结果'
    : ''

  const [windowChoice, setWindowChoice] = useState<ProfileWindowChoice | null>(null)
  const [opening, setOpening] = useState(false)
  const picker = useRef<HTMLDialogElement>(null)
  const [dxmBusy, setDxmBusy] = useState(false)
  const dxmActive = useRef(false)
  const dxmTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    let disposed = false
    const unsubscribers: (() => void)[] = []
    if (!appearance?.dianxiaomi) return
    const register = (fn: () => void) => { if (disposed) fn(); else unsubscribers.push(fn) }
    void listen<{ accountKey: string; ticket?: string; loggedIn: boolean; error?: string | null }>('mprofile-dianxiaomi-login', event => {
      if (disposed || event.payload.ticket != null || event.payload.accountKey !== dxmKey) return
      clearTimeout(dxmTimeout.current)
      if (event.payload.error || typeof event.payload.loggedIn !== 'boolean') {
        if (dxmActive.current) {
          setDxmState(previous => updateDxmState(previous, { type: 'unconfirmed' }))
          setStatus(event.payload.error ?? '登录状态暂时无法确认')
        }
        return
      }
      const check: DxmCheck = { status: event.payload.loggedIn ? 'logged_in' : 'logged_out', checkedAt: Date.now() }
      saveDxmCheck(dxmKey, check)
      setDxmState(previous => updateDxmState(previous, { type: 'result', check }))
      setStatus(null)
    }).then(register).catch(err => { if (!disposed) setStatus('无法接收检测结果：' + err) })
    void listen<string>('mprofile-dianxiaomi-closed', event => {
      if (disposed || event.payload !== dxmKey) return
      const wasManuallyOpened = dxmActive.current
      dxmActive.current = false
      clearTimeout(dxmTimeout.current)
      setDxmState(previous => updateDxmState(previous, { type: 'closed' }))
      if (wasManuallyOpened) setStatus('店小秘子环境已关闭')
    }).then(register).catch(err => { if (!disposed) setStatus('无法接收关闭状态：' + err) })
    return () => { disposed = true; unsubscribers.forEach(fn => fn()); clearTimeout(dxmTimeout.current); dxmActive.current = false }
  }, [dxmKey, appearance?.dianxiaomi])

  useEffect(() => {
    if (windowChoice) picker.current?.showModal()
  }, [windowChoice])

  const handleOpen = async () => {
    if (opening) return
    setOpening(true)
    setStatus(null)
    try {
      const result = await openOrFocusProfile(profile.browser, profile.id)
      if (result.action === 'choose') setWindowChoice(result)
      else onLaunched?.()
    } catch (err) {
      setStatus(`打开失败：${err}`)
    } finally {
      setOpening(false)
    }
  }

  const chooseWindow = async (id?: string) => {
    if (!windowChoice || opening) return
    setOpening(true)
    try {
      if (id) await focusProfileWindow(profile.browser, profile.id, id, !windowChoice.confirmed)
      else await launchProfile(profile.browser, profile.id)
      onLaunched?.()
    } catch (err) {
      setStatus(`打开失败：${err}`)
    } finally {
      setWindowChoice(null)
      setOpening(false)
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

  const handleDianxiaomi = async () => {
    if (!appearance?.dianxiaomi || dxmBusy) return
    setShowMenu(false)
    setDxmBusy(true)
    dxmActive.current = true
    setBadge(dxmKey, 'manual')
    clearTimeout(dxmTimeout.current)
    setDxmState(previous => updateDxmState(previous, { type: 'start' }))
    setStatus('正在打开店小秘子环境…')
    try {
      dxmTimeout.current = setTimeout(() => {
        setDxmState(previous => updateDxmState(previous, { type: 'unconfirmed' }))
        setStatus('登录检测暂未返回，子环境会自动重试')
      }, 20000)
      await openDianxiaomi(profile.browser, profile.id, displayName)
      setStatus(previous => previous === '正在打开店小秘子环境…' ? '子环境已打开，正在检测登录状态…' : previous)
    } catch (err) {
      clearTimeout(dxmTimeout.current)
      dxmActive.current = false
      setDxmState(previous => updateDxmState(previous, { type: 'closed' }))
      setBadge(dxmKey, 'unconfirmed')
      setStatus(`店小秘子环境打开失败：${err}`)
    } finally {
      setDxmBusy(false)
    }
  }

  const closeDianxiaomi = async () => {
    if (dxmBusy) return
    setShowMenu(false)
    setDxmBusy(true)
    try {
      const closed = await closeDianxiaomiWindow(profile.browser, profile.id)
      dxmActive.current = false
      clearTimeout(dxmTimeout.current)
      setDxmState(previous => updateDxmState(previous, { type: 'closed' }))
      setStatus(closed ? '店小秘子环境已关闭' : '店小秘子环境未打开')
    } catch (err) {
      setStatus(`关闭店小秘子环境失败：${err}`)
    } finally {
      setDxmBusy(false)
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
    const confirmMessage = `删除「${displayName}」？\n\n此操作会关闭所有 ${browserName} 窗口，并永久删除这个配置及其文件。`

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

  const editEdgeName = () => {
    setShowMenu(false)
    setDraft(displayName)
    setNameError('')
    edgeNameDialog.current?.showModal()
    requestAnimationFrame(() => nameInput.current?.select())
  }
  const saveName = (name: string | null) => {
    try {
      onSetEdgeName(name)
      edgeNameDialog.current?.close()
    } catch (err) {
      setNameError(err instanceof Error ? err.message : String(err))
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
    <div className="flex items-center gap-3 p-3 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-xs hover:border-blue-500 dark:hover:border-blue-500 transition-colors"
      style={appearance?.color ? { borderLeft: '3px solid ' + appearance.color } : undefined}>
      {sortHandle}
      <button type="button" onClick={() => void handleOpen()}
        disabled={isOperating || opening} title="打开或切回此配置"
        className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left disabled:opacity-50">
      {/* Browser icon */}
      <AccountIcon profile={profile} appearance={appearance}/>

      {/* Profile info */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="font-medium text-gray-900 dark:text-white truncate" title={displayName !== profile.name ? 'Edge 原名：' + profile.name : displayName}>
            {displayName}
          </span>
          <span
            title={runningLabels[profile.running_status][1]}
            className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${
              profile.running_status === 'running' || profile.running_status === 'likely_running'
                ? 'bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300'
                : 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300'
            }`}
          >
            {runningLabels[profile.running_status][0]}
          </span>
          {appearance?.dianxiaomi && <span title={[hint, lastCheck ? '上次检测：' + new Date(lastCheck.checkedAt).toLocaleString() : ''].filter(Boolean).join(' · ')} className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${dxmStatus === 'logged_in' ? 'bg-green-100 text-green-700' : dxmStatus === 'logged_out' ? 'bg-red-100 text-red-700' : 'bg-orange-100 text-orange-700'}`}>
            店小秘：{badgeText}
          </span>}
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

      </button>

      {profile.browser === 'Edge' && (
        <dialog ref={edgeNameDialog} data-dock-hold aria-label="修改 Edge 显示名称"
          className="m-auto w-[min(25rem,90vw)] rounded-xl bg-white p-5 text-gray-900 shadow-xl backdrop:bg-black/40 dark:bg-gray-800 dark:text-white">
          <form onSubmit={event => { event.preventDefault(); saveName(draft.trim()) }}>
            <h2 className="text-base font-semibold">修改显示名称</h2>
            <p className="mt-2 truncate text-sm text-gray-500" title={profile.name}>Edge 原名：{profile.name}</p>
            <input ref={nameInput} className="my-3 w-full rounded-lg border border-gray-300 bg-transparent px-3 py-2 text-sm dark:border-gray-600"
              aria-label="显示名称" required maxLength={displayNameLimit} value={draft}
              onChange={e => { setDraft(e.target.value); setNameError('') }} />
            <p className="text-xs text-gray-500">仅在 mprofile 中显示，不会关闭 Edge 或更改账号和配置目录。</p>
            {nameError && <p className="mt-2 text-sm text-red-600" role="alert">{nameError}</p>}
            <div className="mt-5 flex items-center justify-end gap-2">
              {appearance?.displayName && <button type="button" className="mr-auto text-sm text-blue-600" onClick={() => saveName(null)}>恢复原名</button>}
              <button className="toolbar-button" type="button" onClick={() => edgeNameDialog.current?.close()}>取消</button>
              <button className="primary-button" type="submit" disabled={!validDisplayName(draft.trim())}>保存</button>
            </div>
          </form>
        </dialog>
      )}

      {windowChoice && (
        <dialog ref={picker} data-dock-hold aria-label="选择浏览器窗口"
          className="m-auto w-[min(30rem,90vw)] rounded-xl bg-white p-5 text-gray-900 shadow-xl backdrop:bg-black/40 dark:bg-gray-800 dark:text-white"
          onCancel={() => setWindowChoice(null)}>
          <h2 className="text-base font-semibold">选择窗口 · {displayName}</h2>
          {!windowChoice.confirmed && (
            <p className="mt-2 text-sm">无法确认这些窗口属于哪个账号。请选择要切到的窗口，或打开当前配置。</p>
          )}
          <div className="my-4 flex max-h-[45vh] flex-col gap-2 overflow-auto">
            {windowChoice.windows.map(window => (
              <button key={window.id} type="button" disabled={opening}
                onClick={() => void chooseWindow(window.id)} title={window.title}
                className="toolbar-button truncate text-left">
                {window.title}
              </button>
            ))}
          </div>
          {!windowChoice.confirmed && (
            <details className="mb-3 text-xs text-gray-500 dark:text-gray-400">
              <summary className="cursor-pointer">检测信息（可复制）</summary>
              <textarea readOnly rows={5} className="mt-2 w-full rounded border p-2 font-mono"
                aria-label="窗口检测信息"
                onFocus={event => event.currentTarget.select()}
                value={JSON.stringify({
                  profile: { id: profile.id, name: profile.name, browser: profile.browser },
                  windows: windowChoice.windows,
                }, null, 2).replace(/[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g,
                  ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'))}
              />
            </details>
          )}
          <div className="flex justify-end gap-2">
            {!windowChoice.confirmed && (
              <button type="button" className="toolbar-button" disabled={opening}
                onClick={() => void chooseWindow()}>打开当前配置</button>
            )}
            <button type="button" className="toolbar-button" onClick={() => setWindowChoice(null)}>取消</button>
          </div>
        </dialog>
      )}

      <div className="flex gap-1 items-center">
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
            data-dock-menu
            aria-expanded={showMenu}
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 5v.01M12 12v.01M12 19v.01M12 6a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2z" />
            </svg>
          </button>

          {showMenu && (
            <div className="absolute right-0 top-full mt-1 w-48 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg z-10">
              {profile.browser === 'Edge' && (
                <button type="button" disabled={isOperating} onClick={editEdgeName}
                  className="w-full rounded-t-lg px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700">
                  重命名（显示名称）
                </button>
              )}
              <button type="button" disabled={isOperating} onClick={() => { setShowMenu(false); onCustomize?.() }}
                className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700 rounded-t-lg">分组 / 图标 / 颜色</button>
              {appearance?.dianxiaomi && autoBadge !== 'manual' && <button type="button" disabled={isOperating || dxmBusy || typeof autoBadge === 'number'} onClick={() => { setShowMenu(false); setStatus(null); requestDxmCheck(dxmKey) }}
                className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700">后台重新检测</button>}
              {appearance?.dianxiaomi && <button type="button" disabled={isOperating || dxmBusy} onClick={() => void handleDianxiaomi()}
                className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700">打开并检测店小秘</button>}
              {appearance?.dianxiaomi && <button type="button" disabled={isOperating || dxmBusy} onClick={() => void closeDianxiaomi()}
                className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700">关闭店小秘子环境</button>}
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
              {profile.id !== 'Default' && (profile.browser !== 'Edge' || (!profile.user_email && !appearance?.dianxiaomi && !appearance?.displayName)) && (
                <button
                  onClick={handleRename}
                  disabled={isOperating}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                  </svg>
                  {profile.browser === 'Edge' ? '重命名配置目录…' : '重命名'}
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

