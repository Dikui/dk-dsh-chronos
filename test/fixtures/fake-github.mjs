// In-memory GitHub with just the calls Chronos makes.
export class FakeGitHub {
  constructor({ owner = 'me', ownerType = 'User' } = {}) {
    this.owner = { login: owner, type: ownerType }
    this.issues = new Map()
    this.comments = []
    this.pulls = []
    this.clock = Date.parse('2026-01-01T00:00:00Z')
    this.nextId = 1
  }
  tick() { this.clock += 1000; return new Date(this.clock).toISOString() }
  openIssue(number, { title, body = '', author = 'me', labels = [] }) {
    const at = this.tick()
    this.issues.set(number, { number, title, body, user: { login: author }, labels: labels.map((name) => ({ name })), state: 'open', created_at: at, updated_at: at })
  }
  userComment(number, author, body) {
    const at = this.tick()
    const c = { id: this.nextId++, issue_url: `https://api.github.com/repos/x/y/issues/${number}`, user: { login: author }, body, created_at: at, updated_at: at }
    this.comments.push(c)
    return c
  }
  botComments(number) { return this.comments.filter((c) => c.issue_url.endsWith(`/${number}`) && c.body.includes('<!-- dk-dsh-chronos -->')) }
  labelsOf(number) { return this.issues.get(number).labels.map((l) => l.name) }

  async getRepo() { return { owner: this.owner } }
  async ensureLabel() {}
  async listIssues(repo, since) {
    return [...this.issues.values()].filter((i) => i.state === 'open' && (!since || i.updated_at >= since)).sort((a, b) => a.updated_at.localeCompare(b.updated_at))
  }
  async listRepoComments(repo, since) {
    return this.comments.filter((c) => !since || c.updated_at >= since)
  }
  async getIssue(repo, n) { return this.issues.get(n) }
  async listIssueComments(repo, n) { return this.comments.filter((c) => c.issue_url.endsWith(`/${n}`)) }
  async addComment(repo, n, body) { this.userComment(n, this.owner.login, body); this.issues.get(n).updated_at = this.tick() }
  async addLabels(repo, n, labels) {
    const i = this.issues.get(n)
    for (const name of labels) if (!i.labels.some((l) => l.name === name)) i.labels.push({ name })
  }
  async removeLabel(repo, n, label) { const i = this.issues.get(n); i.labels = i.labels.filter((l) => l.name !== label) }
  async closeIssue(repo, n) { this.issues.get(n).state = 'closed' }
  async findOpenPull(repo, owner, branch) { return this.pulls.find((p) => p.head === branch && p.state === 'open') || null }
  async createPull(repo, { title, head, base, body }) {
    const pr = { number: 100 + this.pulls.length, html_url: `https://github.com/${repo}/pull/${100 + this.pulls.length}`, title, head, base, body, state: 'open' }
    this.pulls.push(pr)
    return pr
  }
  async mergePull(repo, number) { this.pulls.find((p) => p.number === number).state = 'merged' }
}
