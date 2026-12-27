import { homedir } from 'node:os'
import { isAbsolute, join, parse, resolve, sep } from 'node:path'

const CONTROL_CHARS = /[\x00-\x1f\x7f]/
const PLUGIN_NAME_RE = /^(?:@[\w.-]+\/)?[a-z0-9][\w.-]*$/
const PRESET_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const BRANCH_RE = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/
const REMOTE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

export function isPluginName(v) {
  if (typeof v !== 'string' || !v || v.length > 128 || v.trim() !== v) return false
  if (!PLUGIN_NAME_RE.test(v)) return false
  return !v.split('/').some(seg => seg === '.' || seg === '..')
}

export function isSafeLocalPath(p) {
  if (typeof p !== 'string' || !p || p.length > 4096 || p.trim() !== p) return false
  if (!isAbsolute(p) || /^[\\/]{2}/.test(p) || CONTROL_CHARS.test(p)) return false
  if (resolve(p) === parse(p).root) return false
  if (sep === '\\' && !/^[A-Za-z]:[\\/]/.test(p)) return false
  return !p.split(/[\\/]/).some(seg => seg === '.' || seg === '..' || seg.toLowerCase() === '.git')
}

export function isSafeBranch(b) {
  if (typeof b !== 'string' || !b || b.trim() !== b || b.length > 255) return false
  if (!BRANCH_RE.test(b) || b === 'HEAD' || b.startsWith('refs/') || b.includes('..') || b.endsWith('.')) return false
  return !b.split('/').some(seg => !seg || seg.startsWith('.') || seg.endsWith('.lock'))
}

export function isSafeRemote(r) {
  return typeof r === 'string' && REMOTE_RE.test(r) && !r.includes('..')
}

export function isSafePresetId(id) {
  return typeof id === 'string' && PRESET_ID_RE.test(id)
}

function isToken(v) {
  return typeof v === 'string' && v.length > 0 && v.length <= 128 && v.trim() === v && !CONTROL_CHARS.test(v)
}

export function isModelSelection(v) {
  if (!isPlainObject(v)) return false
  if (!isToken(v.provider) || !isToken(v.model)) return false
  if (v.reasoningEffort !== undefined && !isToken(v.reasoningEffort)) return false
  const allowedKeys = ['provider', 'model', 'reasoningEffort']
  return Object.keys(v).every(k => allowedKeys.includes(k))
}

export function cleanModelSelection(v) {
  if (!isModelSelection(v)) return undefined
  return {
    provider: v.provider,
    model: v.model,
    ...(v.reasoningEffort !== undefined ? { reasoningEffort: v.reasoningEffort } : {}),
  }
}

export function normalizePluginEntry(raw) {
  if (!isPlainObject(raw)) throw new Error('Invalid plugin entry.')
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  const path = typeof raw.path === 'string' ? raw.path.trim() : ''
  const remote = raw.remote === undefined || raw.remote === '' ? 'origin' : String(raw.remote).trim()
  const baseBranch = raw.baseBranch === undefined || raw.baseBranch === '' ? 'main' : String(raw.baseBranch).trim()
  const id = raw.id === undefined || raw.id === '' ? name : String(raw.id).trim()
  if (!isPluginName(name)) throw new Error(`Invalid plugin name: ${name}`)
  if (!isPluginName(id)) throw new Error(`Invalid plugin id: ${id}`)
  if (!isSafeLocalPath(path)) throw new Error(`Invalid local path for ${name}: ${path}`)
  if (!isSafeRemote(remote)) throw new Error(`Invalid git remote for ${name}: ${remote}`)
  if (!isSafeBranch(baseBranch)) throw new Error(`Invalid base branch for ${name}: ${baseBranch}`)
  return { id, name, path, remote, baseBranch }
}

export function defaultStorageDir() {
  const base = process.env.DSH_HOME && isAbsolute(process.env.DSH_HOME)
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  return join(base, 'storages', 'dk-dsh-chronos')
}

export function defaultDshDevCommand() {
  return join(homedir(), '.local', 'bin', 'dsh-dev')
}

