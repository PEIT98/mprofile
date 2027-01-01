import type { Hit, Filters } from './orderDesk.ts'

export type PackageReport = { failedIds?: string[]; success: number; failed: number; unknown: number; reason: string }
export type PackageAction = 'audit' | 'moveAllocated' | 'setVoided' | 'recovery' | 'applyTracking' | 'reapply'
export const actionLabels = {
  reapply: { title: '批量变更物流单号', verb: '变更', result: '已变更物流单号' },
  audit: { title: '批量审核', verb: '审核', result: '审核通过' },
  applyTracking: { title: '申请运单号', verb: '申请', result: '已提交运单号申请' },
  moveAllocated: { title: '移入待打单', verb: '移入', result: '已移入待打单' },
  setVoided: { title: '批量搁置', verb: '搁置', result: '已搁置' },
  recovery: { title: '批量移除搁置', verb: '移除搁置', result: '已移除搁置' },
}
export type PackagePlan = { action: PackageAction; groups: Map<string, string[]>; count: number; skipped: number }

export function packageActionFor(filters: Filters): PackageAction | undefined {
  if (filters.mode !== 'list') return
  if (filters.state === 'paid') return 'audit'
  if (filters.state === 'approved') return 'applyTracking'
  if (filters.state === 'processed') return 'moveAllocated'
  if (filters.state === 'voided') return 'recovery'
}

export function canRunPackageAction(action: PackageAction, filters: Filters) {
  if (action === 'reapply') return filters.mode === 'list' && ['processed','allocated_has','allocated_out','ship_failed','shipped'].includes(filters.state)
  if (action === 'setVoided') return filters.mode === 'search' || (filters.mode === 'list' && filters.state !== 'voided')
  return action === packageActionFor(filters)
}

export const singleLabels = { audit: '审核', applyTracking: '运单号申请', moveAllocated: '移入待打单' }
export type SingleAction = keyof typeof singleLabels

// A matching row state alone isn't sufficient in search or mixed-status lists.
export function singleActionFor(filters: Filters, row: Hit['row']): SingleAction | undefined {
  const action = packageActionFor(filters)
  if (!row.hasParent || row.removed || row.voided || row.state !== filters.state ||
      !/^[1-9]\d{0,31}$/.test(row.packageId)) return
  if (action === 'audit') return action
  if (action === 'applyTracking') {
    const method = row.shipping?.trim()
    if (method && !['未选物流方式', '未选择物流方式', '请选择物流方式', '-', '--'].includes(method)) return action
  }
  // The processed list is scoped to isOversea=0, defaulting to the success tab.
  if (action === 'moveAllocated' && (filters.applyStatus ?? 'success') === 'success') return action
}

export function singlePackagePlan(filters: Filters, hit: Hit) {
  const action = singleActionFor(filters, hit.row)
  if (!action) return
  const plan = packagePlan(action, filters, [hit], new Set([0]))
  if (plan.count === 1) return { ...plan, action, single: hit.row }
}

export function packagePlan(action: PackageAction, filters: Filters, hits: Hit[], selected: Set<number>): PackagePlan {
  const seen = new Set<string>()
  const groups = new Map<string, string[]>()
  if (canRunPackageAction(action, filters)) {
    hits.forEach(({key,row}, index) => {
      // Search and all-orders can mix active and held packages, regardless of their underlying order state.
      const held = !!row.voided || row.state === 'voided'
      if ((action === 'recovery') !== held) return
      if ((action === 'audit' || action === 'moveAllocated' || action === 'applyTracking' || action === 'reapply') && row.state !== filters.state) return
      if (!selected.has(index) || row.removed || !row.hasParent ||
          !/^[1-9]\d{0,31}$/.test(row.packageId)) return
      const token = key + '/' + row.packageId
      if (seen.has(token)) return
      seen.add(token)
      const ids = groups.get(key) ?? []
      ids.push(row.packageId)
      groups.set(key, ids)
    })
  }
  return { action, groups, count: seen.size, skipped: selected.size - seen.size }
}

export type Provider = { id: string; name: string; agent?: string }
export type ProviderSelection = { options: Provider[]; selected: string; skip: boolean; error?: string }
export type ProviderChange = { authId: string; saveType: '0' | '1'; orderState?: 'paid' | 'approved' }

// An explicit platform status takes precedence over historical submission times.
export function isCommitted(status?: string, submitted?: boolean) {
  const value=status?.trim().toLowerCase()
  return value ? value==='success' : submitted===true
}

// Require an explicit selection from each included profile's own response, even for identical names.
export function providerChanges(plan: PackagePlan, selections: Map<string, ProviderSelection>, saveType: '0' | '1') {
  const changes = new Map<string, ProviderChange>()
  if (plan.action !== 'applyTracking' && plan.action !== 'reapply') return
  for (const key of plan.groups.keys()) {
    const selection = selections.get(key)
    if (selection?.skip) continue
    if (!selection || selection.error || !selection.options.some(option => option.id === selection.selected)) return
    changes.set(key, { authId: selection.selected, saveType })
  }
  return changes.size ? changes : undefined
}

// Only retry failures attributed to a unique package in this account and
// request. Blank success IDs and response order are never identity evidence.
export function retryIds(result:PackageReport,ids:string[],rows:Hit['row'][]) {
  if (!result.failed || !result.failedIds?.length) return []
  const candidates=new Set(ids)
  const failed=new Set<string>()
  for(const value of result.failedIds){
    if(!value) continue
    const matches=rows.filter(r=>candidates.has(r.packageId) && (value===r.number || value===r.packageId))
    if(matches.length===1) failed.add(matches[0].packageId)
  }
  return failed.size<=result.failed ? ids.filter(id=>failed.has(id)) : []
}
