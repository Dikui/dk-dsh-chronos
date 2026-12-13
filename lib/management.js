import { createHash } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { isAbsolute, parse, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { DEFAULT_EXECUTION_MODE, isExecutionMode, isPresetId, MERGE_MODES, modeForPreset, normalizeConfig } from './config.js'
import { isModelSelection } from './model-selection.js'
import { PHASES } from './state.js'

const ROUTE = '/api/dk-dsh-chronos/repos'
const BODY_LIMIT = 16 * 1024

const publicConflicts = new Map([
  ['CHRONOS_SESSION_IN_USE', 'The original session already has a writer. The instructions were not sent.'],
  ['CHRONOS_BASE_ADVANCED', 'The target branch has moved. Refresh and use Reset and rerun.'],
  ['CHRONOS_RETRY_BASE_ADVANCED', 'The target branch has moved. This run is bound to its original version; no worktree changes were made.'],
  ['CHRONOS_RESET_WORKTREE_CHANGED', 'The worktree cannot be safely fast-forwarded. Existing work was preserved.'],
  ['CHRONOS_RESET_REPO_BUSY', 'This repository is still processing another issue. Try again after it finishes.'],
  ['CHRONOS_GIT_READ_UNAVAILABLE', 'The remote is temporarily unreadable. No new run was started.'],
  ['CHRONOS_DELIVERY_NETWORK_UNAVAILABLE', 'Network or proxy error while contacting GitHub or the Git remote.'],
  ['REMOTE_FIX_CONFLICT', 'The remote fix branch differs from the review record.'],
  ['REMOTE_NO_CANDIDATE', 'No remote changes are available to review.'],
  ['REMOTE_WORKTREE_CONFLICT', 'The worktree is not ready for this action.'],
  ['REMOTE_CANDIDATE_CHANGED', 'The remote review is no longer current.'],
  ['REMOTE_CHECK_FAILED', 'Checks did not pass for this remote commit.'],
  ['REMOTE_MERGE_UNCONFIRMED', 'Merge outcome unconfirmed. Refresh before taking any further action.'],
])

const publicUnavailable = new Set(['CHRONOS_GIT_READ_UNAVAILABLE', 'CHRONOS_DELIVERY_NETWORK_UNAVAILABLE'])

class PanelError extends Error {
  constructor(status, message, code) {
    super(message)
    this.status = status
    // Owner-admission failures carry a stable code so the panel can name the
    // condition instead of showing one generic 403 for every deployment shape.
    if (code !== undefined) this.code = code
  }
  static fromReview(err, status, fallback) {
    const safe = new PanelError(status, fallback)
    if (err?.status === status && (status === 409 || (status === 503 && publicUnavailable.has(err.code))) && publicConflicts.has(err.code)) {
      safe.code = err.code; safe.message = publicConflicts.get(err.code)
    }
    return safe
  }
}
const bad = (message) => { throw new PanelError(400, message) }
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

function exactFields(value, fields) {
  if (!object(value) || Object.keys(value).length !== fields.length || !fields.every(k => Object.hasOwn(value, k))) {
    bad('Invalid request fields.')
  }
}

function checkName(repo) {
  // The two parts become GitHub URL segments and a local worktree/log directory.
  if (typeof repo !== 'string' || repo.trim() !== repo || !/^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(repo)
    || repo.split('/').some(s => s === '.' || s === '..' || s.endsWith('.'))) {
    bad('Expected a GitHub repository in owner/name form.')
  }
}

const MAINTAINER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const validMaintainers = maintainers => Array.isArray(maintainers) && maintainers.length <= 100 &&
  maintainers.every(login => typeof login === 'string' && !login.endsWith('-') && MAINTAINER.test(login)) &&
  new Set(maintainers.map(login => login.toLowerCase())).size === maintainers.length
function checkMaintainers(maintainers) {
  if (maintainers !== undefined && !validMaintainers(maintainers)) bad('Expected distinct GitHub maintainer logins.')
}

function checkSettings({ path, baseBranch, mergeMode, maintainers }) {
  // A checkout, not a URL, relative path, network share, device path or drive root.
  if (typeof path !== 'string' || !path || path.length > 4096 || path.trim() !== path || !isAbsolute(path)
    || /^[\\/]{2}/.test(path) || /[\x00-\x1f\x7f]/.test(path) || resolve(path) === parse(path).root
    || (sep === '\\' && !/^[A-Za-z]:[\\/]/.test(path)) || path.split(/[\\/]/).some(s => s === '.' || s === '..' || s.toLowerCase() === '.git')) {
    bad('Expected an absolute local checkout path.')
  }
  // A deliberately conservative short branch name (also used as a fetch refspec
  // and in a push destination). No options, revision expressions or wildcards.
  if (typeof baseBranch !== 'string' || baseBranch.trim() !== baseBranch || baseBranch.length > 255 || !/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(baseBranch)
    || baseBranch === 'HEAD' || baseBranch.startsWith('refs/') || baseBranch.includes('..') || baseBranch.endsWith('.')
    || baseBranch.split('/').some(s => !s || s.startsWith('.') || s.endsWith('.lock'))) {
    bad('Expected a simple Git branch name.')
  }
  if (!MERGE_MODES.includes(mergeMode)) bad('Invalid merge mode.')
  checkMaintainers(maintainers)
}

// Shared by all local-owner review surfaces. The action carries the owner's words,
// never a client-side interpretation of what those words authorize.
export function validateInstruction(note) {
  if (typeof note !== 'string' || !note.trim() || note.length > 2000) bad('Expected review instructions (1–2000 characters).')
}

export function approvalStage(action) {
  if (action === 'approve-publish-merge') return 'publish-merge'
  return action === 'approve-publish' ? 'publish' : action === 'approve-merge' ? 'merge' : null
}

export function parseIssueAction(body) {
  const instruction = body?.action === 'instruction', feedback = body?.action === 'request-changes', stage = approvalStage(body?.action)
  if (!instruction && !feedback && !stage && !['diff', 'remote-diff', 'redispatch', 'reset-rerun', 'retry-failed'].includes(body?.action)) bad('Unknown issue action.')
  const pinned = !!stage || (instruction && ('headSha' in body || 'baseSha' in body))
  exactFields(body, ['action', 'repo', 'number', 'revision', ...(instruction || feedback ? ['note'] : []), ...(pinned ? ['headSha', 'baseSha'] : [])])
  checkName(body.repo)
  if (!Number.isSafeInteger(body.number) || body.number < 1) bad('Expected a positive issue number.')
  if (typeof body.revision !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.revision)) bad('Expected the revision from the issue page.')
  if (instruction || feedback) validateInstruction(body.note)
  if (pinned && ![body.headSha, body.baseSha].every(s => typeof s === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s))) bad('Expected the displayed candidate and base commits.')
  return body
}

