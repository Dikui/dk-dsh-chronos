import { spawn } from 'node:child_process'

// Execution plans come only from trusted adapters. Never retry a payload on a
// different backend: writable scratch and a read-only checkout are not equivalent.
export async function executeIsolated(plan) {
  const { signal } = plan
  if (signal?.aborted) return {reason:'cancelled'}
  if (plan.backend === 'container') {
    if (plan.policy !== 'scratch-verify') return {reason:'isolation_unavailable'}
    const {runSolverContainer} = await import('./solver-container.js')
    const timeoutMs = Math.ceil(plan.deadline - performance.now())
    if (timeoutMs <= 0) return {reason:'timeout'}
    const {exitCode,diagnostic} = await runSolverContainer({...plan.options,mode:'verify',signal,timeoutMs})
    if (Number.isInteger(exitCode)) return {exitCode}
    const reason = ['cancelled','timeout'].includes(diagnostic) ? diagnostic
      : diagnostic === 'invalid-input' ? 'snapshot_failed'
      : diagnostic?.startsWith('command-') ? 'runtime_unavailable' : 'isolation_unavailable'
    return {reason}
  }
  const darwin = process.platform === 'darwin' && plan.backend === 'seatbelt'
  const linux = process.platform === 'linux' && plan.backend === 'bubblewrap'
  if ((!darwin && !linux) || !(plan.policy === 'snapshot' || (darwin && plan.policy === 'single-exec'))) {
    return {reason:'isolation_unavailable'}
  }
  const launcher = darwin ? '/usr/bin/sandbox-exec' : '/usr/bin/bwrap'
  // Only a known, side-effect-free binary can establish launcher capability.
  // A real check may legitimately exit 71. Never infer EPERM from that alone.
  const probe = await launch(launcher,plan,plan.probe,0)
  if (probe.reason || probe.exitCode !== 0) return {reason:probe.reason ?? 'isolation_unavailable'}
  if (plan.runtimeProbe) {
    const runtime = await launch(launcher,plan,plan.runtimeProbe,0)
    if (runtime.reason || runtime.exitCode !== 0) return {reason:runtime.reason ?? 'runtime_unavailable'}
  }
  return launch(launcher,plan,plan.args,plan.outputLimit ?? 0)
}

function launch(file, plan, args, limit) {
  const {cwd,env,signal,deadline} = plan
  const timeout = Math.ceil(deadline - performance.now())
  if (signal?.aborted) return {reason:'cancelled'}
  if (timeout <= 0) return {reason:'timeout'}
  return new Promise(resolve => {
    let child, reason, size = 0
    const chunks = []
    try {
      child = spawn(file,args,{cwd,env,detached:true,stdio:limit ? ['ignore','pipe','ignore'] : 'ignore'})
    } catch { return resolve({reason:'isolation_unavailable'}) }
    function stop(cause) {
      reason ??= cause
      if (!child.pid) return
      try { process.kill(-child.pid,'SIGKILL') } catch (err) {
        if (err.code !== 'ESRCH') reason = 'cleanup_failed'
      }
    }
    const abort = () => stop('cancelled')
    const timer = setTimeout(() => stop('timeout'),timeout)
    signal?.addEventListener('abort',abort,{once:true})
    if (signal?.aborted) abort()
    child.on('error',() => { reason ??= 'isolation_unavailable' })
    child.stdout?.on('error',() => stop('output_limit'))
    child.stdout?.on('data',chunk => {
      size += chunk.length
      if (size > limit) stop('output_limit')
      else chunks.push(chunk)
    })
    // Group cleanup even on success. Seatbelt disallows group escape; bwrap
    // also owns the PID namespace. A single-exec plan forbids all forks.
    child.once('exit',() => stop())
    child.once('close',exitCode => {
      clearTimeout(timer)
      signal?.removeEventListener('abort',abort)
      if (!Number.isInteger(exitCode)) reason ??= 'runtime_unavailable'
      if (reason) return resolve({reason})
      resolve(limit ? {exitCode,chunks} : {exitCode})
    })
  })
}
