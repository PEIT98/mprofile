import { memo, useEffect, useRef, useState } from 'react'
import type { Hit } from '../lib/orderDesk'
import { contactBatches, contactEntries, contactLabels, editContact, type Entry, type Field, type ContactResult, type ContactWrite } from '../lib/batchContacts'

type Countries = { code: string; label: string }[]
type Props = {
  hits: Hit[]
  title: (key: string) => string
  countries: Countries
  submit: (key: string, state: string, items: ContactWrite[]) => Promise<ContactResult[]>
  applied: (key: string, items: ContactWrite[]) => void
  close: (saved: number) => void
}
const columns: Field[][] = [
  ['contactPerson','phoneNumber','mobile','email'],
  ['companyName','taxNumber'],
  ['country','province','city','district','zip'],
  ['detailAddress','address2','apartmentNumber','shortAddress'],
]
type RowProps = {
  entry: Entry; index: number; account: string; countries: Countries; busy: boolean
  change: (field: Field, value: string, index?: number) => void
  remove: (entry: Entry) => void
}
const ContactRow = memo(function ContactRow({ entry, index, account, countries, busy, change, remove }: RowProps) {
  const [expand, setExpand] = useState(false)
  const { contact, original, number, orderId, issue, error, saved } = entry
  const locked = !!issue || saved || busy
  return <tr data-error={!!error || undefined}>
    <td><b>{number || '无包裹号'}</b><div>{orderId}</div><small>{account}</small>
      {(issue || error) && <p role="alert">{issue || error}</p>}</td>
    {columns.map(column => <td key={column[0]}>{column.map(field => {
      const label = contactLabels[field]
      const value = contact[field]
      const input = {
        'aria-label': (number || orderId) + ' ' + label, value, disabled: locked,
        onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
          change(field, e.currentTarget.value, index),
      }
      return <div className="contact-field" key={field} data-changed={value !== original[field] && !saved || undefined}>
        <span>{label}</span>
        {field === 'country' ? <select {...input} onFocus={() => setExpand(true)} onMouseDown={() => setExpand(true)}>
          {!countries.some(c => c.code === value) && <option value={value}>{value || '请选择'}</option>}
          {countries.filter(c => expand || c.code === value).map(c =>
            <option key={c.code} value={c.code}>{c.label} · {c.code}</option>)}
        </select> : field === 'detailAddress' || field === 'address2'
          ? <textarea {...input} rows={2} autoComplete="off"/>
          : <input {...input} type="text" autoComplete="off"/>}
        <button type="button" className="contact-copy" disabled={locked}
          title={'只将本行的' + label + '填入全部可编辑行'} aria-label={'批量填充' + label}
          onClick={() => change(field, value)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
            <path d="m21 3-7 18-4-7-7-4 18-7ZM10 14 21 3"/>
          </svg>
        </button>
      </div>
    })}</td>)}
    <td>{saved ? <b className="batch-done">已保存</b> :
      <button type="button" disabled={busy} onClick={() => remove(entry)} title="仅移出本次批量编辑">移除</button>}</td>
  </tr>
})

export function BatchContacts({hits, title, countries, submit, applied, close}: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const sending = useRef(false)
  const [entries, setEntries] = useState(() => contactEntries(hits))
  const [busy, setBusy] = useState(false)
  const [clear, setClear] = useState(false)
  const [notice, setNotice] = useState('')
  const [undo, setUndo] = useState<Entry[]>()
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  const saved = entries.filter(e => e.saved).length
  const failed = entries.filter(e => e.error).length
  const { accounts, count, invalid, cleared } = contactBatches(entries)
  const current = useRef(entries)
  current.current = entries
  const [change] = useState(() => (field: Field, value: string, index?: number) => {
    if (sending.current) return
    setClear(false)
    setUndo(index == null ? current.current : undefined)
    setNotice(index == null ? '已填充「' + contactLabels[field] + '」列' : '')
    setEntries(old => editContact(old, field, value, index))
  })
  const [remove] = useState(() => (entry: Entry) => {
    if (sending.current) return
    setClear(false); setNotice(''); setUndo(undefined)
    setEntries(old => old.filter(e => e !== entry))
  })
  function cancel() { if (!sending.current) close(saved) }
  async function save() {
    if (sending.current || !count || invalid) return
    if (cleared && !clear) { setClear(true); return }
    sending.current = true
    setBusy(true); setClear(false); setNotice(''); setUndo(undefined)
    const outcomes = new Map<string, ContactResult>()
    await Promise.all(Array.from(accounts, async ([key, states]) => {
      for (const [state, items] of states) {
        try {
          const result = await submit(key, state, items)
          const byNumber = new Map(result.map(r => [r.number, r]))
          const success: ContactWrite[] = []
          for (const item of items) {
            const r = byNumber.get(item.number)
            if (r?.saved === true) success.push(item)
            outcomes.set(key + '/' + item.id, r ?? { number:item.number, saved:false, message:'未确认，请重新查询核对' })
          }
          if (success.length) applied(key, success)
        } catch (e) {
          for (const item of items) outcomes.set(key + '/' + item.id, {
            number:item.number, saved:false, message: e instanceof Error ? e.message : String(e),
          })
        }
      }
    }))
    const next = entries.map(e => {
      const result = outcomes.get(e.key + '/' + e.id)
      return result ? { ...e, saved:result.saved === true, error:result.saved ? '' : result.message || '未确认，请核对' } : e
    })
    sending.current = false
    setBusy(false); setEntries(next)
    if (!next.some(e => e.issue || e.error)) close(saved + count)
    else setNotice('请核对标记的包裹')
  }
  return <dialog ref={dialog} className="batch-picking batch-contacts" data-dock-hold aria-labelledby="contacts-title"
    onCancel={e => { e.preventDefault(); cancel() }}>
    <div className="batch-head">
      <h2 id="contacts-title">批量修改收件人信息</h2>
      <span>{entries.length} 个包裹 · 小飞机只填充同一列，确定后保存</span>
      <button type="button" aria-label="关闭" disabled={busy} onClick={cancel}>×</button>
    </div>
    <div className="batch-scroll">
      <table>
        <colgroup><col style={{width:'14%'}}/><col style={{width:'21%'}}/><col style={{width:'18%'}}/>
          <col style={{width:'20%'}}/><col/><col style={{width:62}}/></colgroup>
        <thead><tr>{['包裹号','姓名 / 电话 / 手机 / 邮箱','公司 / 税号','国家 / 省州 / 城市 / 区县 / 邮编','地址','操作'].map(t=><th key={t}>{t}</th>)}</tr></thead>
        <tbody>
          {entries.map((e,i) => <ContactRow key={e.key + '/' + e.id + '/' + e.number} entry={e} index={i}
            account={title(e.key)} countries={countries} busy={busy} change={change} remove={remove}/>)}
          {!entries.length && <tr><td colSpan={6}>没有待编辑的包裹</td></tr>}
        </tbody>
      </table>
    </div>
    <div className="batch-foot">
      <div role="status">{busy ? '正在保存…' : clear ? '将清空 ' + cleared + ' 个包裹中原有的字段，请核对。' :
        <>{saved > 0 && '已保存 ' + saved + ' · '}{failed > 0 && '未成功 ' + failed + ' · '}待保存 {count} · {notice || '仅提交有改动的包裹'}</>}
        {invalid && <p role="alert">{invalid}</p>}
      </div>
      {undo && <button onClick={() => {setEntries(undo);setUndo(undefined);setNotice('');setClear(false)}}>撤销填充</button>}
      <button type="button" className="primary-button" disabled={busy || !count || !!invalid} onClick={() => void save()}>
        {busy ? '保存中…' : clear ? '确认清空并保存' : failed ? '重试未保存项' : '确定'}
      </button>
      <button type="button" className="toolbar-button" disabled={busy} onClick={cancel}>{saved ? '关闭' : '取消'}</button>
    </div>
  </dialog>
}