function parseAction(body) {
  const fields = ['path', 'baseBranch', 'mergeMode', 'modelSelection']
  const valueFields = value => [...(object(value) && Object.hasOwn(value, 'maintainers') ? ['maintainers'] : []), ...fields]
  switch (body?.action) {
    case 'set-mode':
      exactFields(body, ['action', 'revision', 'mode'])
      if (!isExecutionMode(body.mode)) bad('Unknown execution mode.')
      break
    case 'models':
    case 'list': exactFields(body, ['action']); return body
    case 'approve-publish-merge': case 'approve-publish': case 'approve-merge': case 'request-changes':
    case 'instruction': case 'diff': case 'remote-diff': case 'redispatch': case 'reset-rerun': case 'retry-failed': return parseIssueAction(body)
    case 'issues': {
      const fields = ['action', 'repo', 'page']
      if (Object.hasOwn(body, 'phases')) {
        const filtered = Object.hasOwn(body, 'attention')
        exactFields(body, [...fields, 'phases', ...(filtered ? ['attention'] : [])])
        if (filtered && !['major', 'held'].includes(body.attention)) bad('Unknown attention filter.')
        const { phases } = body
        if (!Array.isArray(phases) || !phases.length || phases.length > PHASES.length
          || !phases.every(p => PHASES.includes(p)) || new Set(phases).size !== phases.length) bad('Expected distinct issue phases.')
        if (body.repo !== null) checkName(body.repo)
      } else {
        exactFields(body, fields); checkName(body.repo)
      }
      if (!Number.isSafeInteger(body.page) || body.page < 1) bad('Expected a positive integer page.')
      return body
    }
    case 'add':
      exactFields(body, ['action', 'revision', 'value'])
      exactFields(body.value, ['repo', ...valueFields(body.value)]); checkName(body.value.repo); checkSettings(body.value)
      break
    case 'edit':
      exactFields(body, ['action', 'revision', 'repo', 'value'])
      exactFields(body.value, valueFields(body.value)); checkName(body.repo); checkSettings(body.value)
      break
    case 'toggle':
      exactFields(body, ['action', 'revision', 'repo', 'enabled']); checkName(body.repo)
      if (typeof body.enabled !== 'boolean') bad('Expected a boolean switch value.')
      break
    case 'remove': exactFields(body, ['action', 'revision', 'repo']); checkName(body.repo); break
    default: bad('Unknown action.')
  }
  if (typeof body.revision !== 'string' || !/^[a-f0-9]{64}$/.test(body.revision)) bad('Expected the revision from the last list.')
  return body
}

