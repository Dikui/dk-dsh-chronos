import { attentionGroup, attentionKind, latestUnsuccessfulCheck } from './attention.js'
import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { fixBranch } from './git.js'
import { briefSummary, functionalChange } from './functional-change.js'
import { isModelSelection } from './model-selection.js'
import { boundLocalCi, candidateEvidence, recordedDeliveryGrant, simpleDelivery, solverApprovalOperation } from './solver-delivery.js'
import { carriedBaseline } from './pstack-candidate.js'
import { completedFeedback, feedbackFields } from './issue-feedback.js'
import { canDispatchFailedRound, canRedispatch, canRebindFailedContainer, dispatchWaitReason, matchesOwnerDispatchPolicy, matchesSolverPolicy, solverVerificationCommand } from './pstack-dispatch.js'
import { PHASES, StateStore } from './state.js'
import { recoveryFields, verificationProfile } from './issue-coordinator.js'
import { reportBlocks, inlineParts } from './report-format.js'

// Watch phases are observational: `error` means startup failed, not that the
// saved settings are unusable.
const WATCHER_PHASES = ['starting', 'running', 'error', 'stopped']
const ISSUES_PER_PAGE = 25
const SESSION = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// The host backend reports these failures as non-retryable for the sealed run,
// but they are exactly the cases where a fresh round is safe and useful.
const RETRYABLE_FAILURE_CODES = new Set(['model_unavailable', 'session_unavailable', 'worker_lost', 'deadline'])
const clip = (value, max) => typeof value === 'string' ? value.slice(0, max) : ''
const time = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null
const sessionId = (value) => typeof value === 'string' && SESSION.test(value) ? value : ''

function model(value) {
  if (!isModelSelection(value)) return null
  return { provider: value.provider, model: value.model, ...(value.reasoningEffort ? { reasoningEffort: value.reasoningEffort } : {}) }
}

// Public issue links only: an enterprise API origin is used as given, never a
// constructed path from anything but the configured repo and issue number.
export function issueUrl(repo, number, apiUrl) {
  try {
    const api = new URL(apiUrl || 'https://api.github.com')
    if (api.protocol !== 'https:') return ''
    const origin = api.origin === 'https://api.github.com' ? 'https://github.com' : api.origin
    return `${origin}/${repo}/issues/${number}`
  } catch { return '' }
}

// Job keys are `${repo}#${number}`; a repo never contains `#`.
function keyNumber(repo, key) {
  if (typeof key !== 'string' || !key.startsWith(`${repo}#`)) return null
  const number = Number(key.slice(repo.length + 1))
  return Number.isSafeInteger(number) && number > 0 ? number : null
}

function liveEngine(watcher) {
  const engine = watcher?.engine
  return engine && !engine.stopped ? engine : null
}

function readState(config, engine) {
  return engine?.state ?? new StateStore(config.storageDir)
}

export function queueNumbers(engine, repo, isSessionWorking) {
  const running = new Set(), queued = new Set()
  for (const key of engine?.queue?.active ?? []) {
    const number = keyNumber(repo, key)
    if (number) running.add(number)
  }
  for (const job of engine?.queue?.pending ?? []) {
    const number = keyNumber(repo, job?.key)
    if (number) queued.add(number)
  }
  return { running, queued, isSessionWorking }
}

export function phaseOf(rec, { running, queued, isSessionWorking }) {
  // Pending CI has no live writer, but is still active in the existing six-phase UI protocol.
  if (simpleDelivery(rec) && rec.phase === 'done' && rec.mergeReceipt) return 'done' // follow-up cleanup is not another processing attempt
  if (running.has(rec.number) || rec.phase === 'awaiting-ci') return 'working'
  if (rec.queuedOwnerDispatch && !rec.mergeReceipt && !rec.mergeIntent) return 'queued'
  if (!rec.mergeReceipt && !rec.mergeIntent && ['awaiting-approval', 'needs-decision', 'failed'].includes(rec.phase) && isSessionWorking?.(rec)) return 'working'
  if (rec.queuedRetry || queued.has(rec.number) && rec.phase !== 'working') return 'queued'
  return PHASES.includes(rec.phase) ? rec.phase : 'queued'
}

