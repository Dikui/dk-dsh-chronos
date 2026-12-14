import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// Execution phases and remote merge evidence are independent: `done` alone
// is never proof that a fix was merged.
export const PHASES = ['queued', 'working', 'awaiting-approval', 'needs-decision', 'done', 'failed']

/**
 * JSON file store: one issue cursor per repo plus one record per issue.
 * Writes are synchronous and atomic (write tmp, rename) so a crash never
 * leaves a half-written file.
 */
export class StateStore {
  constructor(dir) {
    this.path = join(dir, 'state.json')
    this.data = { repos: {} }
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8'))
      if (!parsed?.repos || typeof parsed.repos !== 'object' || Array.isArray(parsed.repos)) throw new Error('Invalid Chronos state.')
      this.data = parsed
    } catch (err) { if (err.code !== 'ENOENT') throw err }
  }

  repo(repo) {
    if (!this.data.repos[repo]) this.data.repos[repo] = { issuesSince: '', startedAt: '', issues: {} }
    return this.data.repos[repo]
  }

  getIssue(repo, number) {
    return this.repo(repo).issues[String(number)] || null
  }

  putIssue(repo, number, patch) {
    const r = this.repo(repo)
    const key = String(number)
    const previous = r.issues[key]
    r.issues[key] = { ...(previous || { number }), ...patch, updatedAt: new Date().toISOString() }
    try { this.save() } catch (err) {
      if (previous) r.issues[key] = previous
      else delete r.issues[key]
      throw err
    }
    return r.issues[key]
  }

  setCursor(repo, patch) {
    Object.assign(this.repo(repo), patch)
    this.save()
  }

  putVerificationHealth(repo, health) {
    const row=this.repo(repo), previous=row.verificationHealth
    row.verificationHealth=health
    try { this.save() } catch (err) { row.verificationHealth=previous; throw err }
  }

  /**
   * Read-only view of one repo's issue records, newest update first. It never
   * materializes a repo entry or writes the file, so a status reader cannot
   * disturb the watcher it is observing.
   */
  records(repo) {
    const issues = this.data.repos[repo]?.issues
    if (!issues || typeof issues !== 'object' || Array.isArray(issues)) return []
    return Object.values(issues)
      .filter(rec => rec && typeof rec === 'object' && Number.isSafeInteger(rec.number))
      .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || b.number - a.number)
  }

  // Even archived/disabled records participate in uniqueness: never guess which issue owns an old chat.
  sessionRecords(id) {
    const out = []
    for (const [repo, group] of Object.entries(this.data.repos)) for (const rec of Object.values(group?.issues ?? {})) {
      if (rec?.sessionId === id) out.push({ repo, rec })
    }
    return out
  }

  /** Interrupted sessions, uncertain remote outcomes and durable receipts needing cleanup. */
  interrupted() {
    const out = []
    for (const [repo, r] of Object.entries(this.data.repos)) {
      for (const rec of Object.values(r.issues)) {
        // New issues waiting for a binding are retried by intake, not resumed as an executor's job.
        if (rec.mergeIntent || (rec.mergeReceipt && rec.finishPending) || rec.phase === 'working' || (rec.phase === 'queued' && !rec.dispatchWait)) out.push({ repo, number: rec.number })
      }
    }
    return out
  }

  save() {
    mkdirSync(dirname(this.path), { recursive: true })
    const tmp = this.path + '.tmp'
    writeFileSync(tmp, JSON.stringify(this.data, null, 2))
    renameSync(tmp, this.path)
  }
}
