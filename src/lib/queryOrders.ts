import { invoke } from '@tauri-apps/api/core'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { profileKey } from './profileOrder'
import type { BrowserProfile } from '../types/profile'
import type { Search, Page } from './orderSearch'

type Reply = Page & { accountKey: string; error?: string }
export async function queryOrders(profile: BrowserProfile, search: Search, pageNo: number): Promise<Page> {
  const requestId = crypto.randomUUID()
  let receive!: (payload: Reply) => void
  const response = new Promise<Reply>(resolve => { receive = resolve })
  const unlisten = await getCurrentWebviewWindow().listen<Reply>('dxm-orders-' + requestId, ({ payload }) => {
    if (payload.accountKey === profileKey(profile)) receive(payload)
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error('子环境未响应，请检查登录状态后重试')), 35000)
    })
    const result = await Promise.race([
      invoke('search_dianxiaomi_orders', {
        browser: profile.browser, profileId: profile.id, requestId, pageNo, ...search,
      }).then(() => response),
      timeout,
    ])
    if (result.error) throw Error(result.error)
    if (!Array.isArray(result.rows)) throw Error('订单数据格式异常')
    return result
  } finally {
    clearTimeout(timer)
    unlisten()
  }
}
