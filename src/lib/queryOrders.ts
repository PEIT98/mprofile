import type { PackageAction, PackageReport, Provider, ProviderChange } from './batchAudit'
import type { ContactWrite, ContactResult, ContactRoute } from './batchContacts'
import type { PickingWrite, PickingResult } from './batchPicking'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { profileKey } from './profileOrder'
import type { BrowserProfile } from '../types/profile'
import { defaults, initialSearch, type Catalog, type OrderRequest } from './orderDesk'
import { showOrderActions, type Page, type Row } from './orderSearch'

type Reply = { accountKey: string; error?: string }
async function request<T extends Reply>(profile: BrowserProfile, command: string, args: Record<string, unknown>): Promise<T> {
  const requestId = crypto.randomUUID()
  let receive!: (payload: T) => void
  const response = new Promise<T>(resolve => { receive = resolve })
  const unlisten = await getCurrentWebviewWindow().listen<T>('dxm-orders-' + requestId, ({ payload }) => {
    if (payload.accountKey === profileKey(profile)) receive(payload)
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error(command === 'transition_dianxiaomi_packages'
        ? '操作结果未确认，请重新查询核对' : command === 'ship_dianxiaomi_package'
        ? '发货结果未确认，请重新查询订单' : '子环境未响应，请检查登录状态后重试')), 35000)
    })
    const result = await Promise.race([
      invoke(command, {
        browser: profile.browser, profileId: profile.id, requestId, ...args,
      }).then(() => response),
      timeout,
    ])
    if (result.error) throw Error(result.error)
    return result
  } finally {
    clearTimeout(timer)
    unlisten()
  }
}

export async function queryCatalog(profile: BrowserProfile): Promise<Catalog> {
  return request<Reply & Catalog>(profile, 'search_dianxiaomi_orders', {
    ...initialSearch, pageNo: 1, filters: { ...defaults, mode: 'catalog' },
  })
}

export async function queryOrders(profile: BrowserProfile, search: OrderRequest, pageNo: number): Promise<Page> {
  const result = await request<Reply & Page>(profile, 'search_dianxiaomi_orders', { ...search, pageNo })
  if (!Array.isArray(result.rows)) throw Error('订单数据格式异常')
  return result
}

export async function savePicking(profile: BrowserProfile, packageId: string, content: string, color: string) {
  const result = await request<Reply & { saved: boolean; packageId: string }>(
    profile, 'save_dianxiaomi_picking', { packageId, content, color },
  )
  if (result.saved !== true || result.packageId !== packageId) throw Error('店小秘未确认保存，请检查备注')
}

type ShipReply = Reply & { packageId: string; shipped: boolean; uncertain: boolean; message?: string }
export async function shipPackage(profile: BrowserProfile, row: Row) {
  if (!showOrderActions(row) || !row.hasParent || !/^[1-9]\d{0,31}$/.test(row.packageId)) {
    throw Error('当前包裹不可发货')
  }
  const result = await request<ShipReply>(profile, 'ship_dianxiaomi_package', { packageId: row.packageId })
  if (result.packageId !== row.packageId || result.uncertain !== false) {
    throw Error(result.packageId === row.packageId && result.message || '发货结果未确认，请重新查询订单')
  }
  return result
}


export async function savePickingBatch(profile: BrowserProfile, items: PickingWrite[]) {
  const reply = await request<Reply & { results: PickingResult[] }>(
    profile, 'batch_dianxiaomi_picking', { items },
  )
  if (!Array.isArray(reply.results)) throw Error('未收到批量保存结果，请重新查询核对')
  return reply.results
}

export async function saveContactBatch(profile: BrowserProfile, orderState: ContactRoute, items: ContactWrite[]) {
  const reply = await request<Reply & { results: ContactResult[] }>(
    profile, 'batch_dianxiaomi_contacts', { orderState, items },
  )
  if (!Array.isArray(reply.results)) throw Error('未收到收件信息保存结果，请重新查询核对')
  return reply.results
}

export async function queryProviders(profile: BrowserProfile) {
  const reply = await request<Reply & { providers: Provider[] }>(profile, 'list_dianxiaomi_providers', {})
  if (!Array.isArray(reply.providers)) throw Error('未收到物流方式列表')
  return reply.providers
}

export async function transitionPackages(profile: BrowserProfile, action: PackageAction | ProviderChange, packageIds: string[]): Promise<PackageReport> {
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
}

export type ShopEdit = { kind: 'saveGroup'; id: string; name: string; shopIds: string[] } | { kind: 'deleteGroup'; id: string }
type TrackingEdit = { kind: 'reapply'; packageId: string; authId: string; committed: boolean }

export async function editOrderData(profile: BrowserProfile, edit: ShopEdit | TrackingEdit) {
  const reply = await request<Reply & { saved: boolean; trackNum?: string }>(profile, 'edit_dianxiaomi_order_data', { edit })
  if (!reply.saved || (edit.kind === 'reapply' && !reply.trackNum)) throw Error('未确认操作结果，请先核对')
  return reply.trackNum
}
