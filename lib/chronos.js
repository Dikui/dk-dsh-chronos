import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { issueNumberOf, parseCommand } from './commands.js'
import { RESULT_DIR } from './git.js'
import { decide, readResult } from './policy.js'
import { buildPrompt } from './prompt.js'

const LABEL_COLORS = { working: 'fbca04', awaitingApproval: '0e8a16', needsDecision: 'd93f0b', done: 'c5def5', failed: 'b60205', skip: 'ededed' }

/**
 * The watcher. All side effects go through injected deps so the flow can be
 * tested without GitHub, git, or dsh:
 *   github  — GitHub client (lib/github.js)
 *   git     — Git helper (lib/git.js)
 *   state   — StateStore (lib/state.js)
 *   queue   — JobQueue (lib/queue.js)
 *   runSession(opts) / runTests(opts) — lib/session.js
 */
export class Chronos {
  constructor({ config, github, git, state, queue, runSession, runTests, logger = console, now = () => new Date() }) {
    Object.assign(this, { config, github, git, state, queue, runSession, runTests, logger, now })
    this.repoInfo = new Map()
    this.timer = null
    this.stopped = false
    this.polling = null
  }

  // ---------- lifecycle ----------

  async start() {
    for (const repoCfg of this.repos()) {
      if (this.stopped) return
      try { await this.setupRepo(repoCfg) } catch (err) { this.logger.warn(`[chronos] ${repoCfg.repo}: setup failed: ${err.message}`) }
    }
    if (this.stopped) return
    for (const { repo, number } of this.state.interrupted()) {
      const repoCfg = this.repos().find((r) => r.repo === repo)
      if (repoCfg) this.enqueueProcess(repoCfg, number, { resume: true, note: '插件重启前这个任务没有完成，请检查当前进度后继续。' })
    }
    await this.pollAll()
    if (!this.stopped) this.timer = setInterval(() => { this.pollAll().catch(() => {}) }, this.config.pollIntervalSec * 1000)
  }

  stop() {
    this.stopped = true
    clearInterval(this.timer)
    this.timer = null
    this.queue.stop()
    return Promise.all([this.polling, this.queue.onIdle()])
  }

  repos() { return this.config.repos.filter((r) => r.enabled) }

  async setupRepo(repoCfg) {
    const info = await this.github.getRepo(repoCfg.repo)
    this.repoInfo.set(repoCfg.repo, { ownerLogin: info.owner.login, ownerType: info.owner.type })
    for (const [key, name] of Object.entries(this.config.labels)) {
      if (this.stopped) return
      await this.github.ensureLabel(repoCfg.repo, name, LABEL_COLORS[key]).catch(() => {})
    }
  }

  /** Repo creator (a user-owned repo's owner) plus the configured list. */
  isTrusted(repoCfg, login) {
    if (!login) return false
    const lc = login.toLowerCase()
    if (repoCfg.trustedAuthors.some((a) => a.toLowerCase() === lc)) return true
    const info = this.repoInfo.get(repoCfg.repo)
    return !!info && info.ownerType === 'User' && info.ownerLogin.toLowerCase() === lc
  }

  // ---------- polling ----------

  pollAll() {
    if (this.stopped) return Promise.resolve()
    return this.polling ??= this.#pollOnce().finally(() => { this.polling = null })
  }

