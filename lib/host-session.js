import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  cpSync,
  existsSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  opendirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { isModelSelection, isSafePresetId } from './config.js'
import { worktreePolicy } from './worktree-policy.js'
import { applyPlannedVersion } from './version.js'
import { buildSafeScriptEnv, loadPushRules } from './push-rules.js'

const SESSION_PREFIX = 'session-chronos-'
const SESSION_RE = /^session-chronos-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const GIT_BIN = existsSync('/usr/bin/git') ? '/usr/bin/git' : 'git'
const FILE_LIMIT = 256 * 1024
const INSPECT_LIMIT = 2 * 1024 * 1024
const EXCERPT_LIMIT = 16 * 1024
const GREP_FILE_LIMIT = 512 * 1024
const TEXT_LIMIT = 256 * 1024
const DENY_MSG = 'Outside the Chronos pipeline session grant.'

const BLOCKED_SEG = name => name === '.' || name === '..' ||
  /^(?:\.git|node_modules|\.env(?:\.[^/]*)?|\.npmrc|\.netrc|\.ssh|\.aws|\.gnupg|\.dsh|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?)$/i.test(name) ||
  /(?:\.(?:pem|key|p12|pfx|jks|kdbx)|~)$/i.test(name)

class ToolError extends Error {}
const invalidPath = () => { throw new Error('Unavailable in the restricted worktree.') }

export function isSafeWorktreeRelPath(relPath) {
  return typeof relPath === 'string' &&
    relPath.length > 0 &&
    relPath.length <= 1024 &&
    !/[\\:\p{Cc}\p{Cf}]/u.test(relPath) &&
    relPath.split('/').every(part => part && !BLOCKED_SEG(part))
}

function assertPhysicalDir(dir) {
  if (typeof dir !== 'string' || !isAbsolute(dir)) invalidPath()
  const real = realpathSync(dir)
  if (!lstatSync(real).isDirectory()) invalidPath()
  return real
}

function resolveSafePath(root, rel, { createDirs = false, missingMsg = 'File or directory not found.' } = {}) {
  if (!isSafeWorktreeRelPath(rel)) invalidPath()
  assertPhysicalDir(root)
  const parts = rel.split('/')
  let cur = root
  for (const part of parts.slice(0, -1)) {
    cur = join(cur, part)
    const info = lstatSync(cur, { throwIfNoEntry: false })
    if (!info) {
      if (!createDirs) throw new ToolError(missingMsg)
      mkdirSync(cur, { mode: 0o755 })
    } else if (!info.isDirectory() || realpathSync(cur) !== cur) {
      invalidPath()
    }
  }
  return join(root, rel)
}

function decodeUtf8(buf) {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf)
}

function assertOrdinaryFile(fd, max, writing) {
  const info = fstatSync(fd)
  if (!info.isFile() || info.nlink !== 1) invalidPath()
  if (info.size > max) {
    if (writing) throw new ToolError(`File exceeds ${Math.round(max / 1024)} KiB limit.`)
    throw new ToolError(`Read failed: file exceeds ${Math.round(max / 1024)} KiB; pass startLine and lineCount.`)
  }
}

