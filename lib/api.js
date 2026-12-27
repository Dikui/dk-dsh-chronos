import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isIPv4 } from 'node:net'
import { join } from 'node:path'
import {
  cleanModelSelection,
  isModelSelection,
  isPluginName,
  isSafeBranch,
  isSafeLocalPath,
  isSafePresetId,
  isSafeRemote,
  normalizeConfig,
} from './config.js'
import { runFleetSweep } from './fleet-sweep.js'
import { checkDailyEnvIsolation, inspectRepo } from './git.js'

const ROUTE = '/api/dk-dsh-chronos/pipeline'
const BODY_LIMIT = 64 * 1024
const TARGET_VERSION_RE = /^[0-9A-Za-z._+-]+$/
let fleetSweepInFlight = false

export class ApiError extends Error {
  constructor(status, message, code) {
    super(message)
    this.status = status
    if (code) this.code = code
  }
}

const bad = msg => { throw new ApiError(400, msg) }
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v)

function isLoopback(address) {
  if (address === '::1') return true
  const v4 = typeof address === 'string' && address.replace(/^::ffff:/i, '')
  return typeof v4 === 'string' && isIPv4(v4) && v4.startsWith('127.')
}

function hasForwardedHeaders(headers) {
  return Object.keys(headers || {}).some(k => {
    const lower = k.toLowerCase()
    return lower === 'forwarded' || lower === 'via' || lower === 'x-real-ip' || lower.startsWith('x-forwarded-')
  })
}

function parseAuthority(value, scheme) {
  if (typeof value !== 'string' || !value || !/^[^\s/\\?#@]+$/.test(value)) return null
  try {
    const url = new URL(`${scheme}//${value}`)
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash || !url.hostname) return null
    return url
  } catch {
    return null
  }
}

function isOwnerSession(req, webCtx) {
  const { connection } = webCtx
  const { peer } = connection.admit(req)
  if (peer?.principal?.kind !== 'owner') return false
  if (peer === connection.browserPeer) return true
  const device = webCtx.get?.('deviceHub')?.lookup(peer)
  if (['browser', 'desktop', 'phone', 'unknown'].includes(device?.kind)) return true
  const cookie = req.headers.cookie
  return typeof cookie === 'string' && /^dsh-desktop-session=[^;\s]+$/.test(cookie)
    && connection.authentication.authenticate({ headers: { cookie } }).peer === peer
}

export function checkOwnerAdmission(req, webCtx, network = false) {
  const { connection, webServer } = webCtx
  const h = req.headers || {}
  const scheme = webServer.protocol
  if (connection.allowsRemoteAuthorities !== false) return 'REMOTE_AUTHORITIES'
  if (hasForwardedHeaders(h)) return 'FORWARDED_HEADERS'
  if (scheme !== 'http:' && scheme !== 'https:') return 'UNSUPPORTED_PROTOCOL'
  const host = parseAuthority(h.host, scheme)
  if (!host) return 'HOST_INVALID'
  if (Number(host.port || (scheme === 'http:' ? 80 : 443)) !== webServer.port) return 'HOST_MISMATCH'
  if (!network) {
    if (!isLoopback(webServer.host)) return 'LISTENER_NOT_LOOPBACK'
    if (!isLoopback(req.socket?.remoteAddress)) return 'REMOTE_PEER'
    const hostname = host.hostname.toLowerCase()
    if (hostname !== 'localhost' && hostname !== '[::1]' && !isLoopback(hostname)) return 'HOST_NOT_LOOPBACK'
  }
  if (!isOwnerSession(req, webCtx)) return 'OWNER_SESSION_REQUIRED'
  if (!(h.origin === undefined || h.origin === host.origin)) return 'ORIGIN_MISMATCH'
  if (!(h['sec-fetch-site'] === undefined || h['sec-fetch-site'] === 'same-origin')) return 'CROSS_SITE_REQUEST'
  if (h['x-dk-chronos'] !== '1') return 'CSRF_MARKER_REQUIRED'
  return null
}

async function readJsonBody(req) {
  const ct = String(req.headers['content-type'] || '')
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(ct)) {
    throw new ApiError(415, 'Expected application/json.')
  }
  if (Number(req.headers['content-length']) > BODY_LIMIT) {
    throw new ApiError(413, 'Request is too large.')
  }
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > BODY_LIMIT) throw new ApiError(413, 'Request is too large.')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    bad('Invalid JSON body.')
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

