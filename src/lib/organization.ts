export interface AccountGroup {
  id: string
  name: string
  collapsed: boolean
}
export interface AccountStyle {
  groupId: string | null
  color: string
  icon: string
  dianxiaomi?: boolean
}
export interface Organization {
  groups: AccountGroup[]
  accounts: Record<string, AccountStyle>
}

export const organizationKey = 'mprofile.organization.v1'
export const emptyOrganization = (): Organization => ({ groups: [], accounts: {} })
export const defaultStyle: AccountStyle = { groupId: null, color: '', icon: '' }
export const palette = ['#2563eb', '#0891b2', '#059669', '#ca8a04', '#ea580c', '#dc2626', '#db2777', '#7c3aed', '#475569']

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export function validAccountKey(key: unknown): key is string {
  return typeof key === 'string' && /^(edge|chrome):[^\r\n]{1,512}$/u.test(key)
}
export function imageIcon(icon: string): boolean {
  return /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(icon) && icon.length <= 180000
}
function normalizeIcon(value: unknown): string {
  if (typeof value !== 'string') return ''
  if (imageIcon(value)) return value
  // A short text/emoji icon, never a URL or executable markup.
  return Array.from(value).length <= 4 && !/[\r\n<>]/.test(value) ? value : ''
}
export function normalizeStyle(value: unknown, groupIds: Set<string>): AccountStyle {
  const v = isRecord(value) ? value : {}
  const style: AccountStyle = {
    groupId: typeof v.groupId === 'string' && groupIds.has(v.groupId) ? v.groupId : null,
    color: typeof v.color === 'string' && /^#[0-9a-f]{6}$/i.test(v.color) ? v.color.toLowerCase() : '',
    icon: normalizeIcon(v.icon),
  }
  if (v.dianxiaomi === true) style.dianxiaomi = true
  return style
}
export function normalizeOrganization(value: unknown): Organization {
  if (!isRecord(value)) return emptyOrganization()
  const groups: AccountGroup[] = []
  const ids = new Set<string>()
  if (Array.isArray(value.groups)) {
    for (const g of value.groups.slice(0, 100)) {
      if (!isRecord(g) || typeof g.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(g.id) ||
          ids.has(g.id) || typeof g.name !== 'string' || !g.name.trim()) continue
      ids.add(g.id)
      groups.push({ id: g.id, name: g.name.trim().slice(0, 50), collapsed: g.collapsed === true })
    }
  }
  const accounts: Record<string, AccountStyle> = {}
  if (isRecord(value.accounts)) {
    for (const [key, style] of Object.entries(value.accounts).slice(0, 1000)) {
      if (validAccountKey(key)) accounts[key] = normalizeStyle(style, ids)
    }
  }
  return { groups, accounts }
}
export function removeGroup(organization: Organization, id: string): Organization {
  return {
    groups: organization.groups.filter(group => group.id !== id),
    accounts: Object.fromEntries(Object.entries(organization.accounts).map(([key, style]) =>
      [key, style.groupId === id ? { ...style, groupId: null } : style])),
  }
}
export function renameAccount(organization: Organization, from: string, to: string): Organization {
  if (from === to || !organization.accounts[from]) return organization
  const accounts = { ...organization.accounts, [to]: organization.accounts[from] }
  delete accounts[from]
  return { ...organization, accounts }
}
export function removeAccount(organization: Organization, key: string): Organization {
  if (!organization.accounts[key]) return organization
  const accounts = { ...organization.accounts }
  delete accounts[key]
  return { ...organization, accounts }
}
export function setAccountStyle(organization: Organization, key: string, style: AccountStyle): Organization {
  if (!validAccountKey(key)) return organization
  return { ...organization, accounts: { ...organization.accounts, [key]: normalizeStyle(style, new Set(organization.groups.map(g => g.id))) } }
}
export function textColor(color: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return '#ffffff'
  const channels = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return (0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]) > 0.179 ? '#111827' : '#ffffff'
}

