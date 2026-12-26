// Automatic checks use an isolated, short-lived webview; never export cookies.
export type DxmOutcome = 'logged_in' | 'needs_login' | 'unconfirmed' | 'closed' | 'manual'
export type DxmAutoResult = 'ready' | 'deferred' | 'dismissed' | 'unconfirmed'
export interface DxmLoginEvent {
  accountKey: string
  loggedIn: boolean
  error?: string | null
  needsLogin?: boolean
}
export function classifyDxmOutcome(event: DxmLoginEvent): DxmOutcome {
  if (!event.error && event.loggedIn === true) return 'logged_in'
  if (event.needsLogin === true || (!event.error && event.loggedIn === false)) return 'needs_login'
  return 'unconfirmed'
}
export interface DxmMonitor {
  push: (outcome: DxmOutcome) => void
  wait: (timeoutMs: number, accept?: (outcome: DxmOutcome) => boolean) => Promise<DxmOutcome>
  cancel: () => void
}

export function createDxmMonitor(): DxmMonitor {
  const queue: DxmOutcome[] = []
  let cancelled = false
  let notify: (() => void) | undefined
  return {
    push(outcome) {
      if (cancelled) return
      // Only one useful pending signal is needed per event burst.
      if (queue.at(-1) !== outcome) queue.push(outcome)
      if (queue.length > 32) queue.shift()
      notify?.()
    },
    wait(timeoutMs, accept = () => true) {
      return new Promise(resolve => {
        let timer: ReturnType<typeof setTimeout>
        const finish = (outcome: DxmOutcome) => {
          clearTimeout(timer)
          notify = undefined
          resolve(outcome)
        }
        const read = () => {
          if (cancelled) { finish('closed'); return }
          while (queue.length) {
            const outcome = queue.shift()!
            if (outcome === 'closed' || outcome === 'manual' || accept(outcome)) {
              finish(outcome)
              return
            }
          }
        }
        timer = setTimeout(() => finish('unconfirmed'), timeoutMs)
        notify = read
        read()
      })
    },
    cancel() { cancelled = true; notify?.() },
  }
}
interface AutomaticCheck {
  start: () => Promise<boolean>
  finish: (showLogin: boolean) => Promise<boolean>
  monitor: DxmMonitor
}
// This function owns exactly one automatic check at a time. A manually opened
// window is relinquished to the user, not forcibly closed.
export async function runDxmAutoCheck({ start, finish, monitor }: AutomaticCheck): Promise<DxmAutoResult> {
  let started = false
  try {
    started = await start()
    if (!started) return 'deferred'
    const result = await monitor.wait(30000)
    if (result === 'logged_in') return 'ready'
    if (result === 'manual') return 'deferred'
    if (result === 'closed') return 'dismissed'
    if (result !== 'needs_login') return 'unconfirmed'
    if (!await finish(true)) return 'deferred'
    const login = await monitor.wait(5 * 60 * 1000, outcome => outcome === 'logged_in')
    if (login === 'logged_in') return 'ready'
    if (login === 'manual') return 'deferred'
    // Don't repeatedly reopen a dismissed login prompt during this app session.
    return 'dismissed'
  } catch {
    return 'unconfirmed'
  } finally {
    if (started) {
      try { await finish(false) } catch { /* a native close/takeover may already have occurred */ }
    }
  }
}
