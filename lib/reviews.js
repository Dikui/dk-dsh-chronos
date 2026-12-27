import { attentionKind } from './attention.js'
import { feedbackFields } from './issue-feedback.js'
import { recoveryFields } from './issue-coordinator.js'
import { realpathSync } from 'node:fs'
import { approvalStage, exactFields, PanelError, parseIssueAction, readEditorRepository, registerOwnerRoute, savedDecisionConfig } from './management.js'
import { createRepositoryIssueAction } from './issue-actions.js'
import { StateStore } from './state.js'
import { canAnalyzeWorktree, canInstructIssue, decisionPresentation, displayedVerification, issueUrl, phaseOf, queueNumbers, solverDecisionFields, solverCiFields, solverWait, waitingReasons, workflowFields } from './status.js'
import { isModelSelection } from './model-selection.js'

const route = '/api/dk-dsh-chronos/reviews'
const pendingPhases = ['awaiting-approval', 'needs-decision', 'failed']
const clip = (v, n = 2000) => typeof v === 'string' ? v.slice(0, n) : ''
const sha = v => typeof v === 'string' && /^(?:[\da-f]{40}|[\da-f]{64})$/.test(v) ? v : ''
const canonical = path => { try { return typeof path === 'string' ? realpathSync(path) : null } catch { return null } }

// DSH 0.4 owns a workspace's directory through its environments. Only trust
// the default environment's main directory, never a path supplied by a client.
// DSH 0.3 exposes the same physical directory directly on the workspace.
function workspaceDirectory(web, workspace) {
  if (workspace?.defaultEnvironmentId !== undefined) {
    const environments = web?.workspaceRegistry?.environments
    if (typeof workspace.defaultEnvironmentId !== 'string' || typeof environments?.mainDirectory !== 'function') return null
    try { return canonical(environments.mainDirectory(workspace.defaultEnvironmentId)) } catch { return null }
  }
  return canonical(workspace?.path)
}

// The watch lifecycle publishes a status snapshot carrying the engine; tests
// and older callers may still hand over the engine itself.
function live(value) {
  return value && typeof value === 'object' && ('engine' in value || 'phase' in value) ? value.engine : value
}

// Strict projection: never return raw state, a test transcript, config, or the
// remote fingerprint. A closed issue is not proof of a merge.
function pullUrl(repoName, number, stored, apiUrl) {
  if (!Number.isSafeInteger(number) || number < 1 || typeof stored !== 'string') return ''
  try {
    const api = new URL(apiUrl || 'https://api.github.com'), origin = api.origin === 'https://api.github.com' ? 'https://github.com' : api.origin
    const expected = `${origin}/${repoName}/pull/${number}`
    return api.protocol === 'https:' && stored === expected ? expected : ''
  } catch { return '' }
}
function card(repo, r, watcher, config, activity, saved) {
  const engine = watcher.engine
  const review = r.review ?? {}, receipt = r.mergeReceipt
  const phase = phaseOf(r, activity), wait = solverWait(r)
  const workflow = workflowFields(repo,r,phase)
  const identity = {repo:repo.repo,number:r.number,title:clip(r.title,300),...workflow,...feedbackFields(r)}
  if (workflow.workflowSummary?.state === 'unconfirmed') {
    if (r.phase === 'done' || receipt) return null
    if (phase === 'working' || phase === 'queued') return {active:{...identity,phase}}
    // No prior review, control or receipt from an unbound attempt may leak into the fallback card.
    return {pending:{...identity,phase:r.mergeIntent?'reconciling':phase,attentionKind:'blocked',unavailableReason:'stale',
      reasons:[],hasCommits:false,canInstruct:false,verification:'not-run',verificationSha:'',agentTest:'unknown'}}
  }
  if (workflow.workflowSummary?.state === 'no-change') return {completed:{...identity,phase:'done',summary:clip(r.result?.summary)}}
  if (phase!=='queued') Object.assign(identity,recoveryFields(r,engine?.now?.().getTime()??Date.now()))
  if (!receipt && !r.mergeIntent && (phase === 'working' || phase === 'queued')) {
    // No previous review evidence or actions on an in-flight attempt.
    return { active: { ...identity, phase, ...(phase !== 'queued' && solverCiFields(r)), ...(wait === 'awaiting-ci' && { solverWait: wait }) } }
  }
  const passed = r.result?.testsPassed, verification = receipt?.verification ?? r.mergeVerification ?? review.verification
  const fields = { ...identity, ...solverCiFields(r), summary: clip(r.result?.summary),
    requestedModel: isModelSelection(r.requestedModel) ? r.requestedModel : null,
    confirmedModel: isModelSelection(r.confirmedModel) ? r.confirmedModel : null,
    agentTest: passed === true ? 'passed' : passed === false ? 'failed' : 'unknown',
    verification: ['passed', 'failed'].includes(verification?.status) ? verification.status : 'not-run',
    verificationSha: sha(verification?.headSha), testCommand: clip(verification?.command, 500), target: clip(receipt?.baseBranch ?? review.baseBranch ?? r.reviewTarget?.baseBranch, 255),
    headSha: sha(receipt?.headSha ?? review.headSha), prNumber: receipt?.prNumber ?? review.prNumber ?? null,
    ...displayedVerification(workflow.workflowSummary,sha(receipt?.headSha ?? review.headSha)) }
  fields.prUrl = pullUrl(repo.repo, fields.prNumber, receipt?.prUrl ?? review.prUrl, config.githubApiUrl)
  if (receipt) {
    if (workflow.workflowSummary && workflow.workflowSummary.state !== 'merged') return null
    if (!['auto', 'manual'].includes(receipt.trigger) || !['direct', 'pr'].includes(receipt.method) || !sha(receipt.sha) || !receipt.at) return null
    return { merged: { ...fields, sha: receipt.sha, trigger: receipt.trigger, method: receipt.method, source: ['gui', 'github', 'policy'].includes(receipt.source) ? receipt.source : '', actor: clip(receipt.actor, 128), author: clip(r.author, 128), at: clip(receipt.at, 40) } }
  }
  if (!pendingPhases.includes(r.phase) && !r.mergeIntent) return null
  const revision = clip(r.revision, 128), remoteCandidate = review.remoteCandidate === true
  const canInstruct = canInstructIssue(repo, r, engine, phase)
  const decisions = solverDecisionFields(config, saved, repo, r, engine, phase)
  return { pending: { ...fields, issueUrl: issueUrl(repo.repo, r.number, config.githubApiUrl), attentionKind: attentionKind(r, phase), ...(wait && { solverWait: wait }), ...decisions, ...decisionPresentation(r, repo, watcher, phase, decisions, canInstruct), revision, phase: r.mergeIntent ? 'reconciling' : r.phase, branch: clip(review.branch ?? r.reviewTarget?.branch, 255),
    reasons: waitingReasons(r),
    hasCommits: review.commitsAhead > 0 && !!fields.headSha,
    ...(r.phase === 'failed' && typeof r.solverStash?.ref === 'string' && { solverStash: { ref: clip(r.solverStash.ref, 64), sha: sha(r.solverStash.sha) } }),
    ...(canAnalyzeWorktree(repo, r, config, phase) && { canAnalyzeWorktree: true }),
    remoteCandidate, canInstruct } }
}

