import { useState } from 'react'
import type { ProfileWithStatus } from '../types/profile'
import { defaultStyle, displayNameFor, imageIcon, palette, textColor, type AccountStyle, type AccountGroup } from '../lib/organization'
import type { useOrganization } from '../hooks/useOrganization'
import { profileKey } from '../lib/profileOrder'

const icons = ['店', '工', '主', '副', '🏪', '💼', '👤', '🌐', '🛒', '⭐', '💬', '📦']
const inputClass = 'w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-700 dark:text-white'
const frame = 'fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4'
const panel = 'w-full max-w-md max-h-[90vh] overflow-auto rounded-2xl bg-white p-5 shadow-xl dark:bg-gray-800 dark:text-white'

export function AccountIcon({ profile, appearance = defaultStyle }: { profile: ProfileWithStatus; appearance?: AccountStyle }) {
  const browserIcon = '/icons/' + profile.browser.toLowerCase() + '.png'
  const custom = !!appearance.icon
  return (
    <div className="relative flex h-9 w-9 shrink-0 items-center justify-center overflow-visible rounded-lg text-base font-semibold"
      style={appearance.color ? { backgroundColor: appearance.color, color: textColor(appearance.color) } : custom ? { backgroundColor: '#e5e7eb', color: '#111827' } : {}}>
      {custom ? imageIcon(appearance.icon)
        ? <img src={appearance.icon} alt="" className="h-full w-full rounded-lg object-cover" />
        : <span>{appearance.icon}</span>
        : <img src={browserIcon} alt={profile.browser} className={appearance.color ? 'h-7 w-7' : 'h-9 w-9'} />}
      {custom && <img src={browserIcon} alt={profile.browser} className="absolute -bottom-1 -right-1 h-4 w-4 rounded-full bg-white p-px" />}
    </div>
  )
}

async function resizedImage(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type) || file.size > 15 * 1024 * 1024) throw new Error('请选择不超过 15 MB 的 PNG、JPEG、WebP 或 GIF 图片')
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 96
    canvas.height = 96
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法处理图片')
    const side = Math.min(bitmap.width, bitmap.height)
    ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 96, 96)
    return canvas.toDataURL('image/png')
  } finally { bitmap.close() }
}