// Cheap local eligibility for the repository history and its POST. reviewAction
// still verifies Git identity, publication, open issue and revision under the queue lock.
function canResumeIssue(repoCfg, rec, engine, phase) {
  if (rec.solver === 'pstack' || !repoCfg.enabled || engine?.config?.sessionBackend !== 'cli' || engine.stopped || rec.sessionBackend !== 'cli'
    || !['awaiting-approval', 'needs-decision', 'failed'].includes(phase) || rec.mergeIntent || rec.mergeReceipt
    || !sessionId(rec.sessionId) || typeof rec.revision !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(rec.revision)
    || typeof rec.worktree !== 'string' || !isAbsolute(rec.worktree) || rec.reviewTarget?.dir !== rec.worktree
    || rec.reviewTarget.repo !== repoCfg.repo || rec.reviewTarget.number !== rec.number
    || rec.reviewTarget.branch !== rec.branch || rec.branch !== fixBranch(rec.number)) return false
  try {
    const dir = join(realpathSync(engine.config.worktreeRoot), `${repoCfg.owner}__${repoCfg.name}`, `issue-${rec.number}`)
    return rec.worktree === dir && realpathSync(dir) === dir && lstatSync(join(dir, '.git')).isFile()
  } catch { return false }
}

// Preserve the existing six phase groups/filters while making the wait visible.
export function solverCiFields(rec) {
  return rec.solver === 'pstack' && boundLocalCi(rec) ? {solverCiStatus:'not-required'} : {}
}
export function solverWait(rec) {
  if (rec.solver !== 'pstack' || rec.mergeIntent || rec.mergeReceipt) return null
  if (rec.phase === 'awaiting-ci') return boundLocalCi(rec) ? null : 'awaiting-ci'
  const snap = rec.solverSnapshot
  if (rec.phase === 'needs-decision' && rec.revision && rec.solverTask?.runId === rec.revision && snap?.runId === rec.revision
    && snap.state === 'finished' && snap.result?.status === 'needs_input') return 'needs-input'
  return null
}

// Older persisted holds advertised a now-retired command. Translate only the known
// system notice, never the solver's question or arbitrary issue/maintainer text.
function holdMessage(rec, text) {
  const oldNotice = text === '敏感变更尚未推送。请先审查本地差异；首次 /approve 仅发布候选供验证，合入需要另行批准' ||
    text === '敏感变更尚未推送。请在 Chronos 查看本地差异；批准推送仅发布修复分支，合入需要另行批准'
  return rec.solverPublishHold && oldNotice ? '此改动受仓库保护。本次同意只发布候选供验证，不会改动目标分支。' : text
}

// Only public decision evidence, never raw runner errors, diagnostics or transcripts.
export function waitingReasons(rec) {
  const question = solverWait(rec) === 'needs-input' ? briefSummary(rec.solverSnapshot.result.question, 160) : ''
  return [...new Set([question, ...[holdMessage(rec, rec.reviewFailure), rec.result?.decisionReason, ...(Array.isArray(rec.reasons) ? rec.reasons.slice(0, 16).map(s => holdMessage(rec, s)) : [])]
    .map(reason => typeof reason === 'string' ? briefSummary(reason.replace(/^会话判定需要确认：/, ''), 160) : '')].filter(Boolean))]
}

// A review belongs to an attempt in a particular checkout, not just to an issue number.
// Older history rows remain readable but never acquire evidence from another checkout.
const sha = v => typeof v === 'string' && /^(?:[\da-f]{40}|[\da-f]{64})$/.test(v) ? v : ''
function matchesReviewTarget(repo, rec) {
  const target = rec.reviewTarget, review = rec.review
  try {
    if (target?.repo !== repo.repo || target.number !== rec.number || !rec.workspacePath || realpathSync(repo.path) !== rec.workspacePath
      || target.checkout !== rec.workspacePath || target.branch !== fixBranch(rec.number) || rec.branch !== target.branch
      || target.baseBranch !== repo.baseBranch || target.remote !== repo.remote || target.mergeMode !== repo.mergeMode
      || (review && (review.repo !== repo.repo || review.branch !== target.branch || review.baseBranch !== target.baseBranch))) return false
    return true
  } catch { return false }
}