function unavailable() { throw new PanelError(422, 'Repository settings are not editable here. Check the plugin configuration.') }

function publicModel(s) {
  // Empty forms saved by older configuration UIs have no route yet. Do not
  // interpret expression-backed or extended objects as a selection we can edit.
  if (s == null || (object(s) && !Object.keys(s).length)) return undefined
  if (!isModelSelection(s)) unavailable()
  return { provider: s.provider, model: s.model, ...(s.reasoningEffort && { reasoningEffort: s.reasoningEffort }) }
}

function snapshot(raw) {
  // Read only the raw Loader entry, never resolved globals or !!js expressions.
  if (!object(raw) || '__jsExpr' in raw || (raw.repos !== undefined && !Array.isArray(raw.repos))) unavailable()
  const repos = (raw.repos ?? []).map(r => {
    if (!object(r) || '__jsExpr' in r || typeof r.repo !== 'string' || typeof r.path !== 'string'
      || (r.baseBranch !== undefined && typeof r.baseBranch !== 'string') || (r.mergeMode !== undefined && typeof r.mergeMode !== 'string')
      || (r.enabled !== undefined && typeof r.enabled !== 'boolean') ||
      (r.maintainers !== undefined && !validMaintainers(r.maintainers))) unavailable()
    const modelSelection = publicModel(r.modelSelection)
    return { repo: r.repo.trim(), path: r.path.trim(), baseBranch: r.baseBranch || 'main', mergeMode: r.mergeMode ?? 'direct', enabled: r.enabled !== false,
      ...(r.maintainers?.length && { maintainers:[...r.maintainers] }),
      ...(r.solver === 'pstack' && { solver:'pstack' }), ...(modelSelection && { modelSelection }) }
  })
  // Only visible fields participate. An unrelated setting changed concurrently
  // is preserved by editing the latest raw config, not reported or hashed here.
  if (raw.executionMode !== undefined && !isExecutionMode(raw.executionMode)) unavailable()
  const version = raw.executionMode === undefined ? repos : [raw.executionMode, repos]
  return { repos, revision: createHash('sha256').update(JSON.stringify(version)).digest('hex') }
}

