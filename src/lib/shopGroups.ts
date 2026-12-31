import type { Catalog, ShopGroup } from './orderDesk'
import type { ShopEdit } from './queryOrders'

export type GroupRef = { key: string; id: string }
export type Binding = { uid: string; refs: GroupRef[] }
export type Combo = { uid: string; name: string; parts: (ShopGroup & { key: string })[]; incomplete: boolean }
export type StoreAccount = { key: string; label: string; catalog: Catalog }

const storage = 'mprofile.shopGroupLinks.v1'
export function loadLinks(): Binding[] {
  const value = JSON.parse(localStorage.getItem(storage) || '[]')
  if (!Array.isArray(value) || !value.every(link => typeof link?.uid === 'string' &&
    Array.isArray(link.refs) && link.refs.every((ref: GroupRef) => typeof ref?.key === 'string' && /^[1-9]\d*$/.test(ref.id)))) {
    throw Error('无法读取本机组合关联')
  }
  return value
}
export function storeLinks(links: Binding[]) {
  localStorage.setItem(storage, JSON.stringify(links))
}

export function combinations(accounts: StoreAccount[], links: Binding[]): Combo[] {
  const result: Combo[] = []
  const indexed = new Map<string, Combo['parts'][number]>()
  const token = (key: string, id: string) => JSON.stringify([key, id])
  for (const { key, catalog } of accounts) {
    for (const group of catalog.shopGroups || []) indexed.set(token(key, group.id), { ...group, key })
  }
  for (const { uid, refs } of links) {
    const parts: Combo['parts'] = []
    for (const { key, id } of refs) {
      const ref = token(key, id)
      const part = indexed.get(ref)
      if (part) { parts.push(part); indexed.delete(ref) }
    }
    if (parts.length) result.push({ uid, parts, name: parts[0].name, incomplete: parts.length !== refs.length })
  }
  for (const [uid, part] of indexed) result.push({ uid, name: part.name, parts: [part], incomplete: false })
  return result
}

export function shopOperations(accounts: StoreAccount[], original: Combo | undefined, name: string, selected: Map<string, Set<string>>, deleting: boolean) {
  if (original?.incomplete) throw Error('请先启用并加载该组合的全部账号')
  const edits = new Map<string, ShopEdit>()
  if (!deleting && !name) throw Error('请输入组合名称')
  if (!deleting && !accounts.some(a => selected.get(a.key)?.size)) throw Error('请至少勾选一家店铺')
  for (const { key, catalog, label } of accounts) {
    const old = original?.parts.find(p => p.key === key)
    const ids = deleting ? [] : [...(selected.get(key) || [])]
    if (!ids.length && !old) continue
    if (!catalog.shopGroups || (old && !catalog.shopGroups.some(group => group.id === old.id))) throw Error(label + ' 的分组未加载，请先刷新')
    if (!ids.length && old) {
      edits.set(key, { kind: 'deleteGroup', id: old.id })
      continue
    }
    if (catalog.shopGroups.some(g => g.name === name && g.id !== old?.id)) throw Error(label + ' 已有同名分组，请更换名称')
    if (ids.some(id => !catalog.shops.some(s => s.id === id) && !old?.shopIds.includes(id))) throw Error(label + ' 的店铺已变化')
    if (!old || name !== old.name || ids.length !== old.shopIds.length || ids.some(id => !old.shopIds.includes(id))) {
      edits.set(key, { kind: 'saveGroup', id: old?.id || '', name, shopIds: ids })
    }
  }
  return edits
}

// Bind a newly created group only after looking up its real ID in the same profile.
export function savedGroup(groups: ShopGroup[] | undefined, edit: ShopEdit) {
  if (!groups) throw Error('无法核对分组，请刷新')
  if (edit.kind === 'deleteGroup') {
    if (groups.some(g => g.id === edit.id)) throw Error('删除未确认，请刷新')
    return
  }
  const found = groups.filter(g => (!edit.id || g.id === edit.id) && g.name === edit.name &&
    g.shopIds.length === edit.shopIds.length && edit.shopIds.every(id => g.shopIds.includes(id)))
  if (found.length !== 1) throw Error('分组变更未确认，请刷新核对')
  return found[0]
}

export function shopStreams(keys: string[], combo?: Combo) {
  const streams = new Map<string, { key: string; shopId?: string }>()
  for (const key of keys) {
    if (!combo) streams.set(key, { key })
    else for (const part of combo.parts) {
      if (part.key === key) for (const shopId of part.shopIds) streams.set(JSON.stringify([key, shopId]), { key, shopId })
    }
  }
  return streams
}
