import type { BrowserType, ProfileWithStatus } from '../types/profile'

export function profileKey(profile: { browser: BrowserType | string; id: string }): string {
  return `${profile.browser.toLowerCase()}:${profile.id}`
}

export function appendProfiles(order: string[], profiles: ProfileWithStatus[]): string[] {
  const known = new Set(order)
  const additions = profiles.map(profileKey).filter(key => {
    if (known.has(key)) return false
    known.add(key)
    return true
  })
  return additions.length ? [...order, ...additions] : order
}

export function orderProfiles(profiles: ProfileWithStatus[], order: string[]): ProfileWithStatus[] {
  const positions = new Map(order.map((key, index) => [key, index]))
  return [...profiles].sort((a, b) =>
    (positions.get(profileKey(a)) ?? order.length) - (positions.get(profileKey(b)) ?? order.length)
  )
}

export function moveVisibleProfile(order: string[], visible: string[], from: string, to: string): string[] {
  const oldIndex = visible.indexOf(from)
  const newIndex = visible.indexOf(to)
  if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return order

  const moved = [...visible]
  moved.splice(oldIndex, 1)
  moved.splice(newIndex, 0, from)
  const visibleSet = new Set(visible)
  let index = 0
  return order.map(key => visibleSet.has(key) ? moved[index++] : key)
}

export function renameProfileKey(order: string[], oldKey: string, newKey: string): string[] {
  if (oldKey === newKey || !order.includes(oldKey)) return order
  return order.filter(key => key !== newKey).map(key => key === oldKey ? newKey : key)
}
