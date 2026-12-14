import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync, statSync } from 'node:fs'
import { hasIssueSolverRoute, isPresetId, newIssueMode, presetForMode } from './config.js'
import { isDeepStrictEqual as same } from 'node:util'
import { investigationGuidance, isDecisionImpact } from './investigation.js'
import { loadSolverEndpoint } from './pstack-cli.js'
import { validateMessage, WIRE_LIMIT } from './solver-wire.js'
import { conflict } from './review-error.js'
import { gitWorkspace, recoveredRound } from './pstack-candidate.js'
import { completedFeedback, nativeFeedback, readFeedback } from './issue-feedback.js'
import { confirmedRegression, retryPlan, retryWaiting, verificationProfile } from './issue-coordinator.js'

const protocol = 'issue-solver/v1'
const simpleWorkflow = 'simple-v1'
const hadRound = rec => !!(rec?.solverTask || rec?.solverBinding || rec?.solverSnapshot || rec?.worktree || rec?.sessionBackend || rec?.attempt || rec?.phase==='working')
const changed = () => conflict('派工依据已变化，请核对当前轮和工作树。')
const pstackHostBinding = createHash('sha256').update('chronos/native-pstack-v1').digest('hex')
const hostBinding = presetId => presetId === 'pstack' ? pstackHostBinding
  : createHash('sha256').update(JSON.stringify(['chronos/native-preset-v1', presetId])).digest('hex')
const recordedPreset = rec => rec.agentPreset === undefined ? 'pstack' : rec.agentPreset
const matchesHostBinding = rec => isPresetId(recordedPreset(rec)) && rec.solverEndpointPin === hostBinding(recordedPreset(rec))
// Cache only administrator-derived file references, never the private control contents. Each RPC reopens them.
const managedPaths = new WeakMap()
async function endpoint(e, repo, rec, intake = false) {
  if (!e.repos().includes(repo) || !hasIssueSolverRoute(repo, rec)) throw changed()
  if (rec.solverRoute === 'host') {
    const presetId = recordedPreset(rec)
    if (!matchesHostBinding(rec) || (!e.pstackHostBackend && rec.solverSnapshot?.state !== 'finished')) throw changed()
    const binding = rec.solverEndpointPin
    return {binding, host:true, presetId}
  }
  if (rec.agentPreset !== undefined) throw changed()
  let source = repo
  if (rec.solverRoute === 'managed') {
    let paths = managedPaths.get(repo)
    if (!paths || paths.engine !== e) {
      const {solverCommand,solverConfigFile} = await e.ensureGlobalEndpoint(e.config, repo, {existingOnly:!intake})
      managedPaths.set(repo, paths = { engine:e, solverCommand, solverConfigFile })
    }
    source = { path:repo.path, solverCommand:paths.solverCommand, solverConfigFile:paths.solverConfigFile }
  } else if (intake || (rec.solverRoute === undefined && !hadRound(rec))) {
    // Pre-upgrade queues could precede creation of the shared worktree root.
    mkdirSync(e.config.worktreeRoot, {recursive:true, mode:0o700})
  }
  const ep = loadSolverEndpoint(source, e.config.worktreeRoot, e.config.repos)
  if (rec.solverEndpointPin && ep.binding !== rec.solverEndpointPin) throw changed()
  return ep
}

// Digest the normalized policy, not the whole config (which also contains credentials and the *new issue* mode).
// trustedAuthors and maintainers are deliberately absent: they only select who initiated
// the round, which is frozen on the round. Changing either list must not invalidate
// an already accepted round.
const policyFields = (r, legacyAuthorList = false) => [r.repo, r.path, r.remote, r.baseBranch, r.mergeMode, r.testCommand,
  ...(legacyAuthorList ? [r.trustedAuthors] : []), r.modelSelection, r.solverReview, r.solverChecks, r.solverDeadlineSec, r.solverMaxRepairs, r.solverRequiredChecks,
  // Keep the exact old digest for required CI, including pre-upgrade records.
  r.solverSensitivePaths, r.solverPlan, r.solverAcceptance, ...(r.solverCiMode === 'local-only' ? ['local-only'] : [])]
const policyPin = r => createHash('sha256').update(JSON.stringify(policyFields(r))).digest('hex')
// Old rounds pinned trustedAuthors. Accept that digest only to keep sealed
// pre-upgrade rounds valid; new rounds never emit it.
const legacyPolicyPin = r => createHash('sha256').update(JSON.stringify(policyFields(r, true))).digest('hex')
const nativeBenchmarks = (repo, workflowVersion) => workflowVersion === simpleWorkflow ? (repo.solverBenchmarks ?? []) : []
export const nativeSolverContainer = (repo, workflowVersion) => workflowVersion === simpleWorkflow ? repo.solverContainer : undefined
export const solverVerificationCommand = (repo, rec) =>
  (rec.solverRoute === 'host' ? nativeSolverContainer(repo,rec.workflowVersion)?.testCommand : undefined) ?? repo.testCommand
const routePin = (policy, repo, route, workflowVersion) => {
  if (route !== 'host') return policy
  const benchmarks = nativeBenchmarks(repo,workflowVersion), container = nativeSolverContainer(repo,workflowVersion)
  return createHash('sha256').update(JSON.stringify([policy, repo.permissionMode,
    ...(workflowVersion === undefined ? [] : [workflowVersion]), ...(benchmarks.length ? [benchmarks] : []),
    ...(workflowVersion===simpleWorkflow && repo.solverVerificationChecks?.length ? [['checks-v1',repo.solverVerificationChecks]] : []),
    ...(workflowVersion===simpleWorkflow && repo.solverAllowPatchBump===true ? ['root-patch-v1'] : []),
    ...(container ? [['isolated-container-v1',container.socket,container.image,container.testCommand ?? null]] : [])])).digest('hex')
}
export const routePolicyPin = (repo, route, workflowVersion) =>
  routePin(policyPin(repo), repo, route, workflowVersion)
const legacyRoutePolicyPin = (repo, route, workflowVersion) =>
  routePin(legacyPolicyPin(repo), repo, route, workflowVersion)

// Pins authorizing local owner dispatch, not today's new-issue
// mode. Never serialize saved settings, credentials, or private runner config.
export function ownerDispatchPolicyPin(config, repo, rec) {
  const endpoint = rec.solverRoute === 'repository' ? [repo.solverCommand,repo.solverConfigFile]
    : rec.solverRoute === 'managed' ? [config.pstackCommand,config.pstackRunnerConfigFile] : []
  return createHash('sha256').update(JSON.stringify(['chronos/owner-dispatch-v1', config.storageDir, config.worktreeRoot, config.githubApiUrl,
    routePolicyPin(repo,rec.solverRoute,rec.workflowVersion), rec.solverEndpointPin, repo.permissionMode, repo.closeOnMerge, endpoint,
    ...(rec.solverRoute==='host' && rec.workflowVersion===simpleWorkflow && !repo.solverContainer && config.verificationNode
      ? [['verification-node',config.verificationNode]] : [])])).digest('hex')
}

// Verification commands can change independently of the authority to run a
// writer or deliver a commit. Keep the sandbox, paths, model and CI pinned.
export function nonVerificationPin(config,repo,rec) {
  const policy={...repo,testCommand:'',solverVerificationChecks:[],
    solverContainer:repo.solverContainer && {...repo.solverContainer,testCommand:undefined}}
  return createHash('sha256').update(JSON.stringify([ownerDispatchPolicyPin(config,policy,rec),
    verificationProfile(policy,config).pin])).digest('hex')
}

export const isFailedDispatch = action => action === 'reset-rerun' || action === 'retry-failed'

function matchesDispatchPolicy(repo, rec, action) {
  return matchesSolverPolicy(repo,rec) || (isFailedDispatch(action) && canRebindFailedContainer(repo,rec,action)) ||
    (action==='reset-rerun' && cancelledRepair(repo,rec))
}

export function matchesOwnerDispatchPolicy(config, saved, repo, rec, pin = ownerDispatchPolicyPin(config,repo,rec), action) {
  const stored = saved?.repos?.find(r => r.repo === repo.repo)
  return repo.enabled && matchesDispatchPolicy(repo,rec,action) &&
    ownerDispatchPolicyPin(config,repo,rec) === pin && !!stored?.enabled && matchesDispatchPolicy(stored,rec,action) &&
    ownerDispatchPolicyPin(saved,stored,rec) === pin
}

// A confirmed local retry may rebind one stopped, unpublished native failure
// when the only policy change is a newly configured container. The old attempt
// remains sealed under its original policy; this is never a publication grant.
export function canRebindFailedContainer(repo, rec, action) {
  const req=rec?.solverTask, snap=rec?.solverSnapshot
  return !!nativeSolverContainer(repo,rec?.workflowVersion) && rec.solverRoute==='host' && rec.phase==='failed' &&
    !rec.review && !rec.publishedSha && !rec.prNumber && !rec.mergeIntent && !rec.mergeReceipt && !rec.solverPublishing &&
    !rec.solverDeliveryGrant && !rec.solverPublishHold && !rec.solverPublishGrant && !rec.solverCiRun &&
    !rec.instructionPending && !rec.solverCancel && !rec.solverQuarantined &&
    (!rec.solverResetIntent || action === 'reset-rerun' && rec.solverResetIntent.runId === rec.revision) &&
    (!rec.queuedOwnerDispatch || isFailedDispatch(action) && rec.queuedOwnerDispatch.action === action) &&
    req?.op==='start' && req.runId===rec.revision && snap?.runId===rec.revision && snap.state==='finished' &&
    snap.result?.status==='failed' && resetFailureCodes.has(snap.result.code) && same(snap,rec.solverHostSnapshot) &&
    Number.isFinite(rec.solverHostFinishedAt) && rec.solverBinding===rec.solverEndpointPin &&
    matchesSolverPolicy({...repo,solverContainer:undefined},rec)
}

export function matchesSolverPolicy(repo, rec) {
  if (!hasIssueSolverRoute(repo, rec)) return false
  if (rec.workflowVersion !== undefined && (rec.workflowVersion !== simpleWorkflow || rec.solverRoute !== 'host')) return false
  if (rec.solverRoute === 'host' ? !matchesHostBinding(rec) : rec.agentPreset !== undefined) return false
  if (rec.solverRoute === undefined) return repo.solverCiMode !== 'local-only' && rec.solverEndpointPin === undefined && rec.solverPolicyPin === undefined
  return /^[a-f0-9]{64}$/.test(rec.solverEndpointPin) &&
    [routePolicyPin(repo,rec.solverRoute,rec.workflowVersion), legacyRoutePolicyPin(repo,rec.solverRoute,rec.workflowVersion)].includes(rec.solverPolicyPin)
}

// Redispatch from the management page can start a first round, never reuse or
// replace an existing writer, candidate, or approval. Require a recorded policy.
export function canRedispatch(repo, rec, queuedDispatch) {
  return repo.enabled && rec?.phase === 'needs-decision' && !!rec.solverRoute &&
    (!rec.queuedOwnerDispatch || rec.queuedOwnerDispatch === queuedDispatch) && !rec.queuedRetry && !rec.instructionPending &&
    !rec.solverResetIntent && !rec.solverCancel && !rec.solverPublishHold && !rec.solverPublishGrant && !rec.solverDeliveryGrant && !rec.dispatchWait &&
    typeof rec.revision === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(rec.revision) &&
    !hadRound(rec) && !rec.sessionId && !rec.reviewTarget && !rec.review && !rec.publishedSha &&
    !rec.solverHostSnapshot && !rec.solverQuarantined && !rec.solverPublishing &&
    !rec.mergeIntent && !rec.mergeReceipt && matchesSolverPolicy(repo, rec)
}