function accessFile(fullPath, text, max = FILE_LIMIT, replace, validate) {
  const writing = text !== undefined || replace !== undefined
  if (text !== undefined && (typeof text !== 'string' || Buffer.byteLength(text) > max)) {
    throw new ToolError(`Write failed: content exceeds ${Math.round(max / 1024)} KiB; use chronos_patch.`)
  }
  const mode = replace ? constants.O_RDWR : writing ? constants.O_CREAT | constants.O_WRONLY : constants.O_RDONLY
  let fd
  try {
    fd = openSync(fullPath, mode | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644)
  } catch (err) {
    if (err.code === 'ENOENT' && !text) throw new ToolError(`${replace ? 'Patch' : 'Read'} failed: file not found.`)
    invalidPath()
  }
  try {
    assertOrdinaryFile(fd, max, writing)
    if (!writing) return decodeUtf8(readFileSync(fd))
    if (replace) {
      const current = decodeUtf8(readFileSync(fd))
      const first = current.indexOf(replace.old)
      if (first < 0) throw new ToolError('Patch failed: old text not found.')
      if (current.indexOf(replace.old, first + 1) !== -1) {
        throw new ToolError('Patch failed: old text matched multiple locations.')
      }
      text = current.slice(0, first) + replace.replacement + current.slice(first + replace.old.length)
      if (Buffer.byteLength(text) > max) throw new ToolError('Patch failed: resulting file exceeds size limit.')
    }
    validate?.(text)
    ftruncateSync(fd, 0)
    if (replace) {
      const data = Buffer.from(text)
      let written = 0
      while (written < data.length) {
        written += writeSync(fd, data, written, data.length - written, written)
      }
    } else {
      writeFileSync(fd, text)
    }
    return 'Written.'
  } finally {
    closeSync(fd)
  }
}

function readExcerpt(fullPath, startLine = 1, lineCount = 120) {
  const start = Number.isSafeInteger(Number(startLine)) ? Number(startLine) : 1
  const count = Number.isSafeInteger(Number(lineCount)) ? Number(lineCount) : 120
  if (start < 1 || count < 1 || count > 400) {
    throw new ToolError('startLine must be >= 1 and lineCount must be 1..400.')
  }
  const lines = accessFile(fullPath, undefined, INSPECT_LIMIT).split(/\r?\n/u)
  if (start > lines.length) throw new ToolError(`startLine ${start} exceeds file length (${lines.length}).`)
  const end = Math.min(lines.length, start + count - 1)
  const rows = []
  let bytes = 0
  for (let n = start; n <= end; n++) {
    const row = `${n}: ${lines[n - 1]}`
    const size = Buffer.byteLength(row) + 1
    if (size + bytes > EXCERPT_LIMIT && rows.length > 0) {
      rows.push(`Next line: ${n}.`)
      return rows.join('\n')
    }
    rows.push(row)
    bytes += size
  }
  if (end < lines.length) rows.push(`Next line: ${end + 1}.`)
  return rows.join('\n')
}

function listDir(dir) {
  const opened = opendirSync(assertPhysicalDir(dir))
  const names = []
  try {
    for (let i = 0; i < 1000; i++) {
      const item = opened.readSync()
      if (!item) break
      if (isSafeWorktreeRelPath(item.name) && (item.isDirectory() || item.isFile())) {
        names.push(item.name + (item.isDirectory() ? '/' : ''))
      }
    }
  } finally {
    opened.closeSync()
  }
  return names.sort().join('\n') || '(empty)'
}

function globToRegex(pattern) {
  if (!/[*?[\]{}]/.test(pattern)) return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
  let src = '^'
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') { src += '(?:.*/)?'; i += 2 } else { src += '.*'; i += 1 }
      } else src += '[^/]*'
    } else if (ch === '?') src += '[^/]'
    else src += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`${src}$`, 'u')
}

function walkFiles(root, sub = '', maxScan = 15000) {
  const startDir = sub ? resolveSafePath(root, sub, { missingMsg: 'Search path not found.' }) : root
  assertPhysicalDir(startDir)
  const queue = [{ abs: startDir, rel: sub }]
  const files = []
  let scanned = 0
  while (queue.length && scanned < maxScan) {
    const { abs, rel } = queue.pop()
    const opened = opendirSync(assertPhysicalDir(abs))
    try {
      while (scanned < maxScan) {
        const item = opened.readSync()
        if (!item) break
        scanned++
        if (BLOCKED_SEG(item.name)) continue
        const childRel = rel ? `${rel}/${item.name}` : item.name
        if (!isSafeWorktreeRelPath(childRel)) continue
        const childAbs = join(abs, item.name)
        if (item.isDirectory() && realpathSync(childAbs) === childAbs) {
          queue.push({ abs: childAbs, rel: childRel })
        } else if (item.isFile()) {
          files.push({ abs: childAbs, rel: childRel })
        }
      }
    } finally {
      opened.closeSync()
    }
  }
  return files
}

