// Keep only the last definite login result; never persist cookies or account data.
export type DxmCheck = { status: 'logged_in' | 'logged_out'; checkedAt: number }
export type DxmState = {
  last: DxmCheck | null
  phase: 'idle' | 'checking' | 'unconfirmed'
}
type DxmAction =
  | { type: 'start' | 'closed' | 'unconfirmed' }
  | { type: 'result'; check: DxmCheck }
type StatusStorage = Pick<Storage, 'getItem' | 'setItem'>
const keyFor = (accountKey: string) => 'mprofile:dianxiaomi-status:v1:' + accountKey

export function readDxmCheck(accountKey: string, storage?: StatusStorage): DxmCheck | null {
  try {
    const value = JSON.parse((storage ?? localStorage).getItem(keyFor(accountKey)) ?? 'null')
    if (value && (value.status === 'logged_in' || value.status === 'logged_out') &&
        Number.isFinite(value.checkedAt) && value.checkedAt > 0) {
      return { status: value.status, checkedAt: value.checkedAt }
    }
  } catch { /* A storage error must not prevent using the child environment. */ }
  return null
}

export function saveDxmCheck(accountKey: string, check: DxmCheck, storage?: StatusStorage): void {
  try {
    (storage ?? localStorage).setItem(keyFor(accountKey), JSON.stringify({
      status: check.status, checkedAt: check.checkedAt,
    }))
  } catch { /* The in-memory result remains usable. */ }
}

export function updateDxmState(state: DxmState, action: DxmAction): DxmState {
  switch (action.type) {
    case 'start': return { ...state, phase: 'checking' }
    case 'unconfirmed': return { ...state, phase: 'unconfirmed' }
    case 'closed': return { ...state, phase: 'idle' }
    case 'result': return { last: action.check, phase: 'idle' }
  }
}

export function displayDxmStatus(state: DxmState) {
  return state.phase === 'idle' ? state.last?.status ?? 'unknown' : state.phase
}
