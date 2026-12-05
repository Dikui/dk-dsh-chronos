import { homedir } from 'node:os'
import { join } from 'node:path'
import { isModelSelection } from './model-selection.js'

export const MERGE_MODES = ['direct', 'branch', 'pr']

export function assertHeadlessOptions(profile, mode) {
  if (typeof profile !== 'string' || !/^[a-z\d][a-z\d_-]*$/i.test(profile) || /^(web|desktop|tui|sdk|acp)$/i.test(profile)) {
    throw new Error('sessionProfile must name a headless deployment (not a GUI or interactive profile)')
  }
  if (mode !== 'workspace-write' && mode !== 'read-only') throw new Error('permissionMode must be workspace-write or read-only')
}

export const DEFAULT_LABELS = {
  working: 'chronos:working',
  awaitingApproval: 'chronos:awaiting-approval',
  needsDecision: 'chronos:needs-decision',
  done: 'chronos:done',
  failed: 'chronos:failed',
  skip: 'chronos:skip',
}

export function defaultStorageDir() {
  if (process.env.DSH_HOME) return join(process.env.DSH_HOME, 'storages', 'dk-dsh-chronos')
  return join(homedir(), '.dsh', 'storages', 'dk-dsh-chronos')
}

function str(v, d = '') { return typeof v === 'string' ? v : d }
function list(v) { return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : [] }
function int(v, d, min = 0) {
  const n = Number(v)
  return Number.isFinite(n) && n >= min ? Math.floor(n) : d
}

export function normalizeRepo(raw, global) {
  const r = raw || {}
  const repo = str(r.repo).trim()
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`repos[].repo must be "owner/name", got "${repo}"`)
  const path = str(r.path).trim()
  if (!path) throw new Error(`repos[${repo}].path is required`)
  const mergeMode = str(r.mergeMode, 'direct')
  if (!MERGE_MODES.includes(mergeMode)) throw new Error(`repos[${repo}].mergeMode must be one of ${MERGE_MODES.join(', ')}`)
  const sessionProfile = str(r.sessionProfile) || global.sessionProfile
  const permissionMode = str(r.permissionMode) || global.permissionMode
  assertHeadlessOptions(sessionProfile, permissionMode)
  // Keep legacy entries editable without starting a watcher on an implicit model.
  const modelSelection = isModelSelection(r.modelSelection) ? { ...r.modelSelection } : null
  return {
    repo,
    owner: repo.split('/')[0],
    name: repo.split('/')[1],
    path,
    remote: str(r.remote, 'origin') || 'origin',
    baseBranch: str(r.baseBranch, 'main') || 'main',
    mergeMode,
    testCommand: str(r.testCommand),
    trustedAuthors: list(r.trustedAuthors),
    includeLabels: list(r.includeLabels),
    excludeLabels: list(r.excludeLabels),
    extraInstructions: str(r.extraInstructions),
    closeOnMerge: r.closeOnMerge !== false,
    enabled: r.enabled !== false && modelSelection !== null,
    modelSelection,
    sessionProfile,
    permissionMode,
  }
}

export function normalizeConfig(raw) {
  const c = raw || {}
  const global = {
    githubToken: str(c.githubToken),
    githubApiUrl: str(c.githubApiUrl, 'https://api.github.com') || 'https://api.github.com',
    pollIntervalSec: int(c.pollIntervalSec, 120, 10),
    concurrency: int(c.concurrency, 1, 1),
    sessionBackend: c.sessionBackend === undefined ? 'cli' : c.sessionBackend,
    dshCommand: str(c.dshCommand, 'dsh') || 'dsh',
    sessionProfile: str(c.sessionProfile, 'headless') || 'headless',
    permissionMode: str(c.permissionMode, 'workspace-write') || 'workspace-write',
    startFrom: c.startFrom === 'all-open' ? 'all-open' : 'now',
    storageDir: str(c.storageDir) || defaultStorageDir(),
    worktreeRoot: str(c.worktreeRoot),
    botMarker: str(c.botMarker, '<!-- dk-dsh-chronos -->') || '<!-- dk-dsh-chronos -->',
    approveCommand: str(c.approveCommand, '/approve') || '/approve',
    retryCommand: str(c.retryCommand, '/retry') || '/retry',
    labels: { ...DEFAULT_LABELS, ...(c.labels && typeof c.labels === 'object' ? c.labels : {}) },
  }
  if (!['cli', 'host'].includes(global.sessionBackend)) throw new Error('sessionBackend must be cli or host')
  assertHeadlessOptions(global.sessionProfile, global.permissionMode)
  if (!global.worktreeRoot) global.worktreeRoot = join(global.storageDir, 'worktrees')
  const seen = new Set()
  const repos = []
  for (const r of Array.isArray(c.repos) ? c.repos : []) {
    const repo = normalizeRepo(r, global)
    if (seen.has(repo.repo)) throw new Error(`repos: duplicate entry ${repo.repo}`)
    seen.add(repo.repo)
    repos.push(repo)
  }
  return { ...global, repos }
}