  async #pollOnce() {
    for (const repoCfg of this.repos()) {
      if (this.stopped) return
      try {
        if (!this.repoInfo.has(repoCfg.repo)) await this.setupRepo(repoCfg)
        if (this.stopped) return
        await this.poll(repoCfg)
      } catch (err) {
        this.logger.warn(`[chronos] ${repoCfg.repo}: poll failed: ${err.message}`)
      }
    }
  }

  async poll(repoCfg) {
    const r = this.state.repo(repoCfg.repo)
    if (!r.startedAt) {
      const nowIso = this.now().toISOString()
      const fresh = this.config.startFrom === 'now'
      this.state.setCursor(repoCfg.repo, { startedAt: nowIso, issuesSince: fresh ? nowIso : '', commentsSince: nowIso })
    }
    await this.pollIssues(repoCfg)
    if (!this.stopped) await this.pollComments(repoCfg)
  }

  wanted(repoCfg, issue) {
    const labels = (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name))
    if (labels.includes(this.config.labels.skip)) return false
    if (repoCfg.excludeLabels.some((l) => labels.includes(l))) return false
    if (repoCfg.includeLabels.length && !repoCfg.includeLabels.some((l) => labels.includes(l))) return false
    return true
  }

  async pollIssues(repoCfg) {
    const r = this.state.repo(repoCfg.repo)
    const issues = await this.github.listIssues(repoCfg.repo, r.issuesSince)
    if (this.stopped) return
    let cursor = r.issuesSince
    for (const issue of issues) {
      if (issue.updated_at > (cursor || '')) cursor = issue.updated_at
      if (this.state.getIssue(repoCfg.repo, issue.number)) continue
      if (this.config.startFrom === 'now' && issue.created_at < r.startedAt) continue
      if (!this.wanted(repoCfg, issue)) continue
      this.state.putIssue(repoCfg.repo, issue.number, { phase: 'queued', author: issue.user && issue.user.login, title: issue.title })
      this.enqueueProcess(repoCfg, issue.number)
    }
    if (cursor !== r.issuesSince) this.state.setCursor(repoCfg.repo, { issuesSince: cursor })
  }

  async pollComments(repoCfg) {
    const r = this.state.repo(repoCfg.repo)
    const comments = await this.github.listRepoComments(repoCfg.repo, r.commentsSince)
    if (this.stopped) return
    let cursor = r.commentsSince
    let held = ''
    for (const c of comments) {
      if (c.updated_at > (cursor || '')) cursor = c.updated_at
      const parsed = parseCommand(c.body, this.config)
      if (!parsed) continue
      const login = c.user && c.user.login
      if (!this.isTrusted(repoCfg, login)) continue
      const number = issueNumberOf(c)
      const rec = this.state.getIssue(repoCfg.repo, number)
      if (rec && (rec.handledComments || []).includes(c.id)) continue
      if (parsed.cmd === 'approve' && (!rec || !['awaiting-approval', 'needs-decision'].includes(rec.phase))) continue
      // A config edit discards pending jobs. Until this command starts, keep
      // it replayable at the inclusive cursor rather than marking it handled.
      this.queue.push(this.key(repoCfg, number), () => {
        const cur = this.state.getIssue(repoCfg.repo, number)
        this.state.putIssue(repoCfg.repo, number, {
          ...(!cur && { phase: 'queued' }), handledComments: [...(cur?.handledComments || []), c.id].slice(-50),
        })
        return parsed.cmd === 'approve' ? this.approve(repoCfg, number, login)
          : this.processIssue(repoCfg, number, { resume: !!cur?.sessionId, note: parsed.note })
      })
      if (!held || c.updated_at < held) held = c.updated_at
    }
    if (held && held < cursor) cursor = held
    if (cursor !== r.commentsSince) this.state.setCursor(repoCfg.repo, { commentsSince: cursor })
  }

  key(repoCfg, number) { return `${repoCfg.repo}#${number}` }

  enqueueProcess(repoCfg, number, opts = {}) {
    return this.queue.push(this.key(repoCfg, number), () => this.processIssue(repoCfg, number, opts))
  }

  // ---------- one issue ----------

  async setPhase(repoCfg, number, phase, patch = {}) {
    this.state.putIssue(repoCfg.repo, number, { ...patch, phase })
    const L = this.config.labels
    const byPhase = { working: L.working, 'awaiting-approval': L.awaitingApproval, 'needs-decision': L.needsDecision, done: L.done, failed: L.failed }
    const want = byPhase[phase]
    for (const label of Object.values(byPhase)) {
      if (label !== want) await this.github.removeLabel(repoCfg.repo, number, label).catch(() => {})
    }
    if (want) await this.github.addLabels(repoCfg.repo, number, [want]).catch(() => {})
  }

  comment(repoCfg, number, body) {
    return this.github.addComment(repoCfg.repo, number, `${body}\n\n${this.config.botMarker}`)
  }

  async processIssue(repoCfg, number, { resume = false, note = '' } = {}) {
    const issue = await this.github.getIssue(repoCfg.repo, number)
    if (!issue || issue.state !== 'open' || issue.pull_request) {
      this.state.putIssue(repoCfg.repo, number, { phase: 'done', note: 'issue closed or not an issue' })
      return
    }
    const rec = this.state.getIssue(repoCfg.repo, number) || {}
    const author = issue.user && issue.user.login
    const trusted = this.isTrusted(repoCfg, author)
    await this.setPhase(repoCfg, number, 'working', { author, trusted, title: issue.title, error: '' })
    try {
      const comments = await this.github.listIssueComments(repoCfg.repo, number)
      const wt = await this.git.prepareWorktree(repoCfg, number, this.config.worktreeRoot)
      const resultPath = join(wt.dir, RESULT_DIR, 'result.json')
      rmSync(resultPath, { force: true })
      const sessionId = resume && wt.reused ? rec.sessionId || '' : ''
      const prompt = buildPrompt({
        repoCfg, issue, comments, branch: wt.branch, base: wt.base, resultPath,
        note, resumed: !!sessionId, botMarker: this.config.botMarker,
      })
      this.state.putIssue(repoCfg.repo, number, { worktree: wt.dir, branch: wt.branch })
      const logFile = join(this.config.storageDir, 'logs', `${repoCfg.owner}__${repoCfg.name}`, `issue-${number}.ndjson`)
      const run = await this.runSession({
        dshCommand: this.config.dshCommand,
        profile: repoCfg.sessionProfile,
        permissionMode: repoCfg.permissionMode,
        addDirs: [wt.commonDir],
        sessionId,
        cwd: wt.dir,
        prompt,
        logFile,
        // Saved as soon as seen so a restart mid-run can resume this session.
        onSessionId: (id) => this.state.putIssue(repoCfg.repo, number, { sessionId: id }),
      })
      this.state.putIssue(repoCfg.repo, number, { sessionId: run.sessionId || sessionId, exitCode: run.code })

      const { result, error } = readResult(resultPath)
      const commitsAhead = await this.git.commitsAhead(wt.dir, wt.base)
      const dirty = await this.git.dirtyFiles(wt.dir)
      let verify = null
      if (repoCfg.testCommand && commitsAhead > 0) verify = await this.runTests({ command: repoCfg.testCommand, cwd: wt.dir })
      const sessionError = run.code !== 0 ? `会话退出码 ${run.code}` : ''
      const decision = decide({
        result, error: error || sessionError, verify, commitsAhead, dirty, trusted, mergeMode: repoCfg.mergeMode,
      })
      this.state.putIssue(repoCfg.repo, number, { decision: decision.action, reasons: decision.reasons, result: result || null })
      await this.act(repoCfg, number, { wt, result, decision, verify, sessionId: run.sessionId || sessionId, commitsAhead })
    } catch (err) {
      this.logger.error(`[chronos] ${repoCfg.repo}#${number}: ${err.stack || err.message}`)
      await this.setPhase(repoCfg, number, 'failed', { error: String(err.message || err) })
      await this.comment(repoCfg, number, `处理失败：\n\n\`\`\`\n${String(err.message || err).slice(0, 2000)}\n\`\`\`\n\n回复 \`${this.config.retryCommand}\` 重试。`).catch(() => {})
    }
  }

  footer(sessionId) {
    return sessionId ? `\n\n<sub>dsh 会话：\`${sessionId}\`</sub>` : ''
  }

  async act(repoCfg, number, { wt, result, decision, verify, sessionId, commitsAhead }) {
    const summary = result && result.summary ? result.summary : '（会话没有给出分析结果）'
    const verifyLine = verify ? `\n\n插件复跑 \`${repoCfg.testCommand}\`：${verify.ok ? '通过' : '失败'}` : ''
    const verifyTail = verify && !verify.ok ? `\n\n<details><summary>测试输出</summary>\n\n\`\`\`\n${verify.tail}\n\`\`\`\n</details>` : ''

    if (decision.action === 'merge') {
      const merged = await this.merge(repoCfg, number, wt)
      if (merged.ok) {
        await this.comment(repoCfg, number, `${summary}${verifyLine}\n\n已合入 \`${repoCfg.baseBranch}\`（${merged.how}）。${this.footer(sessionId)}`)
        await this.finish(repoCfg, number, wt)
        return
      }
      decision = { action: 'needs-decision', reasons: [merged.reason] }
    }

    if (commitsAhead > 0) await this.git.pushBranch(wt.dir, repoCfg.remote, wt.branch)
    let prLine = ''
    if (repoCfg.mergeMode === 'pr' && commitsAhead > 0) {
      const pr = await this.ensurePull(repoCfg, number, wt, result)
      prLine = `\n\nPR：${pr.html_url}`
    }
    const branchLine = commitsAhead > 0 ? `\n\n修复分支：\`${wt.branch}\`${prLine}` : ''
    const reasons = decision.reasons.map((x) => `- ${x}`).join('\n')

    if (decision.action === 'await-approval') {
      await this.comment(repoCfg, number, `${summary}${verifyLine}${branchLine}\n\n等待审批：${decision.reasons.join('；')}。\n仓库维护者回复 \`${this.config.approveCommand}\` 即合入 \`${repoCfg.baseBranch}\`，回复 \`${this.config.retryCommand} 说明\` 让会话按说明继续修改。${this.footer(sessionId)}`)
      await this.setPhase(repoCfg, number, 'awaiting-approval')
      return
    }

    const decisionLine = result && result.needsDecision && result.decisionReason ? `\n\n**需要确认：** ${result.decisionReason}` : ''
    await this.comment(repoCfg, number, `${summary}${decisionLine}${verifyLine}${verifyTail}${branchLine}\n\n未自动合入，原因：\n${reasons}\n\n回复 \`${this.config.retryCommand} 你的决定或补充\` 让会话继续；${commitsAhead > 0 ? `确认现有修复可用时回复 \`${this.config.approveCommand}\` 合入。` : ''}${this.footer(sessionId)}`)
    await this.setPhase(repoCfg, number, 'needs-decision')
  }

  async ensurePull(repoCfg, number, wt, result) {
    const existing = await this.github.findOpenPull(repoCfg.repo, repoCfg.owner, wt.branch).catch(() => null)
    if (existing) return existing
    const issue = this.state.getIssue(repoCfg.repo, number)
    return this.github.createPull(repoCfg.repo, {
      title: `Fix #${number}: ${issue.title || ''}`.slice(0, 250),
      head: wt.branch,
      base: repoCfg.baseBranch,
      body: `${(result && result.summary) || ''}\n\nCloses #${number}\n\n${this.config.botMarker}`,
    })
  }

  /**
   * Lands the fix branch on the base, one push per repo at a time. `direct`
   * rebases and pushes; `pr`/`branch` open or reuse a PR and merge it.
   */
  merge(repoCfg, number, wt) {
    return this.queue.withLock(`merge:${repoCfg.repo}`, async () => {
      if (repoCfg.mergeMode !== 'direct') {
        await this.git.pushBranch(wt.dir, repoCfg.remote, wt.branch)
        const pr = await this.ensurePull(repoCfg, number, wt, this.state.getIssue(repoCfg.repo, number).result)
        try {
          await this.github.mergePull(repoCfg.repo, pr.number)
        } catch (err) {
          return { ok: false, reason: `PR 合并失败：${err.message}` }
        }
        return { ok: true, how: `PR ${pr.html_url}` }
      }
      for (let attempt = 1; attempt <= 3; attempt++) {
        const before = await this.git.head(wt.dir)
        if (!(await this.git.rebaseOnBase(wt.dir, repoCfg))) {
          return { ok: false, reason: `变基到 ${repoCfg.remote}/${repoCfg.baseBranch} 时有冲突` }
        }
        if (repoCfg.testCommand && (await this.git.head(wt.dir)) !== before) {
          const v = await this.runTests({ command: repoCfg.testCommand, cwd: wt.dir })
          if (!v.ok) return { ok: false, reason: '变基到最新基线后测试失败' }
        }
        const pushed = await this.git.pushToBase(wt.dir, repoCfg.remote, repoCfg.baseBranch)
        if (pushed.ok) {
          await this.git.deleteRemoteBranch(wt.dir, repoCfg.remote, wt.branch)
          return { ok: true, how: '直接推送' }
        }
        this.logger.warn(`[chronos] ${repoCfg.repo}#${number}: push attempt ${attempt} rejected: ${pushed.out}`)
      }
      return { ok: false, reason: `推送到 ${repoCfg.baseBranch} 连续被拒绝` }
    })
  }

  async finish(repoCfg, number, wt) {
    await this.setPhase(repoCfg, number, 'done')
    if (repoCfg.closeOnMerge) await this.github.closeIssue(repoCfg.repo, number).catch(() => {})
    await this.git.removeWorktree(repoCfg.path, wt.dir, wt.branch)
  }

  async approve(repoCfg, number, login) {
    const rec = this.state.getIssue(repoCfg.repo, number)
    if (!rec || !rec.worktree) return
    const wt = { dir: rec.worktree, branch: rec.branch, base: `${repoCfg.remote}/${repoCfg.baseBranch}` }
    try {
      if (!(await this.git.commitsAhead(wt.dir, wt.base))) {
        await this.comment(repoCfg, number, `@${login} 修复分支上没有新提交，无法合入。`)
        return
      }
      const merged = await this.merge(repoCfg, number, wt)
      if (!merged.ok) {
        await this.comment(repoCfg, number, `@${login} 合入失败：${merged.reason}。回复 \`${this.config.retryCommand} 说明\` 让会话处理。`)
        await this.setPhase(repoCfg, number, 'needs-decision')
        return
      }
      await this.comment(repoCfg, number, `@${login} 已审批，已合入 \`${repoCfg.baseBranch}\`（${merged.how}）。`)
      await this.finish(repoCfg, number, wt)
    } catch (err) {
      this.logger.error(`[chronos] ${repoCfg.repo}#${number} approve: ${err.stack || err.message}`)
      await this.setPhase(repoCfg, number, 'failed', { error: String(err.message || err) })
      await this.comment(repoCfg, number, `合入时出错：${String(err.message || err).slice(0, 1000)}`).catch(() => {})
    }
  }
}