function runGitReadOnly(cwd, { op, path, ref, maxCount = 10 }) {
  if (!['status', 'diff', 'log', 'show'].includes(op)) {
    throw new ToolError('Git op must be status, diff, log, or show.')
  }
  if (path !== undefined && !isSafeWorktreeRelPath(path)) invalidPath()
  if (ref !== undefined && (typeof ref !== 'string' || !/^[A-Za-z0-9._/^~-]{1,128}$/.test(ref) || ref.startsWith('-'))) {
    throw new ToolError('Invalid git ref.')
  }
  const n = Math.max(1, Math.min(Number(maxCount) || 10, 20))
  const args = ['--no-pager', '--no-replace-objects', '--literal-pathspecs', '-c', 'core.hooksPath=/dev/null']
  if (op === 'status') args.push('status', '--short', '--untracked-files=all', ...(path ? ['--', path] : []))
  else if (op === 'diff') args.push('diff', '--no-ext-diff', '--no-textconv', ...(ref ? [ref] : []), ...(path ? ['--', path] : []))
  else if (op === 'log') args.push('log', `--max-count=${n}`, '--oneline', ...(ref ? [ref] : []), ...(path ? ['--', path] : []))
  else args.push('show', '--stat', '--patch', ref || 'HEAD', ...(path ? ['--', path] : []))
  const out = execFileSync(GIT_BIN, args, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5000,
    maxBuffer: 1024 * 1024,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', HOME: '/var/empty', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' },
  })
  const buf = Buffer.from(out)
  if (buf.length <= EXCERPT_LIMIT) return out.trim() || '(empty)'
  return `${buf.subarray(0, EXCERPT_LIMIT - 64).toString('utf8').replace(/\ufffd$/u, '')}\n…(truncated)`
}

const CHECK_SCRIPT_ALLOWLIST = Object.freeze(['build', 'check', 'lint', 'test'])
const DANGEROUS_SCRIPT_RE = /(?:npm\s+publish|pnpm\s+publish|git\s+push|dsh\s+plugin|\/\.dsh(?:\b|\/))/i

function runCheckCommand(cwd, manager, args, script, { home, dshHome, signal }) {
  const env = { ...buildSafeScriptEnv(), HOME: home, TMPDIR: home, npm_config_ignore_scripts: 'true' }
  signal?.throwIfAborted()
  // The child only needs the disposable copy, never the host's DSH credentials.
  if (process.platform === 'darwin' && dshHome) {
    const policy = `(version 1)(allow default)
      (deny file-read* (subpath ${JSON.stringify(dshHome)}))
      (deny file-write* (require-not (subpath ${JSON.stringify(home)})))
      (allow file-write* (literal "/dev/null"))`
    args = ['-p', policy, manager, ...args]
    manager = '/usr/bin/sandbox-exec'
  }
  return new Promise(resolvePromise => {
    let tail = Buffer.alloc(0)
    let doneFlag = false
    let timedOut = false
    const child = spawn(manager, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    })
    let timer
    const finish = code => {
      if (doneFlag) return
      doneFlag = true
      clearTimeout(timer)
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
      const text = tail.toString('utf8').trim() || '(no output)'
      const exitStatus = timedOut ? 'timeout' : code ?? -1
      resolvePromise({ ok: !timedOut && code === 0, script, output: `[${script}] exit ${exitStatus}\n${text}` })
    }
    const onAbort = signal ? () => { child.kill('SIGTERM'); finish(-1) } : null
    if (signal) {
      if (signal.aborted) return finish(-1)
      signal.addEventListener('abort', onAbort, { once: true })
    }
    timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM') }, 120_000)
    timer.unref?.()
    const push = chunk => {
      const merged = Buffer.concat([tail, chunk])
      tail = merged.length > EXCERPT_LIMIT ? merged.subarray(merged.length - EXCERPT_LIMIT) : merged
    }
    child.stdout.on('data', push)
    child.stderr.on('data', push)
    child.on('error', err => { tail = Buffer.from(err.message); finish(-1) })
    child.on('close', finish)
  })
}

