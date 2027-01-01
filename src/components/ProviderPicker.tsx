import { useState } from 'react'
import type { Provider } from '../lib/batchAudit'

type Props = {
  account:string; options:Provider[]; selected:string; busy:boolean; choose:(id:string)=>void
}

export function ProviderPicker({account,options,selected,busy,choose}:Props) {
  const [agent,setAgent] = useState('')
  const [search,setSearch] = useState('')
  const current=options.find(p=>p.id===selected)
  const agents = [...new Set(options.map(item => item.agent || '其他'))]
  const currentAgent = agent || current?.agent || agents[0]
  const matches = options.filter(item => (search.trim() || (item.agent || '其他') === currentAgent) && search.trim().toLowerCase().split(/\s+/)
    .every(word => ((item.agent || '') + ' ' + item.name).toLowerCase().includes(word) || item.id.includes(word)))
  return <div className="provider-picker">
    <input autoFocus type="search" disabled={busy} aria-label={'搜索' + account + '的物流方式'} placeholder="搜索物流名称或授权 ID"
      value={search} onChange={e => setSearch(e.target.value)}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter' && matches.length === 1) choose(matches[0].id)
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('.provider-list button')?.focus()
        }
      }}/>
    <div className="provider-columns">
    {!search.trim() && <div className="agent-list">
      {agents.map(name => <button type="button" key={name} aria-pressed={currentAgent === name}
        onMouseEnter={() => setAgent(name)} onClick={() => setAgent(name)} onFocus={() => setAgent(name)}>{name}<span>▸</span></button>)}
    </div>}
    <div className="provider-list">
      {!matches.length && <p>没有匹配的物流方式</p>}
      {matches.map(item => <button key={item.id} type="button" aria-pressed={selected === item.id}
        disabled={busy} onClick={() => choose(item.id)}
        onKeyDown={e => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
          e.preventDefault()
          const target = e.key === 'ArrowUp' ? e.currentTarget.previousElementSibling : e.currentTarget.nextElementSibling
          if (target instanceof HTMLButtonElement) target.focus()
          else if (e.key === 'ArrowUp') e.currentTarget.closest('.provider-picker')?.querySelector('input')?.focus()
        }}>
        <span>{selected === item.id && '✓ '}{item.name}</span><small>{item.id}</small>
      </button>)}
    </div>
    </div>
  </div>
}