const resetFailureCodes = new Set(['session_unavailable','model_unavailable','deadline','check_failed','review_blocked','target_changed'])

// A cancelled repair is never a reason to resume automatically. For an explicit
// reset, authenticate both private commits and the old command against the old
// policy. A legacy failure is provenance, NOT proof of a regression or approval.
function cancelledRepair(repo,rec) {
  const parent=rec?.solverHistory?.at(-1), task=rec?.solverTask?.task, snap=rec?.solverSnapshot
  if (rec?.workflowVersion!==simpleWorkflow || rec.solverRoute!=='host' || rec.phase!=='failed' ||
      repo.baseBranch!=='main' || !['direct','pr'].includes(repo.mergeMode) || rec.solverQuarantined ||
      rec.solverCancel!==false || rec.solverHostInterrupted===false || rec.solverHostResume || rec.solverBaselineRecovery ||
      snap?.result?.code!=='cancelled' || !rec.sessionId || snap.execution?.sessionRef!==rec.sessionId ||
      !/^[a-f0-9]{40}$/.test(rec.solverHostLocalHead) || rec.solverHostLocalHead===snap.startHeadSha ||
      !parent?.verificationFailure || parent.binding!==rec.solverBinding || parent.mergeReceipt || parent.review ||
      !task?.followUp || task.followUp.source!=='retry' || task.followUp.parentRunId!==parent.task?.runId) return false
  try {
    const req=validateMessage(parent.task), prior=validateMessage(parent.snapshot), result=prior.result
    const {command}=parent.verificationFailure, {baseSha,startHeadSha}=snap
    if (req.op!=='start' || req.task.followUp || req.task.review!=='solver' || prior.state!=='finished' ||
        prior.runId!==req.runId || prior.baseSha!==baseSha || prior.startHeadSha!==baseSha ||
        req.task.target.startHeadSha!==baseSha || !same({...req.task.target,startHeadSha},task.target) ||
        !same({...req.task,target:task.target,followUp:task.followUp},task) ||
        result.status!=='candidate_ready' || result.headSha!==startHeadSha || result.review.status!=='passed' ||
        result.review.headSha!==startHeadSha || result.review.baseSha!==baseSha || result.review.reviewerRef===prior.execution.sessionRef ||
        typeof command!=='string' || !command.trim() || !same(parent.verificationFailure,
          {code:'check_failed',runId:req.runId,headSha:startHeadSha,baseSha,command}) ||
        task.followUp.note!==verificationRepairNote(parent.diagnosis?.check ?? 'primary')) return false
    // Only a primary command replacement can be reconstructed from a legacy
    // proof. Do not guess at a changed check list, sandbox, model or authority.
    return matchesSolverPolicy(repo,rec) || (!repo.solverContainer && !!repo.testCommand?.trim() &&
      matchesSolverPolicy({...repo,testCommand:command},rec))
  } catch { return false }
}

export function canDispatchFailedRound(repo, rec, engine, action, queuedDispatch) {
  const reset = action === 'reset-rerun'
  const req = rec?.solverTask, snap = rec?.solverSnapshot, target = req?.task?.target, issue = req?.task?.issue
  const allowBlockedCandidateReset = reset && rec?.phase === 'needs-decision' && snap?.result?.status === 'candidate_ready'
  const unpublishedBlockedReview = allowBlockedCandidateReset &&
    (!rec.review || (!rec.review.publishedSha && !rec.review.prNumber && rec.review.remoteCandidate !== true))
  if (!isFailedDispatch(action) || !rec || !repo.enabled ||
      (!reset && (rec.phase !== 'failed' && !(rec.phase==='needs-decision' && rec.solverHostInterrupted) || rec.solverResetIntent || rec.solverQuarantined)) ||
      rec.queuedOwnerDispatch && rec.queuedOwnerDispatch !== queuedDispatch ||
      !['failed','needs-decision'].includes(rec.phase) || rec.solver !== 'pstack' || rec.sessionBackend !== 'pstack' ||
      rec.solverRoute !== 'host' || !matchesDispatchPolicy(repo,rec,action) || !rec.reviewTarget || !rec.worktree ||
      !engine?.pstackHostBackend || engine.pstackHostBackend.hasActive(rec.revision) || engine.isSessionWorking?.(rec) || engine.isOwnerDispatchSessionWorking?.(rec) ||
      (!unpublishedBlockedReview && rec.review) || rec.publishedSha || rec.prNumber || rec.mergeIntent || rec.mergeReceipt || rec.solverPublishing || rec.solverCancel ||
      rec.solverCiRun || (!unpublishedBlockedReview && rec.solverPublishHold) || rec.solverPublishGrant || rec.solverDeliveryGrant || rec.instructionPending || rec.queuedRetry) return false
  const allowQuarantinedInterruptedReset = reset && rec.phase === 'needs-decision' && rec.solverQuarantined && (!snap || snap.state !== 'finished')
  const validOutcome = allowQuarantinedInterruptedReset
    ? (!snap || (snap.runId === rec.revision && target?.baseSha === snap.baseSha && target?.startHeadSha === snap.startHeadSha && same(snap, rec.solverHostSnapshot)))
    : (snap?.runId === rec.revision && snap.state === 'finished' &&
      ((snap.result?.status === 'failed' && (resetFailureCodes.has(snap.result.code) ||
        (snap.result.code==='cancelled' && rec.solverCancel===false && rec.solverHostInterrupted!==false))) || allowBlockedCandidateReset) &&
      same(snap, rec.solverHostSnapshot) && Number.isFinite(rec.solverHostFinishedAt) &&
      target?.baseSha === snap.baseSha && target?.startHeadSha === snap.startHeadSha)
  if (req?.op !== 'start' || req.runId !== rec.revision || !validOutcome ||
      rec.solverBinding !== rec.solverEndpointPin ||
      !target || !issue || (reset && target.startHeadSha !== target.baseSha && !recoveredRound(rec) && !cancelledRepair(repo,rec)) ||
      issue.repo !== repo.repo || issue.number !== rec.number || target.worktree !== rec.worktree || rec.reviewTarget.dir !== rec.worktree ||
      ['checkout','branch','baseBranch'].some(k => target[k] !== rec.reviewTarget[k])) return false
  if (reset && rec.solverHostReviewer) {
    const reviewer={...rec,sessionId:rec.solverHostReviewer}
    if (engine.isSessionWorking?.(reviewer) || engine.isOwnerDispatchSessionWorking?.(reviewer)) return false
  }
  try { validateMessage(req); if (snap) validateMessage(snap); return true } catch { return false }
}

const baseAdvanced = (canReset = true) => Object.assign(conflict(canReset ? '目标分支已更新。请从最新基线重置并重跑。' : '目标分支已更新。本轮仍绑定旧版本，未修改工作树。'),
  {code:canReset ? 'CHRONOS_BASE_ADVANCED' : 'CHRONOS_RETRY_BASE_ADVANCED'})
const resetWorktreeChanged = () => Object.assign(conflict('无法安全对齐工作树；已保留原现场。'), {code:'CHRONOS_RESET_WORKTREE_CHANGED'})
const firstDispatchFailure = '未能核验本轮任务、执行器或工作树。请维护者核对配置与本地状态。'
// A sealed candidate still belongs to the provider which produced its evidence.
// This checks the private control file locally; it never dispatches or prepares a replacement.
export async function checkRoundEndpoint(e, repo, rec) {
  try {
    if (!rec.solverBinding || (await endpoint(e, repo, rec)).binding !== rec.solverBinding) throw changed()
  } catch { throw changed() }
}

export const gitReadWait = 'git_read_unavailable'
const dispatchReasons = new Set(['host_unavailable', 'host_version', 'pstack_unavailable', 'preset_unavailable', 'model_unavailable', 'endpoint_unavailable', 'probe_failed', gitReadWait])
export const dispatchWaitReason = reason => dispatchReasons.has(reason) ? reason : 'probe_failed'
export class IssueDispatchUnavailable extends Error {
  constructor(reason) {
    super('The issue execution mode is unavailable.')
    this.reason = dispatchWaitReason(reason)
  }
}

export async function newIssueBinding(e, repo) {
  const mode = newIssueMode(e.config, repo)
  if (mode === 'legacy') return {solver:'legacy'}
  const presetId = presetForMode(mode)
  if (!isPresetId(presetId)) throw new IssueDispatchUnavailable('preset_unavailable')
  // Only an explicitly configured repository endpoint survives as an intake route
  // when no global mode is set. A selected DSH mode never falls back to a CLI.
  const route = e.config.executionMode === undefined && repo.solver === 'pstack' ? 'repository' : 'host'
  const workflowVersion = route === 'host' ? simpleWorkflow : undefined
  const record = {solver:'pstack', solverRoute:route, solverPolicyPin:routePolicyPin(repo,route,workflowVersion)}
  if (route === 'host') {
    if (!e.pstackHostBackend) throw new IssueDispatchUnavailable('host_unavailable')
    let status
    try { status = await e.pstackHostSession.status(repo.modelSelection, presetId) }
    catch { throw new IssueDispatchUnavailable('probe_failed') }
    if (status?.available !== true) throw new IssueDispatchUnavailable(status?.reason)
    return {...record, workflowVersion, agentPreset:presetId, solverEndpointPin:hostBinding(presetId)}
  }
  try {
    const ep = await endpoint(e, repo, record, true)
    return {...record, solverEndpointPin:ep.binding}
  } catch { throw new IssueDispatchUnavailable('endpoint_unavailable') }
}
const live = (e,r,n,rec) => {
  const cur = e.state.getIssue(r.repo,n)
  return !e.stopped && cur?.revision === rec.revision && cur?.solverTask?.runId === rec.solverTask?.runId && !cur?.mergeIntent && !cur?.mergeReceipt && !cur?.solverPublishing
}

const objectiveHeadings = [
  ['acceptance', /^(acceptance(?: criteria)?|验收(?:标准|条件))$/u],
  ['expected', /^(expected(?: behavio[u]?r| results?| outcomes?| output)?|(?:期望|预期)(?:行为|结果|输出)?)$/u],
  ['plan', /^(plan|计划|处理计划)$/u],
  [null, /^(?:out[- ]of[- ]scope|non[- ]?goals?|不在(?:本次|本\s*issue|本议题)?\s*范围(?:内)?|非目标)$/u],
  [null, /^(summary|description|environment|(?:steps to )?reproduce|reproduction steps|actual(?: behavio[u]?r| results?| output)?|additional (?:context|information)|logs?|问题(?:概述|描述)|环境|复现(?:步骤|方式)|实际(?:行为|结果|输出)|补充(?:说明|信息)|备注|日志)$/u],
]