async function runCheckScript(cwd, script, { signal, policy, plannedVersion, dshHome }) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-check-')))
  const dir = join(home, 'project')
  try {
    cpSync(cwd, dir, {
      recursive: true,
      filter: path => {
        if (path === cwd) return true
        const name = basename(path)
        if (BLOCKED_SEG(name) || ['.scratch', '.archify', '.pnpmfile.cjs'].includes(name)) return false
        const stat = lstatSync(path)
        return stat.isDirectory() || (stat.isFile() && stat.nlink === 1)
      },
    })
    policy.check(dir)
    if (plannedVersion) applyPlannedVersion(dir, plannedVersion, loadPushRules(dir))
    return await checkCopy(dir, script, { signal, home, dshHome })
  } catch (err) {
    if (err instanceof ToolError || signal?.aborted) throw err
    throw new ToolError('Self-check preparation failed. Check the base scripts, version fields and lockfile.')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

async function checkCopy(cwd, script, options) {
  let pkg = {}
  try {
    pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'))
  } catch {
    throw new ToolError('package.json is missing or invalid.')
  }
  const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}
  let targets
  if (script !== undefined && script !== '') {
    if (!CHECK_SCRIPT_ALLOWLIST.includes(script)) {
      throw new ToolError(`Script "${String(script)}" is not allowed; use one of: ${CHECK_SCRIPT_ALLOWLIST.join(', ')}.`)
    }
    if (typeof scripts[script] !== 'string') {
      throw new ToolError(`Script "${script}" is not defined in package.json.`)
    }
    targets = [script]
  } else {
    targets = CHECK_SCRIPT_ALLOWLIST.filter(name => typeof scripts[name] === 'string')
    if (targets.length === 0) {
      throw new ToolError('No allowlisted scripts (build, check, lint, test) found in package.json.')
    }
  }
  for (const name of targets) {
    if (DANGEROUS_SCRIPT_RE.test(scripts[name])) {
      throw new ToolError(`Refused script "${name}" due to potentially unsafe side effects.`)
    }
  }
  const pnpm = existsSync(join(cwd, 'pnpm-lock.yaml'))
  const manager = pnpm ? 'pnpm' : 'npm'
  const run = (args, label) => runCheckCommand(cwd, manager, args, label, options)
  const sections = []
  if (pnpm || existsSync(join(cwd, 'package-lock.json'))) {
    const install = await run(pnpm
      ? ['install', '--frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile']
      : ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], 'install')
    if (!install.ok) return install.output
  }
  for (const name of targets) {
    // A previous command may have edited the copy, including lifecycle hooks.
    const current = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'))
    if (!isDeepStrictEqual(current.scripts, scripts) || current.packageManager !== pkg.packageManager) throw new ToolError('Self-check scripts changed during execution.')
    const res = await run(['run', name], name)
    sections.push(res.output)
    if (!res.ok) return sections.join('\n\n')
  }
  return sections.join('\n\n')
}

