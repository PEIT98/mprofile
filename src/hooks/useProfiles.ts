import { useState, useEffect, useCallback, useRef } from 'react'
import type { ProfileWithStatus } from '../types/profile'
import { getProfilesWithStatus } from '../lib/tauri'

export function useProfiles() {
  const [profiles, setProfiles] = useState<ProfileWithStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const latestRequest = useRef(0)
  const requesting = useRef(false)

  const refresh = useCallback(async () => {
    const request = ++latestRequest.current
    requesting.current = true
    try {
      const data = await getProfilesWithStatus()
      if (request !== latestRequest.current) return
      setProfiles(data)
      setError(null)
    } catch (err) {
      if (request !== latestRequest.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (request === latestRequest.current) {
        requesting.current = false
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void refresh()
    const updateWhileVisible = () => {
      if (!document.hidden && !requesting.current) void refresh()
    }
    const timer = window.setInterval(updateWhileVisible, 3000)
    window.addEventListener('focus', updateWhileVisible)
    document.addEventListener('visibilitychange', updateWhileVisible)
    return () => {
      latestRequest.current++
      window.clearInterval(timer)
      window.removeEventListener('focus', updateWhileVisible)
      document.removeEventListener('visibilitychange', updateWhileVisible)
    }
  }, [refresh])

  return { profiles, loading, error, refresh }
}
