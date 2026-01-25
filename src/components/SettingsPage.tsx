import { useState, useEffect } from 'react'
import { useUpdater } from '../hooks/useUpdater'
import { getVersion } from '@tauri-apps/api/app'

interface SettingsPageProps {
  onBack: () => void
}

export function SettingsPage({ onBack }: SettingsPageProps) {
  const [appVersion, setAppVersion] = useState<string>('...')
  const {
    available,
    checking,
    downloading,
    progress,
    version,
    error,
    checkForUpdate,
    downloadAndInstall,
  } = useUpdater()

  useEffect(() => {
    getVersion().then(setAppVersion).catch(() => setAppVersion('0.1.4'))
  }, [])

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      {/* Header */}
      <header className="sticky top-0 z-10 bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 px-4 py-3">
        <div className="flex items-center gap-3">
          <button
            onClick={onBack}
            className="p-2 text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <h1 className="text-lg font-semibold text-gray-900 dark:text-white">
            Settings
          </h1>
        </div>
      </header>

      {/* Content */}
      <main className="p-4 max-w-2xl mx-auto space-y-4">
        {/* About Section */}
        <section className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4">
          <h2 className="text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-3">
            About
          </h2>

          <div className="space-y-3">
            {/* App Info */}
            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium text-gray-900 dark:text-white">mprofile</p>
                <p className="text-sm text-gray-500 dark:text-gray-400">Browser Profile Manager</p>
              </div>
              <span className="text-sm font-mono bg-gray-100 dark:bg-gray-700 px-2 py-1 rounded text-gray-700 dark:text-gray-300">
                v{appVersion}
              </span>
            </div>

            {/* Divider */}
            <div className="border-t border-gray-200 dark:border-gray-700" />

            {/* Update Section */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-gray-700 dark:text-gray-300">Updates</span>
                {checking ? (
                  <span className="text-sm text-gray-500 dark:text-gray-400 flex items-center gap-2">
                    <div className="w-3 h-3 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
                    Checking...
                  </span>
                ) : available ? (
                  <span className="text-sm text-green-600 dark:text-green-400 font-medium">
                    v{version} available
                  </span>
                ) : (
                  <span className="text-sm text-gray-500 dark:text-gray-400">
                    Up to date
                  </span>
                )}
              </div>

              {/* Update Actions */}
              {available && !downloading && (
                <button
                  onClick={downloadAndInstall}
                  className="w-full py-2 px-4 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-lg transition-colors"
                >
                  Download and Install v{version}
                </button>
              )}

              {downloading && (
                <div className="space-y-2">
                  <div className="w-full h-2 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-300"
                      style={{ width: `${Math.min(progress, 100)}%` }}
                    />
                  </div>
                  <p className="text-sm text-center text-gray-500 dark:text-gray-400">
                    Downloading... {Math.round(progress)}%
                  </p>
                </div>
              )}

              {!available && !checking && (
                <button
                  onClick={checkForUpdate}
                  className="w-full py-2 px-4 bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 font-medium rounded-lg transition-colors"
                >
                  Check for Updates
                </button>
              )}

              {error && (
                <p className="text-sm text-red-500 dark:text-red-400">
                  Error: {error}
                </p>
              )}
            </div>
          </div>
        </section>

        {/* Links Section */}
        <section className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4">
          <h2 className="text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-3">
            Links
          </h2>

          <div className="space-y-2">
            <a
              href="https://github.com/ngxtm/mprofile"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between p-2 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
            >
              <span className="text-gray-700 dark:text-gray-300">GitHub Repository</span>
              <svg className="w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
              </svg>
            </a>
            <a
              href="https://github.com/ngxtm/mprofile/releases"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between p-2 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
            >
              <span className="text-gray-700 dark:text-gray-300">Release Notes</span>
              <svg className="w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
              </svg>
            </a>
          </div>
        </section>
      </main>
    </div>
  )
}
