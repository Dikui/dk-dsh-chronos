import { approveCandidate, assertLocalPullReady, sensitiveChange, deliver, pollDeliveries } from './solver-delivery.js'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { issueNumberOf, parseCommand } from './commands.js'
import { fixBranch, RESULT_DIR } from './git.js'
import { clearResult, decide, readResult } from './policy.js'
import { buildPrompt } from './prompt.js'
import { invokeSolver as cliSolver } from './pstack-cli.js'
import { createPstackHostBackend } from './pstack-host-backend.js'
import { canRedispatch, gitReadWait, IssueDispatchUnavailable, matchesSolverPolicy, newIssueBinding, processSolver, recoverableHold, recoveryEndpointReady, solverRetryHead } from './pstack-dispatch.js'
import { newIssueMode } from './config.js'
import { captureInstruction, applyInstruction, recoverInstruction } from './instruction.js'
import { publicModelError } from './model-runtime.js'
import { remoteTips } from './remote-candidate.js'
import { ReviewError, reviewError, conflict, safeFailure, remoteErrors, remoteError, fullSha } from './review-error.js'
// Older saved remote approvals and new conversational instructions both carry two pinned revisions.
const pinnedIntent = intent => !!(intent?.instruction || intent?.remoteCandidate || intent?.solverPinned)
const solverApprovalPins = rec => ({headSha:rec.review?.headSha,baseSha:rec.review?.baseSha,
  stage:rec.solverPublishHold === rec.solverTask?.runId && rec.solverPublishGrant !== rec.solverTask?.runId ? 'publish' : 'merge'})
const publishedHead = rec => rec.publishedSha ?? rec.review?.publishedSha ?? ''
const reviewPhases = ['awaiting-approval', 'needs-decision']
const localReviewGuide = '请在本机 Chronos 中查看该议题并提交审核决定。GitHub 评论不能代为审批。'

// A fresh execution failure may be retried from the issue, but a failed review,
// a previous owner's decision, or uncertain delivery must stay in local hands.
function canRetryFromComment(rec) {
  if (rec?.phase !== 'failed' || rec.attempt !== 1 || !rec.revision || rec.reviewRequested || rec.instructionPending ||
      rec.review || rec.mergeVerification || rec.mergeIntent || rec.mergeReceipt || publishedHead(rec)) return false
  if (rec.solver !== 'pstack') return !rec.solverTask && !rec.solverSnapshot && rec.sessionBackend !== 'pstack'
  const snap = rec.solverSnapshot
  return !rec.solverCancel && !rec.solverQuarantined && !rec.solverPublishing && !rec.solverPublishHold && !rec.solverPublishGrant &&
    snap?.state === 'finished' && snap.runId === rec.revision && rec.solverTask?.runId === rec.revision &&
    snap.result?.status === 'failed' && snap.result.retryable === true &&
    ['model_unavailable','session_unavailable','worker_lost','deadline'].includes(snap.result.code)
}

