import { useState } from 'react'

type CreateMode = 'single' | 'multiple'
type MultipleMode = 'manual' | 'generate'

interface CreateProfileModalProps {
  onClose: () => void
  onCreateSingle: (browser: string, name: string, autoLaunch: boolean) => void
  onCreateMultiple: (browser: string, names: string[], autoLaunch: boolean) => void
}

export function CreateProfileModal({ onClose, onCreateSingle, onCreateMultiple }: CreateProfileModalProps) {
  const [mode, setMode] = useState<CreateMode>('single')
  const [multipleMode, setMultipleMode] = useState<MultipleMode>('manual')
  const [browser, setBrowser] = useState('Chrome')
  const [singleName, setSingleName] = useState('')
  const [manualNames, setManualNames] = useState('')
  const [prefix, setPrefix] = useState('Profile')
  const [count, setCount] = useState(5)
  const [autoLaunch, setAutoLaunch] = useState(false)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()

    if (mode === 'single') {
      if (singleName.trim()) {
        onCreateSingle(browser, singleName.trim(), autoLaunch)
      }
    } else {
      let names: string[] = []
      if (multipleMode === 'manual') {
        names = manualNames
          .split('\n')
          .map((n) => n.trim())
          .filter((n) => n.length > 0)
      } else {
        names = Array.from({ length: count }, (_, i) => `${prefix}_${i + 1}`)
      }
      if (names.length > 0) {
        onCreateMultiple(browser, names, autoLaunch)
      }
    }
  }

  const inputClass = 'w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 text-sm'
  const labelClass = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1'
  const tabClass = (active: boolean) =>
    `flex-1 py-2 text-sm font-medium rounded-lg transition-colors ${
      active
        ? 'bg-blue-600 text-white'
        : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
    }`
  const subTabClass = (active: boolean) =>
    `px-3 py-1.5 text-xs rounded-md transition-colors ${
      active
        ? 'bg-purple-100 dark:bg-purple-900 text-purple-700 dark:text-purple-300'
        : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
    }`

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white dark:bg-gray-800 rounded-lg p-5 w-96 shadow-xl max-h-[90vh] overflow-y-auto">
        <h2 className="text-lg font-semibold mb-4 text-gray-900 dark:text-white">Create Profile</h2>

        {/* Mode Tabs */}
        <div className="flex gap-2 mb-4 p-1 bg-gray-100 dark:bg-gray-700 rounded-lg">
          <button type="button" onClick={() => setMode('single')} className={tabClass(mode === 'single')}>
            Single
          </button>
          <button type="button" onClick={() => setMode('multiple')} className={tabClass(mode === 'multiple')}>
            Multiple
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          {/* Browser Select */}
          <div className="mb-4">
            <label className={labelClass}>Browser</label>
            <select value={browser} onChange={(e) => setBrowser(e.target.value)} className={inputClass}>
              <option value="Chrome">Chrome</option>
              <option value="Edge">Edge</option>
            </select>
          </div>

          {mode === 'single' ? (
            /* Single Mode */
            <div className="mb-4">
              <label className={labelClass}>Profile Name</label>
              <input
                type="text"
                value={singleName}
                onChange={(e) => setSingleName(e.target.value)}
                className={inputClass}
                placeholder="e.g., Work, Personal"
                required
              />
            </div>
          ) : (
            /* Multiple Mode */
            <>
              {/* Multiple Mode Tabs */}
              <div className="flex gap-2 mb-3">
                <button type="button" onClick={() => setMultipleMode('manual')} className={subTabClass(multipleMode === 'manual')}>
                  Manual Names
                </button>
                <button type="button" onClick={() => setMultipleMode('generate')} className={subTabClass(multipleMode === 'generate')}>
                  Generate
                </button>
              </div>

              {multipleMode === 'manual' ? (
                <div className="mb-4">
                  <label className={labelClass}>Profile Names (one per line)</label>
                  <textarea
                    value={manualNames}
                    onChange={(e) => setManualNames(e.target.value)}
                    className={`${inputClass} h-28 resize-none`}
                    placeholder={'Work\nPersonal\nGaming\nDev'}
                    required
                  />
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    {manualNames.split('\n').filter((n) => n.trim()).length} profiles
                  </p>
                </div>
              ) : (
                <div className="space-y-3 mb-4">
                  <div>
                    <label className={labelClass}>Prefix</label>
                    <input
                      type="text"
                      value={prefix}
                      onChange={(e) => setPrefix(e.target.value)}
                      className={inputClass}
                      placeholder="Profile"
                      required
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Count</label>
                    <input
                      type="number"
                      value={count}
                      onChange={(e) => setCount(Math.max(1, Math.min(50, parseInt(e.target.value) || 1)))}
                      className={inputClass}
                      min={1}
                      max={50}
                      required
                    />
                  </div>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    Will create: {prefix}_1, {prefix}_2, ... {prefix}_{count}
                  </p>
                </div>
              )}
            </>
          )}

          {/* Auto Launch Checkbox */}
          <label className="flex items-center gap-2 mb-4 cursor-pointer">
            <input
              type="checkbox"
              checked={autoLaunch}
              onChange={(e) => setAutoLaunch(e.target.checked)}
              className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            <span className="text-sm text-gray-700 dark:text-gray-300">
              Open after create {mode === 'multiple' && '(first profile)'}
            </span>
          </label>

          {/* Buttons */}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 text-sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm"
            >
              Create
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