function configSnapshot(raw = {}) {
  const normalized = normalizeConfig(raw)
  const visible = {
    plugins: normalized.plugins,
    defaultModel: normalized.defaultModel,
    stageModels: normalized.stageModels,
    maxRework: normalized.maxRework,
    executionPreset: normalized.executionPreset,
    pushPolicy: normalized.pushPolicy,
  }
  const revision = createHash('sha256').update(JSON.stringify(visible)).digest('hex')
  return { revision, config: visible }
}

async function readModelRoutes(webCtx) {
  try {
    const models = webCtx.get?.('modelController')
    const catalog = models ? await models.catalog() : await webCtx.get?.('sessionController')?.modelCatalog()
    const routes = []
    for (const group of catalog?.groups || []) {
      for (const model of group.models || []) {
        const base = { provider: group.id, model: model.id }
        if (!isModelSelection(base)) continue
        const efforts = (model.reasoning?.efforts || [])
          .map(e => e.id)
          .filter(reasoningEffort => isModelSelection({ ...base, reasoningEffort }))
        routes.push({ ...base, efforts })
      }
    }
    return { routes, partial: (catalog?.failures || []).length > 0 }
  } catch {
    throw new ApiError(503, 'Model catalog is unavailable.')
  }
}

function detectHostDshVersion(webCtx) {
  try {
    const anchor = webCtx?.get?.('profileContext')?.installAnchor
      ?? (process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, 'package.json') : null)
    if (!anchor) return ''
    const req = createRequire(anchor)
    return String(req('@deepseek-ai/dsh/package.json')?.version || '')
  } catch {
    return ''
  }
}

async function enrichPlugins(plugins) {
  return Promise.all(plugins.map(async p => {
    const iso = checkDailyEnvIsolation(p.path)
    try {
      const info = await inspectRepo(p.path, p.remote, p.baseBranch)
      return {
        ...p,
        version: info.version,
        hasRemote: info.hasRemote,
        remoteUrl: info.remoteUrl,
        clean: info.clean,
        ahead: info.ahead,
        behind: info.behind,
        diverged: info.diverged,
        isolated: iso.isolated,
        isolationConflicts: iso.conflicts,
        repoOk: true,
        repoError: '',
      }
    } catch (err) {
      return {
        ...p,
        version: null,
        hasRemote: false,
        remoteUrl: '',
        clean: false,
        ahead: 0,
        behind: 0,
        diverged: false,
        isolated: iso.isolated,
        isolationConflicts: iso.conflicts,
        repoOk: false,
        repoError: err.message,
      }
    }
  }))
}