const LABEL_COLORS = { working: 'fbca04', awaitingApproval: '0e8a16', needsDecision: 'd93f0b', done: 'c5def5', failed: 'b60205', blocked: '9e6a03', skip: 'ededed' }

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
  constructor({ config, profileContext, github, git, state, queue, runSession, runTests, preflightResume, isSessionWorking, pstackHostSession, invokeSolver = cliSolver, logger = console, now = () => new Date() }) {
    Object.assign(this, { config, profileContext, github, git, state, queue, runSession, runTests, preflightResume, isSessionWorking, pstackHostSession, invokeSolver, logger, now })
    this.pstackHostBackend = pstackHostSession && createPstackHostBackend(pstackHostSession, () => this.now().getTime())
    this.repoInfo = new Map()
    this.pendingReviews = new Map()
    this.timer = null
    this.solverTimer = null
    this.stopped = false
    this.polling = null
    // Read-only lifecycle facts for the management status view.
    this.startedAt = null
    this.lastPollAt = null
    this.pollErrors = new Map()
  }

  // ---------- lifecycle ----------

  async start() {
    for (const repoCfg of this.repos()) {
      if (this.stopped) return
      try { await this.setupRepo(repoCfg) } catch (err) { this.logger.warn(`[chronos] ${repoCfg.repo}: setup failed: ${err.message}`) }
    }
    if (this.stopped) return
    this.startedAt = this.now().toISOString()
    for (const { repo, number } of this.state.interrupted()) {
      const repoCfg = this.repos().find((r) => r.repo === repo)
      if (repoCfg) {
        const rec = this.state.getIssue(repo, number)
        if (rec.mergeIntent || rec.mergeReceipt) this.queue.push(this.key(repoCfg, number), () => this.reconcile(repoCfg, number))
        else if (rec.instructionPending) {
          // This authority belonged to a single live turn. Do not replay it or enter ordinary fix policy.
          const reason = '上轮审批意见执行中断；未重放，请核对当前工作后发送新意见。'
          await recoverInstruction(this, repoCfg, rec, reason)
        } else this.enqueueProcess(repoCfg, number, { resume: true, note: rec.retryNote ?? '插件重启前这个任务没有完成，请检查当前进度后继续。' })
      }
    }
    await this.pollAll()
    if (!this.stopped) {
      this.timer = setInterval(() => { this.pollAll().catch(() => {}) }, this.config.pollIntervalSec * 1000)
      if (this.repos().some(r => newIssueMode(this.config,r) !== 'legacy' || this.state.records(r.repo).some(i => i.solver === 'pstack' && ['working','queued'].includes(i.phase)))) this.solverTimer = setInterval(() => {
        for (const r of this.repos()) this.pollSolverRounds(r)
      }, 3000)
    }
  }

  stop() {
    this.stopped = true
    clearInterval(this.timer)
    clearInterval(this.solverTimer) // legacy CLI rounds continue independently
    const hostStopped = this.pstackHostBackend?.stop()
    this.timer = null
    this.queue.stop()
    for (const reject of this.pendingReviews.values()) reject(reviewError(503, 'Watcher stopped before the action started.'))
    this.pendingReviews.clear()
    return Promise.all([this.polling, this.queue.onIdle(), hostStopped])
  }

  repos() { return this.config.repos.filter((r) => r.enabled) }

  async ensureGlobalEndpoint(config, repo, options) {
    const { ensureGlobalEndpoint } = await import('./global-pstack.js')
    return ensureGlobalEndpoint(config, repo, { ...options, profileContext:this.profileContext })
  }

  get supportsPinnedSolverApproval() { return typeof this.approveSolver === 'function' }

  async setupRepo(repoCfg) {
    const info = await this.github.getRepo(repoCfg.repo)
    this.repoInfo.set(repoCfg.repo, { ownerLogin: info.owner.login, ownerType: info.owner.type,
      urls: [info.clone_url, info.ssh_url].filter(Boolean),
    })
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
        this.pollErrors.delete(repoCfg.repo)
      } catch (err) {
        this.pollErrors.set(repoCfg.repo, err?.message || 'poll failed')
        this.logger.warn(`[chronos] ${repoCfg.repo}: poll failed: ${err.message}`)
      }
    }
    if (!this.stopped) this.lastPollAt = this.now().toISOString()
  }

  pollSolverRounds(repoCfg) {
    for (const rec of Object.values(this.state.repo(repoCfg.repo).issues)) {
      if (rec.solver === 'pstack' && ['working','queued'].includes(rec.phase) && !rec.dispatchWait && !rec.mergeIntent && !rec.mergeReceipt && !rec.solverQuarantined) this.enqueueProcess(repoCfg, rec.number)
    }
  }

  async poll(repoCfg) {
    const r = this.state.repo(repoCfg.repo)
    if (!r.startedAt) {
      const nowIso = this.now().toISOString()
      const fresh = this.config.startFrom === 'now'
      this.state.setCursor(repoCfg.repo, { startedAt: nowIso, issuesSince: fresh ? nowIso : '', commentsSince: nowIso })
    }
    // Observe uncertain remote outcomes without resending a merge or requiring a plugin restart.
    for (const rec of Object.values(r.issues)) if (!this.stopped && pinnedIntent(rec.mergeIntent) && !rec.mergeReceipt) {
      this.queue.push(this.key(repoCfg, rec.number), () => this.reconcile(repoCfg, rec.number))
    }
    this.pollSolverRounds(repoCfg)
    if (!this.stopped) await this.pollSolverDeliveries(repoCfg) // scans persisted records, not today's intake mode
    // Preserve the issue cursor on failed intake without starving safe retries or cancellations.
    let intakeError
    try { await this.pollIssues(repoCfg) } catch (error) { intakeError = error }
    if (!this.stopped) await this.pollComments(repoCfg)
    if (intakeError) throw intakeError
  }

  wanted(repoCfg, issue) {
    const labels = (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name))
    if (labels.includes(this.config.labels.skip)) return false
    if (repoCfg.excludeLabels.some((l) => labels.includes(l))) return false
    if (repoCfg.includeLabels.length && !repoCfg.includeLabels.some((l) => labels.includes(l))) return false
    return true
  }

  async issueDispatch(repo) {
    try { return { binding: await newIssueBinding(this, repo), dispatchWait: null } }
    catch (err) {
      if (!(err instanceof IssueDispatchUnavailable)) throw err
      return { dispatchWait: err.reason }
    }
  }

  async queueNewIssue(repo, number, fields = {}, dispatch = () => this.issueDispatch(repo)) {
    const waiting = this.state.getIssue(repo.repo, number)
    if (this.stopped || (waiting && (!waiting.dispatchWait || waiting.solver))) return false
    const { binding, dispatchWait } = await dispatch()
    if (this.stopped || this.state.getIssue(repo.repo, number) !== waiting) return false
    if (!waiting || !dispatchWait || waiting.dispatchWait !== dispatchWait || Object.keys(fields).length) {
      this.state.putIssue(repo.repo, number, {phase:'queued', ...binding, ...fields, ...(waiting || dispatchWait ? {dispatchWait} : {})})
    }
    if (!dispatchWait) this.enqueueProcess(repo, number, {note:fields.retryNote ?? waiting?.retryNote})
    return true
  }

  async pollIssues(repoCfg) {
    const r = this.state.repo(repoCfg.repo)
    const waiting = Object.values(r.issues).filter(rec => rec.phase === 'queued' && rec.dispatchWait)
    const historical = Object.values(r.issues).filter(rec => recoverableHold(this.config,repoCfg,rec))
    const discovered = []
    const issues = await this.github.listIssues(repoCfg.repo, r.issuesSince)
    if (this.stopped) return
    const observed = new Map(issues.map(issue => [issue.number, issue]))
    let cursor = r.issuesSince, held = ''
    for (const issue of issues) {
      if (issue.updated_at > (cursor || '')) cursor = issue.updated_at
      const known = this.state.getIssue(repoCfg.repo, issue.number)
      if (issue.state === 'closed') {
        // Observe an external close; never infer a merge from it, but do end the
        // work it started: a clean checkout is not evidence the user still needs.
        if (known && !known.mergeIntent && !known.mergeReceipt && known.phase !== 'done') {
          if (this.queue.has(this.key(repoCfg, issue.number))) {
            if (!held || issue.updated_at < held) held = issue.updated_at
          } else if ([...reviewPhases, 'failed'].includes(known.phase) || known.phase === 'queued' && known.dispatchWait === gitReadWait) {
            this.state.putIssue(repoCfg.repo, issue.number, { phase: 'done', ...(known.dispatchWait && {dispatchWait:null}) })
            await this.cleanupClosedCheckout(repoCfg, known)
          }
        }
        continue
      }
      if (known || issue.state !== 'open') continue
      if (this.config.startFrom === 'now' && issue.created_at < r.startedAt) continue
      if (!this.wanted(repoCfg, issue)) continue
      // Record all detections before awaiting DSH readiness. A restart after
      // advancing the cursor must still be able to find unbound issues.
      this.state.putIssue(repoCfg.repo, issue.number, {phase:'queued', dispatchWait:'checking', author:issue.user?.login, title:issue.title})
      discovered.push(issue.number)
    }
    if (held && held < cursor) cursor = held
    if (cursor !== r.issuesSince) this.state.setCursor(repoCfg.repo, { issuesSince: cursor })

    // One readiness check per repository per intake pass, never cached across polls.
    let readiness
    const ready = () => readiness ??= this.issueDispatch(repoCfg)
    for (const number of discovered) {
      if (this.stopped) return
      await this.queueNewIssue(repoCfg, number, {}, ready)
    }
    let retryError
    for (const rec of historical) {
      if (this.stopped) return
      try { await this.recoverIntakeHold(repoCfg,rec) } catch (error) { retryError ??= error }
    }
    for (const rec of waiting) {
      if (this.stopped) return
      try { await this.retryWaitingIssue(repoCfg, rec, observed.get(rec.number), ready) }
      catch (error) { retryError ??= error }
    }
    if (retryError) throw retryError
  }

  async recoverIntakeHold(repo, rec) {
    const current = () => !this.stopped && this.state.getIssue(repo.repo,rec.number) === rec &&
      !this.queue.has(this.key(repo,rec.number)) && recoverableHold(this.config,repo,rec)
    if (!current()) return
    let issue
    try { issue = await this.github.getIssue(repo.repo,rec.number) }
    catch (err) { if (![404,410].includes(err.githubStatus)) throw err }
    if (!current()) return
    if (issue?.state !== 'open' || issue.pull_request) { this.state.putIssue(repo.repo,rec.number,{phase:'done'}); return }
    if (!this.wanted(repo,issue) || !await recoveryEndpointReady(this,repo,rec) || !current()) return
    // Persist admission before scheduling, even if no slot is free. A restart
    // recovers the same queue entry and never grants a second admission or landing.
    this.state.putIssue(repo.repo,rec.number,{phase:'queued',dispatchRecovery:'attempted',reviewRequested:true,error:'',reviewFailure:''})
    this.enqueueProcess(repo,rec.number)
  }

  async retryWaitingIssue(repo, rec, issue, dispatch) {
    if (rec.dispatchWait === gitReadWait) {
      // A bound issue never consults new-issue readiness. Only this ordinary poll
      // may recheck the original route; queued jobs retain the exact state snapshot.
      if (this.now().getTime() >= Date.parse(rec.dispatchRetryAfter) && this.state.getIssue(repo.repo,rec.number) === rec) {
        this.enqueueProcess(repo,rec.number,{retryPinned:rec})
      }
      return
    }
    // The incremental cursor has already moved past these issues. Re-read before dispatch
    // so a closure or change in labels cannot trigger work under stale intake evidence.
    try { issue ??= await this.github.getIssue(repo.repo, rec.number) }
    catch (err) { if (err.githubStatus !== 404 && err.githubStatus !== 410) throw err }
    if (this.stopped || this.state.getIssue(repo.repo, rec.number) !== rec) return
    if (issue?.state !== 'open' || issue.pull_request) {
      this.state.putIssue(repo.repo, rec.number, {phase:'done', dispatchWait:null})
      return
    }
    // A trusted /retry is an explicit admission, even for an issue outside the filters.
    if (!rec.intakeRetry && !this.wanted(repo, issue)) return
    const fields = rec.author === issue.user?.login && rec.title === issue.title ? {} : {author:issue.user?.login, title:issue.title}
    await this.queueNewIssue(repo, rec.number, fields, dispatch)
  }

  async pollComments(repoCfg) {
    const r = this.state.repo(repoCfg.repo)
    const comments = await this.github.listRepoComments(repoCfg.repo, r.commentsSince)
    if (this.stopped) return
    let cursor = r.commentsSince
    let held = ''
    for (const c of comments) {
      if (c.updated_at > (cursor || '')) cursor = c.updated_at
      const login = c.user && c.user.login
      if (!this.isTrusted(repoCfg, login)) continue
      const number = issueNumberOf(c)
      const rec = this.state.getIssue(repoCfg.repo, number)
      // An authenticated, exactly pinned stop is a durable fence even if the first start is still in flight.
      if (rec?.solver === 'pstack' && rec.phase === 'working' && rec.solverTask && !rec.solverCancel &&
          rec.solverSnapshot?.state !== 'finished' && c.body?.trim() === `/cancel ${rec.solverTask.runId}`) {
        // A sealed Host result won the race; do not retroactively cancel it.
        if (rec.solverRoute !== 'host' || rec.solverHostSnapshot?.state !== 'finished') {
          this.rememberComment(repoCfg,number,c.id,{solverCancel:true})
          if (rec.solverRoute === 'host') this.pstackHostBackend?.cancel(rec.solverTask.runId)
        }
        this.enqueueProcess(repoCfg,number)
        continue
      }
      const parsed = parseCommand(c.body, this.config)
      if (parsed?.cmd !== 'retry' || !Number.isSafeInteger(c.id) || c.id <= 0 || rec?.handledComments?.includes(c.id)) continue
      if (!rec || (rec.phase === 'queued' && rec.dispatchWait && !rec.solver && !rec.revision)) {
        // Admission only: even a bare retry is not a grant to merge the resulting work.
        try {
          const issue = await this.github.getIssue(repoCfg.repo, number)
          if (this.stopped) return
          if (issue?.state !== 'open' || issue.pull_request || this.state.getIssue(repoCfg.repo, number) !== rec) continue
          await this.queueNewIssue(repoCfg, number, {author:issue.user?.login, title:issue.title,
            intakeRetry:true, handledComments:[...(rec?.handledComments ?? []), c.id].slice(-50), retryNote:parsed.note, reviewRequested:true})
        } catch {
          if (!held || c.updated_at < held) held = c.updated_at
        }
        if (this.stopped) return
        continue
      }
      if (!canRetryFromComment(rec) || !(Date.parse(c.created_at) > Date.parse(rec.reviewReadyAt))) continue
      // A config edit discards pending jobs. Keep an eligible retry replayable at
      // the inclusive cursor, but never attach it to a different attempt or review.
      this.queue.push(this.key(repoCfg, number), async () => {
        if (this.state.getIssue(repoCfg.repo, number) !== rec) return
        try {
          await this.applyReview(repoCfg, {number, action:'retry', revision:rec.revision, note:parsed.note}, login, c.id)
        } catch (err) {
          this.rememberComment(repoCfg, number, c.id)
          await this.comment(repoCfg, number, `@${login} 未重试：${safeFailure(err, '无法验证当前执行记录。')}`).catch(() => {})
        }
      })
      if (!held || c.updated_at < held) held = c.updated_at
    }
    if (held && held < cursor) cursor = held
    if (cursor !== r.commentsSince) this.state.setCursor(repoCfg.repo, { commentsSince: cursor })
  }

  key(repoCfg, number) { return `${repoCfg.repo}#${number}` }

  enqueueProcess(repoCfg, number, opts = {}) {
    const saved = this.state.getIssue(repoCfg.repo,number)
    return this.queue.push(this.key(repoCfg, number), () => {
      if (this.stopped || this.state.getIssue(repoCfg.repo,number) !== saved) return
      return this.processIssue(repoCfg, number, opts)
    })
  }

  rememberComment(repoCfg, number, id, patch = {}) {
    const rec = this.state.getIssue(repoCfg.repo, number)
    this.state.putIssue(repoCfg.repo, number, { ...patch,
      ...(id && { handledComments: [...new Set([...(rec?.handledComments ?? []), id])].slice(-50) }),
    })
  }

  /** Only the authenticated local-owner adapter may submit a review action. */
  async reviewAction(repoCfg, input, actor, checkSavedPolicy) {
    if (actor !== 'local' || (checkSavedPolicy !== undefined && typeof checkSavedPolicy !== 'function')) throw reviewError(400, 'Invalid owner review action.')
    const instruction = input?.action === 'instruction', redispatch = input?.action === 'redispatch'
    if (redispatch && typeof checkSavedPolicy !== 'function') throw reviewError(400, 'Invalid owner redispatch.')
    if (instruction && (typeof input.note !== 'string' || !input.note.trim() || input.note.length > 2000 ||
      (('headSha' in input || 'baseSha' in input) && !(fullSha(input.headSha) && fullSha(input.baseSha))))) throw reviewError(400, 'Invalid owner instruction.')
    if (!input || !Number.isSafeInteger(input.number) || input.number < 1 || !(instruction || redispatch || ['approve', 'retry'].includes(input.action))
      || typeof input.revision !== 'string' || !input.revision || typeof (input.note ?? '') !== 'string') {
      throw reviewError(400, 'Invalid review action.')
    }
    if (this.stopped) throw reviewError(503, 'Watcher stopped.')
    input = { ...input } // never retain a caller-mutable authority object across awaits
    const key = this.key(repoCfg, input.number)
    const sanitize = err => err instanceof ReviewError ? err : instruction && err?.status === 409 && Object.hasOwn(remoteErrors, err.code)
      ? remoteError(err.code) : reviewError(503, 'Could not verify the current review.')
    let snapshot
    if (instruction) {
      if (this.queue.has(key)) throw conflict('Issue already queued or running.')
      try { snapshot = await captureInstruction(this, repoCfg, input) } catch (err) { throw sanitize(err) }
    }
    return new Promise((accept, reject) => {
      if (!this.queue.push(key, async () => {
        this.pendingReviews.delete(key)
        if (this.stopped) return reject(reviewError(503, 'Watcher stopped before the action started.'))
        try {
          if (instruction) await applyInstruction(this, repoCfg, input, snapshot, accept)
          else if (redispatch) {
            const rec = this.state.getIssue(repoCfg.repo, input.number)
            if (rec?.revision !== input.revision || !canRedispatch(repoCfg, rec) || !checkSavedPolicy(rec)) throw conflict('Issue or dispatch policy changed.')
            this.assertSessionNotWorking(rec)
            await this.applyReview(repoCfg, { ...input, action: 'retry', note: '' }, actor)
          } else {
            if (checkSavedPolicy && checkSavedPolicy(this.state.getIssue(repoCfg.repo, input.number)) !== true) throw conflict('Issue or review policy changed.')
            await this.applyReview(repoCfg, input, actor, null, accept)
          }
          accept({ ok: true, action: input.action, number: input.number })
        } catch (err) { reject(sanitize(err)) }
      })) return reject(conflict('Issue already queued or running.'))
      this.pendingReviews.set(key, reject)
    })
  }

  async target(repoCfg, number) {
    const info = this.repoInfo.get(repoCfg.repo)
    if (fixBranch(number) === repoCfg.baseBranch) throw conflict('修复分支不能等于目标分支。')
    await this.git.git(repoCfg.path, ['check-ref-format', '--branch', repoCfg.baseBranch])
    const wt = await this.git.issueLocation(repoCfg, number, this.config.worktreeRoot)
    return { repo: repoCfg.repo, number, checkout: wt.repoPath, commonDir: wt.commonDir,
      remoteId: await this.git.remoteIdentity(wt.repoPath, repoCfg.remote, info?.urls ?? []),
      remote: repoCfg.remote, baseBranch: repoCfg.baseBranch, mergeMode: repoCfg.mergeMode,
      dir: wt.dir, branch: wt.branch,
    }
  }

  async checkTarget(repoCfg, rec) {
    try {
      const target = await this.target(repoCfg, rec.number)
      if (!rec.reviewTarget || Object.entries(target).some(([k, v]) => rec.reviewTarget[k] !== v)
        || (rec.workspacePath && rec.workspacePath !== target.checkout) || (rec.repoPath && rec.repoPath !== target.checkout)
        || (rec.commonDir && rec.commonDir !== target.commonDir) || (rec.worktree && rec.worktree !== target.dir)
        || (rec.branch && rec.branch !== target.branch)) throw new Error()
      return target
    } catch { throw conflict('Repository, checkout or target changed; review cannot be applied.') }
  }

  async checkWorktree(target, headSha) {
    try {
      const cfg = this.repos().find(r => r.repo === target.repo)
      await this.git.verifyWorktree(cfg, target.number, this.config.worktreeRoot, { existing: {
        worktree: target.dir, branch: target.branch, repoPath: target.checkout, commonDir: target.commonDir,
      } })
      if (await this.git.remoteIdentity(target.dir, target.remote, this.repoInfo.get(target.repo).urls) !== target.remoteId
        || (headSha && await this.git.head(target.dir) !== headSha)) throw new Error()
    } catch { throw conflict('Worktree, repository, fix branch or reviewed head changed.') }
  }

  assertSessionNotWorking(rec) {
    if (this.isSessionWorking?.(rec)) throw conflict('原议题会话正在处理中，请在结束后重新操作。')
  }

  /** Preserve a failed host round's uncommitted work so the next round can start clean. */
  async stashFailedRound(repoCfg, number, revision) {
    const rec = this.state.getIssue(repoCfg.repo, number)
    if (!rec || rec.phase !== 'failed' || rec.solver !== 'pstack' || !rec.worktree) return null
    const wt = await this.git.issueLocation(repoCfg, number, this.config.worktreeRoot)
    if (!existsSync(wt.dir) || !(await this.git.dirtyFiles(wt.dir)).length) return null
    try {
      const stash = await this.git.stash(wt.dir, `chronos retry ${repoCfg.repo}#${number} ${revision}`)
      this.state.putIssue(repoCfg.repo, number, { solverStash: stash })
      return stash
    } catch {
      throw conflict('上一轮未提交的改动无法暂存；请先在该工作树中提交或清理，再重新执行。')
    }
  }

  async applyReview(repoCfg, { action, number, revision, note = '', headSha, baseSha, stage }, actor, commentId, accepted) {
    const rec = this.state.getIssue(repoCfg.repo, number)
    if (!rec) throw reviewError(404, 'Issue not found.')
    // Source is set by the adapter, never inferred from a login (even a GitHub user named 'local').
    if (commentId != null ? action !== 'retry' || !canRetryFromComment(rec) || !this.isTrusted(repoCfg, actor) : actor !== 'local') {
      throw conflict('审核只能由本机维护者决定。')
    }
    if (!rec.revision || revision !== rec.revision || rec.mergeIntent || rec.mergeReceipt
      || !(action === 'approve' ? reviewPhases : [...reviewPhases, 'failed']).includes(rec.phase)) {
      throw conflict('Issue changed or has no current review evidence.')
    }
    if (rec.solver !== 'pstack' && (rec.solverTask || rec.solverSnapshot || rec.sessionBackend === 'pstack')) throw conflict('执行器凭据不一致。')
    if (rec.solver === 'pstack') {
      if (!this.repos().includes(repoCfg) || !matchesSolverPolicy(repoCfg,rec) || rec.solverQuarantined || rec.solverPublishing || rec.solverCancel) throw conflict('执行器或本轮凭据不可核验。')
      this.assertSessionNotWorking(rec)
      if (action === 'approve') {
        const pins=solverApprovalPins(rec)
        if (rec.solverTask?.runId!==revision || rec.solverSnapshot?.runId!==revision || rec.solverSnapshot?.result?.status!=='candidate_ready' ||
            !fullSha(headSha) || !fullSha(baseSha) || headSha!==pins.headSha || baseSha!==pins.baseSha || stage!==pins.stage) throw conflict('审批阶段或目标版本已变化。')
        return this.approveSolver(repoCfg,number,{revision,actor,source:'gui',headSha,baseSha,stage})
      }
      const parent=rec.solverTask, snapshot=rec.solverSnapshot
      if (parent && (parent.runId !== revision || snapshot?.runId !== revision || snapshot.state !== 'finished')) throw conflict('上一轮尚未封存。')
      if (!parent && (rec.worktree || rec.review || rec.sessionId || rec.solverSnapshot)) throw conflict('无法确认原记录。')
      const opts=parent ? {source:note?'maintainer':'retry',parentRunId:parent.runId,baseSha:parent.task.target.baseSha,
        headSha:solverRetryHead(rec),note:note || '维护者请求重试原任务。'} : {}
      // A retry is execution authority only; never pass an approval session or grant automatic merge authority.
      this.rememberComment(repoCfg,number,commentId,{reviewRequested:true})
      if (parent) await this.stashFailedRound(repoCfg, number, revision)
      await this.processIssue(repoCfg,number,opts)
      if (this.state.getIssue(repoCfg.repo,number)?.revision === revision) throw conflict('未能安全派发新的执行轮。')
      accepted?.({ok:true,action,number})
      return
    }
    // A remote proposal is approved only through the two explicitly pinned tips, never via the legacy action.
    if (rec.review?.remoteCandidate) throw remoteError('REMOTE_CANDIDATE_CHANGED')
    // Only a new trusted comment may recover a first attempt which failed
    // before binding any workspace. Never adopt earlier work or a remote tip.
    const unstarted = action === 'retry' && commentId && rec.phase === 'failed' && rec.attempt === 1
      && !rec.reviewTarget && !rec.workspacePath && !rec.repoPath && !rec.commonDir && !rec.worktree && !rec.branch
      && !rec.sessionBackend && !rec.sessionId && !rec.review && !publishedHead(rec) && rec.exitCode == null
    const target = unstarted ? await this.target(repoCfg, number) : await this.checkTarget(repoCfg, rec)
    if (unstarted && existsSync(target.dir)) throw conflict('已有未绑定的修复工作，不能接管。')
    if (action === 'approve' && (rec.attentionKind === 'blocked' || rec.review?.verification?.status === 'failed' || rec.mergeVerification?.status === 'failed' || rec.result?.testsPassed === false)) throw conflict('本轮验证未通过或处理受阻，不能用审批跳过。')
    if (action === 'approve' && !(rec.review?.commitsAhead > 0 && rec.review.headSha)) throw conflict('修复分支上没有新的提交。')
    if (rec.review || existsSync(target.dir)) await this.checkWorktree(target, rec.review?.headSha)
    await this.checkPublication(target, publishedHead(rec), { beforeAcceptance: true })
    const issue = await this.github.getIssue(repoCfg.repo, number)
    if (!issue || issue.state !== 'open' || issue.pull_request) {
      if (issue?.state === 'closed' && !issue.pull_request) this.state.putIssue(repoCfg.repo, number, { phase: 'done', note: 'issue closed' })
      throw conflict('Issue is not open.')
    }
    if (action === 'approve' && !(await this.git.commitsAhead(target.dir, `${target.remote}/${target.baseBranch}`))) throw conflict('修复分支上没有新的提交。')
    // Desktop turns do not occupy the watcher queue. Check after async
    // preflight, including for trusted commands arriving from GitHub.
    this.assertSessionNotWorking(rec)
    if (action === 'retry') {
      this.rememberComment(repoCfg, number, commentId, { phase: 'queued', retryNote: note, reviewRequested: true,
        ...(unstarted && { reviewTarget: target, workspacePath: target.checkout }),
      })
      accepted?.({ ok: true, action, number }) // durable before acknowledging the request
      return this.processIssue(repoCfg, number, { resume: !!rec.sessionId, note })
    }
    return this.#approve(repoCfg, number)
  }

  /** The two remote tips are approval evidence, never parameters selecting the repository or refs. */
  async assertRemotePins(repoCfg, rec, pins) {
    const t = await this.checkTarget(repoCfg, rec)
    await this.checkWorktree(t, pins.headSha) // bind the resumed Agent's actual branch, not just the remote advertisement
    if ((await this.git.dirtyFiles(t.dir)).length) throw conflict('工作树有未提交改动，不能合入。')
    if (this.stopped || this.state.getIssue(t.repo, t.number)?.revision !== rec.revision) throw conflict('记录已变化。')
    const [head, base] = await remoteTips(this, t)
    if ((head ?? '') !== pins.publishedSha || base !== pins.baseSha) throw remoteError('REMOTE_CANDIDATE_CHANGED')
    this.assertSessionNotWorking(rec)
    return t
  }

  async mergeInstruction(repoCfg, rec, input) {
    const { number, review } = rec, { headSha, baseSha } = input
    const t = await this.checkTarget(repoCfg, rec)
    // Independent, isolated validation of the exact content to be merged (including a diverged base).
    await this.queue.withLock(`merge:${t.repo}`, async () => {
      await this.assertRemotePins(repoCfg, rec, input)
      // Branch mode requires an explicit approval, not a PR. Only explicit PR repositories use the GitHub merge endpoint.
      const method = t.mergeMode === 'pr' ? 'pr' : 'direct'
      const diverged = !(await this.git.tryGit(t.checkout, ['--no-replace-objects','merge-base','--is-ancestor',baseSha,headSha])).ok
      await this.git.withMergeCandidate(t.checkout, diverged ? baseSha : headSha, async dir => {
        let sha = headSha
        if (diverged) {
          // Keep target history first-parent and the original reviewed commit as a parent, not a rebased copy.
          const merged = await this.git.tryGit(dir, ['--no-replace-objects','-c','core.hooksPath=/dev/null','-c','commit.gpgSign=false','merge','--no-edit','--no-ff',headSha])
          if (!merged.ok) throw remoteError('REMOTE_WORKTREE_CONFLICT')
          sha = await this.git.head(dir)
        }
        const run = repoCfg.testCommand ? await this.runTests({ cwd: dir, command: repoCfg.testCommand }) : null
        const verification = this.verification(sha, repoCfg.testCommand, run)
        this.state.putIssue(t.repo, number, { mergeVerification: verification })
        if ((repoCfg.testCommand && run?.ok !== true) || await this.git.head(dir) !== sha || (await this.git.dirtyFiles(dir)).length) throw remoteError('REMOTE_CHECK_FAILED')
        const currentIssue = await this.github.getIssue(t.repo, number)
        if (currentIssue?.state !== 'open' || currentIssue.pull_request) throw conflict('Issue is not open.')
        await this.assertRemotePins(repoCfg, rec, input)
        // Keep the current decision, revision and local evidence until independently confirmed.
        // Only intent is durable before the remote write; a definitive rejection can simply clear it.
        const verifiedTree = await this.git.git(dir, ['--no-replace-objects','rev-parse',`${sha}^{tree}`])
        const intent = { trigger: 'manual', source: 'gui', actor: 'local', revision: rec.revision, repo: t.repo, number, baseBranch: t.baseBranch,
          baseSha, headSha, method, instruction: true, publishedSha: input.publishedSha, verifiedTree, verification }
        if (method === 'pr') {
          // PRs require a published fix. Only publish the exact tested commit against the originally captured lease.
          if (intent.publishedSha !== headSha) {
            await this.git.pushBranch(t.dir, t.remote, t.branch, headSha, intent.publishedSha)
            intent.publishedSha = headSha
            this.state.putIssue(t.repo, number, { publishedSha: headSha, review: { ...review, publishedSha: headSha } })
          }
          return this.mergePull(repoCfg, { ...rec, review: { ...review, verification } }, t, intent)
        }
        await this.assertRemotePins(repoCfg, rec, input)
        this.state.putIssue(t.repo, number, { mergeIntent: { ...intent, sha } })
        const pushed = await this.git.pushPinnedBase(dir, t.remote, t.baseBranch, sha, baseSha)
        if (!(await this.git.remoteContains(t.checkout, t.remote, t.baseBranch, sha))) {
          if (pushed.rejected) {
            this.state.putIssue(t.repo, number, { mergeIntent: null }); throw remoteError('REMOTE_CANDIDATE_CHANGED')
          }
          throw conflict('远端合入结果不确定；保留凭据，不重放。')
        }
        this.recordReceipt(repoCfg, number, intent, sha)
      })
    })
    await this.finish(repoCfg, number)
  }

  // ---------- one issue ----------

  async setPhase(repoCfg, number, phase, patch = {}) {
    const ready = [...reviewPhases, 'failed'].includes(phase) ? { reviewReadyAt: this.now().toISOString() } : {}
    this.state.putIssue(repoCfg.repo, number, { ...ready, attentionKind: phase === 'needs-decision' || phase === 'failed' ? 'blocked' : null, ...patch, phase })
    const L = this.config.labels
    const byPhase = { working: L.working, 'awaiting-approval': L.awaitingApproval, 'needs-decision': L.needsDecision, done: L.done, failed: L.failed }
    const want = phase === 'needs-decision' && patch.attentionKind !== 'major' ? L.blocked : byPhase[phase]
    for (const label of new Set([...Object.values(byPhase), L.blocked].filter(Boolean))) {
      if (label !== want) await this.github.removeLabel(repoCfg.repo, number, label).catch(() => {})
    }
    if (want) await this.github.addLabels(repoCfg.repo, number, [want]).catch(() => {})
  }

  comment(repoCfg, number, body) {
    return this.github.addComment(repoCfg.repo, number, `${body}\n\n${this.config.botMarker}`)
  }

  async processIssue(repoCfg, number, opts = {}) {
    const saved = this.state.getIssue(repoCfg.repo, number)
    if (!saved || !this.repos().includes(repoCfg)) throw conflict('Issue or repository binding is missing.')
    if (saved.solver === 'pstack') return processSolver(this, repoCfg, number, opts)
    if (opts.source || saved.solverRoute || saved.solverTask || saved.solverSnapshot || saved.sessionBackend === 'pstack') throw conflict('Solver round cannot switch executors.')
    const { resume = false, note = '' } = opts
    const issue = await this.github.getIssue(repoCfg.repo, number)
    if (!issue || issue.state !== 'open' || issue.pull_request) {
      this.state.putIssue(repoCfg.repo, number, { phase: 'done', note: 'issue closed or not an issue' })
      await this.cleanupClosedCheckout(repoCfg, saved)
      return
    }
    const rec = this.state.getIssue(repoCfg.repo, number) || {}
    const author = issue.user && issue.user.login
    const trusted = this.isTrusted(repoCfg, author)
    // Only an accepted revision request sets this durable gate; resuming a
    // first attempt or seeing instructions in the issue thread does not.
    const reviewRequested = rec.reviewRequested === true
    const publishedSha = publishedHead(rec)
    const requestedModel = repoCfg.modelSelection
    const revision = randomUUID()
    await this.setPhase(repoCfg, number, 'working', { author, trusted, title: issue.title, error: '', reviewFailure: '', publishedSha,
      requestedModel, confirmedModel: null,
      attempt: (rec.attempt || 0) + 1, revision, review: null, result: null, decision: '', reasons: [],
      mergeVerification: null, reviewCommentId: null,
    })
    try {
      if (this.config.sessionBackend !== 'cli' || (rec.sessionBackend && rec.sessionBackend !== 'cli')) throw new Error('不支持这个会话后端，未投递提示词。')
      const target = rec.reviewTarget ? await this.checkTarget(repoCfg, rec) : await this.target(repoCfg, number)
      this.state.putIssue(repoCfg.repo, number, { workspacePath: target.checkout, reviewTarget: target, retryNote: note })
      if (existsSync(target.dir)) await this.checkWorktree(target, rec.review?.headSha)
      await this.checkPublication(target, publishedSha)
      const comments = await this.github.listIssueComments(repoCfg.repo, number)
      const wt = await this.git.prepareWorktree(repoCfg, number, this.config.worktreeRoot, { existing: rec })
      await this.checkWorktree(target, rec.review?.headSha)
      const resultPath = join(wt.dir, RESULT_DIR, 'result.json')
      clearResult(resultPath)
      // A legacy session ID has no durable binding to this backend/worktree.
      const sessionId = resume && wt.reused && rec.sessionBackend === 'cli' ? rec.sessionId || '' : ''
      const prompt = buildPrompt({
        repoCfg, issue, comments, branch: wt.branch, base: wt.base, resultPath,
        note, resumed: !!sessionId, reviewRequested, botMarker: this.config.botMarker,
      })
      this.state.putIssue(repoCfg.repo, number, { workspacePath: wt.repoPath, repoPath: wt.repoPath, commonDir: wt.commonDir,
        worktree: wt.dir, branch: wt.branch, sessionBackend: 'cli', sessionId })
      const logFile = join(this.config.storageDir, 'logs', `${repoCfg.owner}__${repoCfg.name}`, `issue-${number}.ndjson`)
      const run = await this.runSession({
        dshCommand: this.config.dshCommand,
        profile: repoCfg.sessionProfile,
        modelSelection: requestedModel,
        onModelConfirmed: confirmedModel => this.state.putIssue(repoCfg.repo, number, { confirmedModel }),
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

      await this.checkWorktree(target)
      const { result, error, functionalChange } = readResult(resultPath)
      const commitsAhead = await this.git.commitsAhead(wt.dir, wt.base)
      let dirty = await this.git.dirtyFiles(wt.dir)
      const headSha = await this.git.head(wt.dir)
      let verify = null
      if (repoCfg.testCommand && commitsAhead > 0) {
        verify = await this.runTests({ command: repoCfg.testCommand, cwd: wt.dir })
        // A passing command may itself leave uncommitted edits behind.
        if (!dirty.length) dirty = await this.git.dirtyFiles(wt.dir)
      }
      const sessionError = run.code !== 0 ? `会话退出码 ${run.code}` : ''
      const protectedChange = commitsAhead > 0 && (await this.git.gitRecords(wt.dir, ['--no-replace-objects', 'diff', '--no-ext-diff', '--no-renames', '--name-only', `${wt.base}...${headSha}`, '--'])).some(path => sensitiveChange(path, repoCfg.solverSensitivePaths))
      if (protectedChange && result) result.decisionImpact = 'security-boundary'
      const decision = decide({
        result, error: error || sessionError, verify, commitsAhead, dirty, trusted, mergeMode: repoCfg.mergeMode, reviewRequested,
      })
      const review = { publishedSha, repo: repoCfg.repo, remote: repoCfg.remote, baseBranch: repoCfg.baseBranch,
        mergeMode: repoCfg.mergeMode, branch: wt.branch, headSha, commitsAhead,
        verification: this.verification(headSha, repoCfg.testCommand, verify),
        ...(commitsAhead > 0 && !error && !sessionError && !dirty.length && verify?.ok !== false && result?.fixed === true && result.testsPassed === true && Object.keys(functionalChange).length > 0 &&
          { functionalChange:{revision,headSha,...functionalChange} }),
      }
      await this.checkWorktree(target, headSha)
      this.state.putIssue(repoCfg.repo, number, { decision: decision.action, reasons: decision.reasons, result: result || null, review })
      await this.act(repoCfg, number, { wt, result, decision, verify, protectedChange, sessionId: run.sessionId || sessionId, commitsAhead })
    } catch (err) {
      const current = this.state.getIssue(repoCfg.repo, number)
      if (current.mergeReceipt) return // completed remotely; follow-up remains recoverable
      if (current.mergeIntent) {
        await this.setPhase(repoCfg, number, 'needs-decision', { error: '待核对远端合入结果。' })
        return
      }
      this.logger.error(`[chronos] ${repoCfg.repo}#${number}: ${err.stack || err.message}`)
      // Never publish a provider's raw exception: it can contain private configuration.
      const reviewFailure = err?.code === 'CHRONOS_SESSION_IN_USE' ? '原议题会话仍被占用，请先释放原会话再重试。'
        : publicModelError(err?.code) ?? '处理失败，请核对会话与工作树。'
      await this.setPhase(repoCfg, number, 'failed', { error: reviewFailure, reviewFailure })
      const guide = canRetryFromComment(this.state.getIssue(repoCfg.repo, number))
        ? `受信维护者可回复 \`${this.config.retryCommand}\` 重新执行；这不会批准合入。` : localReviewGuide
      await this.comment(repoCfg, number, `${reviewFailure}\n\n${guide}`).catch(() => {})
    }
  }

  deliverSolver(repo, number, payload) { return deliver(this, repo, number, payload) }
  pollSolverDeliveries(repo) { return pollDeliveries(this, repo) }
  approveSolver(repo, number, authority) { return approveCandidate(this, repo, number, authority) }
  async verifySolverCommit(options) {
    const { verifySolverCommit } = await import('./solver-verification.js')
    return verifySolverCommit(options)
  }

  footer(sessionId) {
    return sessionId ? `\n\n<sub>dsh 会话：\`${sessionId}\`</sub>` : ''
  }

  async act(repoCfg, number, { wt, result, decision, verify, protectedChange, sessionId, commitsAhead }) {
    const summary = result && result.summary ? result.summary : '（会话没有给出分析结果）'
    const verifyLine = verify ? `\n\n插件复跑 \`${repoCfg.testCommand}\`：${verify.ok ? '通过' : '失败'}` : ''
    const verifyTail = verify && !verify.ok ? `\n\n<details><summary>测试输出</summary>\n\n\`\`\`\n${verify.tail}\n\`\`\`\n</details>` : ''

    if (decision.action === 'merge') {
      try {
        await this.#merge(repoCfg, number, { trigger: 'auto', source: 'policy', actor: 'chronos' })
        return await this.finish(repoCfg, number)
      } catch (err) {
        const current = this.state.getIssue(repoCfg.repo, number)
        if (current.mergeReceipt) return
        if (current.mergeIntent) throw err
        decision = { action: 'needs-decision', attentionKind:'blocked', reasons: [safeFailure(err, '无法确认合入条件。')] }
        this.state.putIssue(repoCfg.repo, number, { decision: decision.action, reasons: decision.reasons })
      }
    }

    const publish = commitsAhead > 0 && !protectedChange && decision.attentionKind !== 'blocked'
    if (publish) await this.publishFix(repoCfg, number)
    let prLine = ''
    if (repoCfg.mergeMode === 'pr' && publish) {
      const pr = await this.ensurePull(repoCfg, number, wt)
      prLine = `\n\nPR：${pr.html_url}`
    }
    const branchLine = publish ? `\n\n修复分支：\`${wt.branch}\`${prLine}` : ''
    const reasons = decision.reasons.map((x) => `- ${x}`).join('\n')

    if (decision.action === 'await-approval') {
      await this.comment(repoCfg, number, `${summary}${verifyLine}${branchLine}\n\n等待审批：${decision.reasons.join('；')}。\n${localReviewGuide}${this.footer(sessionId)}`)
      await this.setPhase(repoCfg, number, 'awaiting-approval', { attentionKind: decision.attentionKind })
      return
    }

    const decisionLine = decision.attentionKind === 'major' && result && result.needsDecision && result.decisionReason ? `\n\n**需要确认：** ${result.decisionReason}` : ''
    await this.comment(repoCfg, number, `${summary}${decisionLine}${verifyLine}${verifyTail}${branchLine}\n\n未自动合入，原因：\n${reasons}\n\n${localReviewGuide}${this.footer(sessionId)}`)
    await this.setPhase(repoCfg, number, 'needs-decision', { attentionKind: decision.attentionKind })
  }

  checkPull(repoCfg, review, pr, number) {
    if (pr?.number !== number || !Number.isSafeInteger(number) || number < 1
      || pr.head?.repo?.full_name?.toLowerCase() !== repoCfg.repo.toLowerCase() || pr.base?.repo?.full_name?.toLowerCase() !== repoCfg.repo.toLowerCase()
      || pr.head.ref !== review.branch || pr.head.sha !== review.headSha || pr.base.ref !== review.baseBranch) throw conflict('PR repository, base, branch or reviewed head changed.')
    return pr
  }

  async openPull(repoCfg, review, number) {
    const pr = this.checkPull(repoCfg, review, await this.github.getPull(repoCfg.repo, number), number)
    if (pr.state !== 'open' || pr.merged !== false) throw conflict('Reviewed PR is no longer open.')
    return pr
  }

  async confirmedPullSha(repoCfg, review, intent) {
    const pr = this.checkPull(repoCfg, review, await this.github.getPull(repoCfg.repo, intent.prNumber), intent.prNumber)
    if (pr.merged !== true || !/^[a-f0-9]{40}$/.test(pr.merge_commit_sha)
      || (intent.responseSha !== undefined && pr.merge_commit_sha !== intent.responseSha)) throw conflict('GitHub 未确认同一目标和提交的合并结果。')
    if (pinnedIntent(intent)) {
      // GitHub locks the head, but not the base on its merge endpoint. Never turn a race or ambiguous success into a receipt.
      const sha = pr.merge_commit_sha, { checkout, remote, baseBranch } = await this.checkTarget(repoCfg, this.state.getIssue(repoCfg.repo, intent.number))
      const tip = await this.git.remoteBase(checkout, remote, baseBranch)
      const ancestor = (a,b) => this.git.tryGit(checkout, ['--no-replace-objects','merge-base','--is-ancestor',a,b])
      if (!(await ancestor(sha,tip)).ok) throw conflict('远端目标未确认包含合入结果。')
      const tree = await this.git.git(checkout, ['--no-replace-objects','rev-parse',`${sha}^{tree}`])
      if (tree !== intent.verifiedTree) throw conflict('实际合入内容与已验证的内容不一致。')
      if (sha === intent.headSha) {
        if (!(await ancestor(intent.baseSha,sha)).ok) throw conflict('远端未能确认快进基线。')
      } else {
        const parents = await this.git.git(checkout, ['--no-replace-objects','show','--no-patch','--format=%P',sha])
        if (parents !== `${intent.baseSha} ${intent.headSha}`) throw conflict('实际合并的基线或修复提交与审批不符，保留待核对。')
      }
    }
    return pr.merge_commit_sha
  }

  async ensurePull(repoCfg, number, wt, remoteReview) {
    const review = remoteReview ?? this.state.getIssue(repoCfg.repo, number).review
    const existing = review.prNumber ? { number: review.prNumber } : await this.github.findOpenPull(repoCfg.repo, repoCfg.owner, wt.branch)
    const candidate = existing || await this.github.createPull(repoCfg.repo, {
      title: `Chronos: changes for issue #${number}`,
      head: wt.branch,
      base: repoCfg.baseBranch,
      // No closing keywords or untrusted session summary: close only after a
      // confirmed receipt, and only if the repository enables closeOnMerge.
      body: `Chronos fix for issue #${number}.\n\n${this.config.botMarker}`,
    })
    const pr = await this.openPull(repoCfg, review, candidate.number)
    if (!remoteReview) this.state.putIssue(repoCfg.repo, number, { review: { ...review, prNumber: pr.number, prUrl: pr.html_url } })
    return pr
  }

  async mergePull(repoCfg, rec, t, intent) {
    if (pinnedIntent(intent)) await this.assertRemotePins(repoCfg, rec, intent)
    else await this.publishFix(repoCfg, rec.number)
    const pr = await this.ensurePull(repoCfg, rec.number, t, pinnedIntent(intent) ? rec.review : undefined)
    if (pinnedIntent(intent)) await this.assertRemotePins(repoCfg, rec, intent)
    else {
      await this.checkMergeSource(t, this.state.getIssue(t.repo, rec.number).review)
      if (!(await this.git.commitsAhead(t.dir, await this.git.remoteBase(t.dir, t.remote, t.baseBranch)))) throw conflict('修复分支上没有新的提交。')
    }
    // GitHub atomically pins only head SHA on PUT, not base. Check base as
    // late as possible, then re-observe both identities after the response.
    const latest = await this.openPull(repoCfg, rec.review, pr.number)
    if (pinnedIntent(intent) && latest.base.sha !== intent.baseSha) throw remoteError('REMOTE_CANDIDATE_CHANGED')
    if (intent.solverPinned && repoCfg.solverCiMode === 'local-only') assertLocalPullReady(latest)
    Object.assign(intent, { prNumber: pr.number, prUrl: pr.html_url, verification: rec.review.verification })
    this.state.putIssue(t.repo, rec.number, { mergeIntent: intent })
    let res
    try { res = await this.github.mergePull(t.repo, pr.number, intent.headSha) } catch (err) {
      // Documented PR rejection/precondition failures are definitive. Never
      // clear intent on a timeout, ambiguous service failure or invalid JSON.
      if (![405, 409, 422].includes(err.githubStatus)) throw err
      res = { merged: false }
    }
    if (res?.merged === false) {
      this.state.putIssue(t.repo, rec.number, { mergeIntent: null })
      throw conflict('GitHub 未合并这个 PR。')
    }
    if (res?.merged !== true || !/^[a-f0-9]{40}$/.test(res.sha)) throw conflict('GitHub 未确认合并结果。')
    const acknowledged = { ...intent, responseSha: res.sha }
    this.state.putIssue(t.repo, rec.number, { mergeIntent: acknowledged })
    const sha = await this.confirmedPullSha(repoCfg, rec.review, acknowledged)
    return this.recordReceipt(repoCfg, rec.number, acknowledged, sha)
  }

  async publishFix(repoCfg, number) {
    const rec = this.state.getIssue(repoCfg.repo, number)
    const target = await this.checkTarget(repoCfg, rec)
    const { headSha, publishedSha } = rec.review
    await this.checkWorktree(target, headSha)
    const tip = await this.git.remoteHead(target.dir, target.remote, target.branch)
    if (tip !== publishedSha) throw conflict('Remote fix branch changed; refusing to replace it.')
    if (tip !== headSha) {
      await this.git.pushBranch(target.dir, target.remote, target.branch, headSha, tip)
      if (await this.git.remoteHead(target.dir, target.remote, target.branch) !== headSha) throw conflict('Fix branch push not confirmed.')
    }
    this.state.putIssue(repoCfg.repo, number, { publishedSha: headSha, review: { ...rec.review, publishedSha: headSha } })
  }

  async checkPublication(t, publishedSha, { beforeAcceptance = false } = {}) {
    // Missing evidence never authorizes adopting an existing ref. A transport error is not a mismatch.
    if (await this.git.remoteHead(t.checkout, t.remote, t.branch) !== publishedSha) {
      const err = conflict('Remote fix branch changed.')
      if (beforeAcceptance) err.code = 'REMOTE_FIX_CONFLICT'
      throw err
    }
  }

  async checkMergeSource(t, { headSha, publishedSha }) {
    await this.checkWorktree(t, headSha)
    if ((await this.git.dirtyFiles(t.dir)).length) throw conflict('工作区有未提交的改动。')
    await this.checkPublication(t, publishedSha)
  }

  verification(headSha, command, run) {
    return { headSha, status: run ? (run.ok ? 'passed' : 'failed') : 'not-run', command, tail: run?.tail ?? '' }
  }

  #merge(repoCfg, number, decision) {
    return this.queue.withLock(`merge:${repoCfg.repo}`, async () => {
      const rec = this.state.getIssue(repoCfg.repo, number)
      const t = await this.checkTarget(repoCfg, rec)
      if (rec.solver === 'pstack') throw conflict('Pstack 候选只能使用绑定版本的交付门禁。')
      const { headSha } = rec.review
      await this.checkMergeSource(t, rec.review)
      const intent = { ...decision, revision: rec.revision, repo: t.repo, baseBranch: t.baseBranch, headSha,
        method: t.mergeMode === 'direct' ? 'direct' : 'pr' }
      if (intent.method === 'pr') return this.mergePull(repoCfg, rec, t, intent)
      return this.git.withMergeCandidate(t.checkout, headSha, async dir => {
        const base = await this.git.rebaseOnBase(dir, repoCfg)
        if (!base) throw conflict('变基到最新基线时有冲突。')
        const sha = await this.git.head(dir)
        if (!(await this.git.commitsAhead(dir, base))) throw conflict('修复分支上没有新的提交。')
        let verification = rec.review.verification
        if (sha !== headSha) {
          const run = repoCfg.testCommand ? await this.runTests({ command: repoCfg.testCommand, cwd: dir }) : null
          verification = this.verification(sha, repoCfg.testCommand, run)
          if (run && !run.ok) {
            this.state.putIssue(t.repo, number, { mergeVerification: verification })
            throw conflict('变基到最新基线后测试失败。')
          }
        }
        await this.checkMergeSource(t, rec.review)
        if (await this.git.head(dir) !== sha || (await this.git.dirtyFiles(dir)).length) throw conflict('待推送提交在复测后发生变化。')
        Object.assign(intent, { sha, verification })
        this.state.putIssue(t.repo, number, { mergeIntent: intent })
        const pushed = await this.git.pushToBase(t.dir, t.remote, t.baseBranch, sha)
        if (!(await this.git.remoteContains(t.checkout, t.remote, t.baseBranch, sha))) {
          if (pushed?.rejected) {
            this.state.putIssue(t.repo, number, { mergeIntent: null })
            throw conflict('远端拒绝推送；可重新审批或重试。')
          }
          throw conflict('远端目标尚未确认包含修复提交，保留待核对凭据。')
        }
        return this.recordReceipt(repoCfg, number, intent, sha)
      })
    })
  }

  /** Read-only remote verification; NEVER resubmit a pending push or PR merge. */
  async reconcile(repoCfg, number) {
    const rec = this.state.getIssue(repoCfg.repo, number), intent = rec.mergeIntent
    try {
      if (!rec.mergeReceipt) {
        const t = await this.checkTarget(repoCfg, rec)
        if (intent.repo !== t.repo || intent.baseBranch !== t.baseBranch || intent.revision !== rec.revision ||
          (pinnedIntent(intent) ? !(intent.number === number && fullSha(intent.headSha) && fullSha(intent.baseSha) && fullSha(intent.verifiedTree)) : intent.headSha !== rec.review?.headSha)) throw conflict('Mismatched pending merge evidence.')
        let sha
        if (intent.method === 'direct' && /^[a-f0-9]{40}$/.test(intent.sha)) {
          if (await this.git.remoteContains(t.checkout, t.remote, t.baseBranch, intent.sha)) sha = intent.sha
        } else if (intent.method === 'pr') {
          const expected = pinnedIntent(intent) ? { branch:t.branch, baseBranch:t.baseBranch, headSha:intent.headSha } : rec.review
          sha = await this.confirmedPullSha(repoCfg, expected, intent)
        }
        if (!sha) throw conflict('远端合入结果未确认。')
        this.recordReceipt(repoCfg, number, intent, sha)
      }
      await this.finish(repoCfg, number)
    } catch {
      const current = this.state.getIssue(repoCfg.repo, number), error = '待核对远端合入结果；未重新提交合入操作。'
      if (!current.mergeReceipt && (current.phase !== 'needs-decision' || current.error !== error)) {
        await this.setPhase(repoCfg, number, 'needs-decision', { error })
      }
      this.logger.warn(`[chronos] ${repoCfg.repo}#${number}: merge follow-up pending`)
    }
  }

  recordReceipt(repoCfg, number, intent, sha) {
    // One durable transition. Nothing after this point may make a landed fix
    // retryable or rerun its merge, even if comments/cleanup fail.
    const prior = this.state.getIssue(repoCfg.repo, number)
    const promotion = intent.instruction ? { review: { ...prior.review, verification: intent.verification, prNumber: intent.prNumber, prUrl: intent.prUrl },
      instructionPending: false, mergeVerification: intent.verification, reasons: [], decision: 'merge' }
      : intent.remoteCandidate ? { result: null, reasons: [], decision: '', mergeVerification: null, reviewRequested: true,
      publishedSha: intent.headSha, review: { repo: intent.repo, remote: repoCfg.remote, baseBranch: intent.baseBranch, branch: prior.branch,
        mergeMode: repoCfg.mergeMode, baseSha: intent.baseSha, headSha: intent.headSha, publishedSha: intent.headSha,
        remoteCandidate: true, verification: intent.verification, prNumber: intent.prNumber, prUrl: intent.prUrl } } : {}
    this.state.putIssue(repoCfg.repo, number, { ...promotion,
      mergeReceipt: { ...intent, sha, at: this.now().toISOString() },
      mergeIntent: null, phase: 'done', error: '', reviewFailure: '', finishPending: true })
  }

  async finish(repoCfg, number) {
    const rec = this.state.getIssue(repoCfg.repo, number), receipt = rec.mergeReceipt
    const how = receipt.method === 'direct' ? '直接推送' : `PR ${receipt.prUrl}`
    const prefix = receipt.trigger === 'manual' ? `@${receipt.actor} 已审批，` : receipt.solverPinned ? '绑定的候选已通过交付验证。\n\n' : `${rec.result?.summary || ''}\n\n`
    const marker = `<!-- chronos-merged:${receipt.revision} -->`
    try {
      const t = await this.checkTarget(repoCfg, rec)
      const comments = await this.github.listIssueComments(t.repo, number)
      if (!comments.some(c => c.body?.includes(marker))) await this.comment(repoCfg, number,
        `${prefix}已合入 \`${t.baseBranch}\`（${how}，\`${receipt.sha}\`）。${this.footer(rec.sessionId)}\n\n${marker}`)
      await this.setPhase(repoCfg, number, 'done')
      if (repoCfg.closeOnMerge) await this.github.closeIssue(t.repo, number)
      // The work has landed: discard the clean checkout. A remote candidate's
      // checkout belongs to the publisher's session, not to this queue.
      if (!receipt.remoteCandidate && existsSync(t.dir)) {
        await this.checkWorktree(t, receipt.headSha)
        if ((await this.git.dirtyFiles(t.dir)).length) throw conflict('工作区有未提交的改动；保留工作树。')
        if (receipt.method === 'direct' && rec.review.publishedSha && await this.git.remoteHead(t.dir, t.remote, t.branch) === rec.review.publishedSha) {
          const deleted = await this.git.deleteRemoteBranch(t.dir, t.remote, t.branch, rec.review.publishedSha)
          if (!deleted.ok) throw conflict('远端修复分支未清理。')
        }
        await this.checkWorktree(t, receipt.headSha)
        if ((await this.git.dirtyFiles(t.dir)).length) throw conflict('保留未提交的工作。')
        await this.git.removeWorktree(t.checkout, t.dir, t.branch, receipt.headSha)
        if (existsSync(t.dir)) throw conflict('工作树未清理。')
      }
      this.state.putIssue(t.repo, number, { finishPending: false })
    } catch { this.logger.warn(`[chronos] ${repoCfg.repo}#${number}: merged, follow-up incomplete`) }
  }

  /** A close without a merge still ends the work: drop the clean checkout, keep the branch ref. */
  async cleanupClosedCheckout(repoCfg, rec) {
    const head = rec?.review?.headSha
    if (!rec?.worktree || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head ?? '') || !existsSync(rec.worktree)) return
    try {
      await this.git.removeCheckout(rec.repoPath || repoCfg.path, rec.worktree, rec.branch || fixBranch(rec.number), head)
    } catch (err) { this.logger.warn(`[chronos] ${repoCfg.repo}#${rec.number}: closed, checkout kept (${err?.message ?? err})`) }
  }

  async #approve(repoCfg, number) {
    try { await this.#merge(repoCfg, number, { trigger: 'manual', actor:'local', source:'gui' }) }
    catch (err) {
      const cur = this.state.getIssue(repoCfg.repo, number)
      const reviewFailure = safeFailure(err, '合入状态需要核对。')
      await this.setPhase(repoCfg, number, 'needs-decision', { error: reviewFailure, reviewFailure,
        ...(cur.mergeIntent ? {} : { revision: randomUUID(), reviewCommentId: null }),
      })
      throw err instanceof ReviewError ? err : conflict(reviewFailure)
    }
    await this.finish(repoCfg, number)
  }
}
