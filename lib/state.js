import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// Phases an issue moves through. `working` is the only one a restart must
// pick up again; the others wait on a comment command.
export const PHASES = ['queued', 'working', 'awaiting-approval', 'needs-decision', 'done', 'failed']

/**
 * JSON file store: one cursor pair per repo plus one record per issue.
 * Writes are synchronous and atomic (write tmp, rename) so a crash never
 * leaves a half-written file.
 */
export class StateStore {
  constructor(dir) {
    this.path = join(dir, 'state.json')
    this.data = { repos: {} }
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8'))
      if (parsed && typeof parsed.repos === 'object') this.data = parsed
    } catch { /* first run */ }
  }

  repo(repo) {
    if (!this.data.repos[repo]) this.data.repos[repo] = { issuesSince: '', commentsSince: '', startedAt: '', issues: {} }
    return this.data.repos[repo]
  }

  getIssue(repo, number) {
    return this.repo(repo).issues[String(number)] || null
  }

  putIssue(repo, number, patch) {
    const r = this.repo(repo)
    const key = String(number)
    r.issues[key] = { ...(r.issues[key] || { number }), ...patch, updatedAt: new Date().toISOString() }
    this.save()
    return r.issues[key]
  }

  setCursor(repo, patch) {
    Object.assign(this.repo(repo), patch)
    this.save()
  }

  /** Records left in `working`/`queued` by a previous process. */
  interrupted() {
    const out = []
    for (const [repo, r] of Object.entries(this.data.repos)) {
      for (const rec of Object.values(r.issues)) {
        if (rec.phase === 'working' || rec.phase === 'queued') out.push({ repo, number: rec.number })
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