// This only describes which *specific* decision may be offered. The queue and
// delivery gate must verify the same stage and pins again against Git and CI.
export function solverApprovalStage(repo, rec, engine, phase) {
  if (phase !== 'awaiting-approval' || attentionKind(rec, phase) === 'blocked' || rec.phase !== phase || rec.mergeReceipt || rec.mergeIntent || rec.solverCancel || rec.solverQuarantined || rec.solverPublishing
    || engine?.supportsPinnedSolverApproval !== true || engine.stopped || repo.enabled !== true || !matchesSolverPolicy(repo, rec)
    || rec.solver !== 'pstack' || rec.sessionBackend !== 'pstack' || rec.review?.remoteCandidate || !matchesReviewTarget(repo, rec)) return null
  const { revision, solverTask: request, solverSnapshot: snap, review, reviewTarget: target } = rec
  if (typeof revision !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(revision) || request?.runId !== revision) return null
  try { candidateEvidence(request, snap, carriedBaseline(rec)) } catch { return null }
  const { issue, target: bound } = request.task, head = snap.result.headSha, command = solverVerificationCommand(repo,rec)
  if (issue.repo !== repo.repo || issue.number !== rec.number || bound.worktree !== target.dir || rec.worktree !== target.dir
    || ['checkout', 'branch', 'baseBranch'].some(k => bound[k] !== target[k]) || !sha(head) || !sha(snap.baseSha)
    || review?.headSha !== head || review.baseSha !== snap.baseSha || !(review.commitsAhead > 0)
    || review.verification?.status !== 'passed' || review.verification.headSha !== head || !command?.trim()
    || review.verification.command !== command || review.publishedSha !== (rec.publishedSha ?? '')) return null
  const stage = solverApprovalOperation(rec)
  if (stage !== 'merge') return review.publishedSha !== head ? stage : null
  if (repo.mergeMode === 'pr' || repo.solverRequiredChecks?.length) {
    const ci = rec.solverCi
    if ((repo.solverCiMode === 'local-only' ? !boundLocalCi(rec) : ci?.status !== 'passed') ||
      ci.runId !== revision || ci.headSha !== head || ci.baseSha !== snap.baseSha) return null
  }
  if (!rec.solverPublishHold && review.publishedSha === head) return 'merge'
  return null
}

// Both owner views and the queued mutation use the same capabilities. The saved
// editor configuration can change before the old watcher has released its queue.
function matchesSavedDecision(config, saved, repo, rec, rebindContainer) {
  const stored = saved?.repos?.find(r => r.repo === repo.repo)
  const globals = ['storageDir', 'worktreeRoot', 'githubApiUrl']
  if (rec.solverRoute==='host' && rec.workflowVersion==='simple-v1' && !repo.solverContainer) globals.push('verificationNode')
  if (rec.solverRoute === 'managed') globals.push('pstackCommand', 'pstackRunnerConfigFile')
  return stored?.enabled && isDeepStrictEqual(repo, stored) && globals.every(k => config[k] === saved[k]) &&
    (matchesSolverPolicy(repo, rec) || rebindContainer) && matchesReviewTarget(repo, rec)
}

export function canOfferFailedDispatch(config, saved, repo, rec, engine, phase, action) {
  return !engine?.stopped && phase === rec.phase && canDispatchFailedRound(repo,rec,engine,action) &&
    matchesReviewTarget(repo,rec) && matchesOwnerDispatchPolicy(config,saved,repo,rec,undefined,action)
}

