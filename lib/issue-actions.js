import { approvalStage, PanelError, parseIssueAction } from './management.js'
import { canRedispatch } from './pstack-dispatch.js'
import { readReviewDiff } from './review-diff.js'
import { inspectRemoteCandidate } from './remote-candidate.js'
import { canInstructIssue, canOfferResetRerun, pendingReview, phaseOf, queueNumbers, solverDecisionFields } from './status.js'

const stale = () => new PanelError(409, 'Refresh and review the current issue.')

// Keep the original route, but never start it using stale checkout or endpoint settings.
function redispatchMatches(config, repo, rec, saved) {
  const savedRepo = saved?.repos.find(r => r.repo === repo.repo)
  if (!savedRepo || !canRedispatch(savedRepo, rec) ||
      ['storageDir', 'worktreeRoot', 'githubApiUrl'].some(k => config[k] !== saved[k])) return false
  if (rec.solverRoute === 'repository') return ['solverCommand', 'solverConfigFile'].every(k => repo[k] === savedRepo[k])
  if (rec.solverRoute === 'managed') return ['pstackCommand', 'pstackRunnerConfigFile'].every(k => config[k] === saved[k])
  return true
}

/** Local-owner actions on an exact issue revision. */
export function createRepositoryIssueAction(statusSource) {
  return async (request, readSaved, originalWorkspace) => {
    const { action, repo: name, number, revision, note, headSha, baseSha } = parseIssueAction(request)
    const stage = approvalStage(action), redispatch = action === 'redispatch', reset = action === 'reset-rerun', decision = !!stage || action === 'request-changes'
    const resetMatches = ({config,watcher,isSessionWorking}, engine, repo, rec, phase, saved) => !!rec &&
      watcher?.engine === engine && !watcher.waitingForPrevious && rec.revision === revision &&
      !isSessionWorking?.(rec) && canOfferResetRerun(config,saved,repo,rec,engine,phase)
    const current = () => {
      const source = statusSource(), { config, watcher, isSessionWorking } = source, engine = watcher?.engine
      if (!engine || engine.stopped || ((redispatch || reset || decision) && watcher.waitingForPrevious)) throw new PanelError(503, 'Watcher is not running.')
      const repo = config?.repos.find(r => r.repo === name)
      const saved = redispatch ? null : readSaved?.()
      const editorRepo = decision || reset ? saved?.repos?.find(r => r.repo === name) : saved
      if (!repo || (!redispatch && readSaved && !editorRepo)) throw new PanelError(404, 'Repository not found.')
      if (!repo.enabled || editorRepo?.enabled === false || (editorRepo && ['path', 'baseBranch', 'mergeMode'].some(k => editorRepo[k] !== repo[k]))) throw stale()
      const rec = engine.state.getIssue(name, number)
      if (!rec) throw new PanelError(404, 'Issue not found.')
      if (rec.number !== number || rec.revision !== revision) throw stale()
      const phase = phaseOf(rec, queueNumbers(engine, name, isSessionWorking))
      if (decision) {
        if (originalWorkspace !== undefined && rec.workspacePath !== originalWorkspace) throw stale()
        const facts = solverDecisionFields(config, saved, repo, rec, engine, phase)
        if (stage ? facts.approvalStage !== stage || rec.review.headSha !== headSha || facts.baseSha !== baseSha : !facts.canRequestChanges) throw stale()
      } else if (action === 'instruction') {
        if (!canInstructIssue(repo, rec, engine, phase)) throw stale()
      } else if (redispatch) {
        if (originalWorkspace !== undefined || phase !== 'needs-decision' || !canRedispatch(repo, rec) ||
            !redispatchMatches(config, repo, rec, readSaved?.())) throw stale()
      } else if (reset) {
        if (originalWorkspace !== undefined || !resetMatches(source,engine,repo,rec,phase,saved)) throw stale()
      } else {
        const review = pendingReview(repo, rec, engine, phase)
        if (!(action === 'remote-diff' ? review?.canRemote : review?.canDiff)) throw stale()
      }
      return { config, engine, repo, rec }
    }
    const { config, engine, repo, rec } = current()
    try {
      if (decision) {
        const input = stage ? { action:'approve', number, revision, headSha, baseSha, stage } : { action:'retry', number, revision, note }
        const result = await engine.reviewAction(repo, input, 'local', latest => {
          const source = statusSource()
          if (source.watcher?.engine !== engine || engine.stopped || source.watcher.waitingForPrevious || latest?.revision !== revision ||
            (originalWorkspace !== undefined && latest.workspacePath !== originalWorkspace) || source.isSessionWorking?.(latest)) return false
          const facts = solverDecisionFields(source.config, readSaved?.(), repo, latest, engine, latest.phase)
          return stage ? facts.approvalStage === stage && facts.baseSha === baseSha && latest.review.headSha === headSha : facts.canRequestChanges === true
        })
        return { ok: true, action, number, ...(result?.queued && { queued:true }) }
      }
      if (action === 'instruction') {
        await engine.reviewAction(repo, { action, number, revision, note, ...(headSha && { headSha, baseSha }) }, 'local')
        return { ok: true, action, number }
      }
      if (redispatch) {
        return await engine.reviewAction(repo, { action, number, revision }, 'local',
          currentRecord => redispatchMatches(config, repo, currentRecord, readSaved()))
      }
      if (reset) {
        return await engine.reviewAction(repo, { action, number, revision }, 'local',
          latest => resetMatches(statusSource(),engine,repo,latest,latest?.phase,readSaved?.()))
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
