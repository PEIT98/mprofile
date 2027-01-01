import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ProfileWithStatus } from '../types/profile'
import { focusProfileWindow, launchProfile, openOrFocusProfile, type ProfileWindowChoice } from '../lib/tauri'
import { colors } from '../lib/picking'

export function ProfileButton({ profile, name, accountName }: { profile: ProfileWithStatus; name: string; accountName?: string }) {
  const hint = (accountName ? accountName + ' · ' : '') + '打开或切回 ' + profile.browser + ' 配置「' + name + '」'
  const [choice, setChoice] = useState<ProfileWindowChoice>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (choice) dialog.current?.showModal() }, [choice])
  async function open(id?: string) {
    if (busy) return
    setBusy(true); setError('')
    const { browser, id: profileId } = profile
    try {
      if (id) {
        setChoice(undefined)
        await focusProfileWindow(browser, profileId, id, false)
      } else {
        const result = await openOrFocusProfile(browser, profileId)
        if (result.action !== 'choose') return
        if (!result.confirmed || !result.windows.length) await launchProfile(browser, profileId)
        else if (result.windows.length === 1) await focusProfileWindow(browser, profileId, result.windows[0].id, false)
        else setChoice(result)
      }
    } catch (e) { setError('打开失败：' + String(e)) }
    finally { setBusy(false) }
  }
  return <>
    <button type="button" className={accountName ? 'source-account' : 'order-browser'} disabled={busy} onClick={() => void open()}
      title={hint} aria-label={hint} aria-busy={busy}>
      {accountName || <img src={'/icons/' + profile.browser.toLowerCase() + '.png'} alt={profile.browser} width="21" height="21"/>}
    </button>
    {error && <p role="alert">{error}</p>}
    {choice && <dialog ref={dialog} data-dock-hold onCancel={() => setChoice(undefined)}
      className="m-auto w-[min(30rem,90vw)] rounded-xl bg-white p-5 text-gray-900 shadow-xl backdrop:bg-black/40 dark:bg-gray-800 dark:text-white">
      <h2>选择窗口 · {name}</h2>
      <div className="my-4 flex max-h-[45vh] flex-col gap-2 overflow-auto">
        {choice.windows.map(w => <button className="toolbar-button truncate text-left" key={w.id}
          onClick={() => void open(w.id)} title={w.title}>{w.title || '无标题窗口'}</button>)}
      </div>
      <button className="toolbar-button" onClick={() => setChoice(undefined)}>取消</button>
    </dialog>}
  </>
}

function markInk(hex: string) {
  const rgb = hex.length === 3 ? hex.replace(/./g, '$&$&') : hex
  const [r, g, b] = [0, 2, 4].map(i => parseInt(rgb.slice(i, i + 2), 16))
  return r * 299 + g * 587 + b * 114 > 145000 ? '#142031' : '#fff'
}

export function ColorPicker({ value, choose, mark, disabled }: {
  value: string; choose: (value: string) => void; mark?: '拣' | '无'; disabled?: boolean
}) {
  const hint = (mark ? (mark === '拣' ? '有拣货备注' : '无拣货备注') + '，' : '') +
    (disabled ? '暂不可编辑' : '切换备注颜色')
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    function close(e: KeyboardEvent) { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  return <div ref={root} className="palette-anchor" onBlur={e => {
    if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
  }}>
    <button className="palette-toggle" type="button" title={hint} aria-label={hint} disabled={disabled}
      data-dock-menu aria-expanded={open && !disabled} onClick={() => setOpen(!open)}
      style={{ backgroundColor: '#' + value, color: mark ? markInk(value) : undefined }}>{mark}</button>
    {open && !disabled && <div className="color-choices" role="group" aria-label="备注颜色">
      {colors.map((color, i) => {
        const label = ['绿色','红色','蓝色','橙色','紫色','浅红','粉色','天蓝'][i]
        return <button type="button" key={color} aria-label={label} title={label} aria-pressed={value === color}
          style={{ backgroundColor: '#' + color }} onClick={() => { setOpen(false); choose(color) }}/>
      })}
    </div>}
  </div>
}

export function ProductImage({ src, original }: { src: string; original: string }) {
  const [failed, setFailed] = useState(false)
  const [fullFailed, setFullFailed] = useState(false)
  const [preview, setPreview] = useState<{ left: number; top: number; size: number; host: HTMLElement }>()
  const full = !fullFailed && /^https:\/\//i.test(original) ? original : src
  function show(target: HTMLElement) {
    if (!/^https:\/\//i.test(full)) return
    const rect = target.getBoundingClientRect()
    const leftSpace = rect.left - 18
    const rightSpace = window.innerWidth - rect.right - 18
    const size = Math.floor(Math.min(600, window.innerHeight - 16, Math.max(leftSpace, rightSpace)))
    if (size < 60) return
    const left = leftSpace > rightSpace ? rect.left - size - 10 : rect.right + 10
    const top = Math.max(8, Math.min(window.innerHeight - size - 8, rect.top + rect.height / 2 - size / 2))
    setPreview({ left, top, size, host: target.closest('dialog') || document.body })
  }
  useEffect(() => {
    if (!preview) return
    const close = () => setPreview(undefined)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
    }
  }, [preview])
  return <div className="order-thumb" onMouseEnter={e => show(e.currentTarget)} onMouseLeave={() => setPreview(undefined)}>
    {!failed && /^https:\/\//i.test(src)
      ? <img alt="商品图" src={src} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)}/>
      : <span className="no-photo">无图</span>}
    {preview && createPortal(<div className="order-zoom" aria-hidden="true" style={{
      left: preview.left, top: preview.top, width: preview.size, height: preview.size,
    }}>
      <img src={full} alt="" referrerPolicy="no-referrer" onError={() => {
        if (full !== src) setFullFailed(true)
        else setPreview(undefined)
      }}/>
    </div>, preview.host)}
  </div>
}
