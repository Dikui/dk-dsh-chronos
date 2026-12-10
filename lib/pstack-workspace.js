import { execFileSync } from 'node:child_process'
import { constants, closeSync, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, opendirSync, readFileSync, realpathSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'

const limit = 256 * 1024, inspectLimit = 2 * 1024 * 1024, excerptLimit = 16 * 1024, grepFileLimit = 512 * 1024
const gitBin = existsSync('/usr/bin/git') ? '/usr/bin/git' : 'git'
const blockedSegment = name => name === '.' || name === '..' ||
  /^(?:\.git|\.chronos|node_modules|\.env(?:\.[^/]*)?|\.npmrc|\.netrc|\.ssh|\.aws|\.gnupg|\.dsh|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?)$/i.test(name) ||
  /(?:\.(?:pem|key|p12|pfx|jks|kdbx)|~)$/i.test(name)
const invalid = () => { throw new Error('Unavailable in the restricted workspace.') }
class ToolError extends Error {}
function parseIntArg(value, fallback) {
  if (value === undefined) return fallback
  if (Number.isSafeInteger(value)) return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (/^[+-]?\d+$/.test(trimmed)) {
      const n = Number(trimmed)
      if (Number.isSafeInteger(n)) return n
    }
  }
  return null
}
function parseBoolArg(value, fallback) {
  if (value === undefined) return fallback
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase()
    if (trimmed === 'true') return true
    if (trimmed === 'false') return false
  }
  return null
}

