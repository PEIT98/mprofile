import { ProfileQueue } from './queue.ts'

export const ttl = {
  shops: 12 * 3600_000, providers: 12 * 3600_000, groups: 30 * 60_000,
  sources: 60_000, counts: 60_000, pages: 30_000, customsTemplates: 300_000,
}
export type Scope = keyof typeof ttl
type Entry = { scope: Scope; expires: number; promise: Promise<unknown> }
type Profile = { session: symbol; actions: Set<string>; entries: Map<string, Entry>; timer?: ReturnType<typeof setTimeout> }

// Short-lived memory only. Never put order contents, addresses or authorization data in local storage.
export class OrderRuntime {
  private profiles = new Map<string, Profile>()
  private writes = new ProfileQueue()
  private now: () => number
  constructor(now = Date.now) { this.now = now }

  private profile(key: string) {
    let profile = this.profiles.get(key)
    if (!profile) {
      profile = { session: Symbol(), entries: new Map(), actions: new Set() }
      this.profiles.set(key, profile)
    }
    return profile
  }

  // A single timer per account also releases expired pages if the panel is left idle.
  private prune(profile: Profile) {
    clearTimeout(profile.timer)
    const now = this.now()
    let next = Infinity
    const pages: string[] = []
    for (const [id, entry] of profile.entries) {
      if (entry.expires <= now) { profile.entries.delete(id); continue }
      if (entry.scope === 'pages' && entry.expires !== Infinity) pages.push(id)
      next = Math.min(next, entry.expires)
    }
    for (const id of pages.slice(0, -12)) profile.entries.delete(id)
    if (Number.isFinite(next)) profile.timer = setTimeout(() => this.prune(profile), next - now)
  }

  invalidate(key: string, scopes?: readonly Scope[]) {
    const profile = this.profiles.get(key)
    if (!profile) return
    for (const [id, entry] of profile.entries) {
      if (!scopes || scopes.includes(entry.scope)) profile.entries.delete(id)
    }
    this.prune(profile)
  }

  reset(key: string) {
    this.invalidate(key)
    this.profiles.delete(key)
  }

  session(key: string) { return this.profile(key).session }

  remember(key: string, scope: Scope, query: string, value: unknown) {
    const profile = this.profile(key)
    profile.entries.set(scope + ':' + query, {
      scope, expires: this.now() + ttl[scope], promise: Promise.resolve(value),
    })
    this.prune(profile)
  }

  fresh(key: string, scope: Scope, query = '') {
    const entry = this.profiles.get(key)?.entries.get(scope + ':' + query)
    return !!entry && entry.expires > this.now()
  }

  async read<T>(key: string, scope: Scope, query: string, fetch: () => Promise<T>,
    cacheable: (value: T) => boolean = () => true): Promise<T> {
    const profile = this.profile(key)
    const pending = this.writes.pending(key)
    if (pending) await pending
    if (profile !== this.profiles.get(key)) throw Error('账号状态已改变，请刷新')
    const id = scope + ':' + query
    const entries = profile.entries
    const existing = entries.get(id)
    if (existing && existing.expires > this.now()) {
      entries.delete(id)
      entries.set(id, existing)
      return existing.promise as Promise<T>
    }
    const promise = Promise.resolve().then(fetch).then(value => {
      // A refresh, session change or write may have overtaken the read.
      if (entries.get(id) !== entry) throw Error('数据已变更，请刷新')
      if (cacheable(value)) entry.expires = this.now() + ttl[scope]
      else entries.delete(id)
      this.prune(profile)
      return value
    }).catch(error => {
      if (entries.get(id) === entry) entries.delete(id)
      throw error
    })
    const entry: Entry = { scope, expires: Infinity, promise }
    entries.set(id, entry)
    return promise
  }

  async write<T>(key: string, scopes: readonly Scope[], send: () => Promise<T>, packages: string[] = []): Promise<T> {
    const profile = this.profile(key)
    if (packages.some(id => profile.actions.has(id))) throw Error('包裹正在处理，请勿重复提交')
    for (const id of packages) profile.actions.add(id)
    try {
      return await this.writes.run(key, async () => {
        if (profile !== this.profiles.get(key)) throw Error('账号状态已改变，已取消排队的操作')
        // Never retry an uncertain mutation. Even a timeout can mean the server saved it.
        try { return await send() }
        finally { if (profile === this.profiles.get(key)) this.invalidate(key, scopes) }
      })
    } finally {
      for (const id of packages) profile.actions.delete(id)
    }
  }
}

export const runtime = new OrderRuntime()