export function solverDecisionFields(config, saved, repo, rec, engine, phase) {
  const retry = canOfferFailedDispatch(config,saved,repo,rec,engine,phase,'retry-failed') ? {canRetryFailed:true} : {}
  const rebindContainer=canRebindFailedContainer(repo,rec)
  if (rec.solver !== 'pstack' || !engine?.supportsPinnedSolverApproval || engine.stopped || rec.phase !== phase || rec.solverResetIntent ||
      !matchesSavedDecision(config,saved,repo,rec,rebindContainer)) return retry
  const stage = solverApprovalStage(repo, rec, engine, phase)
  const { solverTask:request, solverSnapshot:snapshot, reviewTarget:target } = rec
  const task = request?.task, result = snapshot?.result
  const canRequestChanges = (['awaiting-approval','needs-decision','failed'].includes(phase) || completedFeedback(rec)) &&
    rec.sessionBackend === 'pstack' && !rec.mergeIntent && (!rec.mergeReceipt || completedFeedback(rec)) && !rec.solverCancel && !rec.solverQuarantined && !rec.solverPublishing &&
    !rec.review?.remoteCandidate && typeof rec.revision === 'string' && request?.runId === rec.revision && snapshot?.runId === rec.revision &&
    task?.issue?.repo === repo.repo && task.issue.number === rec.number && typeof target.dir === 'string' && target.dir === rec.worktree && task.target?.worktree === target.dir &&
    ['checkout', 'branch', 'baseBranch'].every(k => task.target[k] === target[k]) &&
    snapshot.state === 'finished' && (['candidate_ready','needs_input','no_change'].includes(result?.status) ||
      (result?.status === 'failed' && (rebindContainer || result.retryable === true || RETRYABLE_FAILURE_CODES.has(result.code))))
  return { ...retry, ...(stage && { approvalStage:stage, baseSha:rec.review.baseSha, branch:rec.review.branch }), ...(canRequestChanges && { canRequestChanges:true }) }
}

export function canInstructIssue(repo, rec, engine, phase) {
  return matchesReviewTarget(repo, rec) && canResumeIssue(repo, rec, engine, phase)
}

export function canAnalyzeWorktree(repoCfg, rec, config, phase) {
  if (!rec || attentionGroup(attentionKind(rec, phase)) !== 'held') return false
  if (rec.mergeReceipt || rec.mergeIntent || rec.review?.remoteCandidate === true) return false
  if (typeof rec.revision !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(rec.revision)) return false
  if (typeof rec.worktree !== 'string' || !isAbsolute(rec.worktree)) return false
  if (typeof config?.worktreeRoot !== 'string' || typeof repoCfg?.repo !== 'string' || typeof repoCfg?.path !== 'string') return false
  const [owner, name] = repoCfg.owner && repoCfg.name ? [repoCfg.owner, repoCfg.name] : repoCfg.repo.split('/')
  if (!owner || !name) return false
  try {
    if (rec.workspacePath && realpathSync(repoCfg.path) !== rec.workspacePath) return false
    const dir = join(realpathSync(config.worktreeRoot), `${owner}__${name}`, `issue-${rec.number}`)
    return rec.worktree === dir && realpathSync(dir) === dir && lstatSync(dir).isDirectory() && lstatSync(join(dir, '.git')).isFile()
  } catch { return false }
}

export function pendingReview(repo, rec, engine, phase) {
  if (!matchesReviewTarget(repo, rec)) return null
  if (phase==='done' && completedFeedback(rec)) return {phase,target:rec.reviewTarget.baseBranch,summary:'',reasons:[],headSha:'',hasCommits:false,
    canDiff:false,canRemote:false,canInstruct:false,agentTest:'unknown',verification:'not-run',verificationSha:''}
  if (!['awaiting-approval', 'needs-decision', 'failed'].includes(phase) || rec.mergeReceipt) return null
  const target = rec.reviewTarget, review = rec.review, headSha = sha(review?.headSha)
  const hasCommits = !!headSha && Number.isSafeInteger(review.commitsAhead) && review.commitsAhead > 0
  const canAct = !!engine && !engine.stopped && repo.enabled === true && !rec.mergeIntent
    && typeof rec.revision === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(rec.revision)
  const remoteCandidate = review?.remoteCandidate === true
  const canDiff = !remoteCandidate && canAct && hasCommits && phase !== 'failed'
  const canInstruct = canAct && canResumeIssue(repo, rec, engine, phase)
  const verification = rec.mergeVerification?.headSha === headSha ? rec.mergeVerification : review?.verification
  const verified = !!headSha && verification?.headSha === headSha && ['passed', 'failed'].includes(verification.status)
  const summary = clip(rec.result?.summary, 2000)
  const report = reportBlocks(summary).map(({ type, lines }) => type === 'code' ? { type, code: lines.join('\n') } : { type, lines: lines.map(inlineParts) })
  return { phase: rec.mergeIntent ? 'reconciling' : phase, target: clip(target.baseBranch, 255), headSha, hasCommits,
    summary, report, partialReport: typeof rec.result?.summary === 'string' && rec.result.summary.length > summary.length, reasons: waitingReasons(rec),
    agentTest: rec.result?.testsPassed === true ? 'passed' : rec.result?.testsPassed === false ? 'failed' : 'unknown',
    verification: verified ? verification.status : 'not-run', verificationSha: verified ? headSha : '',
    ...(['branch', 'direct', 'pr'].includes(target.mergeMode) && { mergeMode: target.mergeMode }),
    ...(remoteCandidate && { remoteCandidate }), canDiff, canRemote: phase === 'failed' ? canInstruct : canAct && !!headSha && !(rec.solver === 'pstack' && rec.solverPublishHold), canInstruct }
}