export function readEditorRepository(entry, name) {
  const raw = entry?.options?.config ?? {}
  const repo = snapshot(raw).repos.find(r => r.repo === name)
  if (!repo) return undefined
  const row = raw.repos.find(r => r.repo.trim() === name)
  const { solverCiMode = 'required', solverRequiredChecks = [] } = row
  if (!['required', 'local-only'].includes(solverCiMode) || (solverCiMode === 'local-only' &&
    (repo.mergeMode !== 'pr' || !Array.isArray(solverRequiredChecks) || solverRequiredChecks.length))) return undefined
  return { ...repo, solverCiMode }
}

// Private, fail-closed snapshot for decisions; never return this object to a client.
export function savedDecisionConfig(entry) {
  try { return normalizeConfig(entry.options.config) } catch { return null }
}

function worktreeKey(repo) { return repo.toLowerCase().replace('/', '__') }

// Do not pass provider diagnostics, defaults or credential metadata to the browser.
async function modelRoutes(web) {
  try {
    const models = web.get('modelController')
    // DSH 0.2 exposed the catalog on the session service instead.
    const catalog = models ? await models.catalog() : await web.get('sessionController').modelCatalog()
    return projectRoutes(catalog)
  } catch { throw new PanelError(503, 'The Web model catalog is unavailable. Refresh and try again.') }
}

function projectRoutes({ groups, failures }) {
  const routes = []
  for (const group of groups) for (const model of group.models) {
    const route = { provider: group.id, model: model.id }
    if (!isModelSelection(route)) continue
    const efforts = (model.reasoning?.efforts ?? []).map(e => e.id)
      .filter(reasoningEffort => isModelSelection({ ...route, reasoningEffort }))
    routes.push({ ...route, efforts })
  }
  return { routes, partial: failures.length > 0 }
}

const modeReasons = new Set(['host_unavailable','host_version','pstack_unavailable','preset_unavailable','runner_unavailable','model_unavailable','unsafe_paths','endpoint_unavailable','probe_failed'])
const modeStatus = (reason = 'preset_unavailable') => ({ available: reason === 'ready', reason })
async function presetRows(registry) {
  try {
    const rows = await registry()?.list()
    return Array.isArray(rows) ? rows.filter(row => isPresetId(row?.id)) : null
  } catch { return null } // Unavailable catalog must not block repository management.
}

async function checkPreset(raw, probe, row, prepare = false) {
  if (!row || row.broken !== undefined) return modeStatus()
  try {
    const config = normalizeConfig({ ...raw, executionMode: modeForPreset(row.id) })
    const status = await probe(config, { presetId: row.id, prepare })
    if (status.available === true && status.reason === 'ready') return modeStatus('ready')
    if (modeReasons.has(status.reason)) return modeStatus(status.reason)
  } catch { /* Operational diagnostics may contain private paths or credentials. */ }
  return modeStatus('probe_failed')
}

