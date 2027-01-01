import { useEffect, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { saveLabelPrinter, useLabelPrinter } from '../lib/labelPrinter'

type PrinterList = { names: string[]; defaultName: string | null }

export function LabelPrinterSettings() {
  const selected = useLabelPrinter()
  const [list, setList] = useState<PrinterList>()
  const [busy, setBusy] = useState<'list' | 'paper' | null>(null)
  const [error, setError] = useState('')
  const [paper, setPaper] = useState('')
  const request = useRef(0)

  async function refresh() {
    const id = ++request.current
    setBusy('list'); setError(''); setPaper('')
    try {
      const result = await invoke<PrinterList>('list_label_printers')
      if (id === request.current) setList(result)
    } catch (e) {
      if (id === request.current) { setList(undefined); setError(String(e)) }
    } finally { if (id === request.current) setBusy(null) }
  }
  useEffect(() => {
    if (isTauri()) void refresh()
    return () => { request.current++ }
  }, [])

  const missing = !!selected && !!list && !list.names.includes(selected)
  const noDefault = !selected && list && (!list.defaultName || !list.names.includes(list.defaultName))
  const issue = selected === null ? '无法读取面单打印设置，请检查本机存储。'
    : missing ? '找不到已选打印机，请刷新或重新选择。不会改用其他打印机。'
    : noDefault ? '系统没有可用的默认面单打印机，请选择一台打印机。' : ''

  async function inspect() {
    if (issue || busy) return
    setBusy('paper'); setPaper(''); setError('')
    try { setPaper(await invoke<string>('label_printer_paper', { printerName: selected || null })) }
    catch (e) { setError(String(e)) }
    finally { setBusy(null) }
  }
  return <section className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
    <div className="flex items-center justify-between gap-2">
      <label htmlFor="label-printer" className="font-medium">面单打印机</label>
      <button type="button" className="text-sm text-blue-600 dark:text-blue-400" disabled={!!busy}
        onClick={() => void refresh()}>{busy === 'list' ? '读取中…' : '刷新列表'}</button>
    </div>
    <select id="label-printer" value={selected ?? ''} disabled={!!busy || selected === null}
      title={selected || list?.defaultName || '跟随 Windows 默认打印机'}
      className="mt-3 w-full min-w-0 truncate rounded-md border border-gray-300 bg-white px-2 py-2 text-sm dark:border-gray-600 dark:bg-gray-900"
      onChange={e => {
        setError(''); setPaper('')
        try { saveLabelPrinter(e.currentTarget.value) }
        catch { setError('打印机选择未保存，请检查本机存储。') }
      }}>
      <option value="">跟随 Windows 默认打印机</option>
      {selected && (!list || missing) && <option disabled value={selected}>{selected}{missing ? '（未找到）' : ''}</option>}
      {list?.names.map(name => <option key={name} value={name}>{name}</option>)}
    </select>
    <div className="mt-2 flex items-center justify-between gap-2">
      <span className="min-w-0 break-all text-xs text-gray-500 dark:text-gray-400">
        {selected ? '所有店小秘账号共用，不更改系统默认值。' : '当前默认：' + (list?.defaultName || (list ? '未设置' : '—'))}
      </span>
      <button type="button" className="toolbar-button shrink-0" disabled={!!busy || !!issue || !list}
        title="查看打印驱动的纸张尺寸和分辨率，不打印测试页"
        onClick={() => void inspect()}>{busy === 'paper' ? '读取中…' : '查看纸张'}</button>
    </div>
    {paper && <p role="status" className="mt-2 break-all text-xs leading-5">驱动设置：{paper}</p>}
    {(error || issue) && <p role="alert" className="mt-2 break-all text-xs leading-5 text-red-600 dark:text-red-400">{error || issue}</p>}
  </section>
}
