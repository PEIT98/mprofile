import { invoke } from '@tauri-apps/api/core'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { profileKey } from '../profileOrder'
import type { BrowserProfile } from '../../types/profile'

export type Reply = { accountKey: string; error?: string }
export async function request<T extends Reply>(profile: BrowserProfile, command: string, args: Record<string, unknown>): Promise<T> {
  const requestId = crypto.randomUUID()
  let receive!: (payload: T) => void
  const response = new Promise<T>(resolve => { receive = resolve })
  const unlisten = await getCurrentWebviewWindow().listen<T>('dxm-orders-' + requestId, ({ payload }) => {
    if (payload.accountKey === profileKey(profile)) receive(payload)
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error(command === 'transition_dianxiaomi_packages' || command === 'edit_dianxiaomi_order_data'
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
