import { execFile, spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'

const shell = '/bin/bash'
const safeEnv = { PATH: '/usr/bin:/bin', HOME: '/nonexistent', TMPDIR: '/nonexistent', LC_ALL: 'C' }
const failure = tail => ({ ok: false, tail })

const oid = value => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)
const MiB = 1024 * 1024
const limits = { treeBytes: 4 * MiB, files: 20000, blob: 32 * MiB, total: 128 * MiB }
const invalid = () => { throw new Error('Unsupported verification snapshot.') }
function remaining(deadline) {
  const ms = Math.ceil(deadline - performance.now())
  if (ms <= 0) throw new Error('Verification timed out.')
  return ms
}

// checkout and its Git administrative/object store are authenticated by Chronos,
// not supplied/writable by the solver. Everything *in the commit* is untrusted.
// Read raw objects, never a worktree/index, hook, filter, archive or remote helper.
function git(cwd, args, maxBuffer, deadline, input) {
  return new Promise((resolve, reject) => {
    const child = execFile('/usr/bin/git', ['--no-replace-objects', '--no-optional-locks', '--no-pager', ...args], {
      cwd, env: { ...safeEnv, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_LAZY_FETCH: '1',
        GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' }, encoding: 'buffer', maxBuffer, timeout: remaining(deadline), killSignal: 'SIGKILL',
    }, (err, stdout) => err ? reject(new Error('Git object read failed.')) : resolve(stdout))
    child.stdin.on('error', () => {}) // execFile's completion, not EPIPE, determines success
    child.stdin.end(input)
  })
}

async function walkCommit(checkout, headSha, deadline, consume, budget=limits) {
  if (!isAbsolute(checkout) || !oid(headSha)) invalid()
  if ((await git(checkout, ['cat-file', '-t', headSha], 256, deadline)).toString() !== 'commit\n') invalid()
  const listing = await git(checkout, ['ls-tree', '--full-tree', '-r', '-l', '-z', headSha], budget.treeBytes, deadline)
  const records = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(listing).split('\0')
  if (records.pop() !== '' || records.length > budget.files) invalid()
  let total = 0
  const entries = records.map(record => {
    const tab = record.indexOf('\t'), path = record.slice(tab + 1)
    if (Buffer.byteLength(path) > 4095) invalid()
    const parts = path.split('/')
    const fields = /^(100644|100755) blob ([a-f0-9]+) +(\d+)$/.exec(record.slice(0, tab))
    // No symlinks, gitlinks, special files, lossy names or administrative trees.
    if (!fields || !oid(fields[2]) || tab < 0 || parts.some(p => !p || ['.', '..', '.git', '.chronos'].includes(p.toLowerCase()) || /[\p{Cf}\p{Cc}]/u.test(p))) invalid()
    // Bound ancestor allocations as well as Git listing bytes and blob bytes.
    if (parts.length > 64) invalid()
    const size = Number(fields[3]); total += size
    if (size > budget.blob || total > budget.total) invalid()
    return { path, parts, hash: fields[2], mode: fields[1] === '100755' ? 0o500 : 0o400, size }
  })
  if (!entries.length) return
  // Bounded batch, including duplicate blobs. Validate each framing header/size
  // before writing; no shell, checkout filters or filesystem pathname from Git as argv.
  const data = await git(checkout, ['cat-file', '--batch'], total + entries.length * 128, deadline, entries.map(e => e.hash + '\n').join(''))
  let offset = 0
  for (const { path, parts, hash, mode, size } of entries) {
    remaining(deadline)
    const header = Buffer.from(`${hash} blob ${size}\n`), start = offset + header.length, end = start + size
    if (!data.subarray(offset, start).equals(header) || data[end] !== 10) invalid()
    await consume(path, parts, mode, data.subarray(start, end))
    offset = end + 1
  }
  if (offset !== data.length) invalid()
}

async function copyCommit(checkout, headSha, src, deadline) {
  const dirs = new Set()
  return walkCommit(checkout, headSha, deadline, async (path,parts,mode,data) => {
    // Each directory spelling is created exclusively once: on a folding filesystem
    // a case/normalization collision raises EEXIST rather than merging two trees.
    let dir=src
    for (const part of parts.slice(0,-1)) {
      dir=join(dir,part)
      if (!dirs.has(dir)) {
        if (dirs.size >= limits.files) invalid()
        await mkdir(dir,{mode:0o700}); dirs.add(dir)
      }
    }
    await writeFile(join(src,path),data,{flag:'wx',mode})
  })
}

async function verifyInContainer(checkout,headSha,command,container,deadline,signal) {
  const files=[]
  await walkCommit(checkout,headSha,deadline,(path,parts,mode,data) => {
    files.push({path,data,executable:mode===0o500})
  },{...limits,files:10000,total:32*MiB})
  const {runSolverContainer}=await import('./solver-container.js')
  const result=await runSolverContainer({socket:container.socket,image:container.image,files,command,
    mode:'verify',timeoutMs:remaining(deadline),signal})
  if (result.exitCode===0) return {ok:true,tail:''}
  if (Number.isInteger(result.exitCode) && result.exitCode>=1 && result.exitCode<=125) return {...failure('Isolated command failed.'),code:'check_failed'}
  return failure(result.diagnostic==='timeout' ? 'Verification timed out.' : 'Verification container or command unavailable.')
}

// system.sb supplies the platform loader baseline; never grant the writable data
// volume just because it is also mounted under /System. No raw child output or
// sandbox diagnostics are persisted. Only stdio backed by /dev/null is inherited.
const profile = `(version 1)
(deny default (with no-log))
(import "system.sb")
(deny file-read* file-map-executable (with no-log))
(allow file-read* file-map-executable (subpath "/System/Library") (subpath "/usr/lib"))
(allow file-read* (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
(deny process-info* nvram* (with no-log))
(allow process-info* (target self))
(deny file-write* (with no-log))
(allow file-write-data (literal "/dev/null"))
(deny mach-lookup mach-register mach-priv-host-port ipc-posix-shm* (with no-log))
(deny network* (with no-log))
(deny sysctl-read)
(allow sysctl-read (sysctl-name-prefix "hw.") (sysctl-name "kern.osrelease" "kern.osversion" "kern.osproductversion" "kern.ostype"))
(allow file-read* file-map-executable process-exec (subpath "/bin") (subpath "/usr/bin") (subpath (param "SRC")) (literal (param "NODE")))
(allow file-read-metadata (path-ancestors (param "SRC")) (path-ancestors (param "NODE")))
(allow process-fork)
(deny syscall-unix (syscall-number SYS_posix_spawn SYS_setsid SYS_setpgid))`

function runSandbox(file, args, cwd, env, timeoutMs) {
  return new Promise(resolve => {
    const child = spawn(file, args, { cwd, env, detached: true, stdio: 'ignore' })
    let expired = false
    function killGroup() {
      try { process.kill(-child.pid, 'SIGKILL'); return true } catch (err) { return err.code === 'ESRCH' }
    }
    const timer = setTimeout(() => { expired = true; if (child.pid) killGroup() }, timeoutMs)
    child.once('error', () => { clearTimeout(timer); resolve(failure('Verification sandbox unavailable.')) })
    child.once('exit', code => {
      clearTimeout(timer)
      // Also terminate background children of normally exiting commands. The Darwin
      // policy disallows changing session/group, including via spawn attributes.
      if (!killGroup()) return resolve(failure('Verification cleanup failed.'))
      if (expired) return resolve(failure('Verification timed out.'))
      if (code === 0) return resolve({ok:true,tail:''})
      resolve({...failure('Isolated command failed.'), ...(code === checkFailed && {code:'check_failed'})})
    })
  })
}

// Reserve a wrapper exit for an ordinary nonzero check result. A sandbox launcher
// failure, timeout, missing executable (126/127), or signal is not a repair request.
const checkFailed = 79
async function launch(src, command, deadline) {
  const exe = await realpath(process.execPath), node = basename(exe) === 'node' ? exe : null
  const wrapper = `"$@"; rc=$?; if (( rc == 0 )); then exit 0; elif (( rc < 126 )); then exit ${checkFailed}; else exit 1; fi`
  const bash = [shell, '--noprofile', '--norc', '-c', wrapper, 'chronos-verify', shell, '--noprofile', '--norc', '-c', command]
  if (process.platform === 'darwin') {
    const args = ['-D', `SRC=${src}`, '-D', `NODE=${node ?? join(dirname(src), 'no-node')}`, '-p', profile, ...bash]
    const env = node ? { ...safeEnv, PATH: `${safeEnv.PATH}:${dirname(node)}` } : safeEnv
    return runSandbox('/usr/bin/sandbox-exec', args, src, env, remaining(deadline))
  }
  // No host root, /etc, /run, /proc, HOME, temp or package caches. Mount only
  // system tool/library paths. bwrap requires working user, PID and net namespaces;
  // a missing feature (including --disable-userns) is a refusal, not a fallback.
  const args = ['--unshare-all', '--unshare-user', '--disable-userns', '--cap-drop', 'ALL', '--die-with-parent', '--new-session', '--dev', '/dev']
  for (const dir of ['/bin', '/usr/bin', '/lib', '/lib64', '/usr/lib', '/usr/lib64', '/usr/share/nodejs']) args.push('--ro-bind-try', dir, dir)
  if (node) args.push('--ro-bind', node, '/tool/node')
  args.push('--ro-bind', src, '/src', '--chdir', '/src', '--remount-ro', '/', '--', ...bash)
  return runSandbox('/usr/bin/bwrap', args, '/', { ...safeEnv, PATH: `/tool:${safeEnv.PATH}` }, remaining(deadline))
}

/** Offline verification of an exact commit. With a configured container, the
 * commit is copied into disposable writable storage and no files are returned.
 * Otherwise the OS sandbox is read-only. Standalone Node (the host's executable)
 * and system Unix tools only. On macOS Node must link against system libraries;
 * child_process/posix_spawn may be unavailable: run checks in-process. No npm
 * install, host node_modules, Git checkout metadata, symlinks or submodules. This
 * is not a CPU/memory quota or a VM for testing a hostile kernel. Failure details
 * intentionally exclude child output, paths, command lines and process.env.
 */
export async function verifySolverCommit({ checkout, headSha, command, container, signal, timeoutMs = 120000 }) {
  let root, failed = false
  try {
    if (typeof command !== 'string' || !command.trim() || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647) return failure('Invalid verification request.')
    const deadline = performance.now() + timeoutMs
    if (container !== undefined) return await verifyInContainer(checkout,headSha,command,container,deadline,signal)
    if (!['darwin', 'linux'].includes(process.platform)) return failure('Verification sandbox unavailable.')
    root = await mkdtemp(process.platform === 'darwin' ? '/private/tmp/chronos-verify-' : '/tmp/chronos-verify-')
    const src = join(root, 'src'); await mkdir(src)
    await copyCommit(checkout, headSha, src, deadline)
    return await launch(src, command, deadline)
  } catch (error) {
    if (error?.stopUnconfirmed) { failed = true; throw error }
    return failure('Cannot prepare isolated verification.')
  }
  finally {
    if (root) try { await rm(root, { recursive: true, force: true }) } catch { if (!failed) return failure('Verification cleanup failed.') }
  }
}