function objectiveSections(body) {
  const sections = new Map(); let current, fence
  for (const line of body.replace(/<!--[\s\S]*?(?:-->|$)/g, '').split(/\r?\n/)) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/u)
    if (fence) {
      const closes = marker?.[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()
      if (!closes || current === sections.get('plan')) current?.push(line)
      if (closes) fence = null
      continue
    }
    if (marker) {
      if (current === sections.get('plan')) current?.push(line)
      fence = marker[1]
      continue
    }
    const markdown = line.match(/^ {0,3}#{1,6}(?:[ \t]+|$)(.*)$/u)
    const label = (markdown?.[1] ?? line.trim()).replace(/\s+#+\s*$/u, '')
    const bold = label.match(/^(\*\*|__)(.+?)\1\s*(.*)$/u)
    const text = bold ? `${bold[2]} ${bold[3]}`.trim() : label
    const [, title = '', inline] = text.match(/^([^:：]+)(?:[:：]\s*(.*))?$/u) ?? []
    const key = title.trim().toLowerCase().replace(/\s+/gu, ' ')
    const heading = objectiveHeadings.find(([, pattern]) => pattern.test(key))
    if (heading || markdown) {
      const kind = heading?.[0]
      if (kind && !sections.has(kind)) sections.set(kind, [])
      current = sections.get(kind)
      if (inline) current?.push(inline)
    } else current?.push(line)
  }
  return sections
}

function objective(repo, body) {
  const sections = objectiveSections(body)
  const criteria = kind => (sections.get(kind) ?? []).map(line => line
    .replace(/^\s*(?:[-*+]|\d+[.)])(?:\s+|$)/u, '').replace(/^\s*\[[ xX]\](?:\s+|$)/u, '').trim())
    .filter(text => text && !/^_No response_$/iu.test(text))
  // A derived checklist is optional. If it cannot fit v1, investigate the report itself;
  // do not silently declare a partial list to be the entire acceptance contract.
  const acceptance = [criteria('acceptance'), repo.solverAcceptance, criteria('expected')]
    .find(items => items?.length && items.length <= 64 && items.every(text => [...text].length <= 4096))
  const plan = sections.get('plan')?.join('\n').trim() || repo.solverPlan
  const guidance = `${investigationGuidance}只在有明确、可验证的目标时做最小修改。${plan ? `\n\n${plan}` : ''}`
  if (acceptance) return {plan:guidance, acceptance, exploratory:false}
  return {plan:guidance, exploratory:true,
    acceptance:['说明 Issue 支持的预期行为与依据，并给出可复现或可检查的证据，证明修改满足该行为；不得自行决定缺失的产品要求。']}
}

// Large GitHub reports may fit the Issue API but not the JSON byte limit (UTF-8,
// escaped characters, or a plan duplicated from the body). Keep the original text
// in preference to derived sections, and mark an excerpt rather than failing intake.
function fitNewReport(request, repo) {
  const {task} = request
  const bytes = () => Buffer.byteLength(JSON.stringify(request))
  // Reserve room for a future pinned follow-up (including the owner's 2000-character
  // note after JSON escaping), so an admitted report can still be repaired verbatim.
  const intakeBudget = WIRE_LIMIT - 16 * 1024
  if ([...task.plan].length <= 65536 && [...task.issue.body].length <= 65536 && bytes() <= intakeBudget) return false
  if (task.issue.context && bytes() > intakeBudget) {
    delete task.issue.context
    if ([...task.plan].length <= 65536 && [...task.issue.body].length <= 65536 && bytes() <= intakeBudget) return false
  }
  const fallback = objective(repo, '')
  Object.assign(task, {plan:fallback.plan, acceptance:fallback.acceptance})
  if (bytes() > intakeBudget || [...task.issue.body].length > 65536) {
    const chars = [...task.issue.body], suffix = '\n（正文过长，以上为节选。）'
    task.issue.body = suffix
    const budget = intakeBudget - bytes()
    let lo = 0, hi = Math.min(chars.length, 65536 - suffix.length)
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (Buffer.byteLength(JSON.stringify(chars.slice(0,mid).join(''))) - 2 <= budget) lo = mid
      else hi = mid - 1
    }
    task.issue.body = chars.slice(0,lo).join('') + suffix
  }
  return fallback.exploratory
}

async function pause(e,r,n,message,patch={}) {
  await e.setPhase(r,n,'needs-decision',{...patch,attentionKind:'blocked',error:message,reviewFailure:message})
}

// The Host may already have sealed a local commit when a read-only review asks
// for input or a check fails. This is a retry base, never publication evidence.
export function solverRetryHead(rec) {
  return rec.solverSnapshot?.result?.headSha ??
    (rec.solverRoute==='host' ? rec.solverHostLocalHead : undefined) ?? rec.solverTask?.task.target.startHeadSha
}

export function verificationRepairNote(check) {
  // Only a normalized ID from the pinned profile, never the verifier command or output.
  return (check==='primary' ? '' : `独立检查「${check}」在基线通过、在候选失败。`) +
    '修复此候选未通过的仓库独立复验；重新提交并通过所有已配置的检查。'
}
const automaticRepair = source => source === 'ci' || source === 'verification' || source === 'baseline-recovery'
const hasRepairBudget = (r,rec) => {
  const spent = rec.solverRepairCount ?? 0
  return Number.isSafeInteger(spent) && spent >= 0 && spent < Math.min(5,r.solverMaxRepairs)
}

function retryableWriter(rec) {
  const detail=rec.solverHostFailureDetail, snap=rec.solverSnapshot
  return rec.phase==='working' && snap?.state==='finished' && snap.result?.status==='failed' &&
    snap.result.code==='session_unavailable' && detail?.kind==='upstream_network' && detail.stage==='writer' &&
    !rec.solverHostLocalHead && !rec.solverHostReviewer && !rec.solverHostInterrupted && !rec.solverCarriedWip &&
    snap.startHeadSha===snap.baseSha && snap.execution?.sessionRef===rec.sessionId
}

function baselineAllowed(e,r,rec) {
  if (rec.workflowVersion!==simpleWorkflow || rec.solverRoute!=='host' || r.permissionMode!=='workspace-write' ||
      r.baseBranch!=='main' || !['direct','pr'].includes(r.mergeMode) || rec.ownerDispatchStart || rec.solverBaselineStart ||
      rec.reviewRequested || rec.solverStash || rec.solverBaselineHold || !hasRepairBudget(r,rec) || !baselinePolicy(e,r,rec)) return false
  if (rec.phase==='failed') return rec.solverSnapshot?.result?.code!=='cancelled' && canDispatchFailedRound(r,rec,e,'retry-failed')
  if (retryableWriter(rec)) return canDispatchFailedRound(r,{...rec,phase:'failed'},e,'retry-failed')
  // Any sealed candidate can lose its base while it is still private. Never
  // retarget reviewed evidence or treat a prior approval as a fresh grant.
  const snapshot=rec.solverSnapshot
  return !!(rec.phase==='working' && snapshot?.state==='finished' && snapshot.runId===rec.revision &&
    rec.solverTask?.runId===rec.revision && rec.solverHostLocalHead===snapshot.result?.headSha &&
    rec.solverTask.task.target.baseSha===snapshot.baseSha && rec.solverBinding===rec.solverEndpointPin &&
    rec.solverTask.task.review==='solver' && snapshot.result?.review?.status==='passed' &&
    snapshot.result.review.reviewerRef===rec.solverHostReviewer && snapshot.result.review.headSha===rec.solverHostLocalHead &&
    snapshot.result.review.baseSha===snapshot.baseSha && snapshot.execution?.sessionRef===rec.sessionId &&
    snapshot.result?.status==='candidate_ready' && same(snapshot,rec.solverHostSnapshot) && Number.isFinite(rec.solverHostFinishedAt) &&
    !rec.solverQuarantined && !rec.solverCancel && !rec.review && !rec.solverPublishing && !rec.publishedSha && !rec.prNumber &&
    !rec.solverCiRun && !rec.mergeIntent && !rec.mergeReceipt && !rec.solverPublishHold && !rec.solverPublishGrant && !rec.solverDeliveryGrant &&
    !rec.instructionPending && !rec.queuedOwnerDispatch && !rec.queuedRetry && !e.pstackHostBackend?.hasActive(rec.revision) &&
    !e.isSessionWorking?.(rec) && !e.isOwnerDispatchSessionWorking?.(rec))
}

function baselinePolicy(e,r,rec,pin) {
  try {
    return !e.stopped && e.repos().includes(r) && matchesSolverPolicy(r,rec) &&
      (!pin || ownerDispatchPolicyPin(e.config,r,rec) === pin) &&
      (!e.readSavedDispatchConfig || matchesOwnerDispatchPolicy(e.config,e.readSavedDispatchConfig(),r,rec,pin))
  } catch { return false }
}

const checkoutIdentity = ({checkout,dir,commonDir}) => JSON.stringify([checkout,dir,commonDir].map(p => {
  if (realpathSync(p)!==p) throw changed()
  const {dev,ino}=statSync(p,{bigint:true})
  return [p,String(dev),String(ino)]
}))

function verifiedRepair(config,r,rec,snap) {
  const result = snap.result, command=solverVerificationCommand(r,rec)
  return rec.workflowVersion === simpleWorkflow && rec.solverRoute === 'host' && rec.phase === 'working' &&
    r.baseBranch === 'main' && ['direct','pr'].includes(r.mergeMode) && command?.trim() &&
    !rec.reviewRequested && !rec.review && !rec.solverCancel && !rec.solverPublishHold && !rec.solverPublishGrant &&
    !rec.solverDeliveryGrant && !rec.instructionPending && !rec.mergeVerification && !rec.solverCiRun &&
    !rec.solverPublishing && !rec.mergeIntent && !rec.mergeReceipt && !rec.solverQuarantined &&
    result.status === 'candidate_ready' && rec.publishedSha !== result.headSha && same(rec.solverHostSnapshot,snap) &&
    result.review.status === 'passed' && result.review.headSha === result.headSha && result.review.baseSha === snap.baseSha &&
    result.review.reviewerRef !== snap.execution.sessionRef && rec.solverTask.task.review === 'solver' &&
    confirmedRegression(r,config,rec) && same(rec.solverVerificationFailure,{code:'check_failed',runId:snap.runId,baseSha:snap.baseSha,headSha:result.headSha,command})
}

// Only an already running, sealed native job can spend a bounded continuation.
// GitHub text never enters the owner note or changes the frozen objective.
const feedbackNote = '结合新增线索核实原问题，判断是否仍需修改。不要扩大原任务范围。'
const feedbackUnavailable = message => Object.assign(conflict(message),{code:'CHRONOS_FEEDBACK_UNAVAILABLE'})
export async function continueFeedback(e,r,rec) {
  // Pre-upgrade records have no reliable consumed cursor. Never infer an
  // automatic retry from a difference against a possibly excerpted report.
  if (!nativeFeedback(rec) || !rec.issueFeedback || rec.solverCancel || rec.solverPublishing || rec.mergeIntent || rec.mergeReceipt) return false
  const n=rec.number, issue=await e.github.getIssue(r.repo,n)
  if (issue?.state!=='open' || issue.number!==n || issue.pull_request) {
    if (live(e,r,n,rec)) await e.setPhase(r,n,'done',{issueFeedback:{...rec.issueFeedback,closed:true,pending:0}})
    return true
  }
  let feedback
  try { feedback=await readFeedback(e,r.repo,issue,rec) }
  catch {
    if (live(e,r,n,rec)) await pause(e,r,n,'无法读取议题补充，已暂停自动交付，请核对后继续修改。')
    return true
  }
  if (!live(e,r,n,rec) || e.state.getIssue(r.repo,n)!==rec) return true
  if (!feedback.count) return false
  const saved=e.state.putIssue(r.repo,n,{issueFeedback:{...rec.issueFeedback,pending:feedback.count}})
  if (feedback.oversized) {
    await pause(e,r,n,'议题补充超过单轮容量，请精简后继续修改。')
    return true
  }
  if (rec.solverDeliveryGrant || rec.solverPublishGrant || rec.solverPublishHold || (rec.feedbackRounds??0)>=3) {
    await pause(e,r,n,'议题有新补充，请在本机核对后继续修改。')
    return true
  }
  await e.processIssue(r,n,{source:'feedback',parentRunId:saved.revision,baseSha:saved.solverTask.task.target.baseSha,
    headSha:solverRetryHead(saved),note:feedbackNote,feedback})
  return true
}