export function AppearanceModal({ profile, groups, current, onClose, onSave }: {
  profile: ProfileWithStatus; groups: AccountGroup[]; current?: AccountStyle;
  onClose: () => void; onSave: (style: AccountStyle) => void
}) {
  const [style, setStyle] = useState<AccountStyle>(current ?? defaultStyle)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const change = (patch: Partial<AccountStyle>) => setStyle(s => ({ ...s, ...patch }))
  return (
    <div className={frame} data-dock-hold>
      <form className={panel} onSubmit={e => { e.preventDefault(); try { onSave(style); onClose() } catch (err) { setError(String(err)) } }}>
        <div className="mb-4 flex items-center gap-3">
          <AccountIcon profile={profile} appearance={style}/>
          <div className="min-w-0"><h2 className="font-semibold">个性化配置</h2><p className="truncate text-sm text-gray-500">{displayNameFor(profile, style)}</p></div>
        </div>
        <label className="block text-sm font-medium">所属分组
          <select className={inputClass + ' mt-1'} value={style.groupId ?? ''} onChange={e => change({ groupId: e.target.value || null })}>
            <option value="">未分组</option>
            {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </label>
        <label className="mt-4 flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={style.dianxiaomi} onChange={e => change({ dianxiaomi: e.target.checked })}/>
          店小秘账号（按需打开内置子环境）
        </label>
        <p className="mt-1 text-xs text-gray-500">只在点击检测或查询时创建，不读取现有 Edge 配置的 Cookie。</p>
        <p className="mt-4 text-sm font-medium">账号颜色</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="button" title="默认颜色" aria-label="默认颜色" aria-pressed={!style.color} className={'h-8 w-8 rounded-full border text-sm ' + (!style.color ? 'ring-2 ring-blue-500 ring-offset-1' : '')} onClick={() => change({color: ''})}>∅</button>
          {palette.map(color => <button type="button" key={color} aria-label={color} title={color} aria-pressed={style.color === color}
            className={'h-8 w-8 rounded-full border border-black/10 ' + (style.color === color ? 'ring-2 ring-blue-500 ring-offset-2' : '')}
            style={{ background: color }} onClick={() => change({color})}/>)}
          <input type="color" aria-label="自定义颜色" value={style.color || '#2563eb'} className="h-9 w-10 cursor-pointer" onChange={e => change({color: e.target.value})}/>
        </div>
        <p className="mt-4 text-sm font-medium">账号图标</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className="toolbar-button" aria-pressed={!style.icon} onClick={() => change({icon: ''})}>浏览器默认</button>
          {icons.map(icon => <button key={icon} type="button" aria-pressed={style.icon === icon} onClick={() => change({icon})}
            className={'h-9 w-9 rounded-lg border text-base ' + (style.icon === icon ? 'border-blue-600 bg-blue-50 dark:bg-blue-900' : 'border-gray-200 dark:border-gray-600')}>{icon}</button>)}
        </div>
        <input className={inputClass + ' mt-2'} placeholder="自定义文字或符号（最多 4 个字符）" maxLength={8}
          value={imageIcon(style.icon) ? '' : style.icon}
          onChange={e => change({ icon: Array.from(e.target.value).slice(0, 4).join('').replace(/[<>\r\n]/g, '') })}/>
        <label className="mt-3 block text-sm">上传图片
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="mt-1 block w-full text-sm" disabled={busy}
            onChange={async e => { const file = e.target.files?.[0]; e.target.value = ''; if (!file) return
              setBusy(true); setError(''); try { change({icon: await resizedImage(file)}) } catch (err) { setError(String(err)) } finally { setBusy(false) }
            }}/>
        </label>
        {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
        <div className="mt-5 flex justify-end gap-2"><button type="button" className="toolbar-button" onClick={onClose}>取消</button><button className="primary-button" disabled={busy}>保存</button></div>
      </form>
    </div>
  )
}

export function GroupManager({ organization, profiles, onClose }: {
  organization: ReturnType<typeof useOrganization>; profiles: ProfileWithStatus[]; onClose: () => void
}) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [edited, setEdited] = useState('')
  function action(fn: () => void) { setError(''); try { fn() } catch (err) { setError(String(err)) } }
  return (
    <div className={frame} data-dock-hold>
      <div className={panel}>
        <h2 className="mb-3 text-base font-semibold">账号分组管理</h2>
        <form className="mb-4 flex gap-2" onSubmit={e => { e.preventDefault(); action(() => { organization.addGroup(name); setName('') }) }}>
          <input className={inputClass} value={name} maxLength={50} placeholder="输入新分组名称" onChange={e => setName(e.target.value)}/>
          <button className="primary-button shrink-0" disabled={!name.trim()}>添加</button>
        </form>
        <div className="space-y-2">
          {organization.value.groups.length === 0 && <p className="py-4 text-center text-sm text-gray-500">还没有分组</p>}
          {organization.value.groups.map((g, i) => (
            <div key={g.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-gray-200 p-2 dark:border-gray-600">
              {editing === g.id ? (
                <form className="flex flex-1 gap-2" onSubmit={e => {e.preventDefault(); action(() => {organization.renameGroup(g.id, edited); setEditing(null)})}}>
                  <input className={inputClass} value={edited} maxLength={50} onChange={e => setEdited(e.target.value)} autoFocus/>
                  <button className="toolbar-button shrink-0">保存</button><button type="button" className="toolbar-button shrink-0" onClick={() => setEditing(null)}>取消</button>
                </form>
              ) : <>
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{g.name} <span className="text-xs text-gray-500">({profiles.filter(p => organization.value.accounts[profileKey(p)]?.groupId === g.id).length})</span></span>
                <button type="button" className="toolbar-button !px-2" aria-label="上移分组" disabled={i === 0} onClick={() => action(() => organization.moveGroup(g.id, -1))}>↑</button>
                <button type="button" className="toolbar-button !px-2" aria-label="下移分组" disabled={i === organization.value.groups.length - 1} onClick={() => action(() => organization.moveGroup(g.id, 1))}>↓</button>
                <button type="button" className="toolbar-button" onClick={() => {setEdited(g.name); setEditing(g.id)}}>重命名</button>
                <button type="button" className="text-sm text-red-600" onClick={() => {if (confirm('删除分组「' + g.name + '」？其中的账号会移到未分组，不会删除浏览器配置。')) action(() => organization.deleteGroup(g.id))}}>删除</button>
              </>}
            </div>
          ))}
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
        <button className="toolbar-button mt-5 w-full" onClick={onClose}>完成</button>
      </div>
    </div>
  )
}

