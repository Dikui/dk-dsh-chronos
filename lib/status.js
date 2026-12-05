import { isModelSelection } from './model-selection.js'
import { PHASES, StateStore } from './state.js'

// Watch phases are observational: `error` means startup failed, not that the
// saved settings are unusable.
const WATCHER_PHASES = ['starting', 'running', 'error', 'stopped']
const ISSUES_PER_PAGE = 25
const SESSION = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const clip = (value, max) => typeof value === 'string' ? value.slice(0, max) : ''
const time = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null
const sessionId = (value) => typeof value === 'string' && SESSION.test(value) ? value : ''

function model(value) {
  if (!isModelSelection(value)) return null
  return { provider: value.provider, model: value.model, ...(value.reasoningEffort ? { reasoningEffort: value.reasoningEffort } : {}) }
}

// Public issue links only: an enterprise API origin is used as given, never a
// constructed path from anything but the configured repo and issue number.
function issueUrl(repo, number, apiUrl) {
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

function queueNumbers(engine, repo) {
  const running = new Set(), queued = new Set()
  for (const key of engine?.queue?.active ?? []) {
    const number = keyNumber(repo, key)
    if (number) running.add(number)
  }
  for (const job of engine?.queue?.pending ?? []) {
    const number = keyNumber(repo, job?.key)
    if (number) queued.add(number)
  }
  return { running, queued }
}

function phaseOf(rec, { running, queued }) {
  if (running.has(rec.number)) return 'working'
  if (queued.has(rec.number)) return 'queued'
  return PHASES.includes(rec.phase) ? rec.phase : 'queued'
}

function record(repoCfg, rec, engine, queue, apiUrl) {
  return {
    number: rec.number,
    title: clip(rec.title, 200),
    phase: phaseOf(rec, queue),
    author: clip(rec.author, 128),
    trusted: !!engine?.isTrusted?.(repoCfg, rec.author),
    updatedAt: time(rec.updatedAt),
    reason: clip(rec.reviewFailure ?? rec.note, 400),
    requestedModel: model(rec.requestedModel),
    confirmedModel: model(rec.confirmedModel),
    sessionId: sessionId(rec.sessionId),
    // The opaque evidence token for a single retry; never a raw state dump.
    ...(typeof rec.revision === 'string' && rec.revision ? { revision: rec.revision } : {}),
    issueUrl: issueUrl(repoCfg.repo, rec.number, apiUrl),
  }
}

// A configured repository page uses the same live queue and atomic state as the overview.
// Unlike the overview, it must not turn a failed read into a successful empty page.
export function buildIssuePage({ config, watcher }, repo, page) {
  const repoCfg = config?.repos.find(r => r.repo === repo)
  if (!repoCfg) throw new Error('Repository configuration is unavailable.')
  const engine = liveEngine(watcher)
  const records = readState(config, engine).records(repo)
  const pageCount = Math.max(1, Math.ceil(records.length / ISSUES_PER_PAGE))
  page = Math.min(page, pageCount)
  const start = (page - 1) * ISSUES_PER_PAGE
  const queue = queueNumbers(engine, repo)
  return { repo, page, pageCount, records: records.slice(start, start + ISSUES_PER_PAGE)
    .map(rec => record(repoCfg, rec, engine, queue, config.githubApiUrl)) }
}

/**
 * Read-only join of the saved repository settings, the watcher lifecycle and
 * the last atomic state snapshot. Never writes state, never waits on a poll,
 * and never returns worktree paths, transcripts, or raw records.
 */
export function buildStatus({ config = null, configError = '', watcher = null } = {}) {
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
    const queue = queueNumbers(engine, repoCfg.repo)
    let records = null
    if (state) {
      try { records = state.records(repoCfg.repo) } catch { status.error ||= 'Chronos state could not be read.' }
    }
    // Zero means the state was read and no issue has this phase. An unreadable
    // repository must not look empty or contribute zeros to an overall total.
    const counts = records && Object.fromEntries(PHASES.map(phase => [phase, 0]))
    if (records) for (const rec of records) counts[phaseOf(rec, queue)]++
    status.repos[repoCfg.repo] = {
      paused: repoCfg.enabled === false,
      counts,
      runningCount: queue.running.size,
      queuedCount: queue.queued.size,
      lastActivityAt: time(records?.[0]?.updatedAt),
    }
  }
  return status
}
