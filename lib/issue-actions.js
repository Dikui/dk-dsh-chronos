import { isApprovalText } from './approval-text.js'
import { PanelError } from './management.js'
import { readReviewDiff } from './review-diff.js'
import { inspectRemoteCandidate } from './remote-candidate.js'
import { canRetryIssue, pendingReview, phaseOf, queueNumbers } from './status.js'

const stale = () => new PanelError(409, 'Refresh and review the current issue.')

/** A local-owner request refers only to the displayed repository, issue and revision. */
export function createRepositoryIssueAction(statusSource) {
  return async ({ action, repo: name, number, revision, note, headSha, baseSha }, readEditorRepo) => {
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
      const resumable = canRetryIssue(repo, rec, engine, phase)
      const review = pendingReview(repo, rec, engine, phase, resumable)
      const allowed = { diff: review?.canDiff, approve: review?.canApprove, continue: review?.canContinue, retry: resumable,
        'text-approve': review?.canApprove || review?.canRemote, 'remote-diff': review?.canRemote, 'remote-approve': review?.canRemote, 'remote-continue': review?.canRemote && review.canContinue }
      if (allowed[action] !== true) throw stale()
      // A legacy retry request on a decision must not bypass required instructions.
      if ((action === 'continue' || action === 'remote-continue' || (phase === 'needs-decision' && action === 'retry')) && !note?.trim()) throw new PanelError(400, 'Enter review instructions.')
      return { engine, repo, rec }
    }
    const { engine, repo, rec } = current()
    try {
      if (action === 'text-approve') {
        if (!isApprovalText(note, repo.baseBranch)) throw new PanelError(400, 'Expected an explicit approval for this target.')
        const t = await engine.checkTarget(repo, rec)
        const head = await engine.git.remoteHead(t.checkout, t.remote, t.branch)
        const different = head !== (rec.publishedSha ?? rec.review?.publishedSha ?? '') || rec.review?.remoteCandidate === true
        let decision = { action: 'approve', number, revision }, expected = rec.review?.headSha
        if (different) {
          const pins = await inspectRemoteCandidate(engine, repo, rec, { includeDiff: false })
          if (pins.headSha !== head) throw Object.assign(stale(), { code: 'REMOTE_CANDIDATE_CHANGED' })
          expected = pins.headSha
          decision = { action: 'remote-approve', number, revision, headSha: expected, baseSha: pins.baseSha }
        } else if (!(rec.review?.commitsAhead > 0 && expected)) throw Object.assign(stale(), { code: 'REMOTE_NO_CANDIDATE' })
        const latest = current()
        if (latest.engine !== engine || latest.rec !== rec) throw stale()
        // One dispatch only. Never reinterpret a rejected local approval as authority over a newer external fix.
        await engine.reviewAction(repo, decision, 'local')
        const receipt = engine.state.getIssue(name, number)?.mergeReceipt
        if (!receipt || receipt.revision !== revision || receipt.headSha !== expected || receipt.baseBranch !== t.baseBranch
          || receipt.repo !== name || receipt.trigger !== 'manual' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(receipt.sha)) {
          throw Object.assign(stale(), { code: 'REMOTE_MERGE_UNCONFIRMED' })
        }
        return { ok: true, action, number, sha: receipt.sha, target: t.baseBranch }
      }
      if (action === 'remote-diff') {
        const preview = await inspectRemoteCandidate(engine, repo, rec)
        const latest = current()
        if (latest.engine !== engine || latest.rec !== rec) throw stale()
        return preview
      }
      if (action === 'remote-approve' || action === 'remote-continue') {
        return await engine.reviewAction(repo, { action, number, revision, headSha, baseSha, ...(action === 'remote-continue' && { note: note.trim() }) }, 'local')
      }
      if (action === 'diff') {
        const preview = await readReviewDiff(engine, repo, rec)
        const latest = current()
        if (latest.engine !== engine || latest.rec.review?.headSha !== preview.headSha) throw stale()
        return preview
      }
      const engineAction = action === 'continue' ? 'retry' : action
      await engine.reviewAction(repo, { number, revision, action: engineAction, ...(engineAction === 'retry' && { note: note.trim() }) }, 'local')
      return { ok: true, action, number }
    } catch (err) {
      if (err instanceof PanelError) throw err
      throw PanelError.fromReview(err, [400, 404, 409, 503].includes(err?.status) ? err.status : 503, 'Could not verify the current review.')
    }
  }
}
