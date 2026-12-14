import { homedir } from 'node:os'
import { isAbsolute, join, normalize } from 'node:path'
import { isModelSelection } from './model-selection.js'

export const MERGE_MODES = ['direct', 'branch', 'pr']
export const MANAGEMENT_ACCESS = ['local', 'network']
export const isManagementAccess = value => MANAGEMENT_ACCESS.includes(value)

export function assertHeadlessOptions(profile, mode) {
  if (typeof profile !== 'string' || !/^[a-z\d][a-z\d_-]*$/i.test(profile) || /^(web|desktop|tui|sdk|acp)$/i.test(profile)) {
    throw new Error('sessionProfile must name a headless deployment (not a GUI or interactive profile)')
  }
  if (mode !== 'workspace-write' && mode !== 'read-only') throw new Error('permissionMode must be workspace-write or read-only')
}

export const DEFAULT_LABELS = {
  queued: 'chronos:queued',
  working: 'chronos:working',
  awaitingApproval: 'chronos:awaiting-approval',
  needsDecision: 'chronos:needs-decision',
  done: 'chronos:done',
  failed: 'chronos:failed',
  blocked: 'chronos:blocked',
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

const absoluteFile = p => typeof p === 'string' && isAbsolute(p) && !/[\x00-\x1f]/.test(p)
const invalid = () => { throw new Error('Invalid repository solver configuration; check the administrator settings.') }

// Preserve the old configuration values, and namespace native presets so that
// even a DSH preset named "legacy" cannot select the old CLI executor.
export const isPresetId = id => typeof id === 'string' && id.length <= 512 && !!id.trim() && !/[\p{Cc}\p{Cf}]/u.test(id)
export const modeForPreset = id => id === 'pstack' ? id : `preset:${id}`
export function isExecutionMode(mode) {
  return mode === 'legacy' || mode === 'pstack' || (typeof mode === 'string' && mode.startsWith('preset:') &&
    isPresetId(mode.slice(7)) && mode.slice(7) !== 'pstack')
}
export const presetForMode = mode => mode === 'pstack' ? 'pstack' : mode.startsWith('preset:') ? mode.slice(7) : undefined

// The headless CLI is no longer offered: new issues run a native DSH preset
// unless the repository keeps its own Pstack endpoint.
export const DEFAULT_EXECUTION_MODE = 'preset:standard'

// Only new intake consults this setting. A stored 'legacy' selection from an
// older configuration is read as the default preset, never as the CLI executor.
// normalizeConfig migrates a stored 'legacy' value, so a normalized configuration
// never reaches the CLI here unless a test or an older runtime assigns it directly.
export const newIssueMode = (config, repo) => config.executionMode ?? (repo.solver === 'pstack' ? 'pstack' : DEFAULT_EXECUTION_MODE)

// Old pstack records have no route marker: they can only use an explicitly configured repository endpoint.
export function hasIssueSolverRoute(repo, rec) {
  if (!repo || rec?.solver !== 'pstack') return false
  if (rec.solverRoute === 'host') return true
  if (rec.solverRoute === 'managed') return repo.solver !== 'pstack'
  return (rec.solverRoute === undefined || rec.solverRoute === 'repository') && repo.solver === 'pstack'
}

function solverPolicy(r) {
  const { solverReview = 'solver', solverDeadlineSec = 1800, solverMaxRepairs = 3, solverCiMode = 'required', solverRequiredChecks = [], solverChecks = [],
    solverBenchmarks = [], solverPlan = '', solverAcceptance = [] } = r
  if (!['required', 'local-only'].includes(solverCiMode)) invalid()
  if (solverCiMode === 'local-only' && (r.mergeMode !== 'pr' || !Array.isArray(solverRequiredChecks) || solverRequiredChecks.length)) {
    throw new Error('solverCiMode local-only requires mergeMode pr and an empty solverRequiredChecks list.')
  }
  const strings = (xs, test) => Array.isArray(xs) && xs.length <= 64 && xs.every(s => typeof s === 'string' && test(s))
  const command = (c, keys) => c && typeof c === 'object' && !Array.isArray(c) && Object.keys(c).every(k => keys.includes(k)) &&
    typeof c.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(c.id) &&
    strings(c.argv, s => s.length <= 4096 && !s.includes('\0')) && !!c.argv[0]?.trim()
  if (!['solver', 'downstream'].includes(solverReview) || !Number.isSafeInteger(solverMaxRepairs) || solverMaxRepairs < 0 || solverMaxRepairs > 5 ||
      !Number.isSafeInteger(solverDeadlineSec) || solverDeadlineSec < 1 || solverDeadlineSec > 86400 ||
      !strings(solverRequiredChecks, s => /^[1-9]\d*:/.test(s) && !!s.slice(s.indexOf(':') + 1).trim() && !/[\x00-\x1f]/.test(s) && s.length <= 512) ||
      new Set(solverRequiredChecks).size !== solverRequiredChecks.length || typeof solverPlan !== 'string' || solverPlan.length > 65536 ||
      !strings(solverAcceptance, s => !!s.trim() && s.length <= 4096) || !Array.isArray(solverChecks) || solverChecks.length > 64 ||
      !solverChecks.every(c => command(c, ['id','argv'])) || new Set(solverChecks.map(c => c.id)).size !== solverChecks.length) invalid()
  if (!Array.isArray(solverBenchmarks) || solverBenchmarks.length > 8 || !solverBenchmarks.every(c =>
    command(c, ['id','argv','metrics']) && absoluteFile(c.argv[0]) && strings(c.metrics, s => /^[a-z][a-z0-9_]{0,31}$/.test(s)) &&
    c.metrics.length >= 1 && c.metrics.length <= 8 && new Set(c.metrics).size === c.metrics.length) ||
    new Set([...solverChecks,...solverBenchmarks].map(c=>c.id)).size !== solverChecks.length + solverBenchmarks.length) {
    throw new Error('Invalid solverBenchmarks: use unique IDs, fixed absolute commands and one to eight metric names.')
  }
  const container = r.solverContainer
  if (container !== undefined && (!container || typeof container !== 'object' || Array.isArray(container) ||
      Object.keys(container).some(k => !['socket','image','testCommand'].includes(k)) ||
      !absoluteFile(container.socket) || normalize(container.socket) !== container.socket ||
      container.socket.length > 104 || /[\p{Cc}\p{Cf}]/u.test(container.socket) || typeof container.image !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/.test(container.image) || (container.testCommand !== undefined &&
        (typeof container.testCommand !== 'string' || !container.testCommand.trim() || container.testCommand.includes('\0') ||
        Buffer.byteLength(container.testCommand) > 64 * 1024)))) {
    throw new Error('Invalid solverContainer: use a local physical Unix socket path, an immutable local image ID and an optional nonempty verification command.')
  }
  for (const option of [r.solverAllowPatchBump,r.solverProbeBaseline]) if (option!==undefined && typeof option!=='boolean') invalid()
  const verification=r.solverVerificationChecks ?? []
  if (!Array.isArray(verification) || verification.length>8 || !verification.every(c=>c &&
      typeof c.id==='string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(c.id) &&
      typeof c.command==='string' && c.command.trim() && !c.command.includes('\0') && Buffer.byteLength(c.command)<=65536 &&
      Object.keys(c).every(k=>k==='id' || k==='command')) || new Set(['primary',...verification.map(c=>c.id)]).size!==verification.length+1) invalid()
  const paths = r.solverSensitivePaths ?? []
  if (!strings(paths, s => s.trim() === s && s.length <= 4096 && !/[\\:\x00-\x1f\x7f*?]/.test(s) &&
      s.replace(/\/$/, '').split('/').every(part => part && part !== '.' && part !== '..'))) invalid()
  return { solverSensitivePaths:[...new Set(paths.map(s => s.replace(/\/$/, '')))], solverReview, solverDeadlineSec, solverMaxRepairs, solverCiMode,
    ...(verification.length && {solverVerificationChecks:verification.map(({id,command})=>({id,command}))}),
    ...(r.solverAllowPatchBump===true && {solverAllowPatchBump:true}),
    ...(r.solverProbeBaseline===true && {solverProbeBaseline:true}),
    solverRequiredChecks:[...solverRequiredChecks], solverPlan, solverAcceptance:[...solverAcceptance], solverChecks:structuredClone(solverChecks),
    solverBenchmarks:solverBenchmarks.map(({id,argv,metrics})=>({id,argv:[...argv],metrics:[...metrics]})),
    ...(container !== undefined && {solverContainer:{socket:container.socket,image:container.image,
      ...(container.testCommand !== undefined && {testCommand:container.testCommand})}}) }
}

function solverSettings(r, config) {
  const explicit = r.solver === 'pstack'
  if (r.solver !== undefined && !['legacy','pstack'].includes(r.solver)) invalid()
  if (explicit && (!absoluteFile(r.solverCommand) || !absoluteFile(r.solverConfigFile))) invalid()
  // Keep the policy available to a managed record after switching intake to Pstack.
  // Historically ignored invalid settings must not silently become a weaker policy.
  let policy
  try { policy = solverPolicy(r) } catch (err) {
    if (explicit || newIssueMode(config,r) !== 'legacy') throw err
    return {}
  }
  return { ...policy, ...(explicit && { solver:'pstack', solverCommand:r.solverCommand, solverConfigFile:r.solverConfigFile }) }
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
    ...solverSettings(r, global),
    owner: repo.split('/')[0],
    name: repo.split('/')[1],
    path,
    remote: str(r.remote, 'origin') || 'origin',
    baseBranch: str(r.baseBranch, 'main') || 'main',
    mergeMode,
    testCommand: str(r.testCommand),
    maintainers: list(r.maintainers),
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
  // Migrate a stored CLI selection instead of rejecting the old configuration.
  const executionMode = c.executionMode === 'legacy' ? DEFAULT_EXECUTION_MODE : c.executionMode
  if (executionMode !== undefined && !isExecutionMode(executionMode)) throw new Error('Invalid executionMode; choose a DSH preset in Chronos settings.')
  const managementAccess = c.managementAccess === undefined ? 'local' : c.managementAccess
  if (!isManagementAccess(managementAccess)) throw new Error('managementAccess must be local or network')
  const pathOptions = {}
  for (const key of ['pstackCommand', 'pstackRunnerConfigFile', 'verificationNode']) {
    if (c[key] === undefined || c[key] === '') continue
    if (!absoluteFile(c[key])) throw new Error(`${key} must be an absolute path`)
    pathOptions[key] = c[key]
  }
  const global = {
    ...(executionMode !== undefined && { executionMode }), ...pathOptions,
    managementAccess,
    githubToken: str(c.githubToken),
    githubApiUrl: str(c.githubApiUrl, 'https://api.github.com') || 'https://api.github.com',
    pollIntervalSec: int(c.pollIntervalSec, 120, 10),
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
    const key = repo.repo.toLowerCase()
    if (seen.has(key)) throw new Error(`repos: duplicate entry ${repo.repo}`)
    seen.add(key)
    repos.push(repo)
  }
  return { ...global, repos }
}
