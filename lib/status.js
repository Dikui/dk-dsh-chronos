import { isModelSelection } from './model-selection.js'
import { PHASES, StateStore } from './state.js'

// Watch phases are observational: `error` means startup failed, not that the
// saved settings are unusable.
const WATCHER_PHASES = ['starting', 'running', 'error', 'stopped']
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

function phaseOf(rec, running, queued) {
  if (running.includes(rec.number)) return 'working'
  if (queued.includes(rec.number)) return 'queued'
  return PHASES.includes(rec.phase) ? rec.phase : 'queued'
}

function record(repoCfg, rec, engine, running, queued, apiUrl) {
  return {
    number: rec.number,
    title: clip(rec.title, 200),
    phase: phaseOf(rec, running, queued),
    author: clip(rec.author, 128),
    trusted: !!engine?.isTrusted?.(repoCfg, rec.author),
    updatedAt: time(rec.updatedAt),
    reason: clip(rec.reviewFailure ?? rec.note, 400),
    requestedModel: model(rec.requestedModel),
    confirmedModel: model(rec.confirmedModel),
    sessionId: sessionId(rec.sessionId),
    issueUrl: issueUrl(repoCfg.repo, rec.number, apiUrl),
  }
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
  let state = engine?.state
  if (!state) {
    try { state = new StateStore(config.storageDir) } catch { status.error ||= 'Chronos state could not be read.' }
  }
  const running = new Set(engine?.queue?.active ?? [])
  const queued = new Set()
  for (const job of engine?.queue?.pending ?? []) if (typeof job?.key === 'string') queued.add(job.key)

  for (const repoCfg of configured) {
    const runningNumbers = [...running].map(key => keyNumber(repoCfg.repo, key)).filter(Boolean)
    const queuedNumbers = [...queued].map(key => keyNumber(repoCfg.repo, key)).filter(Boolean)
    let records = []
    if (state) {
      try { records = state.records(repoCfg.repo) } catch { records = [] }
    }
    const counts = Object.fromEntries(PHASES.map(phase => [phase, 0]))
    for (const rec of records) counts[phaseOf(rec, runningNumbers, queuedNumbers)]++
    status.repos[repoCfg.repo] = {
      paused: repoCfg.enabled === false,
      counts,
      running: runningNumbers.sort((a, b) => a - b),
      queued: queuedNumbers.sort((a, b) => a - b),
      lastActivityAt: time(records[0]?.updatedAt),
      records: records.slice(0, 5).map(rec => record(repoCfg, rec, engine, runningNumbers, queuedNumbers, config.githubApiUrl)),
    }
  }
  return status
}
