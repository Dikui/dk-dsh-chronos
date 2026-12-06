import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, relative, sep } from 'node:path'
import { parseMessage, validateMessage, WIRE_LIMIT } from './solver-wire.js'

const invalid = () => { throw new Error('Invalid private solver endpoint configuration.') }
const inside = (parent, child) => { const r = relative(parent,child); return r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r) }

// Private control file provisioned alongside the executor, not data from a worker, issue or ordinary editor.
// Only `binding` may be saved. It deliberately changes if the provider/key/runner or Git root changes.
export function loadSolverEndpoint(repo, worktreeRoot, repos = [repo]) {
  const checkout = realpathSync(repo.path), root = realpathSync(worktreeRoot)
  const workerRoots = [root, ...repos.map(r => realpathSync(r.path))]
  const trustedFile = path => {
    const physical = realpathSync(path)
    if (workerRoots.some(dir => inside(dir, physical) || inside(dir, path))) invalid()
    return physical
  }
  const command = trustedFile(repo.solverCommand), file = trustedFile(repo.solverConfigFile)
  const exe = statSync(command)
  if (!exe.isFile() || (exe.mode & 0o022)) invalid()
  // Do not resolve /usr/bin/env node via a login PATH or a writable checkout.
  // Desktop's process.execPath is Electron; run just this JS entry in Node mode.
  const program = openSync(command, constants.O_RDONLY | constants.O_NOFOLLOW)
  const header = Buffer.alloc(64)
  try { readSync(program,header,0,header.length,0) } finally { closeSync(program) }
  const nodeEntry = /^#!\/usr\/bin\/env node\r?\n/.test(header.toString('ascii'))
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  let raw
  try {
    const st = fstatSync(fd)
    if (!st.isFile() || st.nlink !== 1 || st.size > 65536 || st.uid !== process.getuid?.() || (st.mode & 0o077)) invalid()
    raw = JSON.parse(readFileSync(fd, 'utf8'))
  } finally { closeSync(fd) }
  if (typeof raw?.providerId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(raw.providerId) ||
      typeof raw.controlKey !== 'string' || !/^[0-9a-f]{64}$/.test(raw.controlKey) || typeof raw.stateDir !== 'string' || !isAbsolute(raw.stateDir) ||
      (raw.checkout !== undefined && raw.checkout !== checkout) || (raw.worktreeRoot !== undefined && raw.worktreeRoot !== root)) invalid()
  const stateDir = trustedFile(raw.stateDir)
  if (workerRoots.some(dir => inside(stateDir,dir))) invalid()
  for (const p of [raw.runner?.dshCommand,raw.runner?.adapterModule]) if (p !== undefined && (!isAbsolute(p) || trustedFile(p) !== p)) invalid()
  const config = JSON.stringify({ ...raw, checkout, worktreeRoot:root, stateDir })
  return { command, nodeEntry, config, binding:createHash('sha256').update(JSON.stringify([command, file, config])).digest('hex') }
}

// A short-lived client of the persistent executor, never its worker/supervisor. Do not log argv, env or stderr.
export async function invokeSolver(request, endpoint, timeoutMs = 10000) {
  const input = JSON.stringify(validateMessage(request))
  return new Promise((resolve, reject) => {
    const child = spawn(endpoint.nodeEntry ? process.execPath : endpoint.command, endpoint.nodeEntry ? [endpoint.command,'invoke'] : ['invoke'], { cwd:'/', shell:false, stdio:['pipe','pipe','ignore'],
      env:{ PATH:`${dirname(process.execPath)}:/usr/bin:/bin`, ...(endpoint.nodeEntry && process.versions.electron && { ELECTRON_RUN_AS_NODE:'1' }), PSTACK_ISSUE_SOLVER_CONFIG:endpoint.config } })
    const lost = () => { child.kill('SIGKILL'); clearTimeout(timer); reject(new Error('Solver RPC exchange could not be verified.')) }
    const timer = setTimeout(lost, timeoutMs), chunks = []; let size = 0
    child.on('error',lost); child.stdin.on('error',lost); child.stdout.on('error',lost)
    child.stdout.on('data', b => { size += b.length; if (size > WIRE_LIMIT) lost(); else chunks.push(b) })
    child.once('close', code => {
      clearTimeout(timer)
      if (code !== 0) return lost()
      try { resolve(parseMessage(Buffer.concat(chunks))) } catch { lost() }
    })
    child.stdin.end(input)
  })
}
