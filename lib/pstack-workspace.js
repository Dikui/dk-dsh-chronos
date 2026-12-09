import { constants, closeSync, fstatSync, ftruncateSync, lstatSync, openSync, opendirSync, readFileSync, realpathSync, writeFileSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'

const limit = 128 * 1024, inspectLimit = 2 * 1024 * 1024, excerptLimit = 4096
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
const decode = data => new TextDecoder('utf-8', {fatal:true,ignoreBOM:true}).decode(data)
function ordinary(fd, max) {
  const info=fstatSync(fd)
  if (!info.isFile() || info.nlink !== 1 || info.size > max) invalid()
}
function accessFile(path, text, max = limit, replace) {
  const writing = text !== undefined || replace !== undefined
  if (text !== undefined && (typeof text !== 'string' || Buffer.byteLength(text) > max)) invalid()
  const mode = replace ? constants.O_RDWR : writing ? constants.O_CREAT | constants.O_WRONLY : constants.O_RDONLY
  const fd = openSync(path, mode | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644)
  try {
    ordinary(fd,max)
    if (!writing) return decode(readFileSync(fd))
    if (replace) {
      const current=decode(readFileSync(fd)), first=current.indexOf(replace.old)
      if (first < 0 || current.indexOf(replace.old, first + 1) !== -1) invalid()
      text=current.slice(0,first)+replace.replacement+current.slice(first+replace.old.length)
      if (Buffer.byteLength(text) > max) invalid()
    }
    ftruncateSync(fd, 0)
    // A read during an exact edit advanced the descriptor offset.
    if (replace) {
      const data=Buffer.from(text)
      let written=0
      while (written<data.length) written+=writeSync(fd,data,written,data.length-written,written)
    } else writeFileSync(fd, text)
    return 'Written.'
  } finally { closeSync(fd) }
}
function lineExcerpt(path, startLine = 1, lineCount = 80) {
  if (!Number.isSafeInteger(startLine) || startLine < 1 || !Number.isSafeInteger(lineCount) || lineCount < 1 || lineCount > 200) invalid()
  const lines=accessFile(path,undefined,inspectLimit).split(/\r?\n/u)
  if (startLine > lines.length) invalid()
  const end=Math.min(lines.length,startLine+lineCount-1), rows=[]
  let bytes=0
  for (let n=startLine;n<=end;n++) {
    const row=`${n}: ${lines[n-1]}`, size=Buffer.byteLength(row)+1
    if (size+bytes > excerptLimit) {
      if (!rows.length) {
        rows.push(`${Buffer.from(row).subarray(0,excerptLimit-64).toString('utf8').replace(/\ufffd$/u,'')}…`)
        rows.push(`Line ${n} shortened; next line: ${n+1}.`)
      } else rows.push(`Next line: ${n}.`)
      return rows.join('\n')
    }
    rows.push(row); bytes+=size
  }
  if (end < lines.length) rows.push(`Next line: ${end+1}.`)
  return rows.join('\n')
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
export function registerPstackWorkspaceTools(agentCtx, { cwd, role, writable = true, signal, guideDir, onRead, onWrite, runCheck, runShell }) {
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
        try { return await run(args, active) } catch (error) {
          if (error?.stopUnconfirmed) throw error
          active.throwIfAborted(); return invalid()
        }
      },
    }); names.push(name)
  }
  tool('chronos_list', 'List ordinary files in a worktree directory. Omit path for the root.', {path:{type:'string'}}, ({path}) => list(path ? resolveFile(cwd,path) : cwd))
  tool('chronos_read', 'Read a relative UTF-8 file. Set startLine and optionally lineCount for a numbered excerpt (recommended for large files).',
    {path:required,startLine:{type:'number'},lineCount:{type:'number'}}, ({path,startLine,lineCount}) => {
    const file=resolveFile(cwd,path)
    const contents = startLine === undefined && lineCount === undefined ? accessFile(file) : lineExcerpt(file,startLine,lineCount)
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
    if (writable) tool('chronos_patch', 'Replace exactly one matching string in an existing UTF-8 worktree file (up to 2 MiB). The old text must occur exactly once.',
      {path:required,old:required,replacement:required}, ({path,old,replacement}) => {
      if (typeof old !== 'string' || !old || typeof replacement !== 'string' || Buffer.byteLength(old)+Buffer.byteLength(replacement)>limit) invalid()
      const result=accessFile(resolveFile(cwd,path),undefined,inspectLimit,{old,replacement})
      onWrite?.(path)
      return result
    })
    if (writable && runShell) tool('chronos_shell', 'Run Bash in an offline, disposable worktree copy with private scratch. Output is diagnostic, not a verification receipt. Omit editPaths for tests; only declared paths are imported, and only after exit 0.',
      {command:required,editPaths:{type:'array',items:{type:'string'}}}, async ({command,editPaths},active) => {
      const result=await runShell(command,editPaths,active)
      for (const path of result.paths ?? []) onWrite?.(path)
      return result.text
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