function confirmedMerge(repo, rec, phase) {
  const r = rec.mergeReceipt
  if (phase !== 'done' || !r || !matchesReviewTarget(repo, rec) || !['auto', 'manual'].includes(r.trigger) || !['direct', 'pr'].includes(r.method)
    || !sha(r.sha) || !sha(r.headSha) || r.headSha !== rec.review?.headSha || !time(r.at) || !r.revision || r.revision !== rec.revision
    || r.repo !== repo.repo || r.baseBranch !== repo.baseBranch) return null
  return { trigger: r.trigger, method: r.method, target: clip(r.baseBranch, 255), sha: r.sha, at: clip(r.at, 40) }
}

// Observational facts for the two local panels. Never use this projection to admit an operation.
export function workflowFields(repo, rec, phase) {
  if (rec.workflowVersion !== 'simple-v1' || rec.solver !== 'pstack' || rec.solverRoute !== 'host') return {}
  // Use the historical delivery target, never a changed repository setting, to select the presentation contract.
  const original = rec.reviewTarget ?? rec.solverTask?.task?.target ?? (rec.solverTask || rec.mergeReceipt ? {} : repo)
  if ((original.baseBranch && original.baseBranch !== 'main') || (original.mergeMode && !['direct','pr'].includes(original.mergeMode))) return {}
  const empty = {candidateSha:'',verification:'not-run',target:'',mergedSha:'',attempt:null,approved:false}
  const fields = (state, evidence) => ({workflowSummary:{state,...empty,...evidence}})
  if (!rec.solverTask) {
    if (!rec.review && !rec.mergeReceipt && !rec.mergeIntent && rec.phase === 'queued' && ['queued','working'].includes(phase)) return fields(phase)
    return fields(attentionKind(rec,phase) === 'blocked' && !rec.mergeReceipt ? 'blocked' : 'unconfirmed')
  }
  const req = rec.solverTask, snap = rec.solverSnapshot, t = req.task?.target
  if (!rec.revision || req.runId !== rec.revision || !matchesReviewTarget(repo,rec) || !t ||
      req.task.issue?.repo !== repo.repo || req.task.issue.number !== rec.number ||
      !sha(t.baseSha) || !sha(t.startHeadSha) || t.worktree !== rec.reviewTarget.dir || rec.worktree !== t.worktree ||
      ['branch','checkout','baseBranch'].some(k=>t[k] !== rec.reviewTarget[k])) return fields('unconfirmed')
  const round = {target:t.baseBranch,attempt:Number.isSafeInteger(rec.attempt) && rec.attempt > 0 ? rec.attempt : null}
  const current = snap?.runId === req.runId && snap.state === 'finished' && snap.baseSha === t.baseSha &&
    snap.startHeadSha === t.startHeadSha && isDeepStrictEqual(snap,rec.solverHostSnapshot)
  if (phase === 'done' && !rec.solverQuarantined && rec.solverNoChangeRun === req.runId && !rec.mergeIntent && !rec.mergeReceipt && current && snap.result?.status === 'no_change' &&
      ['already_satisfied','answered'].includes(snap.result.reason)) return fields('no-change',round)
  // A pending/running retry may still have the old row. Never carry its result or grant into a new attempt.
  if (['queued','working'].includes(phase) && !rec.mergeReceipt && !rec.mergeIntent && phase !== rec.phase && rec.phase !== 'awaiting-ci') return fields(phase)
  const head = current && snap.result?.status === 'candidate_ready' && rec.solverHostLocalHead === snap.result.headSha ? sha(snap.result.headSha) : ''
  const receipt = rec.mergeReceipt, review = rec.review
  const confirmed = head && receipt?.headSha === head && receipt.baseSha === snap.baseSha && receipt.number === rec.number &&
    receipt.method === rec.reviewTarget.mergeMode && (receipt.method !== 'direct' || receipt.sha === head) &&
    receipt.workflowVersion === rec.workflowVersion && confirmedMerge(repo,rec,rec.phase)
  if ((receipt && !confirmed) || (!receipt && phase === 'done') || (snap?.state === 'finished' && !current)) return fields('unconfirmed')
  const check = confirmed ? receipt.verification : review?.baseSha === snap?.baseSha && review?.headSha === head ? review.verification : null
  const validCheck = head && check?.headSha === head && typeof check.command === 'string' && check.command.trim() && ['passed','failed'].includes(check.status)
  const failure = rec.solverVerificationFailure
  const failed = head && failure?.code === 'check_failed' && failure.runId === req.runId && failure.headSha === head && failure.baseSha === snap.baseSha
  const newerFailure = !confirmed && head && latestUnsuccessfulCheck(rec)
  const evidence = {...round,candidateSha:head,verification:newerFailure || (failed ? 'failed' : validCheck ? check.status : 'not-run'),
    mergedSha:confirmed ? confirmed.sha : '',approved:!!head && recordedDeliveryGrant(rec)}
  if (confirmed) return fields('merged',evidence)
  if (rec.mergeIntent) return fields('reconciling',evidence)
  const kind = attentionKind(rec,phase)
  if (kind) return fields(kind === 'major' ? 'review' : kind,evidence)
  if (phase === 'working' || phase === 'queued') return fields(phase === 'working' && (rec.phase === 'awaiting-ci' || head && !failed) ? 'verifying' : phase,evidence)
  return {}
}