export function registerWorktreeTools(targetCtx, { cwd, role, signal, onWrite, baseSha, plannedVersion, dshHome }) {
  const physCwd = assertPhysicalDir(cwd)
  if (role !== 'readonly' && role !== 'writer') throw new Error(`Invalid role: ${String(role)}`)
  const names = []
  const reqStr = { type: 'string', required: true }

  function addTool(name, description, fields, run) {
    const parameters = { type: 'object', properties: {}, required: [], additionalProperties: false }
    for (const [key, { required, ...schema }] of Object.entries(fields)) {
      parameters.properties[key] = schema
      if (required) parameters.required.push(key)
    }
    targetCtx.tools.register({
      name,
      description,
      parameters,
      output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
      async execute(args, exec) {
        const active = signal && exec?.signal ? AbortSignal.any([signal, exec.signal]) : (signal || exec?.signal)
        active?.throwIfAborted?.()
        try {
          return await run(args || {}, active)
        } catch (err) {
          active?.throwIfAborted?.()
          if (err instanceof ToolError) throw err
          invalidPath()
        }
      },
    })
    names.push(name)
  }

  addTool('chronos_list', 'List a worktree directory. Omit path for root.', { path: { type: 'string' } },
    ({ path }) => listDir(path ? resolveSafePath(physCwd, path, { missingMsg: 'Directory not found.' }) : physCwd))

  addTool('chronos_glob', 'Find worktree files matching a glob pattern.', { pattern: { type: 'string' }, path: { type: 'string' }, maxResults: { type: 'number' } },
    ({ pattern = '**', path, maxResults = 200 }) => {
      const re = globToRegex(String(pattern).trim().replace(/^\.\//, ''))
      const cap = Math.max(1, Math.min(Number(maxResults) || 200, 500))
      const matched = walkFiles(physCwd, path || '').map(f => f.rel).filter(rel => re.test(rel)).sort()
      const sliced = matched.slice(0, cap)
      return sliced.join('\n') || '(no matches)'
    })

  addTool('chronos_grep', 'Search text. Omit path for root. If given, path must be a relative directory.', { pattern: reqStr, path: { type: 'string' }, regex: { type: 'boolean' }, caseSensitive: { type: 'boolean' } },
    ({ pattern, path, regex = false, caseSensitive = true }) => {
      let re
      try {
        re = new RegExp(regex ? pattern : String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), caseSensitive ? 'u' : 'iu')
      } catch {
        throw new ToolError('Invalid regular expression.')
      }
      const hits = []
      let bytes = 0
      for (const { abs, rel } of walkFiles(physCwd, path || '').sort((a, b) => a.rel.localeCompare(b.rel))) {
        let fd
        let text
        try {
          fd = openSync(abs, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
          const info = fstatSync(fd)
          if (!info.isFile() || info.nlink !== 1 || info.size === 0 || info.size > GREP_FILE_LIMIT) continue
          const buf = readFileSync(fd)
          if (buf.includes(0)) continue
          text = decodeUtf8(buf)
        } catch {
          continue
        } finally {
          if (fd !== undefined) closeSync(fd)
        }
        const lines = text.split(/\r?\n/u)
        for (let i = 0; i < lines.length; i++) {
          if (!re.test(lines[i])) continue
          const entry = `${rel}:${i + 1}: ${lines[i].slice(0, 260)}`
          bytes += Buffer.byteLength(entry) + 1
          hits.push(entry)
          if (hits.length >= 80 || bytes >= EXCERPT_LIMIT) {
            hits.push('(truncated)')
            return hits.join('\n')
          }
        }
      }
      return hits.join('\n') || '(no matches)'
    })

  addTool('chronos_read', 'Read a UTF-8 file inside the worktree.', { path: reqStr, startLine: { type: 'integer', minimum: 1 }, lineCount: { type: 'integer', minimum: 1, maximum: 400 } },
    ({ path, startLine, lineCount }) => {
      const file = resolveSafePath(physCwd, path, { missingMsg: 'File not found.' })
      return startLine === undefined && lineCount === undefined ? accessFile(file) : readExcerpt(file, startLine, lineCount)
    })

  addTool('chronos_git', 'Inspect worktree Git state read-only (status, diff, log, show).', { op: reqStr, path: { type: 'string' }, ref: { type: 'string' }, maxCount: { type: 'number' } },
    args => runGitReadOnly(physCwd, args))

  if (role === 'writer') {
    const policy = worktreePolicy(physCwd, baseSha)
    const validate = path => text => {
      try {
        policy.validate(path, text)
      } catch (err) {
        throw new ToolError(err instanceof SyntaxError ? 'Invalid manifest JSON.' : err.message)
      }
    }
    const check = (script, active) => runCheckScript(physCwd, script, { signal: active, policy, plannedVersion, dshHome })
    addTool('chronos_write', 'Create or replace a UTF-8 file inside the worktree.', { path: reqStr, text: reqStr },
      ({ path, text }) => {
        if (typeof text !== 'string') invalidPath()
        validate(path)(text)
        const out = accessFile(resolveSafePath(physCwd, path, { createDirs: true }), text)
        onWrite?.(path)
        return out
      })

    addTool('chronos_patch', 'Replace one exact string match inside a UTF-8 worktree file.', { path: reqStr, old: reqStr, replacement: reqStr },
      ({ path, old, replacement }) => {
        if (typeof old !== 'string' || !old || typeof replacement !== 'string') {
          throw new ToolError('old and replacement must be strings (old non-empty).')
        }
        const out = accessFile(resolveSafePath(physCwd, path, { missingMsg: 'File not found.' }), undefined, INSPECT_LIMIT, { old, replacement }, validate(path))
        onWrite?.(path)
        return out
      })

    addTool('chronos_delete', 'Delete an ordinary file inside the worktree.', { path: reqStr },
      ({ path }) => {
        const file = resolveSafePath(physCwd, path, { missingMsg: 'File not found.' })
        const info = lstatSync(file, { throwIfNoEntry: false })
        if (!info) throw new ToolError('File not found.')
        if (!info.isFile() || info.nlink !== 1) invalidPath()
        validate(path)(undefined)
        unlinkSync(file)
        onWrite?.(path)
        return 'Deleted.'
      })

    addTool('chronos_run_tests', 'Run the original test script on an isolated copy with locked dependencies and planned versions.', {},
      async (_args, active) => (await check('test', active)).replace(/^\[test\] /, ''))

    addTool('chronos_run_check', 'Run existing base scripts on an isolated copy with locked dependencies and planned versions. Omit script to run all. No verify.', { script: { type: 'string', enum: CHECK_SCRIPT_ALLOWLIST } },
      ({ script }, active) => check(script, active))
  }

  return names
}

function sameRoute(a, b) {
  return a?.provider === b?.provider && a?.model === b?.model && a?.reasoningEffort === b?.reasoningEffort
}

function routeOf({ provider, model, reasoningEffort }) {
  return { provider, model, ...(reasoningEffort !== undefined ? { reasoningEffort } : {}) }
}

export function isSupportedDshVersion(version) {
  return typeof version === 'string' && /^0\.[34]\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)
}

function loadHostRuntime(ctx) {
  const base = ctx.get?.('profileContext')?.installAnchor ??
    (process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, 'package.json') : ctx.baseUrl)
  const req = createRequire(base)
  const pkg = req('@deepseek-ai/dsh/package.json')
  if (!isSupportedDshVersion(pkg?.version)) {
    throw new Error(`Unsupported DSH version for native pipeline sessions: ${String(pkg?.version)}`)
  }
  const { installModelSelection } = req('@deepseek-ai/dsh-agent')
  const { createUserMessage, isAgentLoopRequest } = req('@deepseek-ai/dsh-llm')
  const { NativeToolRegistry } = req('@deepseek-ai/dsh-tool-registry-native')
  if (![installModelSelection, createUserMessage, isAgentLoopRequest, NativeToolRegistry].every(fn => typeof fn === 'function')) {
    throw new Error('Required DSH 0.3 host APIs are missing.')
  }
  return {
    installModelSelection,
    createUserMessage,
    isAgentLoopRequest,
    installTools(scope, state) {
      class TaskRegistry extends NativeToolRegistry {
        get(name, viewer) {
          const tool = super.get(name, viewer)
          return !state.tools || state.tools.get(name) === tool ? tool : undefined
        }
        getAll(viewer) {
          const tools = super.getAll(viewer)
          return state.tools ? tools.filter(tool => state.tools.get(tool.name) === tool) : tools
        }
      }
      return scope.tools.setRoot(new TaskRegistry())
    },
  }
}

