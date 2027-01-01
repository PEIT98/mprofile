import type { Catalog } from '../orderDesk'
import type { OrderRuntime } from './runtime'

type Part = 'shops' | 'groups' | 'counts'
type Snapshot = Catalog & { shopsFailed?: boolean; countsFailed?: boolean }

// Collect simultaneous misses into one webview invocation. Each part expires separately.
// Never retain unrelated fields from a combined response in the longer-lived cache.
export async function readCatalog(cache: OrderRuntime, key: string, load: (parts: Part[]) => Promise<Snapshot>): Promise<Catalog> {
  const missing: Part[] = []
  let batch: Promise<Snapshot> | undefined
  function need(part: Part) {
    missing.push(part)
    return batch ??= Promise.resolve().then(() => load(missing))
  }
  const [shops, shopGroups, counts] = await Promise.all([
    cache.read(key, 'shops', '', async () => {
      const data = await need('shops')
      return { sourceOwner:data.sourceOwner, account: data.account, shops: data.shops, failed: data.shopsFailed }
    }, part => !part.failed && Array.isArray(part.shops)),
    cache.read(key, 'groups', '', async () => (await need('groups')).shopGroups, Array.isArray),
    cache.read(key, 'counts', '', async () => {
      const data = await need('counts')
      return { counts: data.counts, failed: data.countsFailed }
    }, part => !part.failed && !!part.counts),
  ])
  const warnings = batch ? (await batch).warnings : []
  if (!warnings.length && (shops.failed || !shopGroups || counts.failed)) {
    return { ...(shops.sourceOwner ? {sourceOwner:shops.sourceOwner} : {}), account: shops.account, shops: shops.shops, counts: counts.counts, shopGroups, warnings: ['部分店铺或数量加载失败'] }
  }
  return { ...(shops.sourceOwner ? {sourceOwner:shops.sourceOwner} : {}), account: shops.account, shops: shops.shops, counts: counts.counts, shopGroups, warnings }
}
