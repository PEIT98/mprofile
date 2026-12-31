import type { BrowserProfile } from '../../types/profile'
import { profileKey } from '../profileOrder'
import { request, type Reply } from './transport'
import { runtime } from './runtime'
import { defaults, initialSearch, type Catalog } from '../orderDesk'
import { readCatalog } from './catalog'

export function queryCatalog(profile: BrowserProfile) {
  return readCatalog(runtime, profileKey(profile), catalogParts =>
    request<Reply & Catalog>(profile, 'search_dianxiaomi_orders', {
      ...initialSearch, pageNo: 1, filters: { ...defaults, mode: 'catalog', catalogParts },
    }))
}

export type ShopEdit = { kind: 'saveGroup'; id: string; name: string; shopIds: string[] } | { kind: 'deleteGroup'; id: string }

export function editShopGroup(profile: BrowserProfile, edit: ShopEdit) {
  return runtime.write(profileKey(profile), ['groups'], async () => {
    const reply = await request<Reply & { saved: boolean }>(profile, 'edit_dianxiaomi_order_data', { edit })
    if (!reply.saved) throw Error('分组操作未确认，请先核对')
  })
}