async function modeView(raw, { probe, registry }) {
  const selected = raw.executionMode ?? DEFAULT_EXECUTION_MODE
  const catalog = await presetRows(registry), rows = catalog ?? []
  // All non-Pstack presets share the same restricted runner and model checks.
  const plain = rows.filter(row => row.id !== 'pstack' && row.broken === undefined)
  const sample = plain.find(row => modeForPreset(row.id) === selected) ?? plain[0]
  const [standard, pstack] = await Promise.all([
    checkPreset(raw, probe, sample), checkPreset(raw, probe, rows.find(row => row.id === 'pstack')),
  ])
  const options = rows.map(row => {
    const name = typeof row.name === 'string' && row.name.trim() ? row.name.slice(0, 256) : undefined
    return { id: modeForPreset(row.id), ...(name && { name }),
      ...(row.broken !== undefined ? modeStatus() : row.id === 'pstack' ? pstack : standard) }
  })
  if (!options.some(row => row.id === selected)) options.push({ id: selected, ...modeStatus() })
  return { selected, explicit: raw.executionMode !== undefined, options, ...(catalog === null && { catalogUnavailable: true }) }
}
async function manage(entry, web, action, statusView, issuePage, issueAction, modes) {
  if (action.action === 'models') return modelRoutes(web)
  if (approvalStage(action.action) || ['request-changes', 'instruction', 'diff', 'remote-diff', 'redispatch', 'reset-rerun', 'retry-failed'].includes(action.action)) {
    if (!issueAction) throw new PanelError(503, 'Watcher is not running.')
    return issueAction(action, () => approvalStage(action.action) || ['request-changes', 'redispatch', 'reset-rerun', 'retry-failed'].includes(action.action)
      ? savedDecisionConfig(entry) : readEditorRepository(entry, action.repo))
  }
  const editor = web.configEditor
  if (!entry?.options || !editor?.edit) throw new PanelError(503, 'Configuration editor is unavailable.')
  if (action.action === 'issues') {
    // The live watcher's config may lag behind the editor after a remove.
    let repos
    try {
      repos = snapshot(entry.options.config ?? {}).repos.map(r => r.repo)
      if (action.repo === null) for (const name of repos) checkName(name)
    } catch { throw new PanelError(503, 'Repository configuration could not be read.') }
    if (action.repo !== null && !repos.includes(action.repo)) throw new PanelError(404, 'Repository not found.')
    try { return issuePage(action.repo, action.page, action.phases, repos, action.attention, savedDecisionConfig(entry)) }
    catch { throw new PanelError(503, 'Chronos state could not be read.') }
  }
  if (action.action === 'list') {
    const raw = entry.options.config ?? {}, view = snapshot(raw)
    view.executionMode = await modeView(raw, modes)
    // Live watch status is observational only: a failed probe must never take
    // repository settings offline.
    if (statusView) {
      let status = null
      try { status = statusView() } catch { status = null }
      if (status && typeof status === 'object') view.status = status
    }
    return view
  }
  if (action.action === 'set-mode') {
    // Compare private input again inside the editor's transaction; readiness may
    // be slow and its public revision intentionally does not fingerprint secrets.
    const before = structuredClone(entry.options.config ?? {})
    const stale = () => { throw new PanelError(409, 'Settings changed. Refresh the list and try again.') }
    if (action.revision !== snapshot(before).revision) stale()
    const selected = action.mode
    if (selected === 'legacy') bad('The headless CLI mode is no longer available. Choose a DSH preset.')
    const row = (await presetRows(modes.registry))?.find(row => modeForPreset(row.id) === selected)
    const status = await checkPreset(before, modes.probe, row, selected === 'pstack')
    if (!status.available) throw new PanelError(409, 'The selected execution mode is unavailable. Refresh the execution mode status.')
    // Acknowledge only the saved mode. The client rereads the full roster.
    const mode = { selected, explicit: true, options: [{ id: selected, ...status }] }
    let result
    await editor.edit(entry, current => {
      if (!isDeepStrictEqual(before, current ?? {}) || snapshot(current ?? {}).revision !== action.revision) stale()
      const next = { ...current, executionMode: action.mode }
      result = { ...snapshot(next), executionMode: mode }
      return next
    })
    return result
  }
  const needsModel = action.action === 'add' || action.action === 'edit' || (action.action === 'toggle' && action.enabled)
  if (action.value && !isModelSelection(action.value.modelSelection)) bad('Choose a model for this repository.')
  // Fetch outside the synchronous editor transaction; compare the revision and
  // validate the selection on the actual row inside it before changing anything.
  const catalog = needsModel ? await modelRoutes(web) : null
  let result
  await editor.edit(entry, current => {
    const view = snapshot(current)
    if (view.revision !== action.revision) throw new PanelError(409, 'Settings changed. Refresh the list and try again.')
    const repos = [...(current.repos ?? [])]
    const target = action.action === 'add' ? action.value.repo : action.repo
    const matching = view.repos.filter(r => worktreeKey(r.repo) === worktreeKey(target))
    const index = view.repos.findIndex(r => r.repo === target)
    if (index < 0 && action.action !== 'add') throw new PanelError(404, 'Repository not found.')
    if (index >= 0 && repos[index].solver !== undefined && repos[index].solver !== 'legacy') {
      throw new PanelError(403, 'This solver repository can only be changed in the administrator configuration.')
    }
    if (catalog) {
      const s = action.value?.modelSelection ?? view.repos[index]?.modelSelection
      if (!s || !catalog.routes.some(r => r.provider === s.provider && r.model === s.model
        && (s.reasoningEffort === undefined || r.efforts.includes(s.reasoningEffort)))) {
        bad('Choose an available model and supported reasoning effort for this repository. Refresh the Web catalog if needed.')
      }
    }
    if (action.action === 'add') {
      if (matching.length) bad('Repository or worktree name is already in use.')
      repos.push({ ...action.value, enabled: false })
    } else {
      if (matching.length !== 1) bad('Ambiguous repository settings. Check the plugin configuration.')
      if (action.action === 'remove') repos.splice(index, 1)
      else if (action.action === 'edit') repos[index] = { ...repos[index], ...action.value }
      else {
        if (action.enabled) checkSettings(view.repos[index])
        repos[index] = { ...repos[index], enabled: action.enabled }
      }
    }
    const next = { ...current, repos }
    result = snapshot(next)
    return next
  })
  return result
}

