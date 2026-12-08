import { hasIssueSolverRoute } from './config.js'
import { approvalStage, PanelError, parseIssueAction } from './management.js'
import { readReviewDiff } from './review-diff.js'
import { inspectRemoteCandidate } from './remote-candidate.js'
import { canInstructIssue, pendingReview, phaseOf, queueNumbers, solverApprovalStage } from './status.js'

const stale = () => new PanelError(409, 'Refresh and review the current issue.')

/** Only a local owner can deliver an instruction to this specific issue attempt. */
export function createRepositoryIssueAction(statusSource) {
  return async (request, readEditorRepo, originalWorkspace) => {
    const { action, repo: name, number, revision, note, headSha, baseSha } = parseIssueAction(request)
    const stage = approvalStage(action)
    const current = () => {
      const { config, watcher, isSessionWorking } = statusSource(), engine = watcher?.engine
      if (!engine || engine.stopped) throw new PanelError(503, 'Watcher is not running.')
      const repo = config?.repos.find(r => r.repo === name)
      const editorRepo = readEditorRepo?.()
      if (!repo || (readEditorRepo && !editorRepo)) throw new PanelError(404, 'Repository not found.')
      if (!repo.enabled || editorRepo?.enabled === false || (editorRepo && ['path', 'baseBranch', 'mergeMode'].some(k => editorRepo[k] !== repo[k]))) throw stale()
      const rec = engine.state.getIssue(name, number)
      if (!rec) throw new PanelError(404, 'Issue not found.')
      if (rec.number !== number || rec.revision !== revision) throw stale()
      const phase = phaseOf(rec, queueNumbers(engine, name, isSessionWorking))
      if (stage) {
        if (!originalWorkspace || rec.workspacePath !== originalWorkspace || !editorRepo || !hasIssueSolverRoute(editorRepo, rec)
          || (editorRepo.solverCiMode ?? 'required') !== (repo.solverCiMode ?? 'required') || solverApprovalStage(repo, rec, engine, phase) !== stage || rec.review.headSha !== headSha || rec.review.baseSha !== baseSha) throw stale()
      } else if (action === 'instruction') {
        if (!canInstructIssue(repo, rec, engine, phase)) throw stale()
      } else {
        const review = pendingReview(repo, rec, engine, phase)
        if (!(action === 'remote-diff' ? review?.canRemote : review?.canDiff)) throw stale()
      }
      return { engine, repo, rec }
    }
    const { engine, repo, rec } = current()
    try {
      if (stage) {
        await engine.reviewAction(repo, { action: 'approve', number, revision, headSha, baseSha, stage }, 'local')
        return { ok: true, action, number }
      }
      if (action === 'instruction') {
        await engine.reviewAction(repo, { action, number, revision, note, ...(headSha && { headSha, baseSha }) }, 'local')
        return { ok: true, action, number }
      }
      const remote = action === 'remote-diff'
      const preview = await (remote ? inspectRemoteCandidate(engine, repo, rec) : readReviewDiff(engine, repo, rec))
      const latest = current()
      if (latest.engine !== engine || latest.rec !== rec || (!remote && latest.rec.review?.headSha !== preview.headSha)) throw stale()
      return preview
    } catch (err) {
      if (err instanceof PanelError) throw err
      throw PanelError.fromReview(err, [400, 404, 409, 503].includes(err?.status) ? err.status : 503, 'Could not verify the current review.')
    }
  }
}