export async function handlePipelineAction(body, { entry, webCtx, state, runner, hostSession }) {
  if (!isObj(body) || typeof body.action !== 'string') bad('Missing action.')
  const action = body.action
  const editor = webCtx?.configEditor
  const rawConfig = entry?.options?.config ?? {}

  if (action === 'models') {
    return readModelRoutes(webCtx)
  }

  if (action === 'overview') {
    const snap = configSnapshot(rawConfig)
    const plugins = await enrichPlugins(snap.config.plugins)
    const presets = await hostSession.listPresets()
    return {
      revision: snap.revision,
      config: { ...snap.config, plugins },
      runs: state.listRuns(),
      fleetSweep: state.getFleetSweep(),
      dshVersion: detectHostDshVersion(webCtx),
      presets,
    }
  }

  if (action === 'fleet-sweep') {
    const rawTarget = body.targetDshVersion === undefined || body.targetDshVersion === null ? '' : String(body.targetDshVersion).trim()
    if (rawTarget && (rawTarget.length > 64 || !TARGET_VERSION_RE.test(rawTarget))) {
      bad('目标 DSH 版本格式无效。')
    }
    if (fleetSweepInFlight) {
      throw new ApiError(409, '已有舰队体检正在进行，请稍候完成后再试。', 'SWEEP_IN_PROGRESS')
    }
    fleetSweepInFlight = true
    try {
      const normalized = normalizeConfig(rawConfig)
      const targetDshVersion = rawTarget || detectHostDshVersion(webCtx)
      const report = await runFleetSweep({
        plugins: normalized.plugins,
        targetDshVersion,
        dshDevCommand: normalized.dshDevCommand,
        runL2: Boolean(body.runL2),
      })
      if (runner?.stopped) throw new ApiError(409, '体检期间流水线已重启，请刷新后重试。')
      state.saveFleetSweep(report)
      return { fleetSweep: report }
    } finally {
      fleetSweepInFlight = false
    }
  }

  if (action === 'plugin-add') {
    if (!editor?.edit) throw new ApiError(503, 'Configuration editor unavailable.')
    if (typeof body.revision !== 'string') bad('Missing revision.')
    const name = String(body.name || '').trim()
    const path = String(body.path || '').trim()
    const remote = body.remote ? String(body.remote).trim() : 'origin'
    const baseBranch = body.baseBranch ? String(body.baseBranch).trim() : 'main'
    if (!isPluginName(name)) bad('插件名称格式无效。')
    if (!isSafeLocalPath(path)) bad('请输入合法的本地绝对路径。')
    if (!isSafeRemote(remote)) bad('远端名称无效。')
    if (!isSafeBranch(baseBranch)) bad('目标分支名称无效。')
    let result
    await editor.edit(entry, current => {
      const snap = configSnapshot(current)
      if (snap.revision !== body.revision) throw new ApiError(409, '配置已变更，请刷新后重试。', 'CONFIG_CONFLICT')
      const plugins = [...(current?.plugins || [])]
      if (plugins.some(p => (p.id || p.name) === name)) bad(`插件 ${name} 已登记。`)
      plugins.push({ id: name, name, path, remote, baseBranch })
      const next = { ...current, plugins }
      result = configSnapshot(next)
      return next
    })
    return result
  }

  if (action === 'plugin-remove') {
    if (!editor?.edit) throw new ApiError(503, 'Configuration editor unavailable.')
    if (typeof body.revision !== 'string') bad('Missing revision.')
    const id = String(body.id || '').trim()
    if (!id) bad('Missing plugin id.')
    let result
    await editor.edit(entry, current => {
      const snap = configSnapshot(current)
      if (snap.revision !== body.revision) throw new ApiError(409, '配置已变更，请刷新后重试。', 'CONFIG_CONFLICT')
      const plugins = (current?.plugins || []).filter(p => (p.id || p.name) !== id)
      const next = { ...current, plugins }
      result = configSnapshot(next)
      return next
    })
    return result
  }

  if (action === 'save-settings') {
    if (!editor?.edit) throw new ApiError(503, 'Configuration editor unavailable.')
    if (typeof body.revision !== 'string') bad('Missing revision.')
    const maxRework = Number(body.maxRework)
    if (!Number.isInteger(maxRework) || maxRework < 1 || maxRework > 3) bad('返工上限须为 1–3。')
    const executionPreset = body.executionPreset ? String(body.executionPreset).trim() : 'standard'
    if (!isSafePresetId(executionPreset)) bad('执行模式预设无效。')
    const pushPolicy = body.pushPolicy === undefined ? 'auto' : String(body.pushPolicy).trim()
    if (pushPolicy !== 'auto' && pushPolicy !== 'confirm-t2' && pushPolicy !== 'manual') {
      bad('推送策略无效。')
    }
    const defaultModel = body.defaultModel ? cleanModelSelection(body.defaultModel) : undefined
    if (body.defaultModel && !defaultModel) bad('默认模型配置无效。')
    const stageModels = {}
    if (isObj(body.stageModels)) {
      for (const stage of ['plan', 'implement', 'review']) {
        const val = body.stageModels[stage]
        if (!val) continue
        const cleaned = cleanModelSelection(val)
        if (!cleaned) bad(`${stage} 阶段模型配置无效。`)
        stageModels[stage] = cleaned
      }
    }
    let result
    await editor.edit(entry, current => {
      const snap = configSnapshot(current)
      if (snap.revision !== body.revision) throw new ApiError(409, '配置已变更，请刷新后重试。', 'CONFIG_CONFLICT')
      const next = {
        ...current,
        maxRework,
        executionPreset,
        pushPolicy,
        defaultModel,
        stageModels: Object.keys(stageModels).length ? stageModels : undefined,
      }
      result = configSnapshot(next)
      return next
    })
    return result
  }

  if (action === 'start-existing') {
    try {
      const run = await runner.startExisting({
        pluginId: String(body.pluginId || '').trim(),
        requirement: String(body.requirement || '').trim(),
        versionBump: body.versionBump || 'patch',
        tier: body.tier,
      })
      return { run }
    } catch (err) {
      if (err instanceof ApiError) throw err
      throw new ApiError(err?.status || 400, err?.message || '无法启动流水线。')
    }
  }

  if (action === 'start-new') {
    if (!editor?.edit) throw new ApiError(503, 'Configuration editor unavailable.')
    if (typeof body.revision !== 'string') bad('Missing revision.')
    const name = String(body.name || '').trim()
    const path = String(body.path || '').trim()
    const template = ['backend', 'ui-light', 'with-ui'].includes(body.template) ? body.template : 'backend'
    const requirement = String(body.requirement || '').trim()
    if (!isPluginName(name)) bad('插件名称格式无效。')
    if (!isSafeLocalPath(path)) bad('目标目录必须是合法的本地绝对路径。')
    if (!requirement) bad('请填写首版需求描述。')
    if (existsSync(path)) {
      let entries
      try { entries = readdirSync(path) } catch { bad('目标目录不可读取。') }
      if (entries.length > 0) bad('目标目录已存在且非空，请换一个空目录。')
    }

    await editor.edit(entry, current => {
      const snap = configSnapshot(current)
      if (snap.revision !== body.revision) throw new ApiError(409, '配置已变更，请刷新后重试。', 'CONFIG_CONFLICT')
      const plugins = [...(current?.plugins || [])]
      if (plugins.some(p => (p.id || p.name) === name)) {
        throw new ApiError(409, `插件 ${name} 已登记。`)
      }
      plugins.push({ id: name, name, path, remote: 'origin', baseBranch: 'main' })
      return { ...current, plugins }
    })
    try {
      const run = await runner.startNewPlugin({ name, path, template, requirement })
      return { run }
    } catch (err) {
      await editor.edit(entry, current => {
        const plugins = (current?.plugins || []).filter(p => (p.id || p.name) !== name)
        return { ...current, plugins }
      }).catch(() => {})
      if (err instanceof ApiError) throw err
      throw new ApiError(err?.status || 400, err?.message || '无法创建新插件。')
    }
  }

  if (action === 'retry-instruction') {
    try {
      const run = runner.retryWithInstruction({
        runId: String(body.runId || '').trim(),
        instruction: String(body.instruction || '').trim(),
      })
      return { run }
    } catch (err) {
      if (err instanceof ApiError) throw err
      throw new ApiError(err?.status || 409, err?.message || '无法重跑该任务。')
    }
  }

  if (action === 'manual-continue') {
    try {
      const run = runner.manualContinue({
        runId: String(body.runId || '').trim(),
        acknowledgeSkipReview: Boolean(body.acknowledgeSkipReview),
        approvePush: Boolean(body.approvePush),
      })
      return { run }
    } catch (err) {
      if (err instanceof ApiError) throw err
      throw new ApiError(err?.status || 409, err?.message || '无法继续该任务。')
    }
  }

  if (action === 'cancel-run') {
    try {
      const run = await runner.cancelRun({ runId: String(body.runId || '').trim() })
      return { run }
    } catch (err) {
      if (err instanceof ApiError) throw err
      throw new ApiError(err?.status || 409, err?.message || '无法取消该任务。')
    }
  }

  if (action === 'open-workspace') {
    const run = state.getRun(String(body.runId || '').trim())
    if (!run || !run.worktreeDir) throw new ApiError(404, '找不到可用的工作树。')
    const workspaceId = await hostSession.openTakeoverWorkspace({
      worktree: run.worktreeDir,
      label: `${run.pluginName} (${run.stage})`,
    })
    const prompt = [
      `你正在接管 Chronos 流水线任务：${run.pluginName}（阶段：${run.stage}）。`,
      `原需求：${run.requirement}`,
      run.pauseReason ? `暂停原因：${run.pauseReason}` : '',
      '请先检查当前工作树改动和失败输出，完成修复后在 Chronos 面板点击「手调完成，补审并验收」。',
    ].filter(Boolean).join('\n')
    return { workspaceId, prompt, worktree: run.worktreeDir }
  }

  bad(`Unknown action: ${action}`)
}

export function registerPipelineApi(ctx, deps) {
  const entry = ctx.fiber.entry
  ctx.inject(['connection', 'connection.authentication', 'webServer', 'configEditor'], webCtx => {
    webCtx.on('connection/request', async (req, res, next) => {
      if (req.url !== ROUTE) return next()
      try {
        const network = entry?.options?.config?.managementAccess === 'network'
        const denied = checkOwnerAdmission(req, webCtx, network)
        if (denied) {
          throw new ApiError(403, network ? 'Owner GUI required.' : 'Local owner GUI required.', denied)
        }
        if (req.method !== 'POST') throw new ApiError(405, 'Use POST.')
        const body = await readJsonBody(req)
        const result = await handlePipelineAction(body, { entry, webCtx, ...deps })
        sendJson(res, 200, result)
      } catch (err) {
        if (err instanceof ApiError) {
          sendJson(res, err.status, { error: err.message, ...(err.code ? { code: err.code } : {}) })
        } else {
          sendJson(res, 500, { error: err?.message || 'Chronos pipeline request failed.' })
        }
      }
    })
  })
}
