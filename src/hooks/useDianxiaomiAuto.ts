import { useEffect, useRef } from 'react'
import { listen } from '@tauri-apps/api/event'
import { startDianxiaomiAutoCheck, finishDianxiaomiAutoCheck } from '../lib/tauri'
import { classifyDxmOutcome, createDxmMonitor, runDxmAutoCheck, type DxmLoginEvent, type DxmMonitor } from '../lib/dianxiaomiAuto'
import { saveDxmCheck } from '../lib/dianxiaomiStatus'
import { profileKey } from '../lib/profileOrder'
import type { ProfileWithStatus } from '../types/profile'
import type { Organization } from '../lib/organization'

const CHECK_INTERVAL = 30 * 60 * 1000
const RETRY_INTERVAL = 5 * 60 * 1000

export function useDianxiaomiAuto(profiles: ProfileWithStatus[], organization: Organization) {
  const enabled = useRef<ProfileWithStatus[]>([])
  const wake = useRef<() => void>(() => {})
  enabled.current = profiles.filter(profile => organization.accounts[profileKey(profile)]?.dianxiaomi)

  useEffect(() => { wake.current() }, [profiles, organization])

  useEffect(() => {
    let disposed = false
    let ready = false
    let busy = false
    const nextCheck = new Map<string, number>()
    const unlisten: (() => void)[] = []
    let current: { key: string; monitor: DxmMonitor } | undefined
    const register = (fn: () => void) => { if (disposed) fn(); else unlisten.push(fn) }

    const run = async () => {
      if (disposed || !ready || busy) return
      busy = true
      try {
        while (!disposed) {
          const profile = enabled.current.find(p => (nextCheck.get(profileKey(p)) ?? 0) <= Date.now())
          if (!profile) break
          const key = profileKey(profile)
          const monitor = createDxmMonitor()
          current = { key, monitor }
          // Reserve this account before awaiting. Profile refreshes must not start duplicates.
          nextCheck.set(key, Infinity)
          const result = await runDxmAutoCheck({
            monitor,
            start: () => startDianxiaomiAutoCheck(profile.browser, profile.id, profile.name),
            finish: showLogin => finishDianxiaomiAutoCheck(profile.browser, profile.id, showLogin),
          })
          monitor.cancel()
          current = undefined
          if (result !== 'dismissed') nextCheck.set(key, Date.now() + (result === 'ready' ? CHECK_INTERVAL : RETRY_INTERVAL))
        }
      } finally {
        busy = false
      }
    }

    const kick = () => {
      if (current && !enabled.current.some(p => profileKey(p) === current?.key)) current.monitor.cancel()
      // Removing/re-adding a mark permits a fresh check.
      for (const key of nextCheck.keys()) if (!enabled.current.some(p => profileKey(p) === key)) nextCheck.delete(key)
      void run()
    }
    wake.current = kick
    const timer = setInterval(kick, 15000)
    void (async () => {
      try {
        register(await listen<DxmLoginEvent>('mprofile-dianxiaomi-login', ({ payload }) => {
          if (disposed || !enabled.current.some(p => profileKey(p) === payload.accountKey)) return
          const outcome = classifyDxmOutcome(payload)
          if (!payload.error && typeof payload.loggedIn === 'boolean') {
            saveDxmCheck(payload.accountKey, { status: payload.loggedIn ? 'logged_in' : 'logged_out', checkedAt: Date.now() })
            if (outcome === 'logged_in' && current?.key !== payload.accountKey) {
              nextCheck.set(payload.accountKey, Date.now() + CHECK_INTERVAL)
            }
          }
          if (current?.key === payload.accountKey) current.monitor.push(outcome)
        }))
        register(await listen<string>('mprofile-dianxiaomi-closed', ({ payload }) => {
          if (current?.key === payload) current.monitor.push('closed')
        }))
        register(await listen<string>('mprofile-dianxiaomi-auto-release', ({ payload }) => {
          if (current?.key === payload) current.monitor.push('manual')
        }))
        if (!disposed) { ready = true; kick() }
      } catch {
        // Keep manual login usable if automatic event registration is unavailable.
      }
    })()
    return () => {
      disposed = true
      wake.current = () => {}
      clearInterval(timer)
      current?.monitor.cancel()
      unlisten.forEach(fn => fn())
    }
  }, [])
}
