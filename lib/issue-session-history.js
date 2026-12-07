import { realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { PanelError, exactFields, readEditorRepository, registerOwnerRoute } from './management.js'
import { StateStore } from './state.js'

const ROUTE = '/api/dk-dsh-chronos/issue-session-history'
const REVISION = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const SESSION = /^session-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/
const stale = () => new PanelError(409, 'Refresh to see the current issue session.')
const unavailable = () => new PanelError(503, 'Could not read the original issue session.')

function binding(source, readRepo, { repo, number, revision }) {
  const saved = readRepo(repo)
  if (!saved) throw new PanelError(404, 'Repository not found.')
  const { config, watcher } = source()
  if (!config) throw unavailable()
  const engine = watcher?.engine
  const state = (engine && !engine.stopped && engine.state) || new StateStore(config.storageDir)
  const rec = state.records(repo).find(r => r.number === number)
  if (!rec) throw new PanelError(404, 'Issue not found.')
  if (rec.revision !== revision || !SESSION.test(rec.sessionId) || typeof rec.worktree !== 'string' || !isAbsolute(rec.worktree)) throw stale()
  if (rec.solver === 'pstack' ? rec.solverRoute !== 'host' || rec.sessionBackend !== 'pstack' : rec.sessionBackend !== 'cli') throw stale()
  let workspace
  try { workspace = realpathSync(saved.path) } catch { throw stale() }
  if (rec.workspacePath !== workspace) throw stale()
  const matches = state.sessionRecords(rec.sessionId)
  if (matches.length !== 1 || matches[0].repo !== repo || matches[0].rec !== rec) throw stale()
  return { sessionId: rec.sessionId, worktree: rec.worktree }
}

function transcript({ events, cursor, inheritedEventCount }) {
  // A preview of the original exchange, not model history: omit injected
  // context, compaction copies, media, reasoning, and raw tool/provider data.
  const first = Math.max(inheritedEventCount, cursor - 499)
  let remaining = 24000, partial = first > 0
  const messages = []
  for (let i = cursor; i >= first; i--) {
    const e = events[i]
    if (e?.surfaceOp !== 'append' || !['user/message', 'assistant/message'].includes(e.type)) continue
    const user = e.type === 'user/message'
    if (user && e.data.source?.kind !== 'user') { partial = true; continue }
    if (messages.length === 30 || !remaining) { partial = true; break }
    const content = user ? e.data.content : e.data.message.content
    const limit = Math.min(3000, remaining)
    let text = ''
    if (content.length > 64) partial = true
    for (const block of content.slice(0, 64)) {
      if (block.type !== 'text') { partial = true; continue }
      const glue = text ? '\n' : ''
      const room = limit - text.length - glue.length
      if (block.text.length > room) partial = true
      if (room <= 0) break
      const piece = block.text.slice(0, room).replace(/[\uD800-\uDBFF]$/u, '')
      if (piece) text += glue + piece
    }
    if (text.trim()) { remaining -= text.length; messages.push({ role: user ? 'user' : 'assistant', text }) }
  }
  return { messages: messages.reverse(), partial }
}

export function registerIssueSessionHistory(ctx, source) {
  const entry = ctx.fiber.entry
  const readRepo = repo => readEditorRepository(entry, repo)
  registerOwnerRoute(ctx, ROUTE, ['configEditor'], async (body, web) => {
    exactFields(body, ['repo', 'number', 'revision'])
    if (typeof body.repo !== 'string' || !/^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(body.repo) || body.repo.split('/').some(s => s.endsWith('.'))
      || !Number.isSafeInteger(body.number) || body.number < 1 || typeof body.revision !== 'string' || !REVISION.test(body.revision)) {
      throw new PanelError(400, 'Expected a repository, issue number, and issue revision.')
    }
    const { sessionId, worktree } = binding(source, readRepo, body)
    let result
    try {
      const observation = await web.get('sessionQuery')?.observeSession(sessionId, { projectionMode: 'none', signal: AbortSignal.timeout(10000) })
      if (!observation) throw unavailable()
      try {
        if (observation.header.id !== sessionId || observation.header.cwd !== worktree || observation.header.origin === 'subagent') throw stale()
        result = transcript(observation)
      } finally { observation[Symbol.dispose]() }
    } catch (err) {
      if (err instanceof PanelError) throw err
      if (err?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') throw new PanelError(404, 'The original issue session is unavailable.')
      throw unavailable()
    }
    const current = binding(source, readRepo, body)
    if (current.sessionId !== sessionId || current.worktree !== worktree) throw stale()
    return { ...body, sessionId, ...result }
  }, 'Could not read the original issue session.')
}
