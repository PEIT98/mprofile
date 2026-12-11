import { useState, useEffect, useCallback } from 'react'
import { check, Update } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'

export interface UpdateState {
  available: boolean
  checking: boolean
  downloading: boolean
  progress: number
  version: string | null
  error: string | null
}

export function useUpdater() {
  const [state, setState] = useState<UpdateState>({
    available: false,
    checking: false,
    downloading: false,
    progress: 0,
    version: null,
    error: null,
  })
  const [update, setUpdate] = useState<Update | null>(null)

  const checkForUpdate = useCallback(async () => {
    setState(prev => ({ ...prev, checking: true, error: null }))
    try {
      const result = await check()
      if (result) {
        setUpdate(result)
        setState(prev => ({
          ...prev,
          available: true,
          version: result.version,
          checking: false,
        }))
      } else {
        setState(prev => ({
          ...prev,
          available: false,
          version: null,
          checking: false,
        }))
      }
    } catch (err) {
      setState(prev => ({
        ...prev,
        checking: false,
        error: err instanceof Error ? err.message : String(err),
      }))
    }
  }, [])

  const downloadAndInstall = useCallback(async () => {
    if (!update) return

    setState(prev => ({ ...prev, downloading: true, progress: 0, error: null }))
    try {
      let contentLength = 0
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          contentLength = event.data.contentLength ?? 0
          setState(prev => ({ ...prev, progress: 0 }))
        } else if (event.event === 'Progress') {
          setState(prev => ({
            ...prev,
            progress: prev.progress + (contentLength ? (event.data.chunkLength / contentLength) * 100 : 0)
          }))
        } else if (event.event === 'Finished') {
          setState(prev => ({ ...prev, progress: 100 }))
        }
      })
      // Relaunch app after install
      await relaunch()
    } catch (err) {
      setState(prev => ({
        ...prev,
        downloading: false,
        error: err instanceof Error ? err.message : String(err),
      }))
    }
  }, [update])

  // Check for updates on mount
  useEffect(() => {
    checkForUpdate()
  }, [checkForUpdate])

  return {
    ...state,
    checkForUpdate,
    downloadAndInstall,
  }
}
