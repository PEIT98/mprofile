// A failed operation must not block later independent work in the same profile.
export class ProfileQueue {
  private tails = new Map<string, Promise<void>>()

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const result = (this.tails.get(key) ?? Promise.resolve()).then(task)
    const tail = result.then(() => {}, () => {})
    this.tails.set(key, tail)
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key)
    })
    return result
  }

  pending(key: string) { return this.tails.get(key) }
}

// One worker per account, at most three active accounts for a batch.
// Await in-flight workers even if an unexpected callback throws.
export async function forAccounts<T>(groups: Map<string, T>, work: (key: string, value: T) => Promise<void>) {
  const entries = groups.entries()
  async function worker() {
    for (let item = entries.next(); !item.done; item = entries.next()) {
      await work(...item.value)
    }
  }
  const results = await Promise.allSettled(Array.from({ length: Math.min(groups.size, 3) }, worker))
  const error = results.find(r => r.status === 'rejected')
  if (error) throw error.reason
}

export async function runSeries<T>(
  groups: Map<string, T[]>, work: (key: string, item: T) => Promise<void>, stopped: () => boolean,
  wait = () => new Promise<void>(resolve => setTimeout(resolve, 500)),
  needsGap: (previous: T, current: T) => boolean = () => true,
) {
  await forAccounts(groups, async (key, items) => {
    for (const [i, item] of items.entries()) {
      if (stopped()) break
      if (i && needsGap(items[i-1], item)) await wait()
      if (stopped()) break
      await work(key, item)
    }
  })
}