function loopback(address) {
  if (address === '::1') return true
  const v4 = typeof address === 'string' && address.replace(/^::ffff:/i, '')
  return typeof v4 === 'string' && isIPv4(v4) && v4.startsWith('127.')
}

const forwarded = h => Object.keys(h).some(k => k === 'forwarded' || k === 'via' || k === 'x-real-ip' || k.startsWith('x-forwarded-'))

function ownerSession(req, webCtx) {
  const { connection } = webCtx
  const { peer } = connection.admit(req)
  if (peer?.principal?.kind !== 'owner') return false
  if (peer === connection.browserPeer) return true

  // Newer hosts bind each browser login to its own peer. API owners have no
  // browser binding. Look up the admitted instance, never a client-supplied id.
  const device = webCtx.get('deviceHub')?.lookup(peer)
  if (['browser', 'desktop', 'phone', 'unknown'].includes(device?.kind)) return true

  // Desktop relays a single private cookie. Verify it alone so an API owner
  // cannot supply a second credential and masquerade as the Desktop peer.
  const cookie = req.headers.cookie
  return typeof cookie === 'string' && /^dsh-desktop-session=[^;\s]+$/.test(cookie)
    && connection.authentication.authenticate({ headers: { cookie } }).peer === peer
}

// Host is an authority only. The URL parser normalizes case and default ports;
// the raw form must not smuggle credentials, a path, a query or a fragment.
function authority(value, scheme) {
  if (typeof value !== 'string' || !value || !/^[^\s/\\?#@]+$/.test(value)) return null
  let url
  try { url = new URL(`${scheme}//${value}`) } catch { return null }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash || !url.hostname) return null
  return url
}

// Returns null when the request comes from the owner's browser, otherwise a
// stable code for the first condition that failed. The codes are part of the
// panel contract: the client maps them to localized repair guidance and never
// echoes arbitrary server text to the owner.
function ownerBrowser(req, webCtx, network) {
  const { connection, webServer } = webCtx
  const h = req.headers, scheme = webServer.protocol
  if (connection.allowsRemoteAuthorities !== false) return 'REMOTE_AUTHORITIES'
  if (forwarded(h)) return 'FORWARDED_HEADERS'
  if (scheme !== 'http:' && scheme !== 'https:') return 'UNSUPPORTED_PROTOCOL'
  const host = authority(h.host, scheme)
  if (!host) return 'HOST_INVALID'
  if (Number(host.port || (scheme === 'http:' ? 80 : 443)) !== webServer.port) return 'HOST_MISMATCH'
  // `network` trusts an authenticated owner session instead of the listener's
  // physical location. Everything position-independent below still applies.
  if (!network) {
    if (!loopback(webServer.host)) return 'LISTENER_NOT_LOOPBACK'
    if (!loopback(req.socket?.remoteAddress)) return 'REMOTE_PEER'
    const hostname = host.hostname.toLowerCase()
    if (hostname !== 'localhost' && hostname !== '[::1]' && !loopback(hostname)) return 'HOST_NOT_LOOPBACK'
  }
  if (!ownerSession(req, webCtx)) return 'OWNER_SESSION_REQUIRED'
  if (!(h.origin === undefined || h.origin === host.origin)) return 'ORIGIN_MISMATCH'
  // Desktop verifies the dsh-app initiator and removes Origin/Sec-Fetch-Site
  // before relaying. The non-simple header is mandatory even then.
  if (!(h['sec-fetch-site'] === undefined || h['sec-fetch-site'] === 'same-origin')) return 'CROSS_SITE_REQUEST'
  if (h['x-dk-chronos'] !== '1') return 'CSRF_MARKER_REQUIRED'
  return null
}

async function readBody(req) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) throw new PanelError(415, 'Expected application/json.')
  const chunks = []; let size = 0
  if (Number(req.headers['content-length']) > BODY_LIMIT) throw new PanelError(413, 'Request is too large.')
  // Do not destroy the socket on an early return: the caller needs the JSON 413.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > BODY_LIMIT) throw new PanelError(413, 'Request is too large.')
    chunks.push(chunk)
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) }
  catch { bad('Invalid JSON body.') }
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify(body))
}

