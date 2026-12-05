import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const limit = 64 * 1024
const conflict = () => Object.assign(new Error('No current reviewed changes are available. Refresh the issue.'), { status: 409 })

/** Local-owner preview only. Neither a checkout path nor a Git expression comes from the request.
 * Compare committed objects at the common ancestor of the local tracking branch and the reviewed SHA.
 * Approval independently revalidates the remote and the worktree; previewing never fetches or authorizes. */
export async function readReviewDiff(engine, repoCfg, rec) {
  const headSha = rec.review?.headSha
  if (!['awaiting-approval', 'needs-decision'].includes(rec.phase) || rec.mergeIntent || rec.mergeReceipt
    || !(rec.review?.commitsAhead > 0) || typeof headSha !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(headSha)) throw conflict()
  const target = await engine.checkTarget(repoCfg, rec)
  await engine.checkWorktree(target, headSha)
  const base = `refs/remotes/${target.remote}/${target.baseBranch}`
  let stdout
  try {
    ;({ stdout } = await exec('git', ['--no-pager', '--no-replace-objects', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--submodule=short', `${base}...${headSha}`, '--'],
      { cwd: target.checkout, encoding: 'buffer', maxBuffer: limit + 1, timeout: 5000, killSignal: 'SIGKILL' }))
  } catch (err) {
    // An oversized patch is a usable partial preview; never expose Git stderr or process diagnostics.
    if (err.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || err.stdout?.length <= limit) throw conflict()
    stdout = err.stdout
  }
  return { headSha, text: stdout.subarray(0, limit).toString('utf8'), truncated: stdout.length > limit }
}
