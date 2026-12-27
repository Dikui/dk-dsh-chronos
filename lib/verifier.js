import { spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'

const OUTPUT_TAIL_LIMIT = 16 * 1024

function appendTail(buf, chunk) {
  const combined = Buffer.concat([buf, chunk])
  return combined.length > OUTPUT_TAIL_LIMIT
    ? combined.subarray(combined.length - OUTPUT_TAIL_LIMIT)
    : combined
}

export function runPluginVerification({ worktreeDir, dshDevCommand, signal, timeoutMs = 300_000 }) {
  const startedAt = Date.now()
  try {
    accessSync(dshDevCommand, constants.X_OK)
  } catch {
    return Promise.resolve({
      ok: false,
      code: 'VERIFIER_MISSING',
      exitCode: -1,
      durationMs: Date.now() - startedAt,
      outputTail: `未找到可执行的隔离插件验收脚本：${dshDevCommand}`,
      summary: '隔离验收工具不可用。',
    })
  }

  return new Promise(resolve => {
    let tail = Buffer.alloc(0)
    let finished = false
    let timedOut = false
    let cancelled = false

    const child = spawn(dshDevCommand, ['test', worktreeDir], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    })

    const done = (exitCode, extraError = '') => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
      const text = (tail.toString('utf8') + (extraError ? `\n${extraError}` : '')).trim()
      const passLine = text.split('\n').reverse().find(line => line.startsWith('PASS:'))
      const ok = !timedOut && !cancelled && exitCode === 0
      const summary = ok
        ? (passLine || 'dsh-dev test 隔离插件验收通过。')
        : timedOut
          ? '隔离插件验收超时。'
          : cancelled
            ? '隔离插件验收已取消。'
            : (text.split('\n').filter(Boolean).at(-1) || `隔离插件验收失败（退出码 ${exitCode}）。`)
      resolve({
        ok,
        code: ok ? 'OK' : timedOut ? 'TIMEOUT' : cancelled ? 'CANCELLED' : 'VERIFY_FAILED',
        exitCode: exitCode ?? -1,
        durationMs: Date.now() - startedAt,
        outputTail: text,
        summary,
      })
    }

    const onAbort = signal ? () => {
      cancelled = true
      child.kill('SIGTERM')
      setTimeout(() => { if (!finished) child.kill('SIGKILL') }, 3000).unref?.()
    } : null

    if (signal) {
      if (signal.aborted) {
        onAbort()
      } else {
        signal.addEventListener('abort', onAbort, { once: true })
      }
    }

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => { if (!finished) child.kill('SIGKILL') }, 3000).unref?.()
    }, timeoutMs)
    timer.unref?.()

    child.stdout.on('data', chunk => { tail = appendTail(tail, chunk) })
    child.stderr.on('data', chunk => { tail = appendTail(tail, chunk) })
    child.on('error', err => done(-1, err.message))
    child.on('close', code => done(code))
  })
}
