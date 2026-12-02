import { spawn as nodeSpawn } from 'node:child_process'
import { createWriteStream, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { assertHeadlessOptions } from './config.js'

export function sessionArgs({ profile, permissionMode, addDirs = [], sessionId }) {
  assertHeadlessOptions(profile, permissionMode)
  const args = ['--profile', profile, '--json', '--permission-mode', permissionMode, '--approval-policy', 'never']
  for (const d of addDirs) args.push('--add-dir', d)
  if (sessionId) args.push('--session-id', sessionId)
  args.push('-')
  return args
}

/** Only the headless protocol's opening record is authoritative, never model output. */
export function findSessionId(event) {
  return event?.type === 'session' && !event.truncated && typeof event.sessionId === 'string' ? event.sessionId : ''
}

/** Read the durable cwd projection without resuming a writer or changing the GUI profile.
 * This cut does not lock out a different process between inspection and CLI adoption.
 */
export async function preflightCliResume(query, sessionId, cwd) {
  if (!query?.observeSession) throw new Error('CLI resume preflight needs the Host Session query service')
  const cut = await query.observeSession(sessionId, { projectionMode: 'none' })
  try {
    if (cut.source !== 'prepared') throw new Error('CLI resume requires a cold Session (not a live Host writer)')
    if (cut.header.id !== sessionId || cut.header.cwd !== cwd) throw new Error('CLI resume Session header mismatch')
    let effective = cut.header.cwd
    for (const event of cut.events) if (event.type === 'working-directory/change') effective = event.data.cwd
    if (effective !== cwd) throw new Error('CLI resume effective working directory mismatch')
  } finally { cut[Symbol.dispose]() }
}

/**
 * Runs one headless dsh task in `cwd`, streams the raw NDJSON to `logFile`,
 * and waits for process close. A zero exit also needs its matching terminal record.
 */
export async function runSession({ dshCommand, cwd, prompt, logFile, timeoutMs = 0, onSessionId = () => {}, preflightResume, spawn = nodeSpawn, ...opts }) {
  const args = sessionArgs(opts)
  if (opts.sessionId) {
    if (!preflightResume) throw new Error('CLI resume requires preflight before spawn')
    await preflightResume(opts.sessionId, cwd)
  }
  return new Promise((resolve, reject) => {
    mkdirSync(dirname(logFile), { recursive: true })
    const child = spawn(dshCommand, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: process.env })
    const log = createWriteStream(logFile, { flags: 'a' })
    let sessionId = ''
    let completed = false
    let failure = null
    let buf = ''
    let timer = null
    let timedOut = false
    const stop = err => { failure ??= err; child.kill('SIGTERM') }
    log.on('error', stop)
    child.stdin.on('error', stop)
    const invalid = detail => stop(new Error(`Session protocol: ${detail}`))
    const onLine = (line) => {
      if (!line.trim() || failure) return
      let event
      try { event = JSON.parse(line) } catch { return invalid('expected NDJSON') }
      if (!sessionId) {
        // DSH may report an error (without creating a Session) and exit nonzero.
        if (event?.type === 'error') return
        const id = findSessionId(event)
        if (!id || event.cwd !== cwd || (opts.sessionId && opts.sessionId !== id)) return invalid('opening Session id or cwd mismatch')
        sessionId = id
        if (!opts.sessionId) {
          try { onSessionId(id) } catch (err) { stop(err) }
        }
      } else if (completed || event?.type === 'session') invalid('unexpected record after final or duplicate opening')
      else if (event?.type === 'final') {
        if (event.sessionId !== sessionId || event.reason?.kind !== 'completed') return invalid('wrong Session or incomplete final turn')
        completed = true
      }
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      log.write(chunk)
      buf += chunk
      let i
      while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1) }
    })
    child.stderr.on('data', (chunk) => log.write(chunk))
    child.on('error', (err) => { clearTimeout(timer); log.end(); reject(err) })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      onLine(buf)
      log.end()
      if (failure) return reject(failure)
      if (code === 0 && !completed) return reject(new Error('Session protocol: missing completed final record'))
      resolve({ code, signal, sessionId: sessionId || opts.sessionId || '', timedOut })
    })
    if (timeoutMs > 0) timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM') }, timeoutMs)
    child.stdin.end(prompt)
  })
}

/** Runs the repo's own test command; resolves {ok, tail}. */
export function runTests({ command, cwd, spawn = nodeSpawn }) {
  return new Promise((resolve) => {
    const child = spawn('sh', ['-c', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: process.env })
    let out = ''
    const keep = (c) => { out = (out + c).slice(-8000) }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    child.on('error', (err) => resolve({ ok: false, tail: String(err.message) }))
    child.on('close', (code) => resolve({ ok: code === 0, tail: out.slice(-3000) }))
  })
}