function followUp(config,r,opts,rec) {
  const {solverTask:req,solverSnapshot:snap}=rec, {source}=opts
  const quarantinedReset = opts.reset === true && opts.ownerDispatch === 'reset-rerun' && rec.solverQuarantined && rec.phase === 'needs-decision'
  const expectedBase = opts.baseSha
  if (!opts.note?.trim() || !req || (!quarantinedReset && snap?.state!=='finished') || req.runId!==opts.parentRunId ||
      (snap && snap.runId!==req.runId) || rec.revision!==req.runId || expectedBase!==req.task.target.baseSha || opts.headSha!==solverRetryHead(rec)) throw changed()
  if (source==='feedback') {
    if (!nativeFeedback(rec) || !['working','awaiting-ci'].includes(rec.phase) || !same(snap,rec.solverHostSnapshot) ||
        !['candidate_ready','no_change'].includes(snap.result.status) || rec.solverCancel || rec.solverDeliveryGrant || rec.solverPublishGrant ||
        rec.solverPublishHold || (rec.feedbackRounds??0)>=3 || !opts.feedback?.count || opts.note!==feedbackNote) throw changed()
    return {parentRunId:req.runId,source:'retry',note:feedbackNote}
  }
  if (automaticRepair(source)) {
    if (!hasRepairBudget(r,rec)) throw changed()
    if (source === 'baseline-recovery') {
      if (opts.recovery !== rec.solverBaselineRecovery || opts.recovery?.runId !== req.runId) throw changed()
      return {parentRunId:req.runId,source:'retry',note:opts.note}
    }
    if (source === 'verification') {
      if (!verifiedRepair(config,r,rec,snap) || opts.note !== verificationRepairNote(rec.solverDiagnosis.check)) throw changed()
      return {parentRunId:req.runId,source:'retry',note:opts.note}
    }
    if (r.solverCiMode==='local-only' || rec.phase!=='awaiting-ci' || snap.result.status!=='candidate_ready') throw changed()
  } else if (!['maintainer','retry'].includes(source) || (!['needs-decision','failed','awaiting-approval'].includes(rec.phase) && !completedFeedback(rec))) throw changed()
  return {parentRunId:req.runId,source,note:opts.note}
}

// The Git adapter marks only transient *reads*. A failed fetch while preparing a
// previously absent worktree can be retried; once a tree exists it is not ours to adopt.
function deferFirstRead(e,r,n,prior) {
  const count=Math.min(6,(prior.dispatchRetryCount || 0)+1)
  const delay=e.config.pollIntervalSec*1000 * 2 ** (count-1)
  e.state.putIssue(r.repo,n,{phase:'queued',dispatchWait:gitReadWait,dispatchRetryCount:count,
    dispatchRetryAfter:new Date(e.now().getTime()+delay).toISOString()})
}

const preservedRef = (branch,sha) => `refs/chronos/preserved/${branch}/${sha}`

// Only the ordinary poll invokes this scan, after issue-close handling. Share
// a remote base read among eligible failed rows and never queue behind a live writer.
// Finished-but-still-working candidates recover in their serialized process job.
// Rotate after each attempted row so a refused preflight cannot starve other issues.
const baselineCursor = new WeakMap()
export async function pollFailedBaselines(e,r) {
  if (!e.pstackHostBackend || e.queue.repoActive(r.repo)) return
  const candidates = e.state.records(r.repo).filter(rec=>rec.phase==='failed' && baselineAllowed(e,r,rec) && !e.solverBusy(r,rec.number)).sort((a,b)=>a.number-b.number)
  if (!candidates.length) return
  const last=baselineCursor.get(r) ?? 0, next=candidates.findIndex(rec=>rec.number>last)
  if (next>0) candidates.push(...candidates.splice(0,next))
  let latest
  try { latest=await e.git.remoteHead(r.path,r.remote,r.baseBranch) } catch { return }
  if (!latest || e.stopped) return
  for (const rec of candidates) {
    if (latest===rec.solverTask.task.target.baseSha || e.state.getIssue(r.repo,rec.number)!==rec || e.solverBusy(r,rec.number) || e.queue.repoActive(r.repo)) continue
    // Start at most one queued trial per poll. Pull untouched rows forward if
    // this attempt holds, or let the fresh writer own the repository slot.
    if (e.queue.push(e.key(r,rec.number),()=>recoverFailedBaseline(e,r,rec,latest))) {
      baselineCursor.set(r,rec.number)
      break
    }
  }
}

// Used by delivery before any publication attempt. A genuinely stale private
// candidate is recoverable, but its old writer/review/checks never are.
export async function recoverUnpublishedBaseline(e,r,n,id) {
  const rec=e.state.getIssue(r.repo,n)
  if (rec?.revision!==id || rec.phase!=='working') return false
  // A failed preflight leaves a local hold; do not publish or replace its reason.
  if (rec.solverBaselineHold === id) return true
  if (!baselineAllowed(e,r,rec) || e.solverBusy(r,n)) return false
  const latest=await e.git.remoteHead(r.path,r.remote,r.baseBranch)
  if (!latest || latest===rec.solverTask.task.target.baseSha) return false
  await recoverFailedBaseline(e,r,rec,latest)
  const current=e.state.getIssue(r.repo,n)
  return current?.revision!==id || !!current.solverBaselineRecovery || current.solverBaselineHold===id
}

async function recoverFailedBaseline(e,r,rec,latest) {
  const n=rec.number, original=rec.solverTask.task.target, oldRun=rec.revision
  const policyPin=ownerDispatchPolicyPin(e.config,r,rec)
  let prior=rec, armed=false, binding=false
  const allowed=()=>e.state.getIssue(r.repo,n)===prior && baselineAllowed(e,r,prior) && !e.solverBusy(r,n)
  try {
    if (!allowed()) return
    const issue=await e.github.getIssue(r.repo,n)
    if (issue?.state!=='open' || issue.pull_request || issue.number!==n || !allowed()) return
    const t=await e.checkTarget(r,rec), identity=checkoutIdentity(t)
    const ep=await endpoint(e,r,rec)
    if (!ep.host || ep.binding!==rec.solverBinding) return
    const guard=()=>{ if (!allowed() || checkoutIdentity(t)!==identity || !baselinePolicy(e,r,prior,policyPin)) throw changed() }
    await e.checkPublication(t,'',{beforeAcceptance:true})
    const workspace=gitWorkspace(original), from=solverRetryHead(rec)
    workspace.checkRecoveryConfig()
    const fetched=await e.git.remoteBase(t.dir,t.remote,t.baseBranch,guard,{noHooks:true})
    if (fetched!==latest || await e.git.remoteHead(t.dir,t.remote,t.baseBranch)!==fetched) return
    await e.checkWorktree(t)
    await e.git.checkIdleCheckout(t.dir)
    let recovery=rec.solverBaselineRecovery
    // From this point the target, policy and publication state have been
    // checked. An unsupported local state is a durable, local-only hold.
    armed=true
    const apply=async (plan,planWorkspace)=>{
      const pinned=[...new Set([plan.from,plan.headSha,plan.wipSha,plan.originalWipSha].filter(Boolean))]
      for (const sha of pinned) {
        const ref=preservedRef(t.branch,sha)
        if (prior.solverBaselineRecovery===plan) {
          if (await e.git.git(t.dir,['show-ref','--verify','--hash',ref])!==sha) throw changed()
        } else await e.git.preserveTip(t.dir,ref,sha,guard,{noHooks:true})
      }
      await e.checkPublication(t,'',{beforeAcceptance:true})
      if (await e.git.remoteHead(t.dir,t.remote,t.baseBranch)!==latest) return false
      await e.checkWorktree(t)
      guard()
      if (prior.solverBaselineRecovery!==plan) prior=e.state.putIssue(r.repo,n,{solverBaselineRecovery:plan})
      const head=await e.git.head(t.dir)
      await e.git.checkIdleCheckout(t.dir)
      if (head!==plan.headSha || head===plan.from) await planWorkspace.moveRecovery(plan,guard)
      else await e.git.checkCleanCheckout(t.checkout,t.dir,t.branch,head)
      return true
    }
    if (recovery) {
      if (recovery.runId!==oldRun || (recovery.originalFrom ?? recovery.from)!==from || recovery.identity!==identity ||
          recovery.policyPin!==policyPin) throw changed()
      if (!await apply(recovery,workspace)) return
      if (recovery.baseSha!==latest) {
        if ((recovery.hops ?? 1)>=3) throw changed()
        const nextWorkspace=gitWorkspace({...original,baseSha:recovery.baseSha,startHeadSha:recovery.headSha})
        const plan=nextWorkspace.planRecovery(recovery.headSha,latest)
        if (plan.wipSha) throw changed() // no newly introduced dirt in a journaled handoff
        recovery={...plan,runId:oldRun,identity,policyPin,originalFrom:from,originalWipSha:recovery.originalWipSha ?? recovery.wipSha,hops:(recovery.hops ?? 1)+1}
        if (!await apply(recovery,nextWorkspace)) return
      }
    } else {
      const plan=workspace.planRecovery(from,latest,{sealedCandidate:rec.phase==='working'})
      recovery={...plan,runId:oldRun,identity,policyPin,
        ...(rec.solverCarriedWip && {originalWipSha:rec.solverCarriedWip})}
      if (!await apply(recovery,workspace)) return
    }
    binding=true
    const opts={source:'baseline-recovery',parentRunId:oldRun,baseSha:original.baseSha,headSha:from,recovery,
      note:recovery.conflict ? '目标分支已更新且自动迁移发生冲突。原提交已保存；请基于最新基线重新实现并验证。' :
        '目标分支已更新。请在新基线上继续原任务，核实保留的改动并重新提交检查和审查证据。'}
    await startRound(e,r,n,opts,prior,followUp(e.config,r,opts,prior))
  } catch (error) {
    const current=e.state.getIssue(r.repo,n)
    if (current?.solverBaselineStart?.parentRunId===oldRun && !current.solverHostSnapshot) {
      if (!e.stopped && error?.code!=='CHRONOS_GIT_READ_UNAVAILABLE' && !(error?.githubStatus>=500)) await holdBaselineStart(e,r,n,current)
      return
    }
    if (!armed || !allowed() || error?.code==='CHRONOS_GIT_READ_UNAVAILABLE' || error?.githubStatus>=500) return
    // If saving the round failed after the move, retry only from its exact,
    // clean journaled tip. Any unproven interrupted checkout stays still.
    if (binding) return
    const detail=prior.solverBaselineRecovery
      ? '自动迁移中止，已保留原始改动。请在本机检查工作树或手动重跑。'
      : '自动迁移无法安全完成，原工作树未替换。请在本机检查或手动重跑。'
    if (prior.phase==='working') await pause(e,r,n,detail,{solverBaselineHold:oldRun,reasons:[detail]})
    else e.state.putIssue(r.repo,n,{solverBaselineHold:oldRun,reviewFailure:detail})
  }
}

async function checkResetWorktree(e,t,head,base,{rewrite=false}={}) {
  try {
    await e.git.checkIdleCheckout(t.dir)
    await e.git.checkCleanCheckout(t.checkout,t.dir,t.branch,head,{allowStashable:true})
    if (!rewrite) await e.git.git(t.dir,['--no-replace-objects','merge-base','--is-ancestor',head,base])
  } catch { throw resetWorktreeChanged() }
}

