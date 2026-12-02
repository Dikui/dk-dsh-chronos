import { spawn as nodeSpawn } from 'node:child_process'
import { createWriteStream, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export function sessionArgs({ profile, permissionMode, addDirs = [], sessionId }) {
  const args = ['--profile', profile, '--json', '--permission-mode', permissionMode, '--approval-policy', 'never']
  for (const d of addDirs) args.push('--add-dir', d)
  if (sessionId) args.push('--session-id', sessionId)
  args.push('-')
  return args
}

const ID_KEY = /^session_?id$/i
const ID_VALUE = /\bsession-[A-Za-z0-9_-]{4,}/

/** Finds a session id in one `--json` run event, whatever its exact shape. */
export function findSessionId(event, depth = 0) {
  if (!event || depth > 6) return ''
  if (typeof event === 'string') return (event.match(ID_VALUE) || [''])[0]
  if (typeof event !== 'object') return ''
  for (const [k, v] of Object.entries(event)) {
    if (ID_KEY.test(k) && typeof v === 'string' && v) return v
    if (k === 'session' && v && typeof v.id === 'string' && v.id) return v.id
  }
  for (const v of Object.values(event)) {
    const hit = findSessionId(v, depth + 1)
    if (hit) return hit
  }
  return ''
}

/**
 * Runs one headless dsh task in `cwd`, streams the raw NDJSON to `logFile`,
 * and resolves with the exit code and the session id it saw.
 */
export function runSession({ dshCommand, cwd, prompt, logFile, timeoutMs = 0, onSessionId = () => {}, spawn = nodeSpawn, ...opts }) {
  return new Promise((resolve, reject) => {
    mkdirSync(dirname(logFile), { recursive: true })
    const log = createWriteStream(logFile, { flags: 'a' })
    const child = spawn(dshCommand, sessionArgs(opts), { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: process.env })
    let sessionId = opts.sessionId || ''
    let buf = ''
    let timer = null
    let timedOut = false
    const onLine = (line) => {
      if (!line.trim()) return
      try {
        const id = findSessionId(JSON.parse(line))
        if (id && !sessionId) { sessionId = id; onSessionId(id) }
      } catch { /* non-JSON line */ }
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
      resolve({ code, signal, sessionId, timedOut })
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
