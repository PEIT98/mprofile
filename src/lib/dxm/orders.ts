import type { BrowserProfile } from '../../types/profile'
import { profileKey } from '../profileOrder'
import { request, type Reply } from './transport'
import { runtime } from './runtime'
import type { OrderRequest } from '../orderDesk'
import type { Page } from '../orderSearch'
import type { PackageAction, PackageReport, ProviderChange } from '../batchAudit'

export async function queryOrders(profile: BrowserProfile, search: OrderRequest, pageNo: number): Promise<Page> {
  const args = { ...search, pageNo }
  return runtime.read(profileKey(profile), 'pages', JSON.stringify(args), async () => {
    const result = await request<Reply & Page>(profile, 'search_dianxiaomi_orders', args)
    if (!Array.isArray(result.rows)) throw Error('订单数据格式异常')
    return result
  })
}

export async function transitionPackages(profile: BrowserProfile, action: PackageAction | ProviderChange, packageIds: string[]): Promise<PackageReport> {
  return runtime.write(profileKey(profile), ['pages','counts'], async () => {
    const reply = await request<Reply & PackageReport>(profile, 'transition_dianxiaomi_packages', {
      action: typeof action === 'string' ? action : 'saveProvider',
      provider: typeof action === 'string' ? null : action,
      packageIds,
    })
    const counts = [reply.success, reply.failed, reply.unknown]
    if (!counts.every(n => Number.isSafeInteger(n) && n >= 0) || reply.success + reply.failed + reply.unknown !== packageIds.length) {
      throw Error('操作结果未确认，请重新查询核对')
    }
    return reply
  }, packageIds)
}
