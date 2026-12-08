/**
 * At most one job runs per repository. An ineligible job may wait for an
 * external solver; its snapshot/reconciliation jobs must still be able to run.
 */
export class JobQueue {
  constructor({ onError = () => {} } = {}) {
    this.onError = onError
    this.pending = []
    this.keys = new Set()
    this.active = new Set()
    this.activeRepos = new Set()
    this.locks = new Map()
    this.idleWaiters = []
    this.stopped = false
  }

  /** Returns false when the issue is already queued or running. */
  push(key, fn, ready = () => true) {
    if (this.stopped || this.keys.has(key)) return false
    this.keys.add(key)
    this.pending.push({ key, repo: key.split('#', 1)[0].toLowerCase(), fn, ready })
    this.drain()
    return true
  }

  has(key) { return this.keys.has(key) }
  repoActive(repo) { return this.activeRepos.has(repo.toLowerCase()) }
  get size() { return this.pending.length + this.active.size }

  drain() {
    for (let i = 0; !this.stopped && i < this.pending.length;) {
      const job = this.pending[i]
      if (this.activeRepos.has(job.repo) || !job.ready()) { i++; continue }
      this.pending.splice(i, 1)
      this.activeRepos.add(job.repo)
      this.active.add(job.key)
      Promise.resolve()
        .then(job.fn)
        .catch((err) => this.onError(err, job.key))
        .finally(() => {
          this.activeRepos.delete(job.repo)
          this.active.delete(job.key)
          this.keys.delete(job.key)
          this.drain()
        })
    }
    if (!this.active.size) this.idleWaiters.splice(0).forEach((r) => r())
  }

  // Work waiting for an external solver is not an in-flight watcher job.
  onIdle() {
    return !this.active.size ? Promise.resolve() : new Promise((r) => this.idleWaiters.push(r))
  }

  /** Runs fn while holding the named lock; callers on the same name wait in order. */
  async withLock(name, fn) {
    const prev = this.locks.get(name) || Promise.resolve()
    let release
    const mine = new Promise((r) => { release = r })
    const chain = prev.then(() => mine)
    this.locks.set(name, chain)
    await prev
    try {
      return await fn()
    } finally {
      release()
      if (this.locks.get(name) === chain) this.locks.delete(name)
    }
  }

  stop() {
    this.stopped = true
    for (const job of this.pending) this.keys.delete(job.key)
    this.pending = []
  }
}
