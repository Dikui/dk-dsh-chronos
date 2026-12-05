import { PanelError, exactFields, registerOwnerRoute, readEditorRepository } from './management.js'
import { canRetryIssue, pendingReview, phaseOf, queueNumbers } from './status.js'

// Original issue Session only. Workspace membership alone also matches unrelated conversations.
function lookup(source, id, readRepo) {
  const {config, watcher, isSessionWorking} = source(), engine = watcher?.engine
  if (!engine || engine.stopped) return null
  const matches = engine.state.sessionRecords(id)
  if (matches.length !== 1) return null
  const [{repo:name, rec}] = matches, repo = config?.repos.find(r => r.repo === name)
  if (!repo) return null
  const saved = readRepo(name)
  if (!saved?.enabled || ['path','baseBranch','mergeMode'].some(k => repo[k] !== saved[k])) return null
  const phase = phaseOf(rec, queueNumbers(engine, name, isSessionWorking))
  if (!canRetryIssue(repo, rec, engine, phase)) return null
  const review = pendingReview(repo, rec, engine, phase, true)
  if (!review?.canApprove && !review?.canRemote) return null
  return {repo:name, number:rec.number, revision:rec.revision, target:repo.baseBranch}
}

export function createBoundTextApproval(source, issueAction, readRepo) {
  return async body => {
    if (!['context','approve'].includes(body?.action)) throw new PanelError(400,'Unknown chat action.')
    const context = body.action === 'context'
    exactFields(body, context ? ['action','sessionId'] : ['action','sessionId','repo','number','revision','text'])
    if (typeof body.sessionId !== 'string' || !/^session-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(body.sessionId)) throw new PanelError(400,'Invalid Session.')
    const binding = lookup(source,body.sessionId,readRepo)
    if (context) return { binding }
    if (!binding || ['repo','number','revision'].some(k => binding[k] !== body[k])) throw new PanelError(409,'This Session has no matching pending approval.')
    return issueAction({action:'text-approve',repo:binding.repo,number:binding.number,revision:binding.revision,note:body.text}, () => {
      const fresh = lookup(source,body.sessionId,readRepo)
      return fresh?.repo === binding.repo && fresh.number === binding.number && fresh.revision === binding.revision && fresh.target === binding.target ? readRepo(binding.repo) : null
    })
  }
}

export function registerBoundTextApproval(ctx, source, issueAction) {
  const entry = ctx.fiber.entry
  registerOwnerRoute(ctx, '/api/dk-dsh-chronos/chat-approval', ['configEditor'], createBoundTextApproval(source,issueAction,name => readEditorRepository(entry,name)), 'Could not verify the current issue approval.')
}
