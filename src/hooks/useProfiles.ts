import { useState, useEffect, useCallback, useRef } from 'react'
import type { ProfileWithStatus } from '../types/profile'
import { getProfilesWithStatus } from '../lib/tauri'

export function useProfiles() {
  const [profiles, setProfiles] = useState<ProfileWithStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const latestRequest = useRef(0)

  const refresh = useCallback(async () => {
    const request = ++latestRequest.current
    try {
      const data = await getProfilesWithStatus()
      if (request !== latestRequest.current) return
      setProfiles(data)
      setError(null)
    } catch (err) {
      if (request !== latestRequest.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (request === latestRequest.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh()
    }, 5000)
    window.addEventListener('focus', refresh)
    return () => {
      latestRequest.current++
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [refresh])

  return { profiles, loading, error, refresh }
}
