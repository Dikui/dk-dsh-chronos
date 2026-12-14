import { approveCandidate, assertDeliveryPolicy, assertLocalPullReady, sensitiveChange, deliver, pollDeliveries, solverApprovalOperation } from './solver-delivery.js'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fixBranch, RESULT_DIR } from './git.js'
import { clearResult, decide, readResult } from './policy.js'
import { buildPrompt } from './prompt.js'
import { invokeSolver as cliSolver } from './pstack-cli.js'
import { createPstackHostBackend } from './pstack-host-backend.js'
import { canDispatchFailedRound, canRedispatch, canRebindFailedContainer, gitReadWait, isFailedDispatch, IssueDispatchUnavailable, matchesOwnerDispatchPolicy, matchesSolverPolicy, newIssueBinding, ownerDispatchPolicyPin, pollFailedBaselines, processSolver, solverRetryHead } from './pstack-dispatch.js'
import { newIssueMode } from './config.js'
import { decideNextAction, probeRepository, roundAction } from './issue-coordinator.js'
import { activeWriter, completedFeedback, nativeFeedback, observeFeedback } from './issue-feedback.js'
import { captureInstruction, applyInstruction, recoverInstruction } from './instruction.js'
import { publicModelError } from './model-runtime.js'
import { remoteTips } from './remote-candidate.js'
import { ReviewError, reviewError, conflict, safeFailure, remoteErrors, remoteError, fullSha } from './review-error.js'
// Older saved remote approvals and new conversational instructions both carry two pinned revisions.
const pinnedIntent = intent => !!(intent?.instruction || intent?.remoteCandidate || intent?.solverPinned)
const solverApprovalPins = rec => ({headSha:rec.review?.headSha,baseSha:rec.review?.baseSha,
  stage:solverApprovalOperation(rec)})
const publishedHead = rec => rec.publishedSha ?? rec.review?.publishedSha ?? ''
const reviewPhases = ['awaiting-approval', 'needs-decision']
const ownerDispatchChanged = () => conflict('派工依据已变化，请核对当前轮、仓库配置和工作树。')
// Bind a deferred action to this physical checkout, not to a path another checkout may occupy later.
function ownerCheckoutPin(path) {
  try {
    const checkout = realpathSync(path), gitDir = join(checkout,'.git')
    const identity = p => { const {dev,ino} = statSync(p,{bigint:true}); return [String(dev),String(ino)] }
    if (realpathSync(gitDir) !== gitDir) return null
    return createHash('sha256').update(JSON.stringify([checkout,identity(checkout),identity(gitDir)])).digest('hex')
  } catch { return null }
}
const localReviewGuide = '请在本机 Chronos 中查看该议题并提交审核决定。GitHub 评论不能代为审批。'

