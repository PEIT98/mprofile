import { useCallback, useRef, useState } from 'react'
import { emptyOrganization, normalizeOrganization, organizationKey, removeGroup, renameAccount, removeAccount, setAccountStyle, setEdgeDisplayName, type AccountStyle, type Organization } from '../lib/organization'

function read(): Organization {
  try { return normalizeOrganization(JSON.parse(localStorage.getItem(organizationKey) ?? '{}')) }
  catch { return emptyOrganization() }
}

export function useOrganization() {
  const [value, setValue] = useState(read)
  const current = useRef(value)
  const [error, setError] = useState('')
  const update = useCallback((apply: (current: Organization) => Organization) => {
    const next = apply(current.current)
    try {
      localStorage.setItem(organizationKey, JSON.stringify(next))
      current.current = next
      setValue(next)
      setError('')
    } catch {
      setError('无法保存分组或图标：存储空间不足，请减少图片大小。')
      throw new Error('无法保存分组或图标，请检查存储空间。')
    }
  }, [])
  return {
    value, error,
    replace: (next: Organization) => update(() => normalizeOrganization(next)),
    addGroup: (name: string) => {
      const clean = name.trim().slice(0, 50)
      if (!clean) throw new Error('请输入分组名称')
      update(o => {
        if (o.groups.length >= 100) throw new Error('最多支持 100 个分组')
        if (o.groups.some(g => g.name === clean)) throw new Error('分组名称已存在')
        return { ...o, groups: [...o.groups, { id: 'group-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10), name: clean, collapsed: false }] }
      })
    },
    renameGroup: (id: string, name: string) => update(o => {
      const clean = name.trim().slice(0, 50)
      if (!clean) throw new Error('请输入分组名称')
      if (o.groups.some(g => g.id !== id && g.name === clean)) throw new Error('分组名称已存在')
      return { ...o, groups: o.groups.map(g => g.id === id ? { ...g, name: clean } : g) }
    }),
    deleteGroup: (id: string) => update(o => removeGroup(o, id)),
    moveGroup: (id: string, direction: -1 | 1) => update(o => {
      const groups = [...o.groups]
      const index = groups.findIndex(g => g.id === id)
      const target = index + direction
      if (index < 0 || target < 0 || target >= groups.length) return o
      ;[groups[index], groups[target]] = [groups[target], groups[index]]
      return { ...o, groups }
    }),
    toggleGroup: (id: string) => update(o => ({ ...o, groups: o.groups.map(g => g.id === id ? { ...g, collapsed: !g.collapsed } : g) })),
    setEdgeName: (key: string, value: string | null) => update(o => setEdgeDisplayName(o, key, value)),
    setStyle: (key: string, style: AccountStyle) => update(o => setAccountStyle(o, key, style)),
    renameAccount: (from: string, to: string) => update(o => renameAccount(o, from, to)),
    forgetAccount: (key: string) => update(o => removeAccount(o, key)),
  }
}
