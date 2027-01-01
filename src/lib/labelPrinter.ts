import { useSyncExternalStore } from 'react'

// Printer queues are local to the machine. All order profiles share this preference.
const key = 'mprofile.labelPrinter'
const eventName = 'mprofile-label-printer-changed'
function subscribe(notify: () => void) {
  window.addEventListener(eventName, notify)
  window.addEventListener('storage', notify)
  return () => {
    window.removeEventListener(eventName, notify)
    window.removeEventListener('storage', notify)
  }
}
function read(): string | null {
  try { return localStorage.getItem(key) ?? '' } catch { return null }
}
export function useLabelPrinter() {
  return useSyncExternalStore(subscribe, read, () => '')
}
export function saveLabelPrinter(value: string) {
  if (value) localStorage.setItem(key, value)
  else localStorage.removeItem(key)
  window.dispatchEvent(new Event(eventName))
}
