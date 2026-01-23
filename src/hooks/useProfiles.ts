// Hook for fetching and managing profiles
import { useState, useEffect, useCallback } from 'react'
import type { ProfileWithStatus } from '../types/profile'
import { getProfilesWithStatus } from '../lib/tauri'

export function useProfiles() {
  const [profiles, setProfiles] = useState<ProfileWithStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      setLoading(true)
      setError(null)
      const data = await getProfilesWithStatus()
      setProfiles(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  return { profiles, loading, error, refresh }
}