async function startRound(e,r,n,opts,prior,next) {
  const reset = opts.reset === true, owner = opts.ownerDispatch, recovery = opts.recovery
  const assertRebind = () => {
    if (opts.rebindContainer && !owner && (!opts.checkoutPin || e.state.getIssue(r.repo,n) !== prior ||
      !canRebindFailedContainer(r,prior) || opts.checkSavedPolicy?.(prior) !== true)) throw changed()
  }
  const beforeOwnerWrite = owner || opts.afterMerge ? () => {
    if (e.stopped || e.state.getIssue(r.repo,n) !== prior || !opts.checkSavedPolicy?.(prior)) throw changed()
  } : undefined
  const first = prior.phase === 'queued' && !!prior.solverRoute && !next && !hadRound(prior)
  let issue
  try { issue = await e.github.getIssue(r.repo,n) }
  catch (err) {
    if (!first && !(owner && [404,410].includes(err.githubStatus))) throw err
    if (![404,410].includes(err.githubStatus)) {
      if (![429,500,502,503,504].includes(err.githubStatus) && !['ECONNRESET','ETIMEDOUT','EAI_AGAIN','ENETUNREACH','UND_ERR_CONNECT_TIMEOUT'].includes(err.cause?.code ?? err.code)) throw err
      if (!e.stopped && e.state.getIssue(r.repo,n) === prior) deferFirstRead(e,r,n,prior)
      return
    }
  }
  if (e.stopped || e.state.getIssue(r.repo,n) !== prior) return
  if (issue?.state !== 'open' || issue.pull_request) {
    if (isFailedDispatch(owner) && !opts.queuedOwnerDispatch) throw conflict('Issue is not open.')
    if (owner || !prior.solverTask || opts.queuedRetry || opts.feedback) await e.setPhase(r,n,'done',{dispatchWait:null,queuedRetry:null,
      ...(owner && {queuedOwnerDispatch:null})})
    return
  }
  // Follow-ups inherit the task the owner/CI reviewed. Later Issue edits are not
  // a decision or a replacement scope; attach them separately as Host evidence.
  const parentTask = next && prior.solverTask.task
  let commentContext = '', feedback = opts.feedback
  if (nativeFeedback(prior) && !feedback) {
    try { feedback=await readFeedback(e,r.repo,issue,prior) }
    catch {
      if (parentTask) throw feedbackUnavailable('无法读取议题补充，请稍后重试。')
      feedback={initial:'',count:0}
    }
    commentContext=feedback.initial
  } else if (!parentTask && typeof e.github.listIssueComments === 'function') {
    try {
      const comments = await e.github.listIssueComments(r.repo, n)
      const marker = e.config.botMarker
      const lines = (Array.isArray(comments) ? comments : [])
        .filter(c => typeof c?.body === 'string' && c.body.trim() && (!marker || !c.body.includes(marker)))
        .slice(-15)
        .map(c => `@${c.user?.login || 'unknown'}: ${c.body.trim().slice(0, 1000)}`)
      if (lines.length) commentContext = lines.join('\n\n').slice(0, 12288)
    } catch { /* best-effort context */ }
  }
  if (feedback?.oversized) throw feedbackUnavailable('议题补充超过单轮容量，请精简后重试。')
  if (completedFeedback(prior) && !feedback?.count) throw feedbackUnavailable('议题补充已变化，请刷新后重试。')
  const taskIssue = parentTask ? parentTask.issue : {repo:r.repo,number:n,title:issue.title,body:issue.body ?? '',...(commentContext && {context:commentContext})}
  const {plan, acceptance, exploratory} = parentTask
    ? {plan:parentTask.plan, acceptance:parentTask.acceptance, exploratory:prior.solverExploratory !== false}
    : objective(r,taskIssue.body)
  const t = prior.reviewTarget ? await e.checkTarget(r,prior) : await e.target(r,n)
  if (owner && prior.workspacePath && prior.workspacePath !== t.checkout || !prior.worktree && existsSync(t.dir)) throw changed()
  const ep=await endpoint(e,r,prior)
  let baseSha, startHeadSha, resetFrom, rewrite = false
  try {
    await e.checkPublication(t,opts.afterMerge ? '' : prior.publishedSha ?? '',{beforeAcceptance:reset || !!recovery})
    if (opts.afterMerge) {
      // The old receipt is terminal. Only a local request can create a new,
      // private checkout; never adopt an existing branch or replay its grant.
      beforeOwnerWrite()
      if (existsSync(t.dir) || ep.binding!==prior.solverBinding) throw changed()
      const wt=await e.git.prepareWorktree(r,n,e.config.worktreeRoot,{beforeWrite:beforeOwnerWrite})
      baseSha=startHeadSha=await e.git.head(wt.dir)
      await e.checkWorktree(t,startHeadSha)
      if (wt.reused || await e.git.remoteHead(t.dir,r.remote,r.baseBranch)!==baseSha || (await e.git.dirtyFiles(t.dir)).length) throw changed()
    } else if (recovery) {
      if (recovery !== prior.solverBaselineRecovery || !baselineAllowed(e,r,prior) || checkoutIdentity(t)!==recovery.identity) throw changed()
      baseSha=recovery.baseSha; startHeadSha=recovery.headSha
      if (await e.git.remoteHead(t.dir,t.remote,t.baseBranch)!==baseSha) throw baseAdvanced()
      await e.checkWorktree(t,startHeadSha)
      await e.git.checkIdleCheckout(t.dir)
      await e.git.checkCleanCheckout(t.checkout,t.dir,t.branch,startHeadSha)
    } else if (reset) {
      // A previous interrupted reset may only have moved to a journaled commit.
      resetFrom = await e.git.head(t.dir)
      const intent = prior.solverResetIntent
      const old = prior.solverTask.task.target.startHeadSha
      if (intent && (intent.runId !== prior.revision || ![intent.from,intent.to].includes(resetFrom))) throw resetWorktreeChanged()
      if (cancelledRepair(r,prior)) {
        const tip=prior.solverHostLocalHead, original=intent?.originalTip ?? intent?.from ?? resetFrom
        const parents=sha=>e.git.git(t.dir,['--no-replace-objects','show','-s','--format=%P',sha])
        if (original!==tip || await parents(tip)!==old || await parents(old)!==prior.solverSnapshot.baseSha ||
            (resetFrom!==tip && await e.git.git(t.dir,['show-ref','--verify','--hash',preservedRef(t.branch,tip)])!==tip)) throw resetWorktreeChanged()
      }
      // Before an interrupted move we still own the original tip; after it, only
      // a fast-forward from the journaled destination is allowed.
      rewrite = resetFrom !== old && resetFrom !== intent?.to && !intent?.originalTip
      await e.checkWorktree(t,resetFrom)
      baseSha = startHeadSha = await e.git.remoteBase(t.dir,r.remote,r.baseBranch,beforeOwnerWrite)
      if (await e.git.remoteHead(t.dir,r.remote,r.baseBranch) !== baseSha) throw baseAdvanced()
      await checkResetWorktree(e,t,resetFrom,baseSha,{rewrite})
      if (rewrite && !(await e.git.tryGit(t.dir,['--no-replace-objects','merge-base','--is-ancestor',old,resetFrom])).ok) throw resetWorktreeChanged()
    } else {
      const wt = await e.git.prepareWorktree(r,n,e.config.worktreeRoot,{existing:prior,beforeWrite:beforeOwnerWrite})
      if (owner) {
        await e.checkWorktree(t)
        await e.checkPublication(t,'',{beforeAcceptance:true})
      }
      baseSha = await e.git.remoteBase(wt.dir,r.remote,r.baseBranch,beforeOwnerWrite)
      startHeadSha = await e.git.head(wt.dir)
      await e.checkWorktree(t,startHeadSha)
      if (next && (ep.binding!==prior.solverBinding || startHeadSha!==opts.headSha)) throw changed()
      if (next && opts.ownerRetry && ep.host && baseSha!==opts.baseSha) {
        const resetCandidate = opts.queuedRetry && opts.queuedRetry === prior.queuedRetry ? {...prior,queuedRetry:null} : prior
        throw baseAdvanced(canDispatchFailedRound(r,resetCandidate,e,'reset-rerun'))
      }
      if (next && baseSha!==opts.baseSha) throw changed()
      if (next && opts.stashFailed) {
        const guard = beforeOwnerWrite ?? (opts.rebindContainer ? assertRebind : undefined)
        guard?.()
        if (owner) {
          await e.git.checkIdleCheckout(t.dir)
          await e.git.checkCleanCheckout(t.checkout,t.dir,t.branch,startHeadSha,{allowStashable:true})
          await e.checkPublication(t,'',{beforeAcceptance:true})
          if (await e.git.remoteHead(t.dir,r.remote,r.baseBranch) !== baseSha) throw baseAdvanced()
        }
        await e.stashFailedRound(r,n,prior.revision,guard)
        prior = e.state.getIssue(r.repo,n)
      }
      if ((await e.git.dirtyFiles(wt.dir)).length || (next ? ep.binding!==prior.solverBinding || baseSha!==opts.baseSha || startHeadSha!==opts.headSha : startHeadSha!==baseSha)) throw changed()
    }
  } catch (err) {
    if (!first || err.code !== 'CHRONOS_GIT_READ_UNAVAILABLE' || existsSync(t.dir)) throw err
    if (!e.stopped && e.state.getIssue(r.repo,n) === prior) deferFirstRead(e,r,n,prior)
    return
  }
  const runId=randomUUID(), task={issue:taskIssue,
    target:{checkout:t.checkout,worktree:t.dir,branch:t.branch,baseBranch:t.baseBranch,baseSha,startHeadSha},
    ...(next && {followUp:next}),plan,acceptance,modelSelection:r.modelSelection,checks:r.solverChecks,review:prior.workflowVersion === simpleWorkflow ? 'solver' : r.solverReview,
    // A native Host round has no wall-clock limit: the wire keeps its integer
    // field, but only the external repository runner still honors a deadline.
    ...(ep.host ? {deadlineMs:Number.MAX_SAFE_INTEGER} : {deadlineMs:e.now().getTime()+r.solverDeadlineSec*1000})}
  const request={protocol,op:'start',runId,task}
  const reportFallback = !parentTask && fitNewReport(request,r)
  validateMessage(request)
  if ((!opts.afterMerge && !live(e,r,n,prior)) || e.state.getIssue(r.repo,n) !== prior) return
  if (opts.queuedRetry && (prior.queuedRetry !== opts.queuedRetry || (opts.checkSavedPolicy && !opts.checkSavedPolicy(prior)))) throw changed()
  beforeOwnerWrite?.()
  assertRebind()
  if (recovery && (!baselineAllowed(e,r,prior) || !baselinePolicy(e,r,prior,recovery.policyPin) || checkoutIdentity(t)!==recovery.identity)) throw changed()
  if (reset) {
    // Journal before moving the canonical checkout. Retrying after a crash can
    // recognize the exact two tips without ever clearing the old evidence first.
    const intent = prior.solverResetIntent
    const originalTip = intent?.originalTip ?? intent?.from ?? resetFrom
    prior = e.state.putIssue(r.repo,n,{solverResetIntent:{runId:prior.revision,from:resetFrom,to:baseSha,
      ...(resetFrom !== originalTip && {originalTip})}})
    if ((await e.git.dirtyFiles(t.dir)).length) {
      await e.checkWorktree(t,resetFrom)
      await checkResetWorktree(e,t,resetFrom,baseSha,{rewrite})
      await e.checkPublication(t,'',{beforeAcceptance:true})
      if (await e.git.remoteHead(t.dir,r.remote,r.baseBranch) !== baseSha) throw baseAdvanced()
      const stash = await e.git.stash(t.dir,`chronos reset ${r.repo}#${n} ${runId}`,beforeOwnerWrite)
      prior = e.state.putIssue(r.repo,n,{solverStash:stash,
        solverResetStashes:[...(prior.solverResetStashes ?? []),...(prior.solverStash ? [prior.solverStash] : [])]})
    }
    await e.checkWorktree(t,resetFrom)
    await e.checkPublication(t,'',{beforeAcceptance:true})
    if (await e.git.remoteHead(t.dir,r.remote,r.baseBranch) !== baseSha) throw baseAdvanced()
    beforeOwnerWrite?.()
    try {
      if (rewrite) await e.git.rewriteIssueCheckout(t,resetFrom,baseSha,preservedRef(t.branch,resetFrom),beforeOwnerWrite)
      else await e.git.fastForwardIssueCheckout(t,resetFrom,baseSha,beforeOwnerWrite)
    } catch { throw resetWorktreeChanged() }
  }
  if (owner) {
    // Do not freeze a new round from a stale fetch, changed repository, or a
    // fix published while the checkout was prepared.
    await e.checkWorktree(t,startHeadSha)
    await e.checkPublication(t,'',{beforeAcceptance:true})
    if (await e.git.remoteHead(t.dir,r.remote,r.baseBranch) !== baseSha) throw baseAdvanced()
    beforeOwnerWrite()
  }
  // Transfer the immutable policy proof to the frozen run before releasing the
  // queue marker, including the crash window before the executor accepts start.
  const ownerStart = (owner || opts.rebindContainer) && {policyPin:ownerDispatchPolicyPin(e.config,r,prior),
    checkoutPin:opts.checkoutPin, oldSessionId:prior.sessionId || null}
  // A local failed-run retry asks for a new writer, not for review or approval.
  // Historical and branch-only workflows keep their original review requirement.
  const ordinaryRetry = isFailedDispatch(owner) && prior.workflowVersion === simpleWorkflow &&
    ep.host && t.baseBranch === 'main' && ['direct','pr'].includes(t.mergeMode)
  // A sealed Host commit has writer provenance; dirty bytes in older runs do
  // not. Continue development automatically, but require a fresh local gate
  // before those bytes may leave the private checkout.
  const solverCarriedWip = reset ? null : recovery
    ? (recovery.headSha!==recovery.baseSha && (recovery.originalWipSha || recovery.wipSha)) || null
    : prior.solverCarriedWip || null
  const reviewRequested = prior.reviewRequested === true || (!ordinaryRetry && (!!owner || !!(next && !automaticRepair(opts.source) && opts.source!=='feedback')))
  // Decided at intake and frozen for this round. Issue transfer, a maintainer-list
  // edit or a changed repository owner cannot reclassify work already accepted.
  // A record queued before the marker existed is never reclassified live.
  const solverInitiatorMaintainer = prior.solverInitiatorMaintainer === true
  const rec=e.state.putIssue(r.repo,n,{...(prior.dispatchWait && {dispatchWait:null,dispatchRetryCount:0,dispatchRetryAfter:null}),queuedRetry:null,
     ...(opts.afterMerge && {mergeReceipt:null,publishedSha:'',solverRebaseCount:0}),
     ...(feedback && {issueFeedback:{seen:feedback.seen,pending:0,batch:feedback.count ? feedback.text : null,
         ...(feedback.count && {priorSummary:prior.solverSnapshot?.result?.summary?.slice(0,1500)})},
       feedbackRounds:opts.source==='feedback' ? (prior.feedbackRounds??0)+1 : opts.ownerRetry ? 0 : prior.feedbackRounds??0}),
     ...(opts.rebindContainer && {solverPolicyPin:routePolicyPin(r,prior.solverRoute,prior.workflowVersion)}),
     queuedOwnerDispatch:null,ownerDispatchStart:ownerStart || null,solver:'pstack',phase:'working',revision:runId,solverTask:request,solverSnapshot:null,solverBinding:ep.binding,
    solverHistory:next?[...(prior.solverHistory??[]),{task:prior.solverTask,snapshot:prior.solverSnapshot,binding:prior.solverBinding,review:prior.review,
       ...(prior.mergeReceipt && {mergeReceipt:prior.mergeReceipt}),
       ...(prior.issueFeedback?.batch && {feedback:prior.issueFeedback.batch}),
       ...(prior.solverBaselineRecovery && {baselineRecovery:prior.solverBaselineRecovery}),
       ...(prior.solverDiagnosis && {diagnosis:prior.solverDiagnosis}),
       ...(prior.solverVerificationHistory?.length && {verificationHistory:prior.solverVerificationHistory}),
       ...(prior.solverRetry && {retry:prior.solverRetry}),
      ...((isFailedDispatch(owner) || opts.rebindContainer || recovery) && {policyPin:prior.solverPolicyPin,sessionId:prior.sessionId,
         localHead:prior.solverHostLocalHead,reviewer:prior.solverHostReviewer,finishedAt:prior.solverHostFinishedAt}),
      ...(prior.solverStash && {stash:prior.solverStash}),
      ...(prior.solverResetStashes && {stashes:prior.solverResetStashes}),
      ...(reset && {reset:true,from:prior.solverResetIntent.originalTip ?? prior.solverResetIntent.from}),
      ...(prior.solverVerificationFailure && {verificationFailure:prior.solverVerificationFailure})}]:[],
    solverResetIntent:null,solverResetStashes:null,solverStash:null,solverBaselineRecovery:null,solverBaselineHold:null,
    solverBaselineStart:recovery && {runId,parentRunId:recovery.runId,policyPin:recovery.policyPin,identity:recovery.identity,oldSessionId:prior.sessionId || null,carriedWip:solverCarriedWip},
    solverCarriedWip,solverCarriedBaseline:recovery && recovery.headSha!==recovery.baseSha ? {runId,baseSha,headSha:startHeadSha} : null,
    ...(prior.workflowVersion === simpleWorkflow && {solverVerificationFailure:null,solverLastVerification:null,solverDiagnosis:null,solverVerificationHistory:null,solverRetry:null,solverDeliveryGrant:null,solverNoChangeRun:null}),
    solverRepairCount:opts.afterMerge ? 0 : (prior.solverRepairCount??0)+(automaticRepair(opts.source)?1:0),
    // Issue formatting is evidence about the objective, never a grant or veto. Preserve explicit review gates.
    solverExploratory:exploratory || reportFallback,reviewRequested,attentionKind:null,solverInitiatorMaintainer,
    solverCi:null,solverCiRun:null,solverCiSince:null,solverPublishHold:null,solverPublishGrant:null,
    ...(ep.host && {solverHostSnapshot:null,solverHostFinishedAt:null,solverHostReviewer:null,solverHostLocalHead:null,solverHostDecisionImpact:null,
      solverHostDecisionEvidence:null,solverHostFunctionalChange:null,solverHostFailureDetail:null,solverHostResume:null,solverHostInterrupted:null}),
    mergeVerification:null,solverCancel:false,solverAnnounced:false,solverQuarantined:false,attempt:(prior.attempt||0)+1,author:issue.user?.login,trusted:e.isTrusted(r,issue.user?.login),title:issue.title,
    workspacePath:t.checkout,repoPath:t.checkout,commonDir:t.commonDir,reviewTarget:t,worktree:t.dir,branch:t.branch,
    requestedModel:r.modelSelection,confirmedModel:null,review:null,reviewCommentId:null,result:null,reviewFailure:'',error:'',reasons:[],decision:'',sessionId:'',sessionBackend:'pstack'})
  await e.setPhase(r,n,'working')
  await announce(e,r,n,rec)
  if (live(e,r,n,rec)) await exchange(e,r,n,rec,e.state.getIssue(r.repo,n).solverCancel?'cancel':'start',opts.checkStartPolicy)
}

