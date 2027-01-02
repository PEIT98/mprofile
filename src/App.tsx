import {BuyerLink,useBuyer} from './hooks/useBuyer'
import { useState, useMemo, useEffect, useRef } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { Freight } from './components/Freight'
import { Orders, ParcelIcon } from './components/Orders'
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

type Page = 'home' | 'orders' | 'settings' | 'freight'

function App() {
  const profileState = useProfiles()
  const { profiles, loading, error, refresh, reorder, renameOrder, forgetOrder, orderError } = profileState
  const organization = useOrganization()
  const buyer=useBuyer(profiles,organization.value)
  const acquire = useDianxiaomiAuto(profiles, organization.value)
  const update = useAppUpdate()
  const dock = useEdgeDock()
  const [currentPage, setCurrentPage] = useState<Page>('home')
  const [selectedBrowser, setSelectedBrowser] = useState<BrowserType | 'all'>('all')
  const [operationStatus, setOperationStatus] = useState<string | null>(null)
  const resize = useRef(Promise.resolve())
  const ordersOpen = currentPage === 'orders' || currentPage === 'freight'
  useEffect(() => {
    if (!isTauri()) return
    resize.current = resize.current.then(() => invoke<void>('set_order_workspace', { orders: ordersOpen }))
      .catch(() => setOperationStatus('窗口宽度调整失败，可手动拖动边框调整'))
  }, [ordersOpen])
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

  return (
    <div data-dock-hold={showCreateModal || isOperating ? true : undefined} className={ordersOpen ? "workspace orders-open" : "workspace"}>
      {currentPage === 'settings' && <SettingsPage buyer={buyer} onBack={() => setCurrentPage('home')} dock={dock} organization={organization} profiles={profileState} update={update} />}
      <div hidden={currentPage === 'settings'}>
      <header className="workspace-bar">
        <div className="workspace-nav">
          <h1><svg width="29" height="29" viewBox="0 0 32 32" fill="none" aria-hidden="true">
            <rect width="32" height="32" rx="9" fill="#2257d8"/>
            <path d="M7.5 22V12a4.3 4.3 0 0 1 8.5 0v10m0-10a4.3 4.3 0 0 1 8.5 0v10" stroke="white" strokeWidth="3" strokeLinecap="round"/>
            <circle cx="24.5" cy="22" r="3" fill="#56e6c1"/>
          </svg><span>mprofile</span></h1>
          <nav aria-label="工作区">
            <button aria-pressed={currentPage === 'home'} onClick={() => setCurrentPage('home')}>
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <rect x="2.5" y="4" width="19" height="16" rx="3"/><path d="M3 9h18M6 6.5h1m2 0h1"/>
              </svg>浏览器配置
            </button>
            <button aria-pressed={currentPage === 'orders'} onClick={() => setCurrentPage('orders')}><ParcelIcon/>订单查询</button>
            {ordersOpen && <button aria-pressed={currentPage === 'freight'} onClick={()=>setCurrentPage('freight')}>
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <path d="M2 5h12v12H8m-5 0H2V5m12 4h5l3 4v4h-2m-6 0h2"/><circle cx="6" cy="17" r="2"/><circle cx="18" cy="17" r="2"/>
              </svg>物流报价
            </button>}
          </nav>
          <div className="workspace-actions">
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

      <div hidden={currentPage !== 'freight'}>{ordersOpen && <Freight visible={currentPage==='freight'}/>}</div>
      <div hidden={currentPage !== 'orders'}>
        <BuyerLink.Provider value={buyer.open}><Orders active={currentPage === 'orders'} profiles={profiles} org={organization.value} acquire={acquire} goHome={() => setCurrentPage('home')}/></BuyerLink.Provider>
      </div>
      {currentPage === 'home' && <main className="profile-area space-y-3">
        <div className="profile-title">
          <h2>我的配置 <small>{profiles.filter(p => p.running_status === 'running').length} 个运行中</small></h2>
          <div className="flex items-center gap-2">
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
          </div>
        </div>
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
      </main>}
      </div>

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