export function normalizeConfig(raw = {}) {
  if (!isPlainObject(raw)) throw new Error('Configuration must be an object.')
  if (raw.managementAccess === null) {
    throw new Error('managementAccess must be "local" or "network".')
  }
  const managementAccess = raw.managementAccess === undefined ? 'local' : raw.managementAccess
  if (managementAccess !== 'local' && managementAccess !== 'network') {
    throw new Error(`Invalid managementAccess value: ${String(managementAccess)}`)
  }

  const pushPolicy = raw.pushPolicy === undefined ? 'auto' : raw.pushPolicy
  if (pushPolicy !== 'auto' && pushPolicy !== 'confirm-t2' && pushPolicy !== 'manual') {
    throw new Error(`Invalid pushPolicy value: ${String(pushPolicy)}`)
  }

  const maxReworkRaw = raw.maxRework === undefined ? 2 : raw.maxRework
  if (!Number.isInteger(maxReworkRaw) || maxReworkRaw < 1 || maxReworkRaw > 3) {
    throw new Error('maxRework must be an integer between 1 and 3.')
  }

  const executionPreset = raw.executionPreset === undefined || raw.executionPreset === ''
    ? 'standard'
    : String(raw.executionPreset).trim()
  if (!isSafePresetId(executionPreset)) {
    throw new Error(`Invalid executionPreset: ${executionPreset}`)
  }

  const rawPlugins = raw.plugins === undefined ? [] : raw.plugins
  if (!Array.isArray(rawPlugins)) throw new Error('plugins must be an array.')
  const plugins = rawPlugins.map(normalizePluginEntry)
  const seenIds = new Set()
  for (const p of plugins) {
    if (seenIds.has(p.id)) throw new Error(`Duplicate plugin id: ${p.id}`)
    seenIds.add(p.id)
  }

  let defaultModel = null
  if (raw.defaultModel !== undefined && raw.defaultModel !== null && !(isPlainObject(raw.defaultModel) && Object.keys(raw.defaultModel).length === 0)) {
    defaultModel = cleanModelSelection(raw.defaultModel) ?? null
    if (!defaultModel) throw new Error('Invalid defaultModel selection.')
  }

  const stageModels = {}
  if (raw.stageModels !== undefined && raw.stageModels !== null) {
    if (!isPlainObject(raw.stageModels)) throw new Error('stageModels must be an object.')
    for (const stage of ['plan', 'implement', 'review']) {
      const val = raw.stageModels[stage]
      if (val === undefined || val === null || (isPlainObject(val) && Object.keys(val).length === 0)) continue
      const cleaned = cleanModelSelection(val)
      if (!cleaned) throw new Error(`Invalid stageModels.${stage} selection.`)
      stageModels[stage] = cleaned
    }
  }

  const storageDir = raw.storageDir && String(raw.storageDir).trim()
    ? String(raw.storageDir).trim()
    : defaultStorageDir()
  if (!isSafeLocalPath(storageDir)) throw new Error(`Invalid storageDir: ${storageDir}`)

  const worktreeRoot = raw.worktreeRoot && String(raw.worktreeRoot).trim()
    ? String(raw.worktreeRoot).trim()
    : join(storageDir, 'worktrees')
  if (!isSafeLocalPath(worktreeRoot)) throw new Error(`Invalid worktreeRoot: ${worktreeRoot}`)

  const dshDevCommand = raw.dshDevCommand && String(raw.dshDevCommand).trim()
    ? String(raw.dshDevCommand).trim()
    : defaultDshDevCommand()
  if (!isSafeLocalPath(dshDevCommand)) throw new Error(`Invalid dshDevCommand: ${dshDevCommand}`)

  return {
    plugins,
    defaultModel,
    stageModels,
    maxRework: maxReworkRaw,
    executionPreset,
    dshDevCommand,
    managementAccess,
    pushPolicy,
    storageDir,
    worktreeRoot,
  }
}

export function resolveStageModel(config, stage) {
  const override = config?.stageModels?.[stage]
  if (isModelSelection(override)) return cleanModelSelection(override)
  if (isModelSelection(config?.defaultModel)) return cleanModelSelection(config.defaultModel)
  return null
}
