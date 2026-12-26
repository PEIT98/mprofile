import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import type { ProfileWithStatus } from '../types/profile'
import { getProfilesWithStatus } from '../lib/tauri'
import { validAccountKey } from '../lib/organization'
import { appendProfiles, moveVisibleProfile, orderProfiles, profileKey, renameProfileKey } from '../lib/profileOrder'

const orderKey = 'mprofile.profileOrder'

function readOrder(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(orderKey) ?? '[]')
    return Array.isArray(saved) ? [...new Set(saved.filter((key): key is string => typeof key === 'string'))] : []
  } catch {
    return []
  }
}

export function useProfiles() {
  const [profiles, setProfiles] = useState<ProfileWithStatus[]>([])
  const [order, setOrder] = useState(readOrder)
  const orderRef = useRef(order)
  const [orderError, setOrderError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const latestRequest = useRef(0)
  const requesting = useRef(false)

  const saveOrder = useCallback((next: string[]) => {
    if (next === orderRef.current) return
    orderRef.current = next
    setOrder(next)
    try {
      localStorage.setItem(orderKey, JSON.stringify(next))
      setOrderError(null)
    } catch {
      setOrderError('保存排序失败，请检查软件数据存储。')
    }
  }, [])

  const restoreOrder = useCallback((next: string[]) => {
    const valid = [...new Set(next.filter(validAccountKey))]
    const merged = appendProfiles(valid, profiles)
    localStorage.setItem(orderKey, JSON.stringify(merged))
    orderRef.current = merged
    setOrder(merged)
    setOrderError(null)
  }, [profiles])

  const reorder = useCallback((visible: string[], from: string, to: string) => {
    saveOrder(moveVisibleProfile(orderRef.current, visible, from, to))
  }, [saveOrder])

  const renameOrder = useCallback((browser: string, oldId: string, newId: string) => {
    saveOrder(renameProfileKey(orderRef.current,
      profileKey({ browser, id: oldId }), profileKey({ browser, id: newId })))
  }, [saveOrder])

  const forgetOrder = useCallback((key: string) => {
    if (orderRef.current.includes(key)) {
      saveOrder(orderRef.current.filter(saved => saved !== key))
    }
  }, [saveOrder])

  const refresh = useCallback(async () => {
    const request = ++latestRequest.current
    requesting.current = true
    try {
      const data = await getProfilesWithStatus()
      if (request !== latestRequest.current) return
      saveOrder(appendProfiles(orderRef.current, data))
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
  }, [saveOrder])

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

  const sortedProfiles = useMemo(() => orderProfiles(profiles, order), [profiles, order])
  return { profiles: sortedProfiles, loading, error, refresh, reorder, renameOrder, forgetOrder, orderError, order, restoreOrder }
}