async function announce(e,r,n,rec) {
  const {task,runId}=rec.solverTask
  // Quote as literal code, not mentions, commands, remote images or authorization.
  const quote=s=>s.split('\n').map(line=>`    ${line}`).join('\n')
  const progress = `已收到议题，开始本地调查。运行标识：\`${runId}\`。`
  const body = rec.workflowVersion === simpleWorkflow ? progress : `本地派工 \`${runId}\`\n\n计划：\n\n${quote(task.plan)}\n\n验收标准：\n\n${quote(task.acceptance.map((s,i)=>`${i+1}. ${s}`).join('\n'))}`
  // Delivery to the forge is best-effort, never an execution prerequisite. Leave
  // the notice pending on failure so the next live round poll can retry it.
  try { await e.comment(r,n,body.length > 64000 ? progress : body) } catch { return }
  if (live(e,r,n,rec)) e.state.putIssue(r.repo,n,{solverAnnounced:true})
}

async function holdBaselineStart(e,r,n,rec) {
  if (e.stopped || e.state.getIssue(r.repo,n)!==rec) return
  const message='自动迁移后无法重新核验基线或执行设置；保留工作树，未启动执行会话。'
  await pause(e,r,n,message,{solverBaselineStart:null,solverQuarantined:true,reasons:[message]})
}

// No Host accepted this request, so there is no execution or review to replay.
// Journal the successor before touching disk; the old and aligned index states
// can both resume the same CAS after a watcher restart.
async function advancePendingBaseline(e,r,n,rec,target,latest,allowed) {
  const pin=rec.solverBaselineStart, request=rec.solverTask, frozen=request.task.target
  const nudge=pin.next
  const history=rec.solverHistory, parent=history?.at(-1), previous=parent?.baselineRecovery
  if (!previous || previous.headSha!==frozen.startHeadSha || (previous.hops ?? 1)>=3) throw changed()
  const workspace=gitWorkspace(frozen)
  const guard=()=>{ if (!allowed() || checkoutIdentity(target)!==pin.identity) throw changed() }
  const issue=await e.github.getIssue(r.repo,n)
  if (issue?.state!=='open' || issue.pull_request || issue.number!==n) throw changed()
  workspace.checkRecoveryConfig()
  const next = nudge ?? await (async ()=>{
    if (await e.git.remoteBase(target.dir,target.remote,target.baseBranch,guard,{noHooks:true})!==latest) return null
    await e.git.checkIdleCheckout(target.dir)
    await e.git.checkCleanCheckout(target.checkout,target.dir,target.branch,frozen.startHeadSha)
    const plan=workspace.planRecovery(frozen.startHeadSha,latest)
    if (plan.wipSha) throw changed()
    await e.git.preserveTip(target.dir,preservedRef(target.branch,plan.headSha),plan.headSha,guard,{noHooks:true})
    return {...plan,runId:pin.parentRunId,identity:pin.identity,policyPin:pin.policyPin,
      originalFrom:previous.originalFrom ?? previous.from,originalWipSha:previous.originalWipSha || previous.wipSha,hops:(previous.hops ?? 1)+1}
  })()
  if (!next) return
  if (next.runId!==pin.parentRunId || next.from!==frozen.startHeadSha || next.wipSha ||
      await e.git.git(target.dir,['show-ref','--verify','--hash',preservedRef(target.branch,next.headSha)])!==next.headSha) throw changed()
  await e.checkPublication(target,'',{beforeAcceptance:true})
  if (!nudge && await e.git.remoteHead(target.dir,target.remote,target.baseBranch)!==latest) return
  guard()
  if (!nudge) {
    e.state.putIssue(r.repo,n,{solverBaselineStart:{...pin,next}})
    return // reload the exact durable pin before any mutation
  }
  const head=await e.git.head(target.dir)
  await e.git.checkIdleCheckout(target.dir)
  if (head!==next.headSha || head===next.from) await workspace.moveRecovery(next,guard)
  await e.checkWorktree(target,next.headSha)
  await e.git.checkCleanCheckout(target.checkout,target.dir,target.branch,next.headSha)
  guard()
  const solverCarriedWip=(next.headSha!==next.baseSha && next.originalWipSha) || null
  const updated=validateMessage({...request,task:{...request.task,target:{...frozen,baseSha:next.baseSha,startHeadSha:next.headSha}}})
  e.state.putIssue(r.repo,n,{solverTask:updated,solverHistory:[...history.slice(0,-1),{...parent,baselineRecovery:next}],
    solverCarriedWip,solverBaselineStart:{...pin,next:null,carriedWip:solverCarriedWip},
    solverCarriedBaseline:next.headSha!==next.baseSha ? {runId:rec.revision,baseSha:next.baseSha,headSha:next.headSha} : null})
}