export { PanelError, exactFields }

/** Every owner panel shares exactly the same admission and bounded body reader. */
export function registerOwnerRoute(ctx, route, deps, run, failureMessage) {
  // Cordis resolves connection.admit()'s authentication service on the caller.
  ctx.inject(['connection', 'connection.authentication', 'webServer', ...deps], webCtx => {
    webCtx.on('connection/request', async (req, res, next) => {
      if (req.url !== route) return next()
      try {
        // Read on every request so a configuration reload changes access
        // without re-registering the route. Anything but the exact opt-in value
        // keeps the original loopback requirement.
        const network = ctx.fiber?.entry?.options?.config?.managementAccess === 'network'
        const denied = ownerBrowser(req, webCtx, network)
        if (denied) {
          throw new PanelError(403, network ? 'Owner GUI required.' : 'Local owner GUI required.', denied)
        }
        if (req.method !== 'POST') throw new PanelError(405, 'Use POST.')
        json(res, 200, await run(await readBody(req), webCtx))
      } catch (err) {
        if (err instanceof PanelError) {
          const code = (err.status === 403
            || (err.status === 409 && publicConflicts.has(err.code))
            || (err.status === 503 && publicUnavailable.has(err.code))) ? err.code : undefined
          json(res, err.status, { error: err.message, ...(code && { code }) })
        } else json(res, 500, { error: failureMessage })
      }
    })
  })
}

/** This HTTP-only contribution never registers a remotely callable tool/RPC. */
export function registerManagement(ctx, statusView = null, issuePage = null, issueAction = null, probe) {
  const entry = ctx.fiber.entry  // the plugin, not the injection's child fiber
  const modes = {
    registry: () => ctx.get?.('agentPresets'),
    probe: probe ?? (() => modeStatus('host_unavailable')),
  }
  registerOwnerRoute(ctx, ROUTE, ['configEditor'], (body, web) => manage(entry, web, parseAction(body), statusView, issuePage, issueAction, modes),
    'Could not read or save repository settings.')
}
