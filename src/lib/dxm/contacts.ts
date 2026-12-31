import type { BrowserProfile } from '../../types/profile'
import { profileKey } from '../profileOrder'
import { request, type Reply } from './transport'
import { runtime } from './runtime'
import type { ContactWrite, ContactResult, ContactRoute } from '../batchContacts'

export async function saveContactBatch(profile: BrowserProfile, orderState: ContactRoute, items: ContactWrite[]) {
  return runtime.write(profileKey(profile), ['pages'], async () => {
    const reply = await request<Reply & { results: ContactResult[] }>(
      profile, 'batch_dianxiaomi_contacts', { orderState, items },
    )
    if (!Array.isArray(reply.results)) throw Error('未收到收件信息保存结果，请重新查询核对')
    return reply.results
  })
}