// Replace an older receipt's displayed check, without providing any new action pins or capability flags.
export function displayedVerification(summary, reviewedHead) {
  if (!summary) return {}
  // A first verification can fail before a review is created. Never attach that proof to a different review.
  const status = reviewedHead && reviewedHead === summary.candidateSha ? summary.verification : 'not-run'
  return {verification:status,verificationSha:status === 'not-run' ? '' : reviewedHead}
}

// The same explanation is available on both owner surfaces, even when a stopped
// watcher can only show the last saved record. None of these fields grant an action.
export function decisionPresentation(rec, repo, watcher, phase, decisions, canInstruct) {
  const brief = matchesReviewTarget(repo, rec) ? functionalChange(rec) : {}
  let unavailableReason
  if (!canInstruct && !decisions.approvalStage && !decisions.canRequestChanges && !rec.mergeIntent && !rec.mergeReceipt &&
      (phase === 'awaiting-approval' || (phase === 'needs-decision' && (attentionKind(rec, phase) === 'major' || solverWait(rec) === 'needs-input' || brief.after)))) {
    if (!repo.enabled) unavailableReason = 'stopped'
    else if (watcher?.waitingForPrevious) unavailableReason = 'handover'
    else if (watcher?.phase === 'starting' || watcher?.phase === 'error') unavailableReason = watcher.phase
    else if (!watcher?.engine || watcher.engine.stopped) unavailableReason = 'stopped'
    else unavailableReason = 'stale'
  }
  return { ...(Object.keys(brief).length > 0 && { functionalChange:brief }), ...(unavailableReason && { unavailableReason }) }
}