function parse(body) {
  if (body?.action === 'list') exactFields(body, ['sessionId', 'action'])
  else {
    if (!['instruction','request-changes','retry-failed'].includes(body?.action) && !approvalStage(body?.action)) throw new PanelError(400, 'Unknown review action.')
    const { sessionId, ...action } = body
    parseIssueAction(action)
  }
  if (typeof body.sessionId !== 'string' || !body.sessionId || body.sessionId.length > 256) throw new PanelError(400, 'Invalid Session.')
  return body
}

export function registerReviews(ctx, config, getWatcher, isSessionWorking) {
  const entry = ctx.fiber?.entry
  const watcher = () => { const w = getWatcher(); return { phase:w?.phase, engine:live(w), waitingForPrevious:w?.waitingForPrevious } }
  const issueAction = createRepositoryIssueAction(() => ({ config, watcher:watcher(), isSessionWorking }))
  registerOwnerRoute(ctx, route, ['workspaceRegistry'], async (raw, web) => {
    const body = parse(raw)
    // Never accept a checkout, session cwd, or workspace path from the browser.
    const spaces = web.workspaceRegistry.list().filter(w => w.sessionIds.includes(body.sessionId))
    const path = spaces.length === 1 ? workspaceDirectory(web, spaces[0]) : null
    const repos = path ? config.repos.filter(repo => canonical(repo.path) === path) : []
    const snapshot = watcher(), engine = snapshot.engine
    const activity = repo => queueNumbers(engine?.stopped ? null : engine, repo.repo, isSessionWorking)
    if (body.action === 'list') {
      const view = { tracked: repos.length > 0, active: [], pending: [], merged: [] }
      if (!view.tracked) return view
      // A paused watcher has no live StateStore. Read the last atomic snapshot;
      // never use this temporary reader for an update or an approval.
      const state = engine?.state ?? new StateStore(config.storageDir)
      const saved = snapshot.waitingForPrevious ? null : savedDecisionConfig(entry)
      for (const repo of repos) {
        const queue = activity(repo)
        for (const rec of state.records(repo.repo)) {
          if (rec.workspacePath !== path) continue
          const row = card(repo, rec, snapshot, config, queue, saved)
          if (row?.active) view.active.push(row.active)
          if (row?.pending) view.pending.push(row.pending)
          if (row?.merged) view.merged.push(row.merged)
          if (row?.completed) (view.completed ??= []).push(row.completed)
        }
      }
      const byIssue = (a, b) => a.repo.localeCompare(b.repo) || b.number - a.number
      view.active.sort(byIssue)
      view.pending.sort(byIssue)
      view.completed?.sort(byIssue)
      view.merged.sort((a, b) => b.at.localeCompare(a.at))
      return view
    }
    const repo = repos.find(r => r.repo === body.repo)
    if (!repo) throw new PanelError(404, 'Issue not found in this workspace.')
    if (!repo.enabled || !engine || engine.stopped) throw new PanelError(503, 'Watcher not active.')
    const rec = engine.state.getIssue(repo.repo, body.number)
    if (rec?.workspacePath !== path) throw new PanelError(404, 'Issue not found in this workspace.')
    const { sessionId, ...action } = body
    return issueAction(action, () => action.action === 'instruction' ? readEditorRepository(entry, repo.repo) : savedDecisionConfig(entry), path)
  }, 'Could not confirm review status.')
}
