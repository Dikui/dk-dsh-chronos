import { executeIsolated } from './isolation.js'
import { accessSync, constants, lstatSync, readdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

// Only the named executable, system libraries and this worktree are readable.
// No write, IPC, network, signal, process inspection, fork or executable helper
// grants. An incompatible platform/toolchain fails the check; never run bare.
const seatbelt = `(version 1)
(deny default)
(import "dyld-support.sb")
(allow syscall*)
(allow file-read-metadata (path-ancestors (param "ROOT")) (path-ancestors (param "BIN")))
(allow file-read* file-map-executable (subpath "/System/Library") (subpath "/usr/lib") (literal (param "BIN")))
(allow file-read* (subpath (param "ROOT")) (literal "/dev/null"))
(deny file-read* (regex (param "HIDDEN")) (regex #"\\.(pem|pfx|p12|key)$"))
(allow process-exec (literal (param "BIN")))`

function commandPath(command, cwd) {
  const candidates = isAbsolute(command) ? [command] : command.includes('/') ? [join(cwd, command)] : ['/usr/bin', '/bin'].map(dir => join(dir, command))
  for (const p of candidates) try { accessSync(p, constants.X_OK); return realpathSync(p) } catch {}
  throw new Error('Unavailable check command')
}
function plainTree(root) {
  const dirs = [root]; let count = 0
  while (dirs.length) for (const item of readdirSync(dirs.pop(), { withFileTypes: true })) {
    if (++count > 100000) throw new Error('Check input too large')
    const path = join(item.parentPath, item.name)
    // A hard link can expose an otherwise denied inode via an allowed pathname.
    // Symlink destinations remain subject to the OS rule on the resolved path.
    if (path === join(root, '.git')) continue
    if (item.isDirectory()) dirs.push(path)
    else if (item.isFile() && lstatSync(path).nlink === 1) continue
    else if (!item.isSymbolicLink()) throw new Error('Unsupported check input')
  }
}
const metricBytes = 4096
const benchmarkMs = 30000

function parseMetrics(stdout, names) {
  try {
    const value = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(stdout)))
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== names.length ||
        !names.every(name => Object.hasOwn(value,name) && Number.isFinite(value[name]) && value[name] >= 0 && value[name] <= Number.MAX_SAFE_INTEGER)) return null
    return Object.fromEntries(names.map(name => [name,value[name]]))
  } catch { return null }
}

// Ordinary checks still return only an exit code. An opted-in benchmark may
// disclose its configured numeric metrics, never arbitrary stdout or stderr.
export async function runCheck(check, cwd, signal) {
  signal.throwIfAborted()
  const capture = !!check.metrics
  let bin
  try {
    if (process.platform !== 'darwin') return null
    plainTree(cwd); bin = commandPath(check.argv[0], cwd)
  } catch { return null }
  // A deployment root can itself contain hidden components (normally .dsh).
  // Match hidden entries only below the literal, physical worktree root.
  const escaped = cwd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const hidden = `^${escaped}/([^/]+/)*\\.[^/]+(/|$)`
  const args = executable => ['-D', `ROOT=${cwd}`, '-D', `BIN=${executable}`, '-D', `HIDDEN=${hidden}`, '-p', seatbelt, executable]
  const result = await executeIsolated({backend:'seatbelt',policy:'single-exec',cwd,signal,
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C',HOME:'/var/empty'},
    probe:args('/usr/bin/true'),args:[...args(bin),...check.argv.slice(1)],
    deadline:performance.now() + (capture ? benchmarkMs : 2147483647),outputLimit:capture ? metricBytes : 0})
  signal.throwIfAborted()
  if (result.reason) return null
  const {exitCode,chunks} = result
  if (!capture) return exitCode
  return {exitCode,metrics:exitCode === 0 ? parseMetrics(chunks,check.metrics) : null}
}
