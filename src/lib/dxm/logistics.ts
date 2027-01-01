import type { BrowserProfile } from '../../types/profile'
import { profileKey } from '../profileOrder'
import { request, type Reply } from './transport'
import { runtime } from './runtime'
import type { Provider } from '../batchAudit'
import { showOrderActions, type Row } from '../orderSearch'
import { invoke } from '@tauri-apps/api/core'

export function queryProviders(profile: BrowserProfile) {
  return runtime.read(profileKey(profile), 'providers', '', async () => {
    const reply = await request<Reply & { providers: Provider[] }>(profile, 'list_dianxiaomi_providers', {})
    if (!Array.isArray(reply.providers)) throw Error('未收到物流方式列表')
    return reply.providers
  }, options => options.length > 0)
}

export function replaceTracking(profile: BrowserProfile, packageId: string, authId: string, committed: boolean) {
  return runtime.write(profileKey(profile), ['pages','counts'], async () => {
    const edit = { kind: 'reapply', packageId, authId, committed }
    const reply = await request<Reply & { saved: boolean; trackNum?: string }>(profile, 'edit_dianxiaomi_order_data', { edit })
    if (!reply.saved || !reply.trackNum) throw Error('未确认新单号，请先核对')
    return reply.trackNum
  }, [packageId])
}

export function printLabel(profile: BrowserProfile, row: Row, printerName: string | null) {
  return runtime.write(profileKey(profile), [], () => invoke<string>('print_dianxiaomi_label', {
    browser: profile.browser, profileId: profile.id, packageId: row.packageId, authId: row.authId, printerName,
  }), [row.packageId])
}

type ShipReply = Reply & { packageId: string; shipped: boolean; uncertain: boolean; message?: string }
export async function shipPackage(profile: BrowserProfile, row: Row) {
  return runtime.write(profileKey(profile), ['pages','counts'], async () => {
    if (!showOrderActions(row) || !row.hasParent || !/^[1-9]\d{0,31}$/.test(row.packageId)) {
      throw Error('当前包裹不可发货')
    }
    const result = await request<ShipReply>(profile, 'ship_dianxiaomi_package', { packageId: row.packageId })
    if (result.packageId !== row.packageId || result.uncertain !== false) {
      throw Error(result.packageId === row.packageId && result.message || '发货结果未确认，请重新查询订单')
    }
    return result
  }, [row.packageId])
}