export function isPstackSourcePath(path) {
  return typeof path === 'string' && path.length <= 1024 && !/[\\:\p{Cc}\p{Cf}]/u.test(path) && path.split('/').every(part => part && !blockedSegment(part))
}
function physicalDirectory(path) {
  if (realpathSync(path) !== path || !lstatSync(path).isDirectory()) invalid()
  return path
}
function resolveSafePath(root, rel, { createDirs = false, missingMsg = 'File or directory not found.' } = {}) {
  if (!isPstackSourcePath(rel)) invalid()
  physicalDirectory(root)
  const parts = rel.split('/')
  let cur = root
  for (const part of parts.slice(0, -1)) {
    cur = join(cur, part)
    const info = lstatSync(cur, { throwIfNoEntry: false })
    if (!info) {
      if (!createDirs) throw new ToolError(missingMsg)
      mkdirSync(cur, { mode: 0o755 })
    } else if (!info.isDirectory() || realpathSync(cur) !== cur) invalid()
  }
  return join(root, rel)
}
const decode = data => new TextDecoder('utf-8', {fatal:true,ignoreBOM:true}).decode(data)
function ordinary(fd, max, writing) {
  const info=fstatSync(fd)
  if (!info.isFile() || info.nlink !== 1) invalid()
  if (info.size > max) {
    if (writing) throw new ToolError(`File exceeds ${Math.round(max / 1024)} KiB limit.`)
    throw new ToolError(`Read failed: file exceeds ${Math.round(max / 1024)} KiB; pass startLine and lineCount.`)
  }
}
function accessFile(path, text, max = limit, replace) {
  const writing = text !== undefined || replace !== undefined
  if (text !== undefined && (typeof text !== 'string' || Buffer.byteLength(text) > max)) {
    throw new ToolError(`Write failed: content exceeds ${Math.round(max / 1024)} KiB; use chronos_patch for large files.`)
  }
  const mode = replace ? constants.O_RDWR : writing ? constants.O_CREAT | constants.O_WRONLY : constants.O_RDONLY
  let fd
  try { fd = openSync(path, mode | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644) }
  catch (err) {
    if (err.code === 'ENOENT' && !text) throw new ToolError(`${replace ? 'Patch' : 'Read'} failed: file not found.`)
    invalid()
  }
  try {
    ordinary(fd, max, writing)
    if (!writing) return decode(readFileSync(fd))
    if (replace) {
      const current=decode(readFileSync(fd)), first=current.indexOf(replace.old)
      if (first < 0) throw new ToolError('Patch failed: old text not found in file.')
      if (current.indexOf(replace.old, first + 1) !== -1) throw new ToolError('Patch failed: old text matched multiple locations; include more surrounding context.')
      text=current.slice(0,first)+replace.replacement+current.slice(first+replace.old.length)
      if (Buffer.byteLength(text) > max) throw new ToolError('Patch failed: resulting file exceeds size limit.')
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
function lineExcerpt(path, startLine = 1, lineCount = 120) {
  const start = parseIntArg(startLine, 1), count = parseIntArg(lineCount, 120)
  if (start === null || count === null) {
    throw new ToolError('Read failed: startLine and lineCount must be integers (e.g. startLine: 1, lineCount: 120).')
  }
  if (start < 1 || count < 1 || count > 400) {
    throw new ToolError('Read failed: startLine must be >= 1 and lineCount must be 1..400.')
  }
  const lines=accessFile(path,undefined,inspectLimit).split(/\r?\n/u)
  if (start > lines.length) throw new ToolError(`Read failed: startLine ${start} exceeds file length (${lines.length} lines).`)
  const end=Math.min(lines.length,start+count-1), rows=[]
  let bytes=0
  for (let n=start;n<=end;n++) {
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
function globToRegex(pattern) {
  if (!/[*?[\]{}]/.test(pattern)) return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
  let src = '^', i = 0
  while (i < pattern.length) {
    const ch = pattern[i]
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') { src += '(?:.*/)?'; i += 3 }
        else { src += '.*'; i += 2 }
      } else { src += '[^/]*'; i++ }
    } else if (ch === '?') { src += '[^/]'; i++ }
    else { src += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); i++ }
  }
  return new RegExp(src + '$', 'u')
}
function walkSourceFiles(root, sub = '', maxScan = 20000) {
  const startDir = sub ? resolveSafePath(root, sub, { missingMsg: 'Search path not found.' }) : root
  physicalDirectory(startDir)
  const queue = [{ abs: startDir, rel: sub }], files = []
  let scanned = 0
  while (queue.length && scanned < maxScan) {
    const { abs, rel } = queue.pop()
    const opened = opendirSync(physicalDirectory(abs))
    try {
      while (scanned < maxScan) {
        const item = opened.readSync()
        if (!item) break
        scanned++
        if (blockedSegment(item.name)) continue
        const childRel = rel ? `${rel}/${item.name}` : item.name
        if (!isPstackSourcePath(childRel)) continue
        const childAbs = join(abs, item.name)
        if (item.isDirectory()) {
          if (realpathSync(childAbs) === childAbs) queue.push({ abs: childAbs, rel: childRel })
        } else if (item.isFile()) files.push({ abs: childAbs, rel: childRel })
      }
    } finally { opened.closeSync() }
  }
  return files
}
function globFiles(root, { pattern = '**', path, maxResults = 200 }) {
  if (typeof pattern !== 'string' || !pattern.trim() || pattern.length > 512) throw new ToolError('Glob failed: invalid pattern.')
  const parsedMax = parseIntArg(maxResults, 200)
  const limitCount = parsedMax !== null ? Math.max(1, Math.min(parsedMax, 500)) : 200
  const re = globToRegex(pattern.trim().replace(/^\.\//, ''))
  const all = walkSourceFiles(root, path || '')
  const matched = all.map(f => f.rel).filter(rel => re.test(rel)).sort()
  const sliced = matched.slice(0, limitCount)
  return matched.length > sliced.length ? `${sliced.join('\n')}\n(${matched.length - sliced.length} more matches omitted)` : (sliced.join('\n') || '(no matches)')
}
function grepFiles(root, { pattern, path, regex = false, caseSensitive = true, maxResults = 80 }) {
  if (typeof pattern !== 'string' || !pattern || pattern.length > 512) throw new ToolError('Grep failed: non-empty pattern required.')
  const parsedRegex = parseBoolArg(regex, false), parsedCase = parseBoolArg(caseSensitive, true)
  if (parsedRegex === null || parsedCase === null) throw new ToolError('Grep failed: regex and caseSensitive must be booleans.')
  const parsedMax = parseIntArg(maxResults, 80)
  const limitCount = parsedMax !== null ? Math.max(1, Math.min(parsedMax, 200)) : 80
  let re
  try { re = new RegExp(parsedRegex ? pattern : pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), parsedCase ? 'u' : 'iu') }
  catch { throw new ToolError('Grep failed: invalid regular expression.') }
  const files = walkSourceFiles(root, path || '').sort((a, b) => a.rel.localeCompare(b.rel))
  const hits = []
  let bytes = 0
  for (const { abs, rel } of files) {
    let fd, text
    try {
      fd = openSync(abs, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const info = fstatSync(fd)
      if (!info.isFile() || info.nlink !== 1 || info.size === 0 || info.size > grepFileLimit) continue
      const buf = readFileSync(fd)
      if (buf.includes(0)) continue
      text = decode(buf)
    } catch { continue } finally { if (fd !== undefined) closeSync(fd) }
    const lines = text.split(/\r?\n/u)
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue
      const clipped = lines[i].length > 300 ? `${lines[i].slice(0, 300)}…` : lines[i]
      const entry = `${rel}:${i + 1}: ${clipped}`
      bytes += Buffer.byteLength(entry) + 1
      hits.push(entry)
      if (hits.length >= limitCount || bytes >= excerptLimit) {
        hits.push('(more matches truncated; narrow path or pattern)')
        return hits.join('\n')
      }
    }
  }
  return hits.join('\n') || '(no matches)'
}
function gitReadOnly(cwd, { op, path, ref, maxCount = 10 }) {
  if (!['status', 'diff', 'log', 'show'].includes(op)) throw new ToolError('Git failed: op must be status, diff, log, or show.')
  if (path !== undefined && !isPstackSourcePath(path)) invalid()
  if (ref !== undefined && (typeof ref !== 'string' || !/^[A-Za-z0-9._/^~-]{1,128}$/.test(ref) || ref.startsWith('-'))) {
    throw new ToolError('Git failed: invalid ref.')
  }
  const parsedMax = parseIntArg(maxCount, 10)
  const n = parsedMax !== null ? Math.max(1, Math.min(parsedMax, 20)) : 10
  const args = ['--no-pager', '--no-replace-objects', '--literal-pathspecs', '-c', 'core.hooksPath=/dev/null']
  if (op === 'status') args.push('status', '--short', '--untracked-files=all', ...(path ? ['--', path] : []))
  else if (op === 'diff') args.push('diff', '--no-ext-diff', '--no-textconv', ...(ref ? [ref] : []), ...(path ? ['--', path] : []))
  else if (op === 'log') args.push('log', `--max-count=${n}`, '--oneline', ...(ref ? [ref] : []), ...(path ? ['--', path] : []))
  else args.push('show', '--stat', '--patch', ref || 'HEAD', ...(path ? ['--', path] : []))
  try {
    const out = execFileSync(gitBin, args, {
      cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', HOME: '/var/empty', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' },
    })
    const buf = Buffer.from(out)
    if (buf.length <= excerptLimit) return out.trim() || '(empty)'
    return `${buf.subarray(0, excerptLimit - 64).toString('utf8').replace(/\ufffd$/u, '')}\n…(truncated; pass path or smaller ref)`
  } catch (err) {
    throw new ToolError(`Git failed: ${String(err.stderr || err.message || 'command failed').slice(0, 200)}`)
  }
}

/** Only model-facing capabilities for a managed native Session. Never register in the Host scope. */
export function registerPstackWorkspaceTools(agentCtx, { cwd, role, writable = true, signal, guideDir, onRead, onWrite, runCheck, runShell, runTest }) {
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
          active.throwIfAborted()
          if (error instanceof ToolError) throw error
          return invalid()
        }
      },
    }); names.push(name)
  }
  tool('chronos_list', 'List ordinary files in a worktree directory. Omit path for the root.', {path:{type:'string'}}, ({path}) => list(path ? resolveSafePath(cwd,path,{missingMsg:'List failed: directory not found.'}) : cwd))
  tool('chronos_glob', 'Find repository files matching a glob pattern (e.g. "**/*.js" or "test").',
    {pattern:{type:'string'},path:{type:'string'},maxResults:{type:'number'}}, args => globFiles(cwd, args || {}))
  tool('chronos_grep', 'Search repository text files for a string or regular expression.',
    {pattern:required,path:{type:'string'},regex:{type:'boolean'},caseSensitive:{type:'boolean'},maxResults:{type:'number'}}, args => grepFiles(cwd, args))
  tool('chronos_read', 'Read a relative UTF-8 file. Set startLine and optionally lineCount for a numbered excerpt (recommended for large files).',
    {path:required,startLine:{type:'number'},lineCount:{type:'number'}}, ({path,startLine,lineCount}) => {
    const file=resolveSafePath(cwd,path,{missingMsg:'Read failed: file not found.'})
    const contents = startLine === undefined && lineCount === undefined ? accessFile(file) : lineExcerpt(file,startLine,lineCount)
    onRead?.(path)
    return contents
  })
  tool('chronos_git', 'Inspect repository history and changes read-only (status, diff, log, show).',
    {op:required,path:{type:'string'},ref:{type:'string'},maxCount:{type:'number'}}, args => gitReadOnly(cwd, args))
  if (guideDir) tool('chronos_guide', 'Read a bundled Pstack reference relative to the verified Pstack skill directory.', {path:required}, ({path}) => accessFile(resolveSafePath(guideDir,path,{missingMsg:'Guide file not found.'})))
  if (role === 'writer') {
    if (writable) tool('chronos_write', 'Create or replace a relative UTF-8 source file in the worktree (creates parent directories as needed, up to 256 KiB).', {path:required,text:required}, ({path,text}) => {
      if (typeof text !== 'string') invalid()
      const result = accessFile(resolveSafePath(cwd,path,{createDirs:true}),text)
      onWrite?.(path)
      return result
    })
    if (writable) tool('chronos_patch', 'Replace exactly one matching string in an existing UTF-8 worktree file (up to 2 MiB). The old text must occur exactly once.',
      {path:required,old:required,replacement:required}, ({path,old,replacement}) => {
      if (typeof old !== 'string' || !old || typeof replacement !== 'string' || Buffer.byteLength(old)+Buffer.byteLength(replacement)>limit) {
        throw new ToolError('Patch failed: old must be non-empty and within size limits.')
      }
      const result=accessFile(resolveSafePath(cwd,path,{missingMsg:'Patch failed: file not found.'}),undefined,inspectLimit,{old,replacement})
      onWrite?.(path)
      return result
    })
    if (writable) tool('chronos_delete', 'Delete an existing ordinary file in the worktree.', {path:required}, ({path}) => {
      const file = resolveSafePath(cwd, path, { missingMsg: 'Delete failed: file not found.' })
      const info = lstatSync(file, { throwIfNoEntry: false })
      if (!info) throw new ToolError('Delete failed: file not found.')
      if (!info.isFile() || info.nlink !== 1) invalid()
      unlinkSync(file)
      onWrite?.(path)
      return 'Deleted.'
    })
    if (writable && runShell) tool('chronos_shell', 'Run Bash in an offline, disposable worktree copy with private scratch. Output is diagnostic, not a verification receipt. Omit editPaths for tests; only declared paths are imported, and only after exit 0.',
      {command:required,editPaths:{type:'array',items:{type:'string'}}}, async ({command,editPaths},active) => {
      const result=await runShell(command,editPaths,active)
      for (const path of result.paths ?? []) onWrite?.(path)
      return result.text
    })
    if (writable && runTest) tool('chronos_test', 'Run the repository testCommand in an isolated copy of the current worktree and return exit code and output tail.',
      {}, async (_args, active) => await runTest(active))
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