function record(config, saved, repoCfg, rec, watcher, phase) {
  const engine = liveEngine(watcher)
  const kind = attentionKind(rec, phase)
  const workflow = workflowFields(repoCfg, rec, phase)
  const unconfirmed = workflow.workflowSummary?.state === 'unconfirmed'
  const review = !unconfirmed && pendingReview(repoCfg, rec, engine, phase), wait = phase !== 'queued' && !unconfirmed && solverWait(rec)
  const merge = (!workflow.workflowSummary || workflow.workflowSummary.state === 'merged') && confirmedMerge(repoCfg, rec, phase)
  if (review) {
    const decisions = solverDecisionFields(config, saved, repoCfg, rec, engine, phase)
    Object.assign(review, decisions, decisionPresentation(rec, repoCfg, watcher, phase, decisions, review.canInstruct), displayedVerification(workflow.workflowSummary,review.headSha))
  }
  return {
    number: rec.number,
    title: clip(rec.title, 200),
    ...feedbackFields(rec),
    ...(!unconfirmed && phase!=='queued' && recoveryFields(rec,engine?.now?.().getTime()??Date.now())),
    phase,
    ...(kind && { attentionKind: kind }),
    ...workflow, ...(phase !== 'queued' && !unconfirmed && solverCiFields(rec)), ...(review && { review }), ...(merge && { merge }),
    ...(!review && !rec.mergeIntent && !rec.mergeReceipt && (phase === 'awaiting-approval' || phase === 'needs-decision' && (kind === 'major' || wait === 'needs-input')) && { unavailableReason:'stale' }),
    ...(!watcher?.waitingForPrevious && typeof engine?.reviewAction === 'function' && phase === 'needs-decision' && canRedispatch(repoCfg, rec) &&
      (!saved || matchesOwnerDispatchPolicy(config,saved,repoCfg,rec)) && { canRedispatch: true }),
    ...(phase === 'queued' && ['redispatch','reset-rerun','retry-failed'].includes(rec.queuedOwnerDispatch?.action) && {queuedDispatchAction:rec.queuedOwnerDispatch.action}),
    ...(!watcher?.waitingForPrevious && typeof engine?.reviewAction === 'function' && canOfferFailedDispatch(config,saved,repoCfg,rec,engine,phase,'reset-rerun') && { canResetRerun:true }),
    author: clip(rec.author, 128),
    trusted: !!engine?.isTrusted?.(repoCfg, rec.author),
    updatedAt: time(rec.updatedAt),
    ...(phase === 'queued' && rec.dispatchWait && { dispatchWait: rec.dispatchWait === 'checking' ? 'checking' : dispatchWaitReason(rec.dispatchWait) }),
    ...(wait && { solverWait: wait }),
    reason: phase === 'queued' ? '' : wait === 'needs-input' ? briefSummary(rec.solverSnapshot.result.question, 160) : briefSummary(holdMessage(rec, rec.reviewFailure) || rec.note || (phase === 'done' ? rec.result?.summary : ''), 160),
    requestedModel: model(rec.requestedModel),
    confirmedModel: model(rec.confirmedModel),
    sessionId: rec.solver === 'pstack' && rec.solverRoute !== 'host' ? '' : sessionId(rec.sessionId),
    // The stash that preserves a failed round's uncommitted work, if one was taken.
    ...(['failed','needs-decision'].includes(phase) && typeof rec.solverStash?.ref === 'string' && { solverStash: { ref: clip(rec.solverStash.ref, 64), sha: sha(rec.solverStash.sha), at: time(rec.solverStash.at) } }),
    // The opaque evidence token for a single review attempt; never a raw state dump.
    ...(typeof rec.revision === 'string' && rec.revision ? { revision: rec.revision } : {}),
    ...(canAnalyzeWorktree(repoCfg, rec, config, phase) && { canAnalyzeWorktree: true }),
    issueUrl: issueUrl(repoCfg.repo, rec.number, config.githubApiUrl),
  }
}

function paginate(rows, page, project) {
  const pageCount = Math.max(1, Math.ceil(rows.length / ISSUES_PER_PAGE))
  page = Math.min(page, pageCount)
  const start = (page - 1) * ISSUES_PER_PAGE
  return { page, pageCount, records: rows.slice(start, start + ISSUES_PER_PAGE).map(project) }
}

// Use actual instants (including timezone offsets); missing/invalid times sort last.
function updatedTime(rec) {
  const ms = typeof rec.updatedAt === 'string' ? Date.parse(rec.updatedAt) : NaN
  return Number.isNaN(ms) ? -Infinity : ms
}

