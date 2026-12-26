import { useState, useMemo } from 'react'
import { ProfileList } from './components/ProfileList'
import { BrowserTabs } from './components/BrowserTabs'
import { CreateProfileModal } from './components/CreateProfileModal'
import { SettingsPage } from './components/SettingsPage'
import { useEdgeDock } from './hooks/useEdgeDock'
import { useProfiles } from './hooks/useProfiles'
import { useOrganization } from './hooks/useOrganization'
import { useAppUpdate } from './hooks/useAppUpdate'
import { useDianxiaomiAuto } from './hooks/useDianxiaomiAuto'
import { profileKey } from './lib/profileOrder'
import { importProfile, exportAllProfiles, createProfile, createMultipleProfiles, importAllProfiles, launchProfile, renameProfile } from './lib/tauri'
import { open } from '@tauri-apps/plugin-dialog'
import type { BrowserType } from './types/profile'

type Page = 'home' | 'settings'

function App() {
  const profileState = useProfiles()
  const { profiles, loading, error, refresh, reorder, renameOrder, forgetOrder, orderError } = profileState
  const organization = useOrganization()
  useDianxiaomiAuto(profiles, organization.value)
  const update = useAppUpdate()
  const dock = useEdgeDock()
  const [currentPage, setCurrentPage] = useState<Page>('home')
  const [selectedBrowser, setSelectedBrowser] = useState<BrowserType | 'all'>('all')
  const [operationStatus, setOperationStatus] = useState<string | null>(null)
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [isOperating, setIsOperating] = useState(false)

  // Get unique browsers and counts
  const { browsers, counts } = useMemo(() => {
    const browserSet = new Set<BrowserType>()
    const countMap: Record<BrowserType, number> = {} as Record<BrowserType, number>

    profiles.forEach((p) => {
      const browser = p.browser as BrowserType
      browserSet.add(browser)
      countMap[browser] = (countMap[browser] || 0) + 1
    })

    return {
      browsers: Array.from(browserSet).sort(),
      counts: countMap,
    }
  }, [profiles])

  const handleImport = async (browser: BrowserType) => {
    if (isOperating) return
    try {
      const source = await open({
        directory: true,
        title: `选择要导入的 ${browser} 配置目录`,
      })
      if (source) {
        setIsOperating(true)
        setOperationStatus('正在导入…')
        const profileName = await importProfile(browser.toLowerCase(), source)
        setOperationStatus(`已导入「${profileName}」`)
        refresh()
        setTimeout(() => setOperationStatus(null), 3000)
      }
    } catch (err) {
      setOperationStatus(`操作失败：${err}`)
      setTimeout(() => setOperationStatus(null), 5000)
    } finally {
      setIsOperating(false)
    }
  }

  const handleExportAll = async (browser: BrowserType) => {
    if (isOperating) return
    try {
      const dest = await open({ directory: true, title: `选择 ${browser} 配置的导出目录` })
      if (dest) {
        setIsOperating(true)
        setOperationStatus(`正在导出 ${browser} 配置…`)
        const result = await exportAllProfiles(browser.toLowerCase(), dest)
        setOperationStatus(`已导出 ${result.success_count} 个 ${browser} 配置，失败 ${result.failed_count} 个`)
        setTimeout(() => setOperationStatus(null), 4000)
      }
    } catch (err) {
      setOperationStatus(`操作失败：${err}`)
      setTimeout(() => setOperationStatus(null), 5000)
    } finally {
      setIsOperating(false)
    }
  }

  const handleCreateProfile = async (browser: string, name: string, autoLaunch: boolean) => {
    if (isOperating) return
    try {
      setIsOperating(true)
      setCreateError(null)
      setOperationStatus('正在新建配置…')
      const id = await createProfile(browser.toLowerCase(), name)
      setOperationStatus(`已为 ${browser} 新建「${name}」`)
      await refresh()
      setShowCreateModal(false)
      if (autoLaunch) {
        try {
          await launchProfile(browser.toLowerCase(), id)
        } catch (err) {
          setOperationStatus(`配置已创建，但打开失败：${err}`)
          return
        }
      }
      setTimeout(() => setOperationStatus(null), 3000)
    } catch (err) {
      setCreateError(String(err))
      setOperationStatus(null)
      void refresh()
    } finally {
      setIsOperating(false)
    }
  }

  const handleCreateMultiple = async (browser: string, names: string[], autoLaunch: boolean) => {
    if (isOperating) return
    try {
      setIsOperating(true)
      setCreateError(null)
      setOperationStatus('正在批量新建配置…')
      const result = await createMultipleProfiles(browser.toLowerCase(), names)
      setOperationStatus(`已创建 ${result.success_count} 个配置，失败 ${result.failed_count} 个`)
      await refresh()
      if (result.success_count === 0) {
        setCreateError('没有创建成功的配置。请检查名称是否重复、目录是否已被占用或当前用户是否有写入权限。')
        setOperationStatus(null)
        return
      }
      setShowCreateModal(false)
      if (autoLaunch && result.created_profiles.length > 0) {
        try {
          await launchProfile(browser.toLowerCase(), result.created_profiles[0])
        } catch (err) {
          setOperationStatus(`已创建 ${result.success_count} 个配置，但打开失败：${err}`)
          return
        }
      }
      setTimeout(() => setOperationStatus(null), 3000)
    } catch (err) {
      setCreateError(String(err))
      setOperationStatus(null)
      void refresh()
    } finally {
      setIsOperating(false)
    }
  }

  const handleImportAll = async (browser: BrowserType) => {
    if (isOperating) return
    try {
      const source = await open({ directory: true, title: `选择包含 ${browser} 配置的目录` })
      if (source) {
        setIsOperating(true)
        setOperationStatus('正在批量导入配置…')
        const result = await importAllProfiles(browser.toLowerCase(), source)
        setOperationStatus(`已导入 ${result.success_count} 个配置，失败 ${result.failed_count} 个`)
        refresh()
        setTimeout(() => setOperationStatus(null), 4000)
      }
    } catch (err) {
      setOperationStatus(`操作失败：${err}`)
      setTimeout(() => setOperationStatus(null), 5000)
    } finally {
      setIsOperating(false)
    }
  }

  const handleRenameProfile = async (browser: string, profileId: string, newName: string) => {
    if (isOperating) return
    try {
      setIsOperating(true)
      setOperationStatus('正在重命名…')
      const newId = await renameProfile(browser.toLowerCase(), profileId, newName)
      renameOrder(browser, profileId, newId)
      try { organization.renameAccount(profileKey({ browser, id: profileId }), profileKey({ browser, id: newId })) } catch { /* show organization save error */ }
      setOperationStatus(`已重命名为「${newName}」`)
      refresh()
      setTimeout(() => setOperationStatus(null), 3000)
    } catch (err) {
      setOperationStatus(`操作失败：${err}`)
      setTimeout(() => setOperationStatus(null), 5000)
    } finally {
      setIsOperating(false)
    }
  }

  // Render Settings page
  if (currentPage === 'settings') {
    return <SettingsPage onBack={() => setCurrentPage('home')} dock={dock} organization={organization} profiles={profileState} update={update} />
  }

  return (
    <div data-dock-hold={showCreateModal || isOperating ? true : undefined} className="min-h-screen bg-gray-50 dark:bg-gray-900">
      {/* Header */}
      <header className="sticky top-0 z-10 bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 px-4 py-3">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-gray-900 dark:text-white">
              mprofile
            </h1>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              浏览器多开管理
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button className="primary-button" onClick={() => { setCreateError(null); setShowCreateModal(true) }} disabled={isOperating}>
              ＋ 新建配置
            </button>
            <details className="toolbar-menu">
              <summary>导入 / 导出</summary>
              <div className="toolbar-panel">
                {(['Edge', 'Chrome'] as const).map(browser => (
                  <div key={browser} className="toolbar-group">
                    <p>{browser}</p>
                    <button disabled={isOperating} onClick={event => {
                      event.currentTarget.closest('details')?.removeAttribute('open')
                      void handleImport(browser)
                    }}>导入单个</button>
                    <button disabled={isOperating} onClick={event => {
                      event.currentTarget.closest('details')?.removeAttribute('open')
                      void handleImportAll(browser)
                    }}>批量导入</button>
                    <button disabled={isOperating} onClick={event => {
                      event.currentTarget.closest('details')?.removeAttribute('open')
                      void handleExportAll(browser)
                    }}>导出全部</button>
                  </div>
                ))}
              </div>
            </details>
            {dock.enabled && dock.attached && (
              <button className="toolbar-button" type="button" aria-pressed={dock.pinned}
                disabled={dock.busy} onClick={() => void dock.togglePinned()}>
                {dock.pinned ? '取消固定' : '固定面板'}
              </button>
            )}
            <button className="toolbar-button" onClick={() => setCurrentPage('settings')}>设置{update.available && <span className="ml-1 inline-block h-2 w-2 rounded-full bg-blue-600" title="有可用更新" />}</button>
          </div>
        </div>
        {operationStatus && (
          <div role="status" className="mx-auto mt-2 flex max-w-4xl items-center gap-2">
            {isOperating && (
              <div className="w-3 h-3 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
            )}
            <p className="text-xs text-blue-600 dark:text-blue-400">{operationStatus}</p>
          </div>
        )}
      </header>

      {dock.error && <p role="alert" className="mx-auto max-w-4xl px-4 pt-2 text-sm text-red-600 dark:text-red-400">{dock.error}</p>}

      {/* Content */}
      <main className="p-4 max-w-4xl mx-auto space-y-4">
        {/* Browser Tabs */}
        {!loading && !error && profiles.length > 0 && (
          <BrowserTabs
            browsers={browsers}
            counts={counts}
            selected={selectedBrowser}
            onSelect={setSelectedBrowser}
          />
        )}

        {orderError && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{orderError}</p>}
        <ProfileList
          onReorder={reorder}
          onForgetOrder={key => { forgetOrder(key); try { organization.forgetAccount(key) } catch { /* shown on list */ } }}
          organization={organization}
          profiles={profiles}
          loading={loading}
          error={error}
          selectedBrowser={selectedBrowser}
          onRefresh={refresh}
          isOperating={isOperating}
          onRename={handleRenameProfile}
        />
      </main>

      {/* Create Profile Modal */}
      {showCreateModal && (
        <CreateProfileModal
          busy={isOperating}
          error={createError}
          onClose={() => setShowCreateModal(false)}
          onCreateSingle={handleCreateProfile}
          onCreateMultiple={handleCreateMultiple}
        />
      )}
    </div>
  )
}

export default App
