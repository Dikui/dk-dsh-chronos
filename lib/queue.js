/**
 * FIFO job queue with a global concurrency limit, de-duplication by key
 * (an issue is never queued or running twice), and per-group mutexes for
 * work that must not overlap inside one repository (pushing to its base).
 */
export class JobQueue {
  constructor({ concurrency = 1, onError = () => {} } = {}) {
    this.concurrency = concurrency
    this.onError = onError
    this.pending = []
    this.keys = new Set()
    // Keys of the jobs actually executing, not just those counted by `running`.
    this.active = new Set()
    this.running = 0
    this.locks = new Map()
    this.idleWaiters = []
    this.stopped = false
  }

  /** Returns false when the key is already queued or running. */
  push(key, fn) {
    if (this.stopped || this.keys.has(key)) return false
    this.keys.add(key)
    this.pending.push({ key, fn })
    this.#drain()
    return true
  }

  has(key) { return this.keys.has(key) }
  get size() { return this.pending.length + this.running }

  #drain() {
    while (!this.stopped && this.running < this.concurrency && this.pending.length) {
      const job = this.pending.shift()
      this.running++
      this.active.add(job.key)
      Promise.resolve()
        .then(() => job.fn())
        .catch((err) => this.onError(err, job.key))
        .finally(() => {
          this.running--
          this.active.delete(job.key)
          this.keys.delete(job.key)
          this.#drain()
          if (this.size === 0) this.idleWaiters.splice(0).forEach((r) => r())
        })
    }
  }

  onIdle() {
    return this.size === 0 ? Promise.resolve() : new Promise((r) => this.idleWaiters.push(r))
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