export function createHostSessionRunner(ctx) {
  const operations = new Map()
  const shutdown = new AbortController()
  const lookup = name => ctx.get?.(name)
  const isManaged = id => typeof id === 'string' && SESSION_RE.test(id)

  ctx.on?.('agent/pre-step', async ({ agent, turn, step, messages, signal, modelSelection }, next) => {
    if (!isManaged(agent.id)) return next()
    const state = operations.get(agent.id)
    const allowed = state?.released && state.agent === agent && !state.signal.aborted && !signal.aborted
    if (!allowed || turn !== 1 || !sameRoute(modelSelection, state.selection) ||
      (step === 1 ? messages.length !== 1 || messages[0].id !== state.message.id : messages.length !== 0)) {
      return { kind: 'reject' }
    }
    const decision = await next()
    if (!state.released || decision.kind !== 'enter') return { kind: 'reject' }
    return {
      ...decision,
      messages: [
        ...(step === 1 ? [state.message] : []),
        ...decision.messages.filter(m => m.source.kind === 'runtime-context'),
      ],
    }
  }, { prepend: true })

  ctx.on?.('agent/created', ({ agent }) => {
    if (!isManaged(agent.id) || operations.get(agent.id)?.agent === agent) return
    agent.ctx.tools.restrict({ allow: [] })
    agent.ctx.tools.guard(() => DENY_MSG)
  }, { prepend: true })

  ctx.on?.('llm/stream', (request, next) => {
    const id = request.sessionId
    if (!isManaged(id)) return next()
    return (async function* () {
      const state = operations.get(id)
      if (request.purpose !== undefined || !state?.released || state.signal.aborted) {
        throw new Error('Chronos session request denied.')
      }
      if (!state.modules.isAgentLoopRequest(request) || !sameRoute(request, state.expected)) {
        throw new Error('Chronos model route mismatch.')
      }
      if (!state.confirmed) state.confirmed = Object.freeze(routeOf(request))
      yield* next()
    })()
  }, { prepend: true })

  async function listPresets() {
    try {
      const rows = await lookup('agentPresets')?.list()
      if (!Array.isArray(rows)) return []
      return rows
        .filter(row => isSafePresetId(row?.id) && row.broken === undefined)
        .map(row => ({ id: row.id, name: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : row.id }))
    } catch {
      return []
    }
  }

  async function openTakeoverWorkspace({ worktree, label }) {
    const registry = lookup('workspaceRegistry')
    if (!registry?.create) throw new Error('DSH workspace registry is unavailable.')
    const ws = await registry.create(worktree, label)
    if (!ws?.id) throw new Error('Could not create workspace.')
    return ws.id
  }

  async function runStage({ cwd, role, baseSha, plannedVersion, modelSelection, presetId = 'standard', prompt, signal: external }) {
    if (shutdown.signal.aborted || external?.aborted) throw new Error('Session cancelled.')
    if (role === 'writer' && !baseSha) throw new Error('Missing pipeline base commit.')
    if (!isModelSelection(modelSelection)) throw new Error('请先在设置中配置有效的阶段模型或全局默认模型。')
    if (!isSafePresetId(presetId)) throw new Error(`无效的执行模式预设：${presetId}`)
    if (typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt) > TEXT_LIMIT) {
      throw new Error('无效的阶段提示词。')
    }
    const physCwd = assertPhysicalDir(cwd)

    const agents = lookup('agents')
    const presets = lookup('agentPresets')
    const llm = lookup('llm')
    const sessions = lookup('sessions')
    const workspace = lookup('workspaceRegistry')
    if (!agents?.create || !presets?.resolve || !presets?.mount || !llm?.prepareCall || !sessions?.flush) {
      throw new Error('当前 DSH 宿主缺少原生会话能力。')
    }
    const modules = loadHostRuntime(ctx)
    const resolvedPreset = await presets.resolve(presetId)
    if (resolvedPreset?.id !== presetId || resolvedPreset.broken !== undefined) {
      throw new Error(`执行模式「${presetId}」不可用。`)
    }

    const sessionRef = `${SESSION_PREFIX}${randomUUID()}`
    const controller = new AbortController()
    const signal = AbortSignal.any([shutdown.signal, controller.signal, ...(external ? [external] : [])])
    const { config: prepared } = await llm.prepareCall(modelSelection, AbortSignal.any([signal, AbortSignal.timeout(10_000)]))
    const expected = Object.freeze(routeOf(prepared))
    const changedPaths = new Set()

    const state = {
      cwd: physCwd,
      role,
      selection: Object.freeze(routeOf(modelSelection)),
      expected,
      modules,
      signal,
      released: false,
      agent: null,
      tools: null,
      message: null,
      confirmed: null,
    }
    operations.set(sessionRef, state)

    let handle = null
    const onAbort = () => { try { handle?.agent?.cancel({ kind: 'parent' }) } catch {} }
    signal.addEventListener('abort', onAbort, { once: true })

    try {
      handle = await agents.create({
        sessionId: sessionRef,
        meta: { cwd: physCwd, agentPreset: presetId },
        agentOptions: modelSelection,
        signal,
        async setup(agentCtx, agent) {
          state.agent = agent
          modules.installModelSelection(agentCtx)
          await presets.mount(agentCtx, presetId)
          agentCtx.tools.restrict({ allow: [] })
          modules.installTools(agentCtx, state)
          agentCtx.systemPrompt.suppressRuntimeContext()
          agentCtx.systemPrompt.section({
            name: 'chronos-pipeline-stage',
            order: 601,
            interpolate: false,
            text: `You are running a Chronos DSH plugin development pipeline stage (${role}). Use only the granted chronos_* tools inside the plugin worktree. Never push to git remotes or modify files outside the worktree.`,
          })
          const names = registerWorktreeTools(agentCtx, {
            cwd: physCwd,
            baseSha,
            plannedVersion,
            dshHome: resolve(process.env.DSH_HOME || join(homedir(), '.dsh')),
            role,
            signal,
            onWrite: rel => changedPaths.add(rel),
          })
          state.tools = new Map(names.map(name => [name, agentCtx.tools.get(name, agent)]))
          agentCtx.tools.guard(exec => {
            if (!state.released || signal.aborted || exec.agent !== agent || !state.tools.has(exec.name)) {
              return DENY_MSG
            }
          })
          agent.model.select(modelSelection)
        },
      })
      state.message = modules.createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } })
      state.released = true
      handle.agent.followup(state.message)
      await handle.agent.whenIdle()
      state.released = false
      signal.throwIfAborted()
      await sessions.flush(handle.agent.session)

      const events = handle.agent.session.snapshotEvents()
      const end = events.filter(e => e.type === 'turn/end').at(-1)
      if (!end || end.data.reason?.kind !== 'completed') {
        const errCode = end?.data?.reason?.error?.code
        throw new Error(`原生会话未正常完成${errCode ? `（${errCode}）` : ''}。`)
      }
      const reply = events.filter(e => e.type === 'assistant/message').at(-1)?.data
      const text = (reply?.message?.content || [])
        .filter(item => item.type === 'text')
        .map(item => item.text)
        .join('')
        .trim()
      if (!text) throw new Error('原生会话未返回文本结果。')

      return {
        sessionRef,
        text,
        modelConfirmed: state.confirmed || expected,
        changedPaths: [...changedPaths],
      }
    } finally {
      state.released = false
      signal.removeEventListener('abort', onAbort)
      controller.abort()
      operations.delete(sessionRef)
      if (handle) {
        try { await handle.agent.whenIdle() } catch {}
        try { await workspace?.archiveSession?.(sessionRef, { stopActivity: true }) } catch {}
        try { await handle.dispose() } catch {}
      }
    }
  }

  async function stop() {
    shutdown.abort()
  }

  ctx.effect?.(() => stop, 'chronos.host-session')

  return { runStage, listPresets, openTakeoverWorkspace, stop }
}
