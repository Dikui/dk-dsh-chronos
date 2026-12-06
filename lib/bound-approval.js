import { PanelError, exactFields, registerOwnerRoute, readEditorRepository, validateInstruction } from './management.js'
import { canInstructIssue, phaseOf, queueNumbers } from './status.js'

// Original issue Session only. Workspace membership alone also matches unrelated conversations.
function lookup(source, id, readRepo) {
  const { config, watcher, isSessionWorking } = source(), engine = watcher?.engine
  if (!engine || engine.stopped) return null
  const matches = engine.state.sessionRecords(id)
  if (matches.length !== 1) return null
  const [{ repo: name, rec }] = matches, repo = config?.repos.find(r => r.repo === name)
  if (!repo) return null
  const saved = readRepo(name)
  if (!saved?.enabled || ['path', 'baseBranch', 'mergeMode'].some(k => repo[k] !== saved[k])) return null
  const phase = phaseOf(rec, queueNumbers(engine, name, isSessionWorking))
  if (!canInstructIssue(repo, rec, engine, phase)) return null
  return { repo: name, number: rec.number, revision: rec.revision, target: repo.baseBranch }
}

export function createBoundInstruction(source, issueAction, readRepo) {
  return async body => {
    if (!['context', 'instruction'].includes(body?.action)) throw new PanelError(400, 'Unknown chat action.')
    const context = body.action === 'context'
    exactFields(body, context ? ['action', 'sessionId'] : ['action', 'sessionId', 'repo', 'number', 'revision', 'text'])
    if (typeof body.sessionId !== 'string' || !/^session-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(body.sessionId)) throw new PanelError(400, 'Invalid Session.')
    if (!context) validateInstruction(body.text)
    const binding = lookup(source, body.sessionId, readRepo)
    if (context) return { binding }
    if (!binding || ['repo', 'number', 'revision'].some(k => binding[k] !== body[k])) throw new PanelError(409, 'This Session has no matching pending review.')
    return issueAction({ action: 'instruction', repo: binding.repo, number: binding.number, revision: binding.revision, note: body.text }, () => {
      const fresh = lookup(source, body.sessionId, readRepo)
      return fresh?.repo === binding.repo && fresh.number === binding.number && fresh.revision === binding.revision && fresh.target === binding.target ? readRepo(binding.repo) : null
    })
  }
}

export function registerBoundInstruction(ctx, source, issueAction) {
  const entry = ctx.fiber.entry
  registerOwnerRoute(ctx, '/api/dk-dsh-chronos/chat-approval', ['configEditor'], createBoundInstruction(source, issueAction, name => readEditorRepository(entry, name)), 'Could not verify the current issue review.')
}
