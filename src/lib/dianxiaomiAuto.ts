export const CHECK_MS = 30 * 60_000
export const IDLE_MS = 20 * 60_000
export const ATTEMPTS = 3
export type DxmLoginEvent = {
  accountKey: string
  ticket?: string
  loggedIn: boolean
  error?: string | null
  needsLogin?: boolean
}
export type Outcome = 'ready' | 'expired' | 'unconfirmed' | 'cancelled'
export function classify(event: DxmLoginEvent): Outcome {
  if (!event.error && event.loggedIn === true) return 'ready'
  if ((!event.error && event.loggedIn === false) || event.needsLogin) return 'expired'
  return 'unconfirmed'
}

export function scheduleAfter(result: Outcome, now: number) {
  return {
    check: result === 'ready' || result === 'cancelled' ? now + CHECK_MS : Infinity,
    release: result === 'ready' ? now + IDLE_MS : Infinity,
  }
}

export async function verifySession(
  probe: (attempt: number, refresh: boolean) => Promise<Outcome>,
  wait: (delay: number) => Promise<void>,
  stopped: () => boolean,
): Promise<Outcome> {
  let result: Outcome = 'unconfirmed'
  for (let n = 1; n <= ATTEMPTS; n++) {
    if (n > 1) await wait((n - 1) * 2000)
    if (stopped()) return 'cancelled'
    try { result = await probe(n, n > 1) } catch { result = 'unconfirmed' }
    if (stopped()) return 'cancelled'
    if (result === 'ready' || result === 'cancelled') break
  }
  return result
}

export type AutoBadge = 'expired' | 'unconfirmed' | 'ready' | 'saved' | 'manual' | 1 | 2 | 3
const badges = new Map<string, AutoBadge>()
const subscribers = new Set<() => void>()
export function subscribeDxm(listener: () => void) {
  subscribers.add(listener)
  return () => { subscribers.delete(listener) }
}
export function getBadge(key: string) { return badges.get(key) }
export function setBadge(key: string, badge?: AutoBadge) {
  if (badge == null) badges.delete(key)
  else badges.set(key, badge)
  subscribers.forEach(fn => fn())
}
export const CHECK_EVENT = 'mprofile-dxm-check-now'
export function requestDxmCheck(key: string) {
  window.dispatchEvent(new CustomEvent(CHECK_EVENT, { detail: key }))
}