// Unlike the overview, a failed read must not become a successful empty page.
export function buildIssuePage({ config, watcher, isSessionWorking }, repo, page, phases, editorRepos, attention, saved) {
  if (!config) throw new Error('Repository configuration is unavailable.')
  const engine = liveEngine(watcher)
  const state = readState(config, engine)
  const pageScope = { repo, ...(watcher?.waitingForPrevious === true && { watcherWaitingForPrevious: true }) }
  if (!phases) {
    const repoCfg = config.repos.find(r => r.repo === repo)
    if (!repoCfg) throw new Error('Repository configuration is unavailable.')
    const queue = queueNumbers(engine, repo, isSessionWorking)
    return { ...pageScope, ...paginate(state.records(repo), page,
      rec => record(config, watcher?.waitingForPrevious ? null : saved, repoCfg, rec, watcher, phaseOf(rec, queue))) }
  }

  const configured = new Map(config.repos.map(r => [r.repo, r]))
  const matches = []
  for (const name of repo === null ? new Set(editorRepos ?? configured.keys()) : [repo]) {
    // Newly added repos may already have history, but no watcher settings yet.
    const repoCfg = configured.get(name) ?? { repo: name, trustedAuthors: [] }
    const queue = queueNumbers(engine, name, isSessionWorking)
    for (const rec of state.records(name)) {
      const phase = phaseOf(rec, queue)
      if (phases.includes(phase) && (!attention || attentionGroup(attentionKind(rec, phase)) === attention)) matches.push({ repoCfg, rec, phase, updated: updatedTime(rec) })
    }
  }
  matches.sort((a, b) => b.updated - a.updated || (a.repoCfg.repo < b.repoCfg.repo ? -1 : a.repoCfg.repo > b.repoCfg.repo ? 1 : 0)
    || b.rec.number - a.rec.number)
  return { ...pageScope, phases, ...(attention && { attention }), ...paginate(matches, page, ({ repoCfg, rec, phase }) => (
    { repo: repoCfg.repo, ...record(config, watcher?.waitingForPrevious ? null : saved, repoCfg, rec, watcher, phase) })) }
}

/**
 * Read-only join of the saved repository settings, the watcher lifecycle and
 * the last atomic state snapshot. Never writes state, never waits on a poll,
 * and never returns worktree paths, transcripts, or raw records.
 */
export function buildStatus({ config = null, configError = '', watcher = null, isSessionWorking } = {}) {
  const configured = Array.isArray(config?.repos) ? config.repos : []
  const status = {
    enabled: configured.some(repo => repo.enabled !== false && !!repo.modelSelection),
    phase: 'stopped',
    error: '',
    startedAt: null,
    lastPollAt: null,
    intervalSec: Number.isSafeInteger(config?.pollIntervalSec) ? config.pollIntervalSec : null,
    repos: {},
  }
  if (!config) {
    status.phase = 'error'
    status.error = clip(configError, 500) || 'Configuration is invalid.'
    return status
  }
  const snapshot = watcher && typeof watcher === 'object' ? watcher : {}
  status.phase = WATCHER_PHASES.includes(snapshot.phase) ? snapshot.phase : 'stopped'
  status.error = clip(snapshot.error, 500)
  status.startedAt = time(snapshot.startedAt)
  const engine = liveEngine(snapshot)
  status.lastPollAt = time(engine?.lastPollAt)

  // A paused watcher has no live store. Read the last atomic file; a corrupt
  // file degrades the status probe only, never the settings editor.
  let state
  try { state = readState(config, engine) } catch { status.error ||= 'Chronos state could not be read.' }

  for (const repoCfg of configured) {
    const queue = queueNumbers(engine, repoCfg.repo, isSessionWorking)
    let records = null
    if (state) {
      try { records = state.records(repoCfg.repo) } catch { status.error ||= 'Chronos state could not be read.' }
    }
    // Zero means the state was read and no issue has this phase. An unreadable
    // repository must not look empty or contribute zeros to an overall total.
    const counts = records && Object.fromEntries([...PHASES, 'major', 'held'].map(key => [key, 0]))
    if (records) for (const rec of records) {
      const phase = phaseOf(rec, queue), group = attentionGroup(attentionKind(rec, phase))
      counts[phase]++; if (group) counts[group]++
    }
    const health=state?.data?.repos?.[repoCfg.repo]?.verificationHealth
    const verified=health && health.pin===verificationProfile(repoCfg,config).pin && sha(health.baseSha) && Number.isSafeInteger(health.at)
    status.repos[repoCfg.repo] = {
      ...(verified && {verificationHealth:{baseSha:health.baseSha,at:health.at,
        status:health.status==='passed' && health.source==='comparison' ? 'partial' :
          ['passed','failed','unconfirmed'].includes(health.status) ? health.status : 'unavailable'}}),
      paused: repoCfg.enabled === false,
      counts,
      runningCount: queue.running.size,
      queuedCount: queue.queued.size,
      lastActivityAt: time(records?.[0]?.updatedAt),
    }
  }
  return status
}
