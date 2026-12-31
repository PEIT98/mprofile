import { forAccounts } from '../lib/dxm/queue'
import { useEffect, useRef, useState } from 'react'
import type { Catalog } from '../lib/orderDesk'
import type { ShopEdit } from '../lib/queryOrders'
import { combinations, loadLinks, savedGroup, shopOperations, storeLinks, type Combo, type StoreAccount } from '../lib/shopGroups'

type Props = {
  accounts: StoreAccount[]
  busy: boolean
  active?: Combo
  choose: (combo?: Combo) => void
  write: (key: string, edit: ShopEdit) => Promise<Catalog>
  done: (message: string, uid: string, combo?: Combo) => void
}
type Editor = { combo?: Combo; deleting?: boolean }

export function ShopGroups({ accounts, busy, active, choose, write, done }: Props) {
  const [links, setLinks] = useState(() => { try { return loadLinks() } catch { return null } })
  const [editor, setEditor] = useState<Editor>()
  const [name, setName] = useState('')
  const [selection, setSelection] = useState(new Map<string, Set<string>>())
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const locked = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const combos = combinations(accounts, links || [])
  function open(combo?: Combo, deleting = false) {
    setEditor({ combo, deleting })
    setName(combo?.name || '')
    setSelection(new Map((combo?.parts || []).map(p => [p.key, new Set(p.shopIds)])))
    setError(''); setFilter('')
  }
  useEffect(() => {
    if (!editor) return
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [editor])
  function check(key: string, ids: string[], include: boolean) {
    const next = new Set(selection.get(key))
    ids.forEach(id => include ? next.add(id) : next.delete(id))
    setSelection(new Map(selection).set(key,next))
  }
  async function save() {
    if (locked.current || !editor || !links) return
    const old = editor.combo
    const uid = old?.uid || crypto.randomUUID()
    const refs = new Map(old?.parts.map(p => [p.key,p.id]))
    const updated = new Map<string, Catalog>()
    const warnings: string[] = []
    locked.current = true
    setSaving(true)
    try {
      const edits = shopOperations(accounts, old, name.trim(), selection, !!editor.deleting)
      if (!edits.size) { setEditor(undefined); return }
      let next = links
      await forAccounts(edits, async (key, edit) => {
        const account = accounts.find(a => a.key === key)!
        try {
          const catalog = await write(key, edit)
          updated.set(key, catalog)
          const saved = savedGroup(catalog.shopGroups,edit)
          if (saved) refs.set(key, saved.id)
          else refs.delete(key)
          next = next.filter(link => link.uid !== uid)
          if (refs.size) next.push({ uid, refs: accounts.filter(a => refs.has(a.key)).map(({key}) => ({key,id:refs.get(key)!})) })
          setLinks(next)
          try { storeLinks(next) } catch { warnings.push('本机关联保存失败，重启后请核对组合') }
        } catch (e) {
          warnings.push(account.label + ' · ' + (e instanceof Error ? e.message : String(e)))
        }
      })
      const current = combinations(accounts.map(a => ({ ...a, catalog: updated.get(a.key) || a.catalog })), next)
      setEditor(undefined)
      done(warnings.join('；'), uid, current.find(c => c.uid === uid))
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { locked.current = false; setSaving(false) }
  }
  function describe(combo: Combo) {
    return combo.parts.map(p => {
      const account = accounts.find(a => a.key === p.key)!
      return <div key={p.key}><strong>{account.label} · {p.shopIds.length} 家</strong>
        <p>{p.shopIds.map(id => account.catalog.shops.find(s => s.id === id)?.name || id).join('、')}</p></div>
    })
  }
  const total = [...selection.values()].reduce((sum,set) => sum + set.size, 0)
  const remove = editor?.combo?.parts.filter(p => !selection.get(p.key)?.size) || []
  return <>
    <div className="desk-row combos">
      <h3>组合</h3>
      <div className="desk-options">
        {active && <button disabled={busy} onClick={() => choose()}>全部店铺</button>}
        {combos.map(combo => {
          const duplicate = combos.some(other => other.uid !== combo.uid && other.name === combo.name)
          return <div className="combo" key={combo.uid}
            onMouseEnter={e => { e.currentTarget.dataset.edge = String(e.currentTarget.getBoundingClientRect().left + 390 > window.innerWidth) }}>
            <button disabled={busy} aria-pressed={active?.uid === combo.uid} onClick={() => choose(combo)}>
              {combo.name}{duplicate && ' · ' + accounts.find(a => a.key === combo.parts[0].key)?.label}
              {combo.parts.length > 1 && <small> · {combo.parts.length} 账号</small>}{combo.incomplete && '（部分）'}
            </button>
            <button className="combo-remove" disabled={busy || combo.incomplete || !links} aria-label={'删除' + combo.name}
              onClick={() => open(combo,true)}>⊗</button>
            <div className="combo-popup">
              <div>{describe(combo)}</div>
              {combo.incomplete ? <small>部分账号未启用或分组未加载，暂不可编辑</small> :
                <button disabled={busy || !links} onClick={() => open(combo)}>✎ 编辑</button>}
            </div>
          </div>
        })}
        {links ? <button className="add-combo" disabled={busy} onClick={() => open()}>＋ 新建组合</button> : <span role="alert">无法读取本机组合关联</span>}
      </div>
    </div>
    {editor && <dialog className="batch-picking shop-editor" ref={dialog} data-dock-hold aria-label="店铺组合"
      onCancel={e => { e.preventDefault(); if (!saving) setEditor(undefined) }}>
      <div className="batch-head"><h2>{editor.deleting ? '删除' : editor.combo ? '编辑' : '新建'}店铺组合</h2>
        <button disabled={saving} onClick={() => setEditor(undefined)} aria-label="关闭">×</button></div>
      {editor.deleting && editor.combo ? <div className="shop-fields">
        <p>确定从以下账号删除「{name}」分组？店铺和订单会保留。</p>{describe(editor.combo)}
      </div> : <>
        <div className="combo-inputs">
          <input disabled={saving} value={name} onChange={e => setName(e.target.value)} placeholder="组合名称" aria-label="组合名称" maxLength={180}/>
          <input disabled={saving} type="search" value={filter} onChange={e => setFilter(e.target.value)} placeholder="查找店铺或平台" aria-label="查找组合店铺"/>
        </div>
        <div className="shop-fields">
          {accounts.map(({key,label,catalog}) => {
            const selected = selection.get(key) || new Set<string>()
            const missing = [...selected].filter(id => !catalog.shops.some(shop => shop.id === id))
            const shops = [...catalog.shops,...missing.map(id => ({id,name:'未加载店铺 ' + id, platform:''}))]
              .filter(s => [s.name,s.id,s.platform].join(' ').toLowerCase().includes(filter.trim().toLowerCase()))
            const all = shops.every(s => selected.has(s.id))
            return <section key={key}><h3>{label} <small>已选 {selected.size} 家</small>
              <button disabled={saving || !catalog.shopGroups || !shops.length} onClick={() => check(key,shops.map(s => s.id),!all)}>
                {all && shops.length ? '取消全选' : '全选'}{filter && '匹配项'}</button></h3>
              {!catalog.shopGroups ? <p>分组未加载，请刷新后再试</p> : <div className="shop-checks">
                {shops.map(s => <label key={s.id} title={s.platform + ' · ' + s.id}>
                  <input type="checkbox" disabled={saving} checked={selected.has(s.id)} onChange={e => check(key,[s.id],e.target.checked)}/>{s.name}
                </label>)}
                {!shops.length && <small>没有匹配的店铺</small>}
              </div>}
            </section>
          })}
        </div>
        {!!remove.length && <p className="desk-warning">保存后将移除以下账号的分组：{remove.map(p => accounts.find(a => a.key === p.key)?.label).join('、')}</p>}
      </>}
      {error && <p role="alert" className="desk-warning">{error}</p>}
      <div className="batch-foot">
        <span role="status">{saving ? '正在分账号保存…' : '共 ' + total + ' 家店铺' + (editor.deleting ? '' : ' · 各账号独立保存，跨账号关联保存在本机')}</span>
        <button className="toolbar-button" disabled={saving} onClick={() => setEditor(undefined)}>取消</button>
        <button className="primary-button" disabled={saving} onClick={() => void save()}>{editor.deleting ? '确认删除' : '保存组合'}</button>
      </div>
    </dialog>}
  </>
}
