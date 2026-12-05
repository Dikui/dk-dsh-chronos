import { realpathSync } from 'node:fs'
import { exactFields, PanelError, registerOwnerRoute } from './management.js'
import { StateStore } from './state.js'
import { canRetryIssue, phaseOf, queueNumbers, waitingReasons } from './status.js'
import { isModelSelection } from './model-selection.js'

const route = '/api/dk-dsh-chronos/reviews'
const pendingPhases = ['awaiting-approval', 'needs-decision', 'failed']
const clip = (v, n = 2000) => typeof v === 'string' ? v.slice(0, n) : ''
const sha = v => typeof v === 'string' && /^(?:[\da-f]{40}|[\da-f]{64})$/.test(v) ? v : ''
function canonical(path) { try { return realpathSync(path) } catch { return null } }

// The watch lifecycle publishes a status snapshot carrying the engine; tests
// and older callers may still hand over the engine itself.
function live(value) {
  return value && typeof value === 'object' && 'engine' in value ? value.engine : value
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
function card(repo, r, engine, apiUrl, activity) {
  const review = r.review ?? {}, receipt = r.mergeReceipt
  const phase = phaseOf(r, activity)
  if (!receipt && !r.mergeIntent && (phase === 'working' || phase === 'queued')) {
    // No previous review evidence or actions on an in-flight attempt.
    return { active: { repo: repo.repo, number: r.number, title: clip(r.title, 300), phase } }
  }
  const passed = r.result?.testsPassed, verification = receipt?.verification ?? r.mergeVerification ?? review.verification
  const fields = { repo: repo.repo, number: r.number, title: clip(r.title, 300), summary: clip(r.result?.summary),
    requestedModel: isModelSelection(r.requestedModel) ? r.requestedModel : null,
    confirmedModel: isModelSelection(r.confirmedModel) ? r.confirmedModel : null,
    agentTest: passed === true ? 'passed' : passed === false ? 'failed' : 'unknown',
    verification: ['passed', 'failed'].includes(verification?.status) ? verification.status : 'not-run',
    verificationSha: sha(verification?.headSha), testCommand: clip(verification?.command, 500), target: clip(receipt?.baseBranch ?? review.baseBranch ?? r.reviewTarget?.baseBranch, 255),
    headSha: sha(receipt?.headSha ?? review.headSha), prNumber: receipt?.prNumber ?? review.prNumber ?? null }
  fields.prUrl = pullUrl(repo.repo, fields.prNumber, receipt?.prUrl ?? review.prUrl, apiUrl)
  if (receipt) {
    if (!['auto', 'manual'].includes(receipt.trigger) || !['direct', 'pr'].includes(receipt.method) || !sha(receipt.sha) || !receipt.at) return null
    return { merged: { ...fields, sha: receipt.sha, trigger: receipt.trigger, method: receipt.method, source: ['gui', 'github', 'policy'].includes(receipt.source) ? receipt.source : '', actor: clip(receipt.actor, 128), author: clip(r.author, 128), at: clip(receipt.at, 40) } }
  }
  if (!pendingPhases.includes(r.phase) && !r.mergeIntent) return null
  const revision = clip(r.revision, 128), active = !!engine && !engine.stopped && repo.enabled && !!revision && !r.mergeIntent
  const remoteCandidate = review.remoteCandidate === true
  const canRetry = !remoteCandidate && canRetryIssue(repo, r, engine, phase)
  return { pending: { ...fields, revision, phase: r.mergeIntent ? 'reconciling' : r.phase, branch: clip(review.branch ?? r.reviewTarget?.branch, 255),
    reasons: waitingReasons(r),
    hasCommits: review.commitsAhead > 0 && !!fields.headSha,
    remoteCandidate, canApprove: !remoteCandidate && active && r.phase !== 'failed' && review.commitsAhead > 0 && !!fields.headSha,
    canContinue: canRetry && phase !== 'failed', canRetry } }
}

function parse(body) {
  const list = body?.action === 'list'
  if (!list && !['approve', 'retry', 'continue'].includes(body?.action)) throw new PanelError(400, 'Unknown review action.')
  exactFields(body, list ? ['sessionId', 'action'] : ['sessionId', 'action', 'repo', 'number', 'revision', ...(body.action === 'continue' || (body.action === 'retry' && Object.hasOwn(body, 'note')) ? ['note'] : [])])
  if (typeof body.sessionId !== 'string' || !body.sessionId || body.sessionId.length > 256 || (!list &&
    (typeof body.repo !== 'string' || !Number.isSafeInteger(body.number) || body.number < 1 || typeof body.revision !== 'string' || !body.revision || body.revision.length > 128
      || ('note' in body && (typeof body.note !== 'string' || body.note.length > 2000))))) throw new PanelError(400, 'Invalid review request.')
  return body
}

export function registerReviews(ctx, config, getWatcher, isSessionWorking) {
  registerOwnerRoute(ctx, route, ['workspaceRegistry'], async (raw, web) => {
    const body = parse(raw)
    // Never accept a checkout, session cwd, or workspace path from the browser.
    const spaces = web.workspaceRegistry.list().filter(w => w.sessionIds.includes(body.sessionId))
    const path = spaces.length === 1 ? spaces[0].path : undefined
    const repos = path ? config.repos.filter(repo => canonical(repo.path) === path) : []
    const engine = live(getWatcher())
    const activity = repo => queueNumbers(engine?.stopped ? null : engine, repo.repo, isSessionWorking)
    if (body.action === 'list') {
      const view = { tracked: repos.length > 0, active: [], pending: [], merged: [] }
      if (!view.tracked) return view
      // A paused watcher has no live StateStore. Read the last atomic snapshot;
      // never use this temporary reader for an update or an approval.
      const state = engine?.state ?? new StateStore(config.storageDir)
      for (const repo of repos) {
        const queue = activity(repo)
        for (const rec of state.records(repo.repo)) {
          if (rec.workspacePath !== path) continue
          const row = card(repo, rec, engine, config.githubApiUrl, queue)
          if (row?.active) view.active.push(row.active)
          if (row?.pending) view.pending.push(row.pending)
          if (row?.merged) view.merged.push(row.merged)
        }
      }
      const byIssue = (a, b) => a.repo.localeCompare(b.repo) || b.number - a.number
      view.active.sort(byIssue)
      view.pending.sort(byIssue)
      view.merged.sort((a, b) => b.at.localeCompare(a.at))
      return view
    }
    const repo = repos.find(r => r.repo === body.repo)
    if (!repo) throw new PanelError(404, 'Issue not found in this workspace.')
    if (!repo.enabled || !engine || engine.stopped) throw new PanelError(503, 'Watcher not active.')
    const rec = engine.state.getIssue(repo.repo, body.number)
    if (rec?.workspacePath !== path) throw new PanelError(404, 'Issue not found in this workspace.')
    const row = card(repo, rec, engine, config.githubApiUrl, activity(repo))?.pending
    const allowed = { approve: row?.canApprove, retry: row?.canRetry, continue: row?.canContinue }
    if (!row || row.revision !== body.revision || !allowed[body.action]) throw new PanelError(409, 'Refresh and review the current issue.')
    const { sessionId, repo: _, ...action } = body
    if (action.action !== 'approve') {
      action.action = 'retry'; action.note = action.note?.trim() || ''
      if ((body.action === 'continue' || row.phase === 'needs-decision') && !action.note) throw new PanelError(400, 'Enter review instructions.')
    }
    try { await engine.reviewAction(repo, action, 'local'); return { ok: true } } catch (err) {
      if ([400, 404, 409, 503].includes(err?.status)) throw PanelError.fromReview(err, err.status, 'Review was not accepted. Refresh the issue.')
      throw err
    }
  }, 'Could not confirm review status.')
}
