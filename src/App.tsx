import { useState, useMemo } from 'react'
import { ProfileList } from './components/ProfileList'
import { BrowserTabs } from './components/BrowserTabs'
import { CreateProfileModal } from './components/CreateProfileModal'
import { SettingsPage } from './components/SettingsPage'
import { useProfiles } from './hooks/useProfiles'
import { useUpdater } from './hooks/useUpdater'
import { importProfile, exportAllProfiles, createProfile, createMultipleProfiles, importAllProfiles, launchProfile, renameProfile } from './lib/tauri'
import { open } from '@tauri-apps/plugin-dialog'
import type { BrowserType } from './types/profile'

type Page = 'home' | 'settings'

function App() {
  const { profiles, loading, error, refresh } = useProfiles()
  const { available: updateAvailable, version: updateVersion } = useUpdater()
  const [currentPage, setCurrentPage] = useState<Page>('home')
  const [selectedBrowser, setSelectedBrowser] = useState<BrowserType | 'all'>('all')
  const [operationStatus, setOperationStatus] = useState<string | null>(null)
  const [showCreateModal, setShowCreateModal] = useState(false)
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
        title: `Select ${browser} Profile Folder to Import`,
      })
      if (source) {
        setIsOperating(true)
        setOperationStatus('Importing...')
        const profileName = await importProfile(browser.toLowerCase(), source)
        setOperationStatus(`Imported as "${profileName}"`)
        refresh()
        setTimeout(() => setOperationStatus(null), 3000)
      }
    } catch (err) {
      setOperationStatus(`Error: ${err}`)
      setTimeout(() => setOperationStatus(null), 5000)
    } finally {
      setIsOperating(false)
    }
  }

  const handleExportAll = async (browser: BrowserType) => {
    if (isOperating) return
    try {
      const dest = await open({ directory: true, title: `Select Destination for ${browser} Profiles` })
      if (dest) {
        setIsOperating(true)
        setOperationStatus(`Exporting ${browser} profiles...`)
        const result = await exportAllProfiles(browser.toLowerCase(), dest)
        setOperationStatus(`Exported ${result.success_count} ${browser} profiles (${result.failed_count} failed)`)
        setTimeout(() => setOperationStatus(null), 4000)
      }
    } catch (err) {
      setOperationStatus(`Error: ${err}`)
      setTimeout(() => setOperationStatus(null), 5000)
    } finally {
      setIsOperating(false)
    }
  }

  const handleCreateProfile = async (browser: string, name: string, autoLaunch: boolean) => {
    if (isOperating) return
    try {
      setIsOperating(true)
      setOperationStatus('Creating profile...')
      await createProfile(browser.toLowerCase(), name)
      setOperationStatus(`Created "${name}" for ${browser}`)
      refresh()
      setShowCreateModal(false)
      if (autoLaunch) {
        await launchProfile(browser.toLowerCase(), name)
      }
      setTimeout(() => setOperationStatus(null), 3000)
    } catch (err) {
      setOperationStatus(`Error: ${err}`)
      setTimeout(() => setOperationStatus(null), 5000)
    } finally {
      setIsOperating(false)
    }
  }

  const handleCreateMultiple = async (browser: string, names: string[], autoLaunch: boolean) => {
    if (isOperating) return
    try {
      setIsOperating(true)
      setOperationStatus('Creating profiles...')
      const result = await createMultipleProfiles(browser.toLowerCase(), names)
      setOperationStatus(`Created ${result.success_count} profiles (${result.failed_count} failed)`)
      refresh()
      setShowCreateModal(false)
      if (autoLaunch && result.created_profiles.length > 0) {
        // Launch the first created profile
        await launchProfile(browser.toLowerCase(), result.created_profiles[0])
      }
      setTimeout(() => setOperationStatus(null), 3000)
    } catch (err) {
      setOperationStatus(`Error: ${err}`)
      setTimeout(() => setOperationStatus(null), 5000)
    } finally {
      setIsOperating(false)
    }
  }

  const handleImportAll = async (browser: BrowserType) => {
    if (isOperating) return
    try {
      const source = await open({ directory: true, title: `Select Folder with ${browser} Profiles` })
      if (source) {
        setIsOperating(true)
        setOperationStatus('Importing profiles...')
        const result = await importAllProfiles(browser.toLowerCase(), source)
        setOperationStatus(`Imported ${result.success_count} profiles (${result.failed_count} failed)`)
        refresh()
        setTimeout(() => setOperationStatus(null), 4000)
      }
    } catch (err) {
      setOperationStatus(`Error: ${err}`)
      setTimeout(() => setOperationStatus(null), 5000)
    } finally {
      setIsOperating(false)
    }
  }

  const handleRenameProfile = async (browser: string, profileId: string, newName: string) => {
    if (isOperating) return
    try {
      setIsOperating(true)
      setOperationStatus('Renaming profile...')
      await renameProfile(browser.toLowerCase(), profileId, newName)
      setOperationStatus(`Renamed to "${newName}"`)
      refresh()
      setTimeout(() => setOperationStatus(null), 3000)
    } catch (err) {
      setOperationStatus(`Error: ${err}`)
      setTimeout(() => setOperationStatus(null), 5000)
    } finally {
      setIsOperating(false)
    }
  }

  // Render Settings page
  if (currentPage === 'settings') {
    return <SettingsPage onBack={() => setCurrentPage('home')} />
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      {/* Header */}
      <header className="sticky top-0 z-10 bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 px-4 py-3">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-lg font-semibold text-gray-900 dark:text-white">
              mprofile
            </h1>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Browser Profile Manager
            </p>
          </div>
          <div className="flex items-center gap-1">
            {/* Export dropdown */}
            <div className="relative group">
              <button
                className="p-2 text-gray-600 hover:text-green-600 dark:text-gray-400 dark:hover:text-green-400 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
                title="Export Profiles"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                </svg>
              </button>
              <div className="absolute right-0 mt-1 w-44 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all">
                <button
                  onClick={() => handleExportAll('Chrome')}
                  className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700 rounded-t-lg"
                >
                  Export All Chrome
                </button>
                <button
                  onClick={() => handleExportAll('Edge')}
                  className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700 rounded-b-lg"
                >
                  Export All Edge
                </button>
              </div>
            </div>

            {/* Create Profile button */}
            <button
              onClick={() => setShowCreateModal(true)}
              className="p-2 text-gray-600 hover:text-purple-600 dark:text-gray-400 dark:hover:text-purple-400 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
              title="Create New Profile"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
            </button>

            {/* Import dropdown */}
            <div className="relative group">
              <button
                className="p-2 text-gray-600 hover:text-blue-600 dark:text-gray-400 dark:hover:text-blue-400 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
                title="Import Profile"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                </svg>
              </button>
              <div className="absolute right-0 mt-1 w-40 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all">
                <button
                  onClick={() => handleImport('Chrome')}
                  className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700 rounded-t-lg"
                >
                  Import Chrome
                </button>
                <button
                  onClick={() => handleImport('Edge')}
                  className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700"
                >
                  Import Edge
                </button>
                <div className="border-t border-gray-200 dark:border-gray-700" />
                <button
                  onClick={() => handleImportAll('Chrome')}
                  className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700"
                >
                  Import All Chrome
                </button>
                <button
                  onClick={() => handleImportAll('Edge')}
                  className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-700 rounded-b-lg"
                >
                  Import All Edge
                </button>
              </div>
            </div>

            {/* Settings button with update indicator */}
            <button
              onClick={() => setCurrentPage('settings')}
              className="relative p-2 text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
              title={updateAvailable ? `Update available: v${updateVersion}` : 'Settings'}
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
              {updateAvailable && (
                <span className="absolute -top-0.5 -right-0.5 w-3 h-3 bg-red-500 rounded-full border-2 border-white dark:border-gray-800" />
              )}
            </button>
          </div>
        </div>
        {operationStatus && (
          <div className="mt-2 flex items-center gap-2">
            {isOperating && (
              <div className="w-3 h-3 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
            )}
            <p className="text-xs text-blue-600 dark:text-blue-400">{operationStatus}</p>
          </div>
        )}
      </header>

      {/* Content */}
      <main className="p-4 max-w-2xl mx-auto space-y-4">
        {/* Browser Tabs */}
        {!loading && !error && profiles.length > 0 && (
          <BrowserTabs
            browsers={browsers}
            counts={counts}
            selected={selectedBrowser}
            onSelect={setSelectedBrowser}
          />
        )}

        <ProfileList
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
          onClose={() => setShowCreateModal(false)}
          onCreateSingle={handleCreateProfile}
          onCreateMultiple={handleCreateMultiple}
        />
      )}
    </div>
  )
}

export default App
