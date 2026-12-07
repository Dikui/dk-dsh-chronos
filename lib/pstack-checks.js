import { spawn } from 'node:child_process'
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
export async function runCheck(check, cwd, signal) {
  signal.throwIfAborted()
  let bin
  try {
    if (process.platform !== 'darwin') return null
    plainTree(cwd); bin = commandPath(check.argv[0], cwd)
  } catch { return null }
  // A deployment root can itself contain hidden components (normally .dsh).
  // Match hidden entries only below the literal, physical worktree root.
  const escaped = cwd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const hidden = `^${escaped}/([^/]+/)*\\.[^/]+(/|$)`
  const child = spawn('/usr/bin/sandbox-exec', ['-D', `ROOT=${cwd}`, '-D', `BIN=${bin}`, '-D', `HIDDEN=${hidden}`, '-p', seatbelt, bin, ...check.argv.slice(1)],
    { cwd, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', HOME: '/var/empty' }, stdio: 'ignore' })
  const abort = () => child.kill('SIGKILL')
  signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort()
  try {
    // Wait for close even after an error/kill; the profile prohibits forking.
    child.on('error', () => {})
    const code = await new Promise(resolve => child.once('close', resolve))
    signal.throwIfAborted(); return Number.isInteger(code) && code >= 0 && code <= 255 ? code : null
  } finally { signal.removeEventListener('abort', abort) }
}
