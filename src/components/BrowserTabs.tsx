// Browser tabs for filtering profiles by browser type
import type { BrowserType } from '../types/profile'

interface BrowserTabsProps {
  browsers: BrowserType[]
  counts: Record<BrowserType, number>
  selected: BrowserType | 'all'
  onSelect: (browser: BrowserType | 'all') => void
}

// Browser icon paths
const browserIcons: Record<BrowserType, string> = {
  Chrome: '/icons/chrome.png',
  Edge: '/icons/edge.png',
}

export function BrowserTabs({ browsers, counts, selected, onSelect }: BrowserTabsProps) {
  const totalCount = Object.values(counts).reduce((a, b) => a + b, 0)

  return (
    <div className="browser-filter flex flex-wrap gap-1 p-1 bg-gray-100 dark:bg-gray-800 rounded-lg">
      {/* All tab */}
      <button
        aria-pressed={selected === 'all'}
        onClick={() => onSelect('all')}
        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
          selected === 'all'
            ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
            : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
        }`}
      >
        <span>全部</span>
        <span className="text-xs text-gray-400 dark:text-gray-500">({totalCount})</span>
      </button>

      {/* Browser tabs */}
      {browsers.map((browser) => (
        <button
          key={browser}
          aria-pressed={selected === browser}
          onClick={() => onSelect(browser)}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
            selected === browser
              ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
              : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
          }`}
        >
          <img src={browserIcons[browser]} alt={browser} className="w-4 h-4" />
          <span>{browser}</span>
          <span className="text-xs text-gray-400 dark:text-gray-500">({counts[browser] || 0})</span>
        </button>
      ))}
    </div>
  )
}
