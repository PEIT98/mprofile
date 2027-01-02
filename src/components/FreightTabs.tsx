export function FreightTabs({current,select}:{current:string;select:(page:'freight'|'calculator')=>void}){
  return <>
    <button aria-pressed={current==='freight'} onClick={()=>select('freight')}>
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
        <path d="M2 5h12v12H8m-5 0H2V5m12 4h5l3 4v4h-2m-6 0h2"/><circle cx="6" cy="17" r="2"/><circle cx="18" cy="17" r="2"/>
      </svg>运费管理
    </button>
    <button aria-pressed={current==='calculator'} onClick={()=>select('calculator')}>
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <rect x="4" y="2" width="16" height="20" rx="3"/><path d="M8 7h8M8 11h.1m3.9 0h.1m3.9 0h.1M8 15h.1m3.9 0h.1M16 15v3M8 18h.1m3.9 0h.1"/>
      </svg>报价计算
    </button>
  </>
}
