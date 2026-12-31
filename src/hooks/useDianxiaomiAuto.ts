import { useEffect, useRef } from 'react'
import { listen } from '@tauri-apps/api/event'
import { startDianxiaomiAutoCheck, finishDianxiaomiAutoCheck } from '../lib/tauri'
import { classify, verifySession, scheduleAfter, getBadge, setBadge, CHECK_EVENT, IDLE_MS, CHECK_MS, type DxmLoginEvent, type Outcome } from '../lib/dianxiaomiAuto'
import { saveDxmCheck } from '../lib/dianxiaomiStatus'
import { runtime } from '../lib/dxm/runtime'
import { profileKey } from '../lib/profileOrder'
import type { ProfileWithStatus } from '../types/profile'
import type { Organization } from '../lib/organization'

type Entry = {
  profile: ProfileWithStatus
  check: number
  release: number
  readers: number
  busy: boolean
  manual: boolean
  cancel?: () => void
  receive?: (event: DxmLoginEvent) => void
}
let sequence = 0
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export function useDianxiaomiAuto(profiles: ProfileWithStatus[], organization: Organization) {
  const acquire = useRef<(key: string) => Promise<() => void>>(async () => { throw Error('检测服务未就绪') })
  const enabled = useRef<ProfileWithStatus[]>([])
  const wake = useRef<() => void>(() => {})
  useEffect(() => {
    enabled.current = profiles.filter(profile => organization.accounts[profileKey(profile)]?.dianxiaomi)
    wake.current()
  }, [profiles, organization])

  useEffect(() => {
    let disposed = false
    let ready = false
    const entries = new Map<string, Entry>()
    const unlisten: (() => void)[] = []
    const register = (fn: () => void) => { if (disposed) fn(); else unlisten.push(fn) }
    const release = async (entry: Entry) => {
      try {
        await finishDianxiaomiAutoCheck(entry.profile.browser, entry.profile.id)
        entry.release = Infinity
      } catch {
        entry.release = Date.now() + 60_000
      }
    }

    async function check(key: string, entry: Entry) {
      entry.busy = true
      entry.release = Infinity
      let cancelled = false
      let settle: ((outcome: Outcome) => void) | undefined
      entry.cancel = () => { cancelled = true; settle?.('cancelled') }
      const stopped = () => disposed || cancelled || entry.manual || entries.get(key) !== entry
      try {
        const result = await verifySession(async (attempt, refresh) => {
          setBadge(key, attempt as 1 | 2 | 3)
          const ticket = String(++sequence)
          const response = new Promise<Outcome>(resolve => { settle = resolve })
          entry.receive = payload => { if (payload.ticket === ticket) settle?.(classify(payload)) }
          const timeout = setTimeout(() => settle?.('unconfirmed'), 25000)
          try {
            const p = entry.profile
            const started = await startDianxiaomiAutoCheck(p.browser, p.id, p.name, ticket, refresh)
            if (!started) return 'cancelled'
            return await response
          } finally {
            clearTimeout(timeout)
            entry.receive = undefined
            settle = undefined
          }
        }, delay, stopped)
        if (stopped()) return
        Object.assign(entry, scheduleAfter(result, Date.now()))
        if (result === 'cancelled') { setBadge(key); return }
        if (result !== 'unconfirmed') {
          saveDxmCheck(key, { status: result === 'ready' ? 'logged_in' : 'logged_out', checkedAt: Date.now() })
        }
        setBadge(key, result)
        if (result !== 'ready') { runtime.reset(key); await release(entry) }
      } finally {
        entry.busy = false
        entry.cancel = undefined
      }
    }

    function tick() {
      if (disposed || !ready) return
      const now = Date.now()
      const keys = new Set(enabled.current.map(profileKey))
      for (const [key, entry] of entries) {
        if (!keys.has(key)) {
          entry.cancel?.()
          runtime.reset(key)
          entries.delete(key)
          setBadge(key)
          void release(entry)
        }
      }
      for (const profile of enabled.current) {
        const key = profileKey(profile)
        let entry = entries.get(key)
        if (!entry) {
          entry = { profile, check: 0, readers: 0, release: Infinity, manual: false, busy: false }
          entries.set(key, entry)
        }
        entry.profile = profile
        if (entry.busy || entry.manual || entry.readers) continue
        if (now >= entry.check) {
          void check(key, entry)
        } else if (now >= entry.release) {
          const idle = entry
          idle.busy = true
          void release(idle).finally(() => {
            idle.busy = false
            if (getBadge(key) === 'ready' && idle.release === Infinity) setBadge(key, 'saved')
          })
        }
      }
    }

    function request(event: Event) {
      const key = (event as CustomEvent<string>).detail
      const entry = entries.get(key)
      if (!entry || entry.manual || entry.busy || entry.readers) return
      entry.check = 0
      tick()
    }
    // Reuse warm sessions. If idle cleanup has run, restore once with the normal retry policy.
    acquire.current = async key => {
      const deadline = Date.now() + 90_000
      while (!ready && !disposed && Date.now() < deadline - 85_000) await delay(100)
      const entry = entries.get(key)
      if (!entry || disposed) throw Error('请检查店小秘账号是否已启用')
      const waitForCheck = async () => {
        while (entry.busy && !entry.manual && !disposed && Date.now() < deadline) await delay(100)
        if (disposed || entries.get(key) !== entry) throw Error('账号配置已变更')
        if (entry.busy && !entry.manual) throw Error('登录检测超时，请重试')
      }
      const checking = entry.busy && typeof getBadge(key) === 'number'
      await waitForCheck()
      if (!checking && !entry.manual && getBadge(key) !== 'ready' && !entry.busy) {
        void check(key, entry)
        await waitForCheck()
      }
      if (!entry.manual && getBadge(key) !== 'ready') {
        throw Error(getBadge(key) === 'expired' ? '请重新登录店小秘' : '无法确认登录，请重试')
      }
      entry.readers++
      return () => {
        entry.readers--
        if (!entry.manual && getBadge(key) === 'ready') entry.release = Date.now() + IDLE_MS
      }
    }
    wake.current = tick
    const timer = setInterval(tick, 5000)
    window.addEventListener(CHECK_EVENT, request)
    void (async () => {
      try {
        register(await listen<DxmLoginEvent>('mprofile-dianxiaomi-login', ({ payload }) => {
          const key = payload.accountKey
          const entry = entries.get(key)
          if (!entry || disposed) return
          if (payload.ticket != null) { entry.receive?.(payload); return }
          runtime.reset(key)
          entry.cancel?.()
          entry.manual = true
          entry.release = Infinity
          setBadge(key, 'manual')
          if (!payload.error && typeof payload.loggedIn === 'boolean') {
            saveDxmCheck(key, { status: payload.loggedIn ? 'logged_in' : 'logged_out', checkedAt: Date.now() })
            entry.check = payload.loggedIn ? Date.now() + CHECK_MS : Infinity
          }
        }))
        register(await listen<string>('mprofile-dianxiaomi-closed', ({ payload: key }) => {
          const entry = entries.get(key)
          if (!entry || disposed) return
          entry.cancel?.()
          if (entry.manual) runtime.reset(key)
          entry.manual = false
          entry.release = Infinity
          const badge = getBadge(key)
          if (badge === 'ready') setBadge(key, 'saved')
          else if (badge === 'manual' || typeof badge === 'number') {
            setBadge(key)
            if (entry.check <= Date.now()) entry.check = Date.now() + CHECK_MS
          }
        }))
        register(await listen<string>('mprofile-dianxiaomi-auto-release', ({ payload: key }) => {
          const entry = entries.get(key)
          if (!entry || disposed) return
          entry.cancel?.()
          runtime.reset(key)
          entry.manual = true
          entry.release = Infinity
          setBadge(key, 'manual')
        }))
        if (!disposed) { ready = true; tick() }
      } catch {
        if (!disposed) enabled.current.forEach(p => setBadge(profileKey(p), 'unconfirmed'))
      }
    })()
    return () => {
      disposed = true
      wake.current = () => {}
      clearInterval(timer)
      window.removeEventListener(CHECK_EVENT, request)
      unlisten.forEach(fn => fn())
      for (const [key, entry] of entries) {
        entry.cancel?.()
        setBadge(key)
        void release(entry)
      }
    }
  }, [])
  return (key: string) => acquire.current(key)
}
