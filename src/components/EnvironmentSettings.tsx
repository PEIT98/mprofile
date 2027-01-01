import {mapping,mappingKey,parseMapping} from '../lib/sources'
import {runtime} from '../lib/dxm/runtime'
import {useState,useSyncExternalStore} from 'react'
import type {useOrganization} from '../hooks/useOrganization'
import type {useBuyer} from '../hooks/useBuyer'
import type {ProfileWithStatus} from '../types/profile'
import {profileKey} from '../lib/profileOrder'
import {defaultStyle,displayNameFor} from '../lib/organization'
import {getBadge,subscribeDxm,requestDxmCheck} from '../lib/dianxiaomiAuto'
import {readDxmCheck} from '../lib/dianxiaomiStatus'
import {openDianxiaomi,closeDianxiaomi} from '../lib/tauri'

type Props={organization:ReturnType<typeof useOrganization>;profiles:ProfileWithStatus[];buyer:ReturnType<typeof useBuyer>}
const panel='rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800 text-sm'
const line='flex items-center justify-between gap-2'
const muted='text-xs text-gray-500 dark:text-gray-400'
function Store({p,organization,buyer}:{p:ProfileWithStatus}&Omit<Props,'profiles'>){
  const key=profileKey(p)
  const style=organization.value.accounts[key]||defaultStyle
  const name=displayNameFor(p,style)
  const [working,setWorking]=useState(false)
  const [error,setError]=useState('')
  useSyncExternalStore(subscribeDxm,()=>String(getBadge(key))+':'+(readDxmCheck(key)?.checkedAt||0))
  const badge=getBadge(key)
  const status=typeof badge==='number'?'检测中 '+badge+'/3':badge==='unconfirmed'?'待确认':badge==='expired'?'登录失效':
    badge==='ready'||badge==='saved'||readDxmCheck(key)?.status==='logged_in'?'已登录':readDxmCheck(key)?.status==='logged_out'?'未登录':'未检测'
  async function change(action:'open'|'close'|'toggle'|'check'){
    setWorking(true);setError('')
    try{
      if(action==='toggle'){
        if(style.dianxiaomi && buyer.key===key)throw Error('请先在下方更换或取消 1688 共享环境')
        if(style.dianxiaomi && badge==='manual')await closeDianxiaomi(p.browser,p.id)
        organization.setStyle(key,{...style,dianxiaomi:!style.dianxiaomi})
      }else if(action==='close')await closeDianxiaomi(p.browser,p.id)
      else if(action==='open'||badge==='manual')await openDianxiaomi(p.browser,p.id,name)
      else requestDxmCheck(key)
    }catch(e){setError(String(e))}
    finally{setWorking(false)}
  }
  return <div className="border-t border-gray-200 py-2.5 dark:border-gray-700">
    <label className={line}>
      <span className="min-w-0 truncate" title={name+' · '+p.id}>{name} <small className={muted}>{p.browser}</small></span>
      <input type="checkbox" aria-label={'启用店小秘 '+name} checked={!!style.dianxiaomi} disabled={working} onChange={()=>void change('toggle')}/>
    </label>
    {style.dianxiaomi && <div className={line+' mt-2 text-xs'}>
      <span className={status==='已登录'?'text-green-600':status==='登录失效'||status==='未登录'?'text-red-600':'text-orange-600'}>{status}</span>
      <div className="flex gap-3 text-blue-600 dark:text-blue-400">
        <button disabled={working} onClick={()=>void change('open')}>打开</button>
        <button disabled={working||typeof badge==='number'} onClick={()=>void change('check')}>检测</button>
        <button disabled={working||typeof badge==='number'} onClick={()=>void change('close')}>关闭</button>
      </div>
    </div>}
    {error&&<p role="alert" className="text-xs text-red-600">{error}</p>}
  </div>
}