async function checkInterruptedReview(e,r,n,rec) {
  const {solverHostResume:resume,solverTask:{task},solverHostSnapshot:snap}=rec
  const frozen=task.target
  if (resume.runId!==rec.revision || rec.phase!=='working' || rec.solverCancel || rec.solverQuarantined ||
      rec.solverSnapshot?.state==='finished' || rec.solverSnapshot?.state==='stopping' || rec.solverHostFinishedAt!=null ||
      rec.review || rec.publishedSha || rec.prNumber || rec.solverPublishGrant || rec.solverDeliveryGrant || rec.instructionPending ||
      snap?.baseSha!==frozen.baseSha || snap?.startHeadSha!==frozen.startHeadSha || resume.headSha!==rec.solverHostLocalHead ||
      !/^[a-f0-9]{40}$/.test(resume.headSha) || !resume.policyPin || !baselinePolicy(e,r,rec,resume.policyPin)) throw changed()
  const target=await e.checkTarget(r,rec)
  if (target.dir!==frozen.worktree || ['checkout','branch','baseBranch'].some(k=>target[k]!==frozen[k])) throw changed()
  const issue=await e.github.getIssue(r.repo,n)
  if (issue?.number!==n || issue.state!=='open' || issue.pull_request) throw changed()
  await e.checkPublication(target,'',{beforeAcceptance:true})
  if (await e.git.remoteHead(target.dir,r.remote,r.baseBranch)!==frozen.baseSha) throw changed()
  await e.checkWorktree(target,resume.headSha)
  await e.git.checkIdleCheckout(target.dir)
  await e.git.checkCleanCheckout(target.checkout,target.dir,target.branch,resume.headSha)
  if (!live(e,r,n,rec) || e.state.getIssue(r.repo,n)!==rec || !baselinePolicy(e,r,rec,resume.policyPin) ||
      [rec.sessionId,rec.solverHostReviewer].filter(Boolean).some(sessionId=>
        e.isSessionWorking?.({...rec,sessionId}) || e.isOwnerDispatchSessionWorking?.({...rec,sessionId}))) throw changed()
  return resume
}

async function exchange(e,r,n,rec,op,checkStartPolicy) {
  const request=rec.solverTask, ep=await endpoint(e,r,rec)
  if (!live(e,r,n,rec)) return
  if (ep.binding!==rec.solverBinding || request.runId!==rec.revision || request.task.issue.repo!==r.repo || request.task.issue.number!==n) throw changed()
  validateMessage(request)
  const message = op==='start' ? structuredClone(request) : {protocol,op,runId:request.runId}
  const pendingOwnerStart = op === 'start' && rec.ownerDispatchStart
  const pendingBaselineStart = op === 'start' && rec.solverBaselineStart && !rec.solverHostSnapshot && rec.solverBaselineStart
  const baselineStartAllowed = () => {
    const current=e.state.getIssue(r.repo,n), pin=pendingBaselineStart
    return ep.host && live(e,r,n,rec) && current?.solverBaselineStart===pin && !current.solverCancel &&
      !current.reviewRequested && current.solverCarriedWip===pin.carriedWip &&
      !current.queuedOwnerDispatch && !current.queuedRetry && !current.instructionPending &&
      !current.solverDeliveryGrant && !current.solverPublishGrant && !current.solverPublishing &&
      pin.runId===request.runId && pin.parentRunId===request.task.followUp?.parentRunId &&
      baselinePolicy(e,r,current,pin.policyPin) && checkoutIdentity(current.reviewTarget)===pin.identity &&
      (!pin.oldSessionId || (!e.isSessionWorking?.({...current,sessionId:pin.oldSessionId}) &&
        !e.isOwnerDispatchSessionWorking?.({...current,sessionId:pin.oldSessionId})))
  }
  let response
  if (op === 'start' && (ep.host || pendingOwnerStart)) {
    const target = await e.checkTarget(r,rec), frozen = request.task.target
    if (target.dir!==frozen.worktree || ['checkout','branch','baseBranch'].some(k=>target[k]!==frozen[k])) throw changed()
    if (pendingBaselineStart?.next && baselineStartAllowed()) {
      return advancePendingBaseline(e,r,n,rec,target,pendingBaselineStart.next.baseSha,baselineStartAllowed)
    }
    await e.checkWorktree(target,frozen.startHeadSha)
    if (pendingOwnerStart || pendingBaselineStart) {
      await e.checkPublication(target,'',{beforeAcceptance:true})
      const latest=await e.git.remoteHead(target.dir,r.remote,r.baseBranch)
      if (latest!==frozen.baseSha) {
        if (!pendingBaselineStart || !latest || !baselineStartAllowed()) throw baseAdvanced()
        return advancePendingBaseline(e,r,n,rec,target,latest,baselineStartAllowed)
      }
      if ((await e.git.dirtyFiles(target.dir)).length) throw changed()
    }
    if (pendingBaselineStart) {
      const issue=await e.github.getIssue(r.repo,n)
      if (issue?.state!=='open' || issue.pull_request || issue.number!==n) throw changed()
      await e.git.checkIdleCheckout(target.dir)
      await e.git.checkCleanCheckout(target.checkout,target.dir,target.branch,frozen.startHeadSha)
    }
    if (!live(e,r,n,rec)) return
  }
  const assertStartAllowed = pendingOwnerStart ? () => {
    const current = e.state.getIssue(r.repo,n)
    if (!live(e,r,n,rec) || current.solverCancel || !e.ownerStartAllowed(r,current,pendingOwnerStart,checkStartPolicy)) throw changed()
  } : pendingBaselineStart ? () => { if (!baselineStartAllowed()) throw changed() } : undefined
  assertStartAllowed?.()
  if (ep.host) {
    const read = () => e.state.getIssue(r.repo,n)
    const resume=op==='get' && rec.solverHostResume ? await checkInterruptedReview(e,r,n,rec) : undefined
    if (resume && (e.stopped || read()!==rec)) return
    response = validateMessage(await e.pstackHostBackend.invoke(message,{read,resume,policyPin:ownerDispatchPolicyPin(e.config,r,rec),workflowVersion:rec.workflowVersion,presetId:ep.presetId,
      writable:r.permissionMode==='workspace-write',benchmarks:nativeBenchmarks(r,rec.workflowVersion),
      container:nativeSolverContainer(r,rec.workflowVersion),testCommand:solverVerificationCommand(r,rec),assertStartAllowed,write: patch => {
      const latest=read()
      // During a clean watcher stop the old owner may still seal this exact run. The new watcher waits for it.
      if (latest?.revision!==request.runId || latest.solverTask?.runId!==request.runId || latest.solverBinding!==ep.binding || latest.solverQuarantined || latest.mergeIntent || latest.mergeReceipt) throw changed()
      e.state.putIssue(r.repo,n,patch)
    }}))
  } else try { response=validateMessage(await e.invokeSolver(message,ep)) } catch {
    // Broken, truncated or oversized RPC: acceptance is unknown. Do not mint a run or treat it as failure.
    if (live(e,r,n,rec)) e.state.putIssue(r.repo,n,{error:'执行器通信结果未知，保留工作树并核对原轮。'})
    return
  }
  if (!live(e,r,n,rec)) return
  const cur=e.state.getIssue(r.repo,n)
  if (response.runId!==request.runId) throw changed()
  if (response.kind==='error') {
    if (response.code==='unavailable') return
    if (response.code==='not_found' && !cur.solverSnapshot && (op==='get' || op==='cancel')) {
      if (cur.solverCancel || request.task.deadlineMs<=e.now().getTime()) {
        e.state.putIssue(r.repo,n,{solverCancel:true,error:'取消中，尚不能证明执行器没有受理；工作树已隔离。'})
        return
      }
      return exchange(e,r,n,cur,'start',checkStartPolicy)
    }
    throw changed()
  }
  if (response.kind!=='snapshot' || response.baseSha!==request.task.target.baseSha || response.startHeadSha!==request.task.target.startHeadSha) throw changed()
  const previous=cur.solverSnapshot
  if (previous && previous.revision>response.revision) return
  if (previous && ((previous.revision===response.revision || previous.state==='finished') && !same(previous,response))) throw changed()
  if (previous?.execution && !same(previous.execution,response.execution)) throw changed()
  if (response.execution && cur.solverHistory?.some(row => row.snapshot?.execution?.sessionRef===response.execution.sessionRef)) throw changed()
  const model=response.execution?.confirmedModel
  if (model && Object.entries(request.task.modelSelection).some(([k,v])=>model[k]!==v)) throw changed()
  if (previous?.state==='stopping' && !(response.state==='stopping' || response.result?.status==='failed')) throw changed()
  const current=e.state.putIssue(r.repo,n,{solverSnapshot:response,ownerDispatchStart:null,
    ...(response.state!=='accepted' && {solverBaselineStart:null}),confirmedModel:model ?? null,error:''})
  if (response.state==='finished') await finishRound(e,r,n,current)
}

// Only fixed, public-safe categories leave the local Host record.
const publicOutcomes = {
  already_satisfied:'已确认现有行为符合报告预期，无需修改。', answered:'已完成调查，无需修改；结论保存在本机 Chronos 议题详情。',
  cannot_reproduce:'未能复现报告的问题，没有发布改动。', invalid:'未找到可验证的改动目标，没有发布改动。',
  cancelled:'本轮已停止。', deadline:'本轮已达到执行时限。', model_unavailable:'无法使用仓库所选模型。',
  session_unavailable:'无法取得有效的执行结果。', target_changed:'执行目标与已绑定版本不一致。',
  check_failed:'本轮检查未通过。', review_blocked:'本轮审查未通过。', worker_lost:'无法确认执行器状态。', internal:'无法安全完成本轮执行。',
}

function hostFailureMessage(rec, snapshot, result) {
  const detail = rec.solverHostFailureDetail
  if (rec.solverRoute !== 'host' || result.status !== 'failed' || result.code !== 'session_unavailable' ||
      !same(rec.solverHostSnapshot, snapshot) || !detail || typeof detail !== 'object') return ''
  const stage = detail.stage === 'reviewer' ? '独立审查阶段' : '任务执行阶段'
  if (detail.kind === 'session_failed') return `${stage}未取得有效结果。请在本机核对 DSH 会话状态和最后一条回复。`
  if (detail.kind === 'tool_mismatch') return `${stage}的会话工具与授权清单不一致，已停止执行。`
  if (detail.kind === 'upstream_network') return `${stage}遇到上游模型服务或代理网络异常（断流/5xx/超时），未取得有效结果，可稍后重试。`
  if (detail.kind === 'session_blocked') return `${stage}因会话受阻中止（如连续重复失败调用），未取得有效结果。`
  return ''
}

