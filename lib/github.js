import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** Token from config, then GITHUB_TOKEN / GH_TOKEN, then the `gh` CLI login. */
export async function resolveToken(configured, { exec = run } = {}) {
  if (configured) return configured
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN
  try {
    const { stdout } = await exec('gh', ['auth', 'token'], { timeout: 10000 })
    const t = stdout.trim()
    if (t) return t
  } catch { /* fall through */ }
  throw new Error('No GitHub token: set githubToken, GITHUB_TOKEN, or run `gh auth login`')
}

export class GitHub {
  constructor({ token, apiUrl = 'https://api.github.com', fetch = globalThis.fetch, timeoutMs = 15000 }) {
    this.token = token
    this.apiUrl = apiUrl.replace(/\/$/, '')
    this.fetch = fetch
    // A wedged connection must not hold the watcher's first poll hostage for
    // minutes: every request gets a hard deadline.
    this.timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0
  }

  async request(method, path, body, { allow = [] } = {}) {
    let res
    try {
      res = await this.fetch(this.apiUrl + path, {
        method,
        ...(this.timeoutMs ? { signal: AbortSignal.timeout(this.timeoutMs) } : {}),
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${this.token}`,
          'x-github-api-version': '2022-11-28',
          'user-agent': 'dk-dsh-chronos',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      })
    } catch (err) {
      throw Object.assign(new Error('GitHub API network request failed.', { cause: err }), { code: 'CHRONOS_GITHUB_NETWORK_UNAVAILABLE' })
    }
    if (!res.ok && !allow.includes(res.status)) {
      const text = await res.text().catch(() => '')
      throw Object.assign(new Error(`GitHub ${method} ${path} -> ${res.status} ${text.slice(0, 300)}`), {
        githubStatus: res.status,
        ...(res.status >= 500 && res.status < 600 && { code: 'CHRONOS_GITHUB_NETWORK_UNAVAILABLE' }),
      })
    }
    if (res.status === 204) return null
    const text = await res.text()
    return text ? JSON.parse(text) : null
  }

  /** Follows page numbers until a short page; good enough for polling windows. */
  async paginate(path, perPage = 100, maxPages = 10) {
    const out = []
    for (let page = 1; page <= maxPages; page++) {
      const sep = path.includes('?') ? '&' : '?'
      const rows = await this.request('GET', `${path}${sep}per_page=${perPage}&page=${page}`)
      if (!Array.isArray(rows)) break
      out.push(...rows)
      if (rows.length < perPage) break
    }
    return out
  }

  getRepo(repo) { return this.request('GET', `/repos/${repo}`) }

  /** Backfill open issues only; incremental reads also see remote closures. */
  async listIssues(repo, since) {
    const q = `state=${since ? 'all' : 'open'}&sort=updated&direction=asc${since ? `&since=${encodeURIComponent(since)}` : ''}`
    // A capped prefix may contain only PRs (or updates at a single timestamp),
    // preventing the issue cursor from ever reaching the first new report.
    const rows = await this.paginate(`/repos/${repo}/issues?${q}`, 100, Infinity)
    return rows.filter((i) => !i.pull_request)
  }

  getIssue(repo, number) { return this.request('GET', `/repos/${repo}/issues/${number}`) }
  listIssueComments(repo, number) { return this.paginate(`/repos/${repo}/issues/${number}/comments`, 100, Infinity) }
  addComment(repo, number, body) { return this.request('POST', `/repos/${repo}/issues/${number}/comments`, { body }) }
  addLabels(repo, number, labels) { return this.request('POST', `/repos/${repo}/issues/${number}/labels`, { labels }) }
  removeLabel(repo, number, label) {
    return this.request('DELETE', `/repos/${repo}/issues/${number}/labels/${encodeURIComponent(label)}`, null, { allow: [404] })
  }
  closeIssue(repo, number) { return this.request('PATCH', `/repos/${repo}/issues/${number}`, { state: 'closed', state_reason: 'completed' }) }
  ensureLabel(repo, name, color = 'ededed') {
    return this.request('POST', `/repos/${repo}/labels`, { name, color }, { allow: [422] })
  }
  createPull(repo, { title, head, base, body }) {
    return this.request('POST', `/repos/${repo}/pulls`, { title, head, base, body })
  }
  findOpenPull(repo, owner, branch) {
    return this.request('GET', `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`)
      .then((rows) => (Array.isArray(rows) && rows[0]) || null)
  }
  getPull(repo, number) { return this.request('GET', `/repos/${repo}/pulls/${number}`) }

  async checkRuns(repo, sha) {
    if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Invalid CI commit.')
    const rows = []
    for (let page = 1; page <= 10; page++) {
      const body = await this.request('GET', `/repos/${repo}/commits/${sha}/check-runs?filter=latest&per_page=100&page=${page}`)
      if (!Array.isArray(body?.check_runs) || !Number.isSafeInteger(body.total_count) || body.total_count < 0 || body.total_count > 1000) break
      rows.push(...body.check_runs)
      if (rows.length === body.total_count && new Set(rows.map(r=>r.id)).size === rows.length) return rows
      if (body.check_runs.length < 100) break
    }
    throw new Error('Incomplete CI response.')
  }

  mergePull(repo, number, sha) {
    if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Reviewed PR head SHA is required.')
    return this.request('PUT', `/repos/${repo}/pulls/${number}/merge`, { merge_method: 'merge', sha })
  }
}