export function EnvironmentSettings({profiles,organization,buyer}:Props){
  const {host,choices,key,options,configure,busy,last,error,act}=buyer
  const [sourceCount,setSourceCount]=useState(()=>Object.keys(mapping()).length)
  const [sourceError,setSourceError]=useState('')
  async function importSources(file:File){
    try{
      if(file.size>16384)throw Error('请导入小于 16 KB 的来源配置')
      const entries=parseMapping(await file.text())
      localStorage.setItem(mappingKey,JSON.stringify(entries))
      setSourceCount(Object.keys(entries).length)
      for(const p of profiles)runtime.invalidate(profileKey(p),['sources'])
      setSourceError('')
    }catch(e){setSourceError(String(e))}
  }
  const [filter,setFilter]=useState('')
  const name=(p:ProfileWithStatus)=>displayNameFor(p,organization.value.accounts[profileKey(p)])
  const visible=profiles.filter(p=>(name(p)+' '+p.browser+' '+p.id).toLowerCase().includes(filter.trim().toLowerCase()))
  const state=last?.data.state
  return <>
    <section className={panel}>
      <h2 className={line+' font-semibold'}>店小秘子环境 <span className={muted}>已启用 {choices.length} / {profiles.length}</span></h2>
      <p className={muted+' my-2'}>勾选后参与订单查询，配置页显示店小秘图标和检测状态。</p>
      {profiles.length>6 && <input className="mb-2 w-full rounded-md border border-gray-300 bg-transparent p-2" type="search" placeholder="查找配置" value={filter} onChange={e=>setFilter(e.target.value)}/>}
      <div className="max-h-72 overflow-y-auto pr-1">
        {!visible.length && <p className={muted}>没有匹配的配置</p>}
        {visible.map(p=><Store key={profileKey(p)} p={p} organization={organization} buyer={buyer}/>)}
      </div>
      <div className={line+' border-t border-gray-200 pt-3 dark:border-gray-700'}>
        <div>产品来源 <small className={muted}>{sourceCount?'已配置 '+sourceCount+' 个账号':'使用订单商品 ID'}</small></div>
        <label className="cursor-pointer text-blue-600 dark:text-blue-400">导入来源配置
          <input className="sr-only" type="file" accept=".json,application/json" onChange={e=>{
            const file=e.target.files?.[0];e.target.value='';if(file)void importSources(file)
          }}/>
        </label>
      </div>
      {sourceError && <p role="alert" className="text-xs text-red-600">{sourceError}</p>}
    </section>
    <section className={panel+' space-y-3'}>
      <div className={line}>
        <span className="rounded-lg bg-orange-500 px-2 py-2 font-bold text-white">1688</span>
        <div className="flex-1"><h2 className="font-semibold">1688 采购账号</h2><p className={muted}>所有店小秘账号共用</p></div>
        <span role="status" className={'text-xs '+(state==='online'?'text-green-600':state==='offline'?'text-red-600':'text-gray-500')}>
          {busy==='check'?'检测中…':!host?'未绑定':state==='online'?'已登录':state==='offline'?'请登录':state==='cleared'?'已清除':state==='unknown'?'待确认':'未检测'}
        </span>
      </div>
      <label className={line}>共享环境
        <select className="max-w-[72%] rounded-md border border-gray-300 bg-transparent p-1.5 dark:bg-gray-800" value={key} disabled={!!busy}
          onChange={e=>void configure({host:e.target.value})}>
          <option value="">请选择已启用的配置</option>
          {choices.map(p=><option key={profileKey(p)} value={profileKey(p)}>{name(p)} · {p.browser}</option>)}
        </select>
      </label>
      <p className={muted}>{options.host&&!host?'原配置不可用，请重新选择。':'复用该配置的数据目录。切换时关闭原采购窗口，不复制登录信息。'}</p>
      <div className={line}>关键 Cookie <b className={last?.data.found===7?'text-green-600':''}>{last?last.data.found+' / 7':'—'}</b></div>
      {last && <details className={muted}><summary>共 {last.data.count} 项 · {new Date(last.time).toLocaleString()}</summary>
        {last.data.missing.length?'缺少 '+last.data.missing.join('、'):'7 项均已找到'}。登录状态以工作台检测为准。</details>}
      <label className={line}>自动检查登录状态 <span className="ml-auto text-gray-500">每 30 分钟</span>
        <input type="checkbox" disabled={!!busy} checked={options.auto} onChange={e=>void configure({auto:e.target.checked})}/></label>
      <label className={line}>登录失效自动恢复
        <input type="checkbox" disabled={!!busy} checked={options.recover} onChange={e=>void configure({recover:e.target.checked})}/></label>
      <p className={muted}>失效时重开工作台一次。需要扫码或验证时请手动登录。</p>
      <div className="flex flex-wrap gap-2 border-t border-gray-200 pt-3 dark:border-gray-700">
        <button className="primary-button" disabled={!host||!!busy} onClick={()=>act('open')}>打开 1688</button>
        <button className="toolbar-button" disabled={!host||!!busy} onClick={()=>act('check')}>检查登录</button>
        <button className="toolbar-button !text-red-600" disabled={!host||!!busy} onClick={()=>{
          if(host && confirm('仅清除「'+name(host)+'」的 1688 网站 Cookie？所有共用此采购账号的店铺都可能需要重新登录 1688。'))act('clear')
        }}>清除 Cookie</button>
      </div>
      {error&&<p role="alert" className="text-red-600">{error}</p>}
    </section>
  </>
}