// Reuse the pinned baseline handoff (including the final model-start guard),
// without moving the checkout or adopting uncommitted bytes from a lost writer.
async function resumeWriter(e,r,rec,t) {
  if (!retryableWriter(rec) || !baselineAllowed(e,r,rec) || e.solverBusy(r,rec.number)) return false
  const n=rec.number, now=e.now().getTime(), pin=ownerDispatchPolicyPin(e.config,r,rec)
  if (!rec.solverRetry) {
    const retry=retryPlan(rec,'writer-network',now)
    if (!retry || e.state.getIssue(r.repo,n)!==rec) return false
    const delay=30_000*2**Math.min(2,rec.solverRepairCount??0)
    e.state.putIssue(r.repo,n,{solverRetry:{...retry,at:now+delay,policyPin:pin,identity:checkoutIdentity(t)}})
    return true
  }
  const {identity,policyPin,reason,runId,at}=rec.solverRetry, baseSha=rec.solverSnapshot.baseSha
  if (reason!=='writer-network' || runId!==rec.revision || policyPin!==pin || !Number.isSafeInteger(at) || at>now ||
      checkoutIdentity(t)!==identity || rec.solverBinding!==rec.solverEndpointPin) return false
  try {
    await e.git.checkIdleCheckout(t.dir)
    await e.git.checkCleanCheckout(t.checkout,t.dir,t.branch,baseSha)
    await e.checkPublication(t,'',{beforeAcceptance:true})
    if (await e.git.remoteHead(t.dir,t.remote,t.baseBranch)!==baseSha) return false
  } catch { return false }
  if (e.state.getIssue(r.repo,n)!==rec || !baselinePolicy(e,r,rec,pin)) return true
  const recovery={runId,policyPin,identity,from:baseSha,baseSha,headSha:baseSha,reason}
  const prior=e.state.putIssue(r.repo,n,{solverBaselineRecovery:recovery})
  const opts={source:'baseline-recovery',parentRunId:runId,baseSha,headSha:baseSha,recovery,
    note:'上轮模型连接中断，工作树与原始基线一致。请继续核实原任务。'}
  await startRound(e,r,n,opts,prior,followUp(e.config,r,opts,prior))
  return true
}

async function finishRound(e,r,n,rec) {
  const request=rec.solverTask, snapshot=rec.solverSnapshot, result=snapshot.result, {task}=request
  if (result.status==='failed' && result.code==='check_failed' && !task.checks.some(c=>c.id===result.checkId)) throw changed()
  const completedAt = rec.solverRoute === 'host' ? rec.solverHostFinishedAt : e.now().getTime()
  if (result.status!=='failed' && (rec.solverCancel || !Number.isFinite(completedAt) || completedAt>=task.deadlineMs)) throw changed()
  const target=await e.checkTarget(r,rec)
  if (['candidate_ready','no_change'].includes(result.status)) {
    await e.checkWorktree(target,result.headSha ?? task.target.startHeadSha)
    if ((await e.git.dirtyFiles(target.dir)).length) throw changed()
  }
  if (!live(e,r,n,rec)) return
  if (await resumeWriter(e,r,rec,target)) return
  if (rec.solverRoute==='host' && result.code==='cancelled' && rec.solverHostInterrupted && !rec.solverCancel) {
    return pause(e,r,n,'插件停止时任务中断，已保留工作树。请核对后手动重试。')
  }
  if (result.status==='candidate_ready') {
    if (result.acceptanceEvidence.length!==task.acceptance.length || result.checks.length!==task.checks.length ||
        !task.checks.every(c=>result.checks.some(e=>e.id===c.id && e.headSha===result.headSha)) ||
        (task.review==='downstream' ? result.review.status!=='not_run' : result.review.status!=='passed' ||
        result.review.baseSha!==task.target.baseSha || result.review.headSha!==result.headSha || result.review.reviewerRef===snapshot.execution.sessionRef)) throw changed()
    return e.deliverSolver(r,n,{task,snapshot})
  }
  if (result.status==='no_change' && await continueFeedback(e,r,rec)) return
  const major = result.status==='needs_input' && rec.solverRoute==='host' &&
    isDecisionImpact(rec.solverHostDecisionImpact) && same(rec.solverHostSnapshot,snapshot)
  const done = result.status==='no_change' && ['already_satisfied','answered'].includes(result.reason)
  const simple = rec.workflowVersion === simpleWorkflow
  const publicOutcome = simple && publicOutcomes[result.code ?? result.reason]
  const message = hostFailureMessage(rec, snapshot, result) || publicOutcome || (result.status==='failed' ? (rec.solverRoute==='host' && result.code==='model_unavailable'
    ? '当前 DSH 无法使用仓库所选的模型。请核对模型设置；本轮未自动重试。' : `本轮执行失败：${result.code}；未自动重试。`) : result.status==='needs_input'
    ? (major ? '本轮涉及重大产品决定；请在本机议题详情查看具体问题。' : '本轮调查受阻；调查结果保存在本机议题详情，未自动重试。') : `本轮没有可交付改动（${result.reason}）；没有新建 PR 或关闭 Issue。`)
  const evidence = simple && major ? rec.solverHostDecisionEvidence : null
  const localDecision = evidence ? [result.question.slice(0,300), result.summary.slice(0,200),
    `核对来源：${evidence.sources.join(', ').slice(0,200)}`, `已观察：${evidence.observed.slice(0,280)}`,
    `兼容方案：${evidence.compatibleAttempt.slice(0,280)}`, `为何不成立：${evidence.whyInsufficient.slice(0,280)}`,
    `不可避免的影响：${evidence.unavoidableImpact.slice(0,280)}`].join('\n\n') : result.question
  const summary = result.status === 'needs_input' ? (simple && !major ? `${result.summary}\n\n${result.question}` : localDecision)
    : simple || result.status === 'no_change' ? result.summary : null
  // Free-form worker text is only shown locally, never copied to GitHub or interpreted as authority.
  await e.setPhase(r,n,done?'done':result.status==='failed'?'failed':'needs-decision',{review:null,reviewFailure:done?'':message,
    ...(simple && done && {solverNoChangeRun:request.runId}), // only after target, clean worktree and deadline checks
    attentionKind:done?null:major?'major':'blocked',result:summary ? {summary} : null})
  await e.comment(r,n,message).catch(()=>{})
}

export async function processSolver(e,r,n,opts={}) {
  const rec=e.state.getIssue(r.repo,n) ?? {}
  if (opts.afterMerge && (!opts.ownerRetry || !rec.mergeReceipt || !completedFeedback(rec) || opts.checkSavedPolicy?.(rec)!==true)) throw changed()
  const reset = opts.reset === true
  if (opts.ownerDispatch && (typeof opts.checkSavedPolicy !== 'function' || !opts.checkSavedPolicy())) throw changed()
  if (reset !== (opts.ownerDispatch === 'reset-rerun') || (isFailedDispatch(opts.ownerDispatch) &&
      !canDispatchFailedRound(r,rec,e,opts.ownerDispatch,opts.queuedOwnerDispatch))) throw changed()
  if (rec.queuedOwnerDispatch && rec.queuedOwnerDispatch !== opts.queuedOwnerDispatch ||
      rec.mergeIntent || (rec.mergeReceipt && !opts.afterMerge) || rec.solverPublishing || (!reset && (rec.solverQuarantined || rec.solverResetIntent)) || e.stopped || (rec.dispatchWait &&
      !(rec.dispatchWait === gitReadWait && opts.retryPinned === rec && rec.phase === 'queued' && !hadRound(rec) && e.now().getTime() >= Date.parse(rec.dispatchRetryAfter)))) return
  const next = opts.source ? followUp(e.config,r,opts,rec) : null // reject stale triggers without mutating current evidence
  if (reset && !next) throw changed()
  try {
    const policyMatches=matchesSolverPolicy(r,rec)
    const mayRebind=!policyMatches && opts.rebindContainer && (opts.ownerRetry || isFailedDispatch(opts.ownerDispatch)) &&
      (opts.source==='maintainer' || opts.source==='retry') &&
      (canRebindFailedContainer(r,rec,opts.ownerDispatch) || (reset && cancelledRepair(r,rec)))
    if ((!policyMatches && !mayRebind) || (opts.rebindContainer && !mayRebind) || (!rec.solverTask && hadRound(rec))) throw changed()
    if (next || !rec.solverTask) {
      if (e.solverBusy(r,n) || (!opts.afterMerge && !live(e,r,n,rec)) || e.state.getIssue(r.repo,n) !== rec) return
      return await startRound(e,r,n,opts,rec,next)
    }
    if (rec.phase !== 'working' || retryWaiting(rec,e.now().getTime())) return
    if (rec.solverBaselineRecovery && rec.solverSnapshot?.result?.status==='candidate_ready') {
      if (!await recoverUnpublishedBaseline(e,r,n,rec.revision)) throw changed()
      return
    }
    if (rec.solverRoute !== 'host' && rec.solverTask.task.deadlineMs <= e.now().getTime() && !rec.solverCancel) e.state.putIssue(r.repo,n,{solverCancel:true})
    const cur=e.state.getIssue(r.repo,n)
    if (!cur.solverAnnounced && !cur.solverCancel) await announce(e,r,n,cur)
    if (live(e,r,n,cur)) await exchange(e,r,n,cur,cur.solverCancel?'cancel':'get')
  } catch (error) {
    const latest=e.state.getIssue(r.repo,n)
    if (latest===rec && (opts.afterMerge || (opts.ownerRetry && error?.code==='CHRONOS_FEEDBACK_UNAVAILABLE'))) throw error
    // A declined owner retry or reset has not started a new writer. Keep the
    // sealed run, including any interrupted reset intent, available for recovery.
    if (latest?.revision === rec.revision && (opts.ownerDispatch || opts.queuedRetry || opts.rebindContainer || (opts.ownerRetry && ['CHRONOS_BASE_ADVANCED','CHRONOS_RETRY_BASE_ADVANCED','CHRONOS_GIT_READ_UNAVAILABLE'].includes(error?.code)))) throw error
    if (latest?.solverBaselineStart && !latest.solverHostSnapshot && latest.phase==='working' && latest.revision===rec.revision) {
      if (error?.code!=='CHRONOS_GIT_READ_UNAVAILABLE' && !(error?.githubStatus>=500)) await holdBaselineStart(e,r,n,latest)
      return
    }
    if (!e.stopped && latest?.ownerDispatchStart && !latest.solverSnapshot && latest.phase === 'working' &&
        !latest.mergeIntent && !latest.mergeReceipt && (opts.ownerDispatch || latest.revision === rec.revision)) {
      const message = '排队派工未能重新核验执行依据；请核对当前设置和工作树。'
      await pause(e,r,n,message,{ownerDispatchStart:null,solverQuarantined:true,reasons:[message]})
      if (opts.ownerDispatch) throw error
      return
    }
    if (!e.stopped && !latest?.mergeIntent && !latest?.mergeReceipt &&
        (latest === rec || latest?.solverTask && (rec.solverTask?.runId === latest.solverTask.runId || (!rec.solverTask && latest.phase === 'working')))) {
      const message = error?.code === 'CHRONOS_HOST_UNCONFIRMED'
        ? '未能核验原生 DSH 会话是否已停止或正常交付。工作树已隔离，不会重新派工。'
        : firstDispatchFailure
      await pause(e,r,n,message,{solver:'pstack',revision:latest?.revision ?? randomUUID(),solverQuarantined:hadRound(latest),
        ...(!hadRound(latest) && {dispatchWait:null,dispatchRetryAfter:null})})
      await e.comment(r,n,message).catch(()=>{})
    }
  }
}
