import type { BrowserProfile } from '../../types/profile'
import { profileKey } from '../profileOrder'
import type { CustomsChange, Detail, Template } from '../orderDetail'
import { request, type Reply } from './transport'
import { runtime } from './runtime'

export function packageService(profile:BrowserProfile, packageId:string, acquire:(key:string)=>Promise<()=>void>) {
  const key = profileKey(profile)
  async function using<T>(work:()=>Promise<T>) {
    const release = await acquire(key)
    try { return await work() } finally { release() }
  }
  async function call(action:string, fields:Record<string,string>={}) {
    const result = await request<Reply & {packageId:string; detail?:Detail; templates?:Template[]; saved?:boolean}>(
      profile,'dianxiaomi_package_detail',{ packageId,action,fields })
    if (result.packageId !== packageId) throw Error('包裹信息不匹配，请重新查询')
    return result
  }
  return {
    using,
    async load() {
      const {detail} = await using(()=>call('detail'))
      if (!detail) throw Error('未收到包裹详情')
      return detail
    },
    templates:()=>runtime.read(key,'customsTemplates','',()=>using(async ()=>{
      const {templates} = await call('templates')
      if (!templates) throw Error('未收到报关模板')
      return templates
    })),
    save:({action,fields}:CustomsChange)=>using(()=>runtime.write(key,['pages'],async ()=>{
      if (!(await call(action,fields)).saved) throw Error('报关信息未确认，请重新查询')
    },[packageId])),
  }
}
export type PackageService = ReturnType<typeof packageService>
