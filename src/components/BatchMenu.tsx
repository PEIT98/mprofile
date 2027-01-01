import { useEffect, useRef, useState } from 'react'

export type BatchAction = 'labels' | 'picking' | 'contacts' | 'provider' | 'reapply'
export function BatchMenu({ disabled, choose, onHold, labels, providers, reapply }: {
  disabled: boolean; labels?: boolean; providers?: boolean; reapply?: boolean; choose: (action: BatchAction) => void; onHold?: () => void
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  function select(action: BatchAction | 'hold') {
    setOpen(false); trigger.current?.focus()
    if (action === 'hold') onHold?.()
    else choose(action)
  }
  return <div className="batch-menu" ref={root} data-dock-menu
    onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}>
    <button type="button" ref={trigger} aria-expanded={open} onClick={() => setOpen(true)}
      onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true) } }}>
      批量操作 <span aria-hidden="true">▾</span>
    </button>
    {open && <div className="batch-options">
      {labels && <button type="button" disabled={disabled} onClick={() => select('labels')}>批量打印面单</button>}
      {reapply && <button type="button" disabled={disabled} onClick={() => select('reapply')}>批量变更物流单号</button>}
      {providers && <button type="button" disabled={disabled} onClick={() => select('provider')}>批量选择物流方式</button>}
      <button type="button" disabled={disabled} onClick={() => select('picking')}>批量拣货说明</button>
      <button type="button" disabled={disabled} onClick={() => select('contacts')}>批量修改收件人信息</button>
      {onHold && <button type="button" disabled={disabled} onClick={() => select('hold')}>批量搁置</button>}
      {disabled && <small>请先勾选订单</small>}
    </div>}
  </div>
}
