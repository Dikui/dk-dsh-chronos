import { spawn as nodeSpawn } from 'node:child_process'
import { createWriteStream, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { assertHeadlessOptions } from './config.js'
import { isModelSelection } from './model-selection.js'
import { modelError, publicModelError } from './model-runtime.js'
import { prepareModelProfile } from './model-profile.js'
import { adapterError } from './model-guard.js'

export function sessionArgs({ profile, permissionMode, addDirs = [], sessionId }, binding) {
  assertHeadlessOptions(profile, permissionMode)
  const args = ['--profile', binding?.profile ?? profile]
  if (binding) args.push('--patch', binding.patch) // launcher flags must precede inner args
  args.push('--json', '--permission-mode', permissionMode, '--approval-policy', 'never')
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
    if (cut.source !== 'prepared') {
      const err = new Error('CLI resume requires a cold Session (not a live Host writer)')
      if (cut.source === 'live') err.code = 'CHRONOS_SESSION_IN_USE'
      throw err
    }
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
export async function runSession(opts) {
  if (!isModelSelection(opts.modelSelection)) throw modelError('CHRONOS_MODEL_SELECTION_INVALID')
  const selection = { ...opts.modelSelection }
  assertHeadlessOptions(opts.profile, opts.permissionMode)
  if (opts.sessionId) {
    if (!opts.preflightResume) throw new Error('CLI resume requires preflight before spawn')
    await opts.preflightResume(opts.sessionId, opts.cwd)
  }
  const env = opts.env ?? process.env
  let binding
  try { binding = prepareModelProfile(opts.profile, selection, opts.cwd, env) } catch { throw modelError() }
  try { return await supervise(opts, selection, sessionArgs(opts, binding), env) } finally { binding.cleanup() }
}

function supervise({ dshCommand, cwd, prompt, logFile, timeoutMs = 0, onSessionId = () => {}, onSessionOpened, onModelConfirmed = () => {}, spawn = nodeSpawn, ...opts }, selection, args, env) {
  return new Promise((resolve, reject) => {
    mkdirSync(dirname(logFile), { recursive: true })
    const child = spawn(dshCommand, args, { cwd, stdio: ['pipe', 'pipe', 'pipe', 'pipe'], env })
    const log = createWriteStream(logFile, { flags: 'a' })
    let sessionId = ''
    let completed = false
    let failure = null
    let buf = ''
    let timer = null
    let timedOut = false
    let ready = false, verified = null, published = false, proofBuf = ''
    let killTimer
    const terminate = () => {
      child.kill('SIGTERM')
      killTimer ??= setTimeout(() => child.kill('SIGKILL'), 2000)
    }
    const stop = err => { failure ??= err; terminate() }
    const bootTimer = setTimeout(() => stop(modelError()), 30_000)
    const publish = () => {
      if (published || !verified || !sessionId) return
      if (verified.sessionId !== sessionId) return stop(modelError())
      published = true
      try { onModelConfirmed(verified.confirmed) } catch (err) { stop(err) }
    }
    const onProof = message => {
      if (publicModelError(message?.error)) return stop(modelError(message.error))
      const value = ready ? message?.confirmed : message?.ready
      if (!isModelSelection(value) || value.provider !== selection.provider || value.model !== selection.model ||
          (selection.reasoningEffort !== undefined && value.reasoningEffort !== selection.reasoningEffort)) return stop(modelError())
      if (!ready) {
        if (selection.reasoningEffort !== value.reasoningEffort) return stop(modelError())
        clearTimeout(bootTimer); ready = true; child.stdin.end(prompt)
      } else {
        if (verified || !message.sessionId || (opts.sessionId && message.sessionId !== opts.sessionId)) return stop(modelError())
        verified = message; publish()
      }
    }
    const proof = child.stdio?.[3]
    if (!proof) stop(modelError())
    else {
      proof.setEncoding('utf8'); proof.on('error', () => stop(modelError()))
      proof.on('data', chunk => {
        proofBuf += chunk
        if (proofBuf.length > 32768) return stop(modelError())
        let i
        while (!failure && (i = proofBuf.indexOf('\n')) >= 0) {
          try { onProof(JSON.parse(proofBuf.slice(0, i))) } catch { stop(modelError()) }
          proofBuf = proofBuf.slice(i + 1)
        }
      })
    }
    log.on('error', stop)
    child.stdin.on('error', stop)
    const invalid = detail => stop(new Error(`Session protocol: ${detail}`))
    const onLine = (line) => {
      if (!line.trim() || failure) return
      let event
      try { event = JSON.parse(line) } catch { return invalid('expected NDJSON') }
      if (!sessionId) {
        // DSH may report an error (without creating a Session) and exit nonzero.
        if (event?.type === 'error') {
          // rc.5's pre-open NDJSON error has no code. Bind the exact persistence
          // error to the requested ID; never classify model output after opening.
          if (opts.sessionId && event.message === `session "${opts.sessionId}" is already owned by an active write handle`) {
            stop(Object.assign(new Error('Original CLI session already has a writer.'), { code: 'CHRONOS_SESSION_IN_USE' }))
          }
          return
        }
        const id = findSessionId(event)
        if (!id || event.cwd !== cwd || (opts.sessionId && opts.sessionId !== id)) return invalid('opening Session id or cwd mismatch')
        sessionId = id
        try {
          if (!opts.sessionId) onSessionId(id)
          onSessionOpened?.(id)
        } catch (err) { return stop(err) }
        publish()
      } else if (completed || event?.type === 'session') invalid('unexpected record after final or duplicate opening')
      else if (event?.type === 'final') {
        const modelCode = adapterError(event.reason?.error?.code)
        if (event.sessionId === sessionId && modelCode) return stop(modelError(modelCode))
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
    child.on('error', err => { failure ??= err }) // close follows spawn failure too
    child.on('close', (code, signal) => {
      clearTimeout(timer); clearTimeout(bootTimer)
      onLine(buf)
      clearTimeout(killTimer)
      log.end()
      if (failure) return reject(failure)
      if (!ready || proofBuf || (code === 0 && !published)) return reject(modelError())
      if (code === 0 && !completed) return reject(new Error('Session protocol: missing completed final record'))
      resolve({ code, signal, sessionId: sessionId || opts.sessionId || '', timedOut })
    })
    if (timeoutMs > 0) timer = setTimeout(() => { timedOut = true; terminate() }, timeoutMs)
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
