import type { BrowserProfile } from '../../types/profile'
import { profileKey } from '../profileOrder'
import { request, type Reply } from './transport'
import { runtime } from './runtime'
import type { PickingWrite, PickingResult } from '../batchPicking'

export async function savePicking(profile: BrowserProfile, packageId: string, content: string, color: string) {
  return runtime.write(profileKey(profile), ['pages'], async () => {
    const result = await request<Reply & { saved: boolean; packageId: string }>(
      profile, 'save_dianxiaomi_picking', { packageId, content, color },
    )
    if (result.saved !== true || result.packageId !== packageId) throw Error('店小秘未确认保存，请检查备注')
  })
}

export async function savePickingBatch(profile: BrowserProfile, items: PickingWrite[]) {
  return runtime.write(profileKey(profile), ['pages'], async () => {
    const reply = await request<Reply & { results: PickingResult[] }>(
      profile, 'batch_dianxiaomi_picking', { items },
    )
    if (!Array.isArray(reply.results)) throw Error('未收到批量保存结果，请重新查询核对')
    return reply.results
  })
}
