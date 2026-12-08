import { constants, closeSync, fstatSync, ftruncateSync, lstatSync, openSync, opendirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const limit = 128 * 1024
const hidden = name => name.startsWith('.') || /(?:\.(?:pem|key|p12|pfx)|~)$/i.test(name)
const invalid = () => { throw new Error('Unavailable in the restricted workspace.') }

export function isPstackSourcePath(path) {
  return typeof path === 'string' && path.length <= 1024 && !/[\\:\p{Cc}\p{Cf}]/u.test(path) && path.split('/').every(part => part && !hidden(part))
}
function physicalDirectory(path) {
  if (realpathSync(path) !== path || !lstatSync(path).isDirectory()) invalid()
  return path
}
function resolveFile(root, rel) {
  if (!isPstackSourcePath(rel)) invalid()
  const path = join(root, rel)
  physicalDirectory(dirname(path))
  return path
}
function accessFile(path, text) {
  const writing = text !== undefined
  if (writing && (typeof text !== 'string' || Buffer.byteLength(text) > limit)) invalid()
  const fd = openSync(path, (writing ? constants.O_CREAT | constants.O_WRONLY : constants.O_RDONLY) | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644)
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.nlink !== 1 || info.size > limit) invalid()
    if (!writing) return new TextDecoder('utf-8', {fatal:true}).decode(readFileSync(fd))
    ftruncateSync(fd, 0); writeFileSync(fd, text); return 'Written.'
  } finally { closeSync(fd) }
}
function list(dir) {
  const opened = opendirSync(physicalDirectory(dir)), names = []
  try {
    for (let i = 0; i < 1000; i++) {
      const item = opened.readSync()
      if (!item) break
      if (isPstackSourcePath(item.name) && (item.isDirectory() || item.isFile())) names.push(item.name + (item.isDirectory() ? '/' : ''))
    }
  } finally { opened.closeSync() }
  return names.sort().join('\n')
}

/** Only model-facing capabilities for a managed native Session. Never register in the Host scope. */
export function registerPstackWorkspaceTools(agentCtx, { cwd, role, writable = true, signal, guideDir, onRead, onWrite, runCheck }) {
  physicalDirectory(cwd)
  if (guideDir) physicalDirectory(guideDir)
  if (role !== 'writer' && role !== 'reviewer') invalid()
  const names = [], required = {type:'string',required:true}
  function tool(name, description, parameters, run) {
    agentCtx.tools.register({ name, description, parameters,
      output:{schema:{type:'string'}, render:(_, text) => [{type:'text',text}]},
      async execute(args, exec) {
        const active = signal ? AbortSignal.any([signal, exec.signal]) : exec.signal
        active.throwIfAborted()
        try { return await run(args, active) } catch { active.throwIfAborted(); return invalid() }
      },
    }); names.push(name)
  }
  tool('chronos_list', 'List ordinary files in a worktree directory. Omit path for the root.', {path:{type:'string'}}, ({path}) => list(path ? resolveFile(cwd,path) : cwd))
  tool('chronos_read', 'Read a relative UTF-8 worktree file (up to 128 KiB).', {path:required}, ({path}) => {
    const contents = accessFile(resolveFile(cwd,path))
    onRead?.(path)
    return contents
  })
  if (guideDir) tool('chronos_guide', 'Read a bundled Pstack reference relative to the verified Pstack skill directory.', {path:required}, ({path}) => accessFile(resolveFile(guideDir,path)))
  if (role === 'writer') {
    if (writable) tool('chronos_write', 'Create or replace a relative UTF-8 source file in an existing worktree directory (up to 128 KiB).', {path:required,text:required}, ({path,text}) => {
      if (typeof text !== 'string') invalid()
      const result = accessFile(resolveFile(cwd,path),text)
      onWrite?.(path)
      return result
    })
    if (runCheck) tool('chronos_check', 'Run an explicitly delegated check or benchmark by ID in isolation. Checks report exit codes; benchmarks can also report configured numeric metrics.', {id:required}, async ({id},active) => {
      const result = await runCheck(id,active)
      if (result === null) return 'Check could not run or exceeded its limit.'
      if (typeof result === 'number') return `exit ${result}`
      if (result.metrics) return JSON.stringify(result)
      return `exit ${result.exitCode}; benchmark metrics unavailable.`
    })
  }
  return names
}