const LABEL_COLORS = { queued: 'c5def5', working: 'fbca04', awaitingApproval: '0e8a16', needsDecision: 'd93f0b', done: 'c5def5', failed: 'b60205', blocked: '9e6a03' }
// The watcher becomes usable (decisions, instructions) as soon as its records
// and engine exist; warming the issue cursor must not delay that.
const FIRST_POLL_BUDGET_MS = 15000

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
  constructor({ config, profileContext, github, git, state, queue, runSession, runTests, preflightResume, isSessionWorking, pstackHostSession, readSavedDispatchConfig, isOwnerDispatchSessionWorking, invokeSolver = cliSolver, logger = console, now = () => new Date() }) {
    Object.assign(this, { config, profileContext, github, git, state, queue, runSession, runTests, preflightResume, isSessionWorking, pstackHostSession, readSavedDispatchConfig, isOwnerDispatchSessionWorking, invokeSolver, logger, now })
    this.pstackHostBackend = pstackHostSession && createPstackHostBackend(pstackHostSession, () => this.now().getTime())
    this.repoInfo = new Map()
    this.labelTasks = new Map()
    this.issueLabelTasks = new Map()
    this.pendingReviews = new Map()
    this.retryPolicyChecks = new Map()
    this.timer = null
    this.solverTimer = null
    this.stopped = false
    this.verificationAbort = new AbortController()
    this.polling = null
    this.startupPoll = null
    // Read-only lifecycle facts for the management status view.
    this.startedAt = null
    this.lastPollAt = null
    this.pollErrors = new Map()
  }

  // ---------- lifecycle ----------

  async start() {
    // Repositories are independent: probe them together so one slow API call
    // does not serialize the other eight.
    await Promise.all(this.repos().map(async (repoCfg) => {
      if (this.stopped) return
      try { await this.setupRepo(repoCfg) } catch (err) { this.logger.warn(`[chronos] ${repoCfg.repo}: setup failed: ${err.message}`) }
    }))
    if (this.stopped) return
    this.startedAt = this.now().toISOString()
    for (const { repo, number } of this.state.interrupted()) {
      const repoCfg = this.repos().find((r) => r.repo === repo)
      if (repoCfg) {
        const rec = this.state.getIssue(repo, number)
        if (rec.ownerDispatchStart && !this.repoInfo.has(repo)) continue
        if (rec.mergeIntent || rec.mergeReceipt) this.queue.push(this.key(repoCfg, number), () => this.reconcile(repoCfg, number))
        else if (rec.instructionPending) {
          // This authority belonged to a single live turn. Do not replay it or enter ordinary fix policy.
          const reason = '上轮审批意见执行中断；未重放，请核对当前工作后发送新意见。'
          await recoverInstruction(this, repoCfg, rec, reason)
        } else this.enqueueProcess(repoCfg, number, { resume: true, note: rec.retryNote ?? '插件重启前这个任务没有完成，请检查当前进度后继续。' })
      }
    }
    // The first poll restores owner jobs only after writer recovery and repository setup.
    if (this.stopped) return
    await this.firstPoll()
    if (!this.stopped) {
      this.timer = setInterval(() => { this.pollAll().catch(() => {}) }, this.config.pollIntervalSec * 1000)
      if (this.repos().some(r => newIssueMode(this.config,r) !== 'legacy' || this.state.records(r.repo).some(i => i.solver === 'pstack' && ['working','queued'].includes(i.phase)))) this.solverTimer = setInterval(() => {
        for (const r of this.repos()) this.pollSolverRounds(r)
      }, 3000)
    }
  }

  /**
   * The first poll only warms the issue cursor. A remote that hangs must not
   * decide when the panel becomes usable, so readiness is bounded by a budget
   * while the poll itself keeps running in the background.
   */
  async firstPoll() {
    const poll = this.pollAll()
    this.startupPoll = poll.then(() => {}, () => {})
    let budget
    const limit = new Promise((done) => { budget = setTimeout(done, FIRST_POLL_BUDGET_MS) })
    try { await Promise.race([this.startupPoll, limit]) } finally { clearTimeout(budget); this.startupPoll = null }
  }

  stop() {
    this.stopped = true
    this.verificationAbort.abort()
    clearInterval(this.timer)
    clearInterval(this.solverTimer) // legacy CLI rounds continue independently
    const hostStopped = this.pstackHostBackend?.stop()
    this.timer = null
    this.queue.stop()
    for (const reject of this.pendingReviews.values()) reject(reviewError(503, 'Watcher stopped before the action started.'))
    this.pendingReviews.clear()
    this.retryPolicyChecks.clear()
    return Promise.all([this.polling, this.queue.onIdle(), hostStopped]).then(() => Promise.all([...this.issueLabelTasks.values()]))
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
    // Label upkeep is cosmetic: it must not gate the first usable read, so it
    // runs beside the poll and is retried only after a failed attempt.
    if (!this.labelTasks.has(repoCfg.repo)) this.labelTasks.set(repoCfg.repo, this.ensureLabels(repoCfg).catch(() => {}))
  }

  async ensureLabels(repoCfg) {
    for (const [key, color] of Object.entries(LABEL_COLORS)) {
      const name = this.config.labels[key]
      if (!name) continue
      if (this.stopped) return
      await this.github.ensureLabel(repoCfg.repo, name, color).catch(() => {})
    }
  }

  /** Repo creator (a user-owned repo's owner) plus the configured list. */
  isTrusted(repoCfg, login) {
    if (!login) return false
    const lc = login.toLowerCase()
    if (repoCfg.trustedAuthors.some((a) => a.toLowerCase() === lc)) return true
    return this.#repoOwner(repoCfg, lc)
  }

  #repoOwner(repoCfg, login) {
    const info = this.repoInfo.get(repoCfg.repo)
    return !!info && info.ownerType === 'User' && info.ownerLogin.toLowerCase() === login
  }

  /**
   * Frozen once when a native issue is queued. The repository owner counts only
   * for a user-owned repository; an organization must be listed explicitly.
   */
  isMaintainer(repoCfg, login) {
    if (!login) return false
    const lc = login.toLowerCase()
    if ((repoCfg.maintainers ?? []).some((a) => a.toLowerCase() === lc)) return true
    return this.#repoOwner(repoCfg, lc)
  }

  // ---------- polling ----------

  pollAll() {
    if (this.stopped) return Promise.resolve()
    return this.polling ??= this.#pollOnce().finally(() => { this.polling = null })
  }

  async #pollOnce() {
    await Promise.all(this.repos().map(async repoCfg => {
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
    }))
    if (!this.stopped) this.lastPollAt = this.now().toISOString()
  }

  pollSolverRounds(repoCfg) {
    for (const rec of Object.values(this.state.repo(repoCfg.repo).issues)) {
      if (rec.queuedOwnerDispatch || (rec.ownerDispatchStart && !this.repoInfo.has(repoCfg.repo))) continue
      if (rec.queuedRetry) { this.enqueueRetry(repoCfg, rec); continue }
      if (rec.solver === 'pstack' && roundAction(decideNextAction(rec,this.now().getTime()).action)) this.enqueueProcess(repoCfg, rec.number)
    }
    if (this.repoInfo.has(repoCfg.repo)) {
      const queued = this.state.records(repoCfg.repo).filter(rec => rec.queuedOwnerDispatch)
      queued.sort((a,b) => (a.queuedOwnerDispatch.order ?? 0) - (b.queuedOwnerDispatch.order ?? 0))
      for (const rec of queued) this.enqueueOwnerDispatch(repoCfg, rec)
    }
    this.queue.drain() // native writers can release their slot outside a queue job
  }

  async poll(repoCfg) {
    const r = this.state.repo(repoCfg.repo)
    if (!r.startedAt) {
      const nowIso = this.now().toISOString()
      const fresh = this.config.startFrom === 'now'
      this.state.setCursor(repoCfg.repo, { startedAt: nowIso, issuesSince: fresh ? nowIso : '' })
    }
    // Observe uncertain remote outcomes without resending a merge or requiring a plugin restart.
    for (const rec of Object.values(r.issues)) if (!this.stopped && pinnedIntent(rec.mergeIntent) && !rec.mergeReceipt) {
      this.queue.push(this.key(repoCfg, rec.number), () => this.reconcile(repoCfg, rec.number))
    }
    this.pollSolverRounds(repoCfg)
    if (!this.stopped) await this.pollSolverDeliveries(repoCfg) // scans persisted records, not today's intake mode
    if (!this.stopped) await this.pollIssues(repoCfg)
    if (!this.stopped) await pollFailedBaselines(this,repoCfg)
    if (!this.stopped) probeRepository(this,repoCfg)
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
    const discovered = []
    // A display scope only, not a grant. An unavailable checkout must not prevent intake.
    let workspacePath
    try { workspacePath = realpathSync(repoCfg.path) } catch { /* dispatch reports the checkout failure */ }
    const issues = await this.github.listIssues(repoCfg.repo, r.issuesSince)
    if (this.stopped) return
    const observed = new Map(issues.map(issue => [issue.number, issue]))
    let cursor = r.issuesSince, held = ''
    for (const issue of issues) {
      if (issue.updated_at > (cursor || '')) cursor = issue.updated_at
      if (issue.pull_request) continue
      let known = this.state.getIssue(repoCfg.repo, issue.number)
      if (nativeFeedback(known) && known.solverTask && !known.mergeIntent && !known.finishPending) {
        const sampled = (activeWriter(known) || !this.queue.has(this.key(repoCfg,issue.number))) && await observeFeedback(this,repoCfg,issue,known).catch(() => false)
        if (!sampled && (!held || issue.updated_at < held)) held = issue.updated_at
        if (this.stopped) return
        known = this.state.getIssue(repoCfg.repo, issue.number)
      }
      if (issue.state === 'closed') {
        // Observe an external close; never infer a merge from it, but do end the
        // work it started: a clean checkout is not evidence the user still needs.
        if (known && !known.mergeIntent && !known.mergeReceipt && known.phase !== 'done') {
          if (this.queue.has(this.key(repoCfg, issue.number))) {
            if (!held || issue.updated_at < held) held = issue.updated_at
          } else if ([...reviewPhases, 'failed'].includes(known.phase) || known.phase === 'queued' && known.dispatchWait === gitReadWait) {
            this.state.putIssue(repoCfg.repo, issue.number, { phase: 'done', ...(known.dispatchWait && {dispatchWait:null}),
              ...(known.queuedOwnerDispatch && {queuedOwnerDispatch:null}) })
            await this.cleanupClosedCheckout(repoCfg, known)
          }
        }
        continue
      }
      if (known || issue.state !== 'open') continue
      if (this.config.startFrom === 'now' && issue.created_at < r.startedAt) continue
      // Record all detections before awaiting DSH readiness. A restart after
      // advancing the cursor must still be able to find unbound issues.
      this.state.putIssue(repoCfg.repo, issue.number, {phase:'queued', dispatchWait:'checking', author:issue.user?.login,
        solverInitiatorMaintainer:this.isMaintainer(repoCfg, issue.user?.login), title:issue.title, ...(workspacePath && {workspacePath})})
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
    for (const rec of waiting) {
      if (this.stopped) return
      try { await this.retryWaitingIssue(repoCfg, rec, observed.get(rec.number), ready) }
      catch (error) { retryError ??= error }
    }
    if (retryError) throw retryError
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
    // so a closure cannot trigger work under stale intake evidence.
    try { issue ??= await this.github.getIssue(repo.repo, rec.number) }
    catch (err) { if (err.githubStatus !== 404 && err.githubStatus !== 410) throw err }
    if (this.stopped || this.state.getIssue(repo.repo, rec.number) !== rec) return
    if (issue?.state !== 'open' || issue.pull_request) {
      this.state.putIssue(repo.repo, rec.number, {phase:'done', dispatchWait:null})
      return
    }
    const fields = rec.author === issue.user?.login && rec.title === issue.title ? {} : {author:issue.user?.login, title:issue.title}
    await this.queueNewIssue(repo, rec.number, fields, dispatch)
  }

  key(repoCfg, number) { return `${repoCfg.repo}#${number}` }

  solverBusy(repo, number) {
    // RPC acceptance does not release the slot. Active writers, local verification,
    // and publishing hold the repo slot; remote CI waiting or human decisions do not.
    return Object.entries(this.state.data.repos).some(([name, row]) => name.toLowerCase() === repo.repo.toLowerCase() &&
      Object.values(row.issues).some(rec => rec.number !== number && (
        (rec.solverTask && rec.solverSnapshot?.state !== 'finished' &&
          (rec.solverRoute !== 'host' || !rec.solverQuarantined || this.pstackHostBackend?.hasActive(rec.solverTask.runId))) ||
        (!rec.mergeIntent && !rec.mergeReceipt && !rec.solverQuarantined &&
          (rec.phase === 'working' && (rec.solverPublishing || rec.solverSnapshot?.state === 'finished'))))))
  }

  enqueueProcess(repoCfg, number, opts = {}) {
    const saved = this.state.getIssue(repoCfg.repo,number)
    if (!saved) return false
    const observe = saved.solverTask && !opts.source
    const key = this.key(repoCfg, number)
    const pushed = this.queue.push(key, () => {
      if (this.stopped || this.state.getIssue(repoCfg.repo,number) !== saved) return
      return this.processIssue(repoCfg, number, opts)
    }, () => observe || !this.solverBusy(repoCfg, number))
    if (pushed && saved.phase === 'queued' && !this.queue.active.has(key)) void this.syncLabels(repoCfg, number, 'queued')
    return pushed
  }

  enqueueRetry(repoCfg, rec) {
    return this.queue.push(this.key(repoCfg, rec.number), async () => {
      if (this.stopped || this.state.getIssue(repoCfg.repo, rec.number)?.queuedRetry !== rec.queuedRetry) return
      const { queuedRetry } = rec
      const { revision, note } = queuedRetry
      const check = this.retryPolicyChecks.get(queuedRetry)
      try {
        if (check && !check(this.state.getIssue(repoCfg.repo, rec.number))) throw conflict('Issue or review policy changed.')
        await this.#applyReview(repoCfg, { action:'retry', number:rec.number, revision, note, queuedRetry }, undefined, check)
      } catch (err) {
        const latest = this.state.getIssue(repoCfg.repo, rec.number)
        if (this.stopped || latest?.queuedRetry !== queuedRetry) return
        if (latest.revision !== revision || latest.mergeIntent || latest.mergeReceipt) {
          this.state.putIssue(repoCfg.repo, rec.number, { queuedRetry:null })
          await this.syncLabels(repoCfg, rec.number, latest.phase, latest.attentionKind)
          return
        }
        const message = safeFailure(err, '未能安全派发排队中的执行轮。')
        await this.setPhase(repoCfg, rec.number, 'needs-decision', { queuedRetry:null, attentionKind:'blocked', reviewFailure:message, reasons:[message] })
      } finally {
        this.retryPolicyChecks.delete(queuedRetry)
      }
    }, () => !this.solverBusy(repoCfg, rec.number))
  }

  ownerDispatchAllowed(repo, rec, input, queued, checkSavedPolicy) {
    if (this.stopped || !this.repos().includes(repo) || rec?.revision !== input.revision ||
        (rec.queuedOwnerDispatch ?? null) !== (queued ?? null) ||
        this.isSessionWorking?.(rec) || this.isOwnerDispatchSessionWorking?.(rec)) return false
    if (!(input.action === 'redispatch' ? canRedispatch(repo,rec,queued) : canDispatchFailedRound(repo,rec,this,input.action,queued))) return false
    // The production reader is available on a fresh watcher, not just in the POST.
    // Non-Host fixtures may exercise the immediate path with the adapter's reader.
    if (queued && (!this.readSavedDispatchConfig || repo.permissionMode !== 'workspace-write')) return false
    if (this.readSavedDispatchConfig && !matchesOwnerDispatchPolicy(this.config,this.readSavedDispatchConfig(),repo,rec,queued?.policyPin,input.action)) return false
    return (!queued || ownerCheckoutPin(repo.path) === queued.checkoutPin) && (!checkSavedPolicy || checkSavedPolicy(rec) === true)
  }

  ownerStartAllowed(repo, rec, pin, checkSavedPolicy) {
    return !!pin && !this.stopped && this.repos().includes(repo) &&
      ownerCheckoutPin(repo.path) === pin.checkoutPin && ownerDispatchPolicyPin(this.config,repo,rec) === pin.policyPin &&
      (!pin.oldSessionId || !this.isOwnerDispatchSessionWorking?.({...rec, sessionId:pin.oldSessionId})) &&
      (this.readSavedDispatchConfig
        ? matchesOwnerDispatchPolicy(this.config,this.readSavedDispatchConfig(),repo,rec,pin.policyPin)
        : checkSavedPolicy?.() === true)
  }

  async applyOwnerDispatch(repo, input, queued, checkSavedPolicy) {
    const {number,revision,action} = input, prior = this.state.getIssue(repo.repo,number)
    const checkoutPin = queued?.checkoutPin ?? ownerCheckoutPin(repo.path)
    const policyPin = queued?.policyPin ?? ownerDispatchPolicyPin(this.config,repo,prior)
    const authorized = () => !!checkoutPin && ownerCheckoutPin(repo.path) === checkoutPin && ownerDispatchPolicyPin(this.config,repo,prior) === policyPin &&
      this.ownerDispatchAllowed(repo,this.state.getIssue(repo.repo,number),input,queued,checkSavedPolicy)
    if (!authorized()) throw ownerDispatchChanged()
    const reset = action === 'reset-rerun'
    await this.processIssue(repo,number,{ownerDispatch:action,queuedOwnerDispatch:queued,checkoutPin,checkSavedPolicy:authorized,
      checkStartPolicy:checkSavedPolicy && (() => checkSavedPolicy(prior)),
      ...(isFailedDispatch(action) && {reset,ownerRetry:!reset,stashFailed:!reset,rebindContainer:!matchesSolverPolicy(repo,prior),
        source:'retry',parentRunId:revision,baseSha:prior.solverTask.task.target.baseSha,headSha:solverRetryHead(prior),
        note:reset ? '维护者请求从最新目标分支开始新一轮；不要恢复旧会话或应用旧暂存。' : '维护者请求重试原任务。'})})
    const latest = this.state.getIssue(repo.repo,number)
    if (latest?.revision === revision && latest.phase !== 'done') throw ownerDispatchChanged()
  }

  enqueueOwnerDispatch(repo, rec) {
    const {queuedOwnerDispatch:queued} = rec, {number} = rec, key = this.key(repo,number)
    const pushed = this.queue.push(key, async () => {
      const latest = () => this.state.getIssue(repo.repo,number)
      if (this.stopped || latest()?.queuedOwnerDispatch !== queued) return
      try {
        await this.applyOwnerDispatch(repo,{action:queued.action,number,revision:queued.revision},queued)
      } catch (err) {
        const current = latest()
        if (this.stopped || current?.queuedOwnerDispatch !== queued) return
        if (current.revision !== queued.revision || current.mergeIntent || current.mergeReceipt || !['failed','needs-decision'].includes(current.phase)) {
          this.state.putIssue(repo.repo,number,{queuedOwnerDispatch:null})
          await this.syncLabels(repo,number,current.phase,current.attentionKind)
          return
        }
        const message = safeFailure(err,'未能安全派发排队中的执行轮。')
        await this.setPhase(repo,number,current.phase,{queuedOwnerDispatch:null,attentionKind:'blocked',reviewFailure:message,reasons:[message]})
      }
    }, () => !this.solverBusy(repo,number))
    if (pushed && !this.queue.active.has(key)) void this.syncLabels(repo,number,'queued')
    return pushed
  }

  /** Only the authenticated local-owner adapter may submit a review action. */
  async reviewAction(repoCfg, input, actor, checkSavedPolicy) {
    if (actor !== 'local' || (checkSavedPolicy !== undefined && typeof checkSavedPolicy !== 'function')) throw reviewError(400, 'Invalid owner review action.')
    const instruction = input?.action === 'instruction', ownerDispatch = input?.action === 'redispatch' || isFailedDispatch(input?.action)
    if (ownerDispatch && typeof checkSavedPolicy !== 'function') throw reviewError(400, 'Invalid owner dispatch action.')
    if (instruction && (typeof input.note !== 'string' || !input.note.trim() || input.note.length > 2000 ||
      (('headSha' in input || 'baseSha' in input) && !(fullSha(input.headSha) && fullSha(input.baseSha))))) throw reviewError(400, 'Invalid owner instruction.')
    if (!input || !Number.isSafeInteger(input.number) || input.number < 1 || !(instruction || ownerDispatch || ['approve', 'retry'].includes(input.action))
      || typeof input.revision !== 'string' || !input.revision || typeof (input.note ?? '') !== 'string') {
      throw reviewError(400, 'Invalid review action.')
    }
    if (this.stopped) throw reviewError(503, 'Watcher stopped.')
    input = { ...input } // never retain a caller-mutable authority object across awaits
    const key = this.key(repoCfg, input.number)
    const sanitize = err => err instanceof ReviewError ? err : err?.code === 'CHRONOS_GIT_READ_UNAVAILABLE'
      ? Object.assign(reviewError(503,'Git remote read unavailable.'),{code:err.code})
      : instruction && err?.status === 409 && Object.hasOwn(remoteErrors, err.code)
        ? remoteError(err.code) : reviewError(503, 'Could not verify the current review.')
    const current = this.state.getIssue(repoCfg.repo, input.number)
    if (current?.queuedRetry || current?.queuedOwnerDispatch) throw conflict('Issue already queued or running.')
    if (ownerDispatch) {
      try {
        if (this.queue.has(key) || !this.ownerDispatchAllowed(repoCfg,current,input,null,checkSavedPolicy)) throw ownerDispatchChanged()
        if (this.queue.repoActive(repoCfg.repo) || this.solverBusy(repoCfg,input.number)) {
          // No deferred writer in a read-only repo or without a restart-safe policy reader.
          if (repoCfg.permissionMode !== 'workspace-write') throw conflict('仓库为只读，不能排队派工。')
          const checkoutPin = ownerCheckoutPin(repoCfg.path)
          if (!checkoutPin || !this.readSavedDispatchConfig) throw ownerDispatchChanged()
          const {action,revision} = input
          const order = this.state.records(repoCfg.repo).reduce((n,rec) => Math.max(n,rec.queuedOwnerDispatch?.order ?? 0),0) + 1
          const queued = this.state.putIssue(repoCfg.repo,input.number,{queuedOwnerDispatch:{action,revision,checkoutPin,order,
            policyPin:ownerDispatchPolicyPin(this.config,repoCfg,current)}})
          this.enqueueOwnerDispatch(repoCfg,queued)
          return {ok:true,action,number:input.number,queued:true}
        }
      } catch (err) { throw sanitize(err) }
    }
    if (input.action === 'retry' && current?.solver === 'pstack' && (this.queue.repoActive(repoCfg.repo) || this.solverBusy(repoCfg, input.number))) {
      try {
        if (this.queue.has(key) || (checkSavedPolicy && !checkSavedPolicy(current))) throw conflict('Issue or review policy changed.')
        const retry=this.solverRetryOptions(repoCfg,current,input,checkSavedPolicy)
        if (retry.rebindContainer) throw conflict('隔离执行设置已改变；请等当前任务结束再明确重试。')
        if (current.mergeReceipt) throw conflict('请等当前任务结束再继续已合入的议题。')
        const queued = this.state.putIssue(repoCfg.repo, input.number, { queuedRetry: { revision: input.revision, note: input.note ?? '' } })
        if (checkSavedPolicy) this.retryPolicyChecks.set(queued.queuedRetry, checkSavedPolicy)
        this.enqueueRetry(repoCfg, queued)
        void this.syncLabels(repoCfg, input.number, 'queued')
        return { ok:true, action:input.action, number:input.number, queued:true }
      } catch (err) { throw sanitize(err) }
    }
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
          else if (ownerDispatch) await this.applyOwnerDispatch(repoCfg,input,undefined,checkSavedPolicy)
          else {
            if (checkSavedPolicy && checkSavedPolicy(this.state.getIssue(repoCfg.repo, input.number)) !== true) throw conflict('Issue or review policy changed.')
            await this.#applyReview(repoCfg,input,accept,checkSavedPolicy)
          }
          accept({ ok: true, action: input.action, number: input.number })
        } catch (err) { reject(sanitize(err)) }
      }, () => !this.solverBusy(repoCfg, input.number))) return reject(conflict('Issue already queued or running.'))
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
  async stashFailedRound(repoCfg, number, revision, beforeWrite) {
    const rec = this.state.getIssue(repoCfg.repo, number)
    if (!rec || (rec.phase !== 'failed' && !(rec.phase==='needs-decision' && rec.solverHostInterrupted)) || rec.solver !== 'pstack' || !rec.worktree) return null
    const wt = await this.git.issueLocation(repoCfg, number, this.config.worktreeRoot)
    if (!existsSync(wt.dir) || !(await this.git.dirtyFiles(wt.dir)).length) return null
    try {
      const stash = await this.git.stash(wt.dir, `chronos retry ${repoCfg.repo}#${number} ${revision}`,beforeWrite)
      this.state.putIssue(repoCfg.repo, number, { solverStash: stash,
        ...(rec.solverStash && {solverResetStashes:[...(rec.solverResetStashes ?? []),rec.solverStash]}) })
      return stash
    } catch {
      throw conflict('上一轮未提交的改动无法暂存；请先在该工作树中提交或清理，再重新执行。')
    }
  }

  solverRetryOptions(repoCfg, rec, { revision, note = '' }, checkSavedPolicy) {
    const rebindContainer=canRebindFailedContainer(repoCfg,rec) && checkSavedPolicy?.(rec) === true
    if (!revision || rec.revision !== revision || ((rec.mergeReceipt || ![...reviewPhases,'failed'].includes(rec.phase)) && !completedFeedback(rec)) || rec.mergeIntent ||
      !this.repos().includes(repoCfg) || (!matchesSolverPolicy(repoCfg,rec) && !rebindContainer) || rec.solverQuarantined || rec.solverResetIntent || rec.solverPublishing || rec.solverCancel) throw conflict('执行器或本轮凭据不可核验。')
    this.assertSessionNotWorking(rec)
    const parent=rec.solverTask, snapshot=rec.solverSnapshot
    if (parent && (parent.runId !== revision || snapshot?.runId !== revision || snapshot.state !== 'finished')) throw conflict('上一轮尚未封存。')
    if (!parent && (rec.worktree || rec.review || rec.sessionId || rec.solverSnapshot)) throw conflict('无法确认原记录。')
    return parent ? {source:note?'maintainer':'retry',parentRunId:parent.runId,baseSha:parent.task.target.baseSha,
      headSha:solverRetryHead(rec),note:note || '维护者请求重试原任务。',...(rebindContainer && {rebindContainer:true})} : {}
  }

  async #applyReview(repoCfg, { action, number, revision, note = '', headSha, baseSha, stage, queuedRetry }, accepted, checkSavedPolicy) {
    const rec = this.state.getIssue(repoCfg.repo, number)
    if (!rec) throw reviewError(404, 'Issue not found.')
    const continuation=action==='retry' && completedFeedback(rec)
    if (!rec.revision || revision !== rec.revision || rec.mergeIntent || (!continuation && (rec.mergeReceipt ||
      !(action === 'approve' ? reviewPhases : [...reviewPhases, 'failed']).includes(rec.phase)))) {
      throw conflict('Issue changed or has no current review evidence.')
    }
    if (rec.solver !== 'pstack' && (rec.solverTask || rec.solverSnapshot || rec.sessionBackend === 'pstack')) throw conflict('执行器凭据不一致。')
    if (rec.solver === 'pstack') {
      this.assertSessionNotWorking(rec)
      if (action === 'approve') {
        if (!this.repos().includes(repoCfg) || !matchesSolverPolicy(repoCfg,rec) || rec.solverQuarantined || rec.solverResetIntent || rec.solverPublishing || rec.solverCancel) throw conflict('执行器或本轮凭据不可核验。')
        const pins=solverApprovalPins(rec)
        if (rec.solverTask?.runId!==revision || rec.solverSnapshot?.runId!==revision || rec.solverSnapshot?.result?.status!=='candidate_ready' ||
            !fullSha(headSha) || !fullSha(baseSha) || headSha!==pins.headSha || baseSha!==pins.baseSha || stage!==pins.stage) throw conflict('审批阶段或目标版本已变化。')
        return this.approveSolver(repoCfg,number,{revision,actor:'local',source:'gui',headSha,baseSha,stage})
      }
      const opts=this.solverRetryOptions(repoCfg,rec,{revision,note},checkSavedPolicy), parent=rec.solverTask
      // For a sealed round, preflight the old pins before stashing or changing
      // the record. The next round itself records that it needs approval.
      if (!parent) this.state.putIssue(repoCfg.repo,number,{reviewRequested:true})
      await this.processIssue(repoCfg,number,{...opts,queuedRetry,checkSavedPolicy,afterMerge:!!(continuation && rec.mergeReceipt),...(parent && {ownerRetry:true,stashFailed:rec.phase === 'failed'}),
        ...(opts.rebindContainer && {checkoutPin:ownerCheckoutPin(repoCfg.path),checkStartPolicy:()=>checkSavedPolicy(rec)})})
      const latest = this.state.getIssue(repoCfg.repo,number)
      if (latest?.revision === revision && !(queuedRetry && latest.phase === 'done')) throw conflict('未能安全派发新的执行轮。')
      accepted?.({ok:true,action,number})
      return
    }
    // A remote proposal is approved only through the two explicitly pinned tips, never via the legacy action.
    if (rec.review?.remoteCandidate) throw remoteError('REMOTE_CANDIDATE_CHANGED')
    const target = await this.checkTarget(repoCfg, rec)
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
    // preflight before applying a local review action.
    this.assertSessionNotWorking(rec)
    if (action === 'retry') {
      this.state.putIssue(repoCfg.repo, number, { phase: 'queued', retryNote: note, reviewRequested: true })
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
    await this.syncLabels(repoCfg, number, phase, patch.attentionKind)
  }

  syncLabels(repoCfg, number, phase, kind) {
    const key = this.key(repoCfg, number), L = this.config.labels
    const byPhase = { queued: L.queued, working: L.working, 'awaiting-approval': L.awaitingApproval, 'needs-decision': L.needsDecision, done: L.done, failed: L.failed }
    const want = phase === 'needs-decision' && kind !== 'major' ? L.blocked : byPhase[phase]
    const previous = this.issueLabelTasks.get(key)
    const task = (previous ?? Promise.resolve()).then(async () => {
      for (const label of new Set([...Object.values(byPhase), L.blocked].filter(Boolean))) {
        if (label !== want) await this.github.removeLabel(repoCfg.repo, number, label).catch(() => {})
      }
      if (want) await this.github.addLabels(repoCfg.repo, number, [want]).catch(() => {})
    }).finally(() => { if (this.issueLabelTasks.get(key) === task) this.issueLabelTasks.delete(key) })
    this.issueLabelTasks.set(key, task)
    return task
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
      await this.setPhase(repoCfg, number, 'done', { note: 'issue closed or not an issue' })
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
    let stageFailure = '会话后端不匹配，请核对仓库的会话配置。'
    try {
      if (this.config.sessionBackend !== 'cli' || (rec.sessionBackend && rec.sessionBackend !== 'cli')) throw new Error('不支持这个会话后端，未投递提示词。')
      stageFailure = '工作树准备失败，请核对本地仓库、目标分支和已有工作树。'
      const target = rec.reviewTarget ? await this.checkTarget(repoCfg, rec) : await this.target(repoCfg, number)
      this.state.putIssue(repoCfg.repo, number, { workspacePath: target.checkout, reviewTarget: target, retryNote: note })
      if (existsSync(target.dir)) await this.checkWorktree(target, rec.review?.headSha)
      await this.checkPublication(target, publishedSha)
      const wt = await this.git.prepareWorktree(repoCfg, number, this.config.worktreeRoot, { existing: rec })
      await this.checkWorktree(target, rec.review?.headSha)
      const resultPath = join(wt.dir, RESULT_DIR, 'result.json')
      clearResult(resultPath)
      // A legacy session ID has no durable binding to this backend/worktree.
      const sessionId = resume && wt.reused && rec.sessionBackend === 'cli' ? rec.sessionId || '' : ''
      const prompt = buildPrompt({
        repoCfg, issue, branch: wt.branch, base: wt.base, resultPath,
        note, resumed: !!sessionId, reviewRequested,
      })
      this.state.putIssue(repoCfg.repo, number, { workspacePath: wt.repoPath, repoPath: wt.repoPath, commonDir: wt.commonDir,
        worktree: wt.dir, branch: wt.branch, sessionBackend: 'cli', sessionId })
      const logFile = join(this.config.storageDir, 'logs', `${repoCfg.owner}__${repoCfg.name}`, `issue-${number}.ndjson`)
      stageFailure = '会话执行失败，请核对本机 DSH 命令和会话日志。'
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
      stageFailure = '会话结果核验失败，请核对工作树状态和本轮提交。'
      this.state.putIssue(repoCfg.repo, number, { sessionId: run.sessionId || sessionId, exitCode: run.code })

      await this.checkWorktree(target)
      const { result, error, functionalChange } = readResult(resultPath)
      const commitsAhead = await this.git.commitsAhead(wt.dir, wt.base)
      let dirty = await this.git.dirtyFiles(wt.dir)
      const headSha = await this.git.head(wt.dir)
      let verify = null
      if (repoCfg.testCommand && commitsAhead > 0) {
        stageFailure = '测试执行异常，请核对测试命令和本机测试环境。'
        verify = await this.runTests({ command: repoCfg.testCommand, cwd: wt.dir })
        stageFailure = '测试后核验失败，请核对工作树状态和本轮提交。'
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
      stageFailure = '处理本轮结果时出错，请先核对远端议题和分支状态，避免重复操作。'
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
        : publicModelError(err?.code) ?? stageFailure
      await this.setPhase(repoCfg, number, 'failed', { error: reviewFailure, reviewFailure })
      await this.comment(repoCfg, number, `${reviewFailure}\n\n${localReviewGuide}`).catch(() => {})
    }
  }

  deliverSolver(repo, number, payload) { return deliver(this, repo, number, payload) }
  pollSolverDeliveries(repo) { return pollDeliveries(this, repo) }
  approveSolver(repo, number, authority) { return approveCandidate(this, repo, number, authority) }
  async verifySolverCommit(options) {
    const { verifySolverCommit } = await import('./solver-verification.js')
    return verifySolverCommit({...options,verificationNode:this.config.verificationNode,signal:this.verificationAbort.signal})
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
    const rec = this.state.getIssue(repoCfg.repo, number)
    const review = remoteReview ?? rec.review
    const existing = review.prNumber ? { number: review.prNumber } : await this.github.findOpenPull(repoCfg.repo, repoCfg.owner, wt.branch)
    const cleanTitle = rec?.workflowVersion === 'simple-v1' && typeof rec?.title === 'string' ? rec.title.replace(/[\r\n]+/g, ' ').trim() : ''
    const prTitle = cleanTitle ? `fix(#${number}): ${cleanTitle.slice(0, 90)}` : `Chronos: changes for issue #${number}`
    if (!existing) assertDeliveryPolicy(this,repoCfg,rec)
    const candidate = existing || await this.github.createPull(repoCfg.repo, {
      title: prTitle,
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
    if (intent.solverPinned && (intent.workflowVersion === 'simple-v1' || repoCfg.solverCiMode === 'local-only')) assertLocalPullReady(latest)
    Object.assign(intent, { prNumber: pr.number, prUrl: pr.html_url, verification: rec.review.verification })
    assertDeliveryPolicy(this,repoCfg,rec)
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
      assertDeliveryPolicy(this,repoCfg,rec)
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
