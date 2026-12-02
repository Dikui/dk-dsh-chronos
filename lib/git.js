import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export const RESULT_DIR = '.chronos'

export function fixBranch(number) { return `fix/issue-${number}` }

export class Git {
  constructor({ exec = run } = {}) { this.exec = exec }

  async git(cwd, args) {
    const { stdout } = await this.exec('git', args, { cwd, maxBuffer: 32 * 1024 * 1024 })
    return stdout.trim()
  }

  async tryGit(cwd, args) {
    try { return { ok: true, out: await this.git(cwd, args) } } catch (err) { return { ok: false, out: String(err.stderr || err.message || err) } }
  }

  commonDir(repoPath) { return this.git(repoPath, ['rev-parse', '--path-format=absolute', '--git-common-dir']) }

  /** Keeps the session's result file out of `git status` and out of commits. */
  excludeResultDir(commonDir) {
    const file = join(commonDir, 'info', 'exclude')
    mkdirSync(join(commonDir, 'info'), { recursive: true })
    const cur = existsSync(file) ? readFileSync(file, 'utf8') : ''
    if (!cur.split('\n').includes(`/${RESULT_DIR}/`)) appendFileSync(file, `${cur && !cur.endsWith('\n') ? '\n' : ''}/${RESULT_DIR}/\n`)
  }

  /**
   * One worktree per issue on branch fix/issue-N, cut from the freshly
   * fetched base. An existing worktree (a retry) is reused as it is.
   */
  async prepareWorktree(repoCfg, number, worktreeRoot) {
    const dir = join(worktreeRoot, `${repoCfg.owner}__${repoCfg.name}`, `issue-${number}`)
    const branch = fixBranch(number)
    const base = `${repoCfg.remote}/${repoCfg.baseBranch}`
    const commonDir = await this.commonDir(repoCfg.path)
    this.excludeResultDir(commonDir)
    await this.git(repoCfg.path, ['fetch', repoCfg.remote, repoCfg.baseBranch])
    if (existsSync(join(dir, '.git'))) return { dir, branch, base, commonDir, reused: true }
    mkdirSync(join(worktreeRoot, `${repoCfg.owner}__${repoCfg.name}`), { recursive: true })
    await this.git(repoCfg.path, ['worktree', 'prune'])
    await this.git(repoCfg.path, ['worktree', 'add', '-B', branch, dir, base])
    return { dir, branch, base, commonDir, reused: false }
  }

  async commitsAhead(dir, base) {
    return Number(await this.git(dir, ['rev-list', '--count', `${base}..HEAD`])) || 0
  }

  async dirtyFiles(dir) {
    const out = await this.git(dir, ['status', '--porcelain'])
    return out ? out.split('\n') : []
  }

  async head(dir) { return this.git(dir, ['rev-parse', 'HEAD']) }

  async log(dir, base) { return this.git(dir, ['log', '--oneline', `${base}..HEAD`]) }

  /** Fetch and rebase onto the base. Aborts and returns false on conflict. */
  async rebaseOnBase(dir, repoCfg) {
    await this.git(dir, ['fetch', repoCfg.remote, repoCfg.baseBranch])
    const r = await this.tryGit(dir, ['rebase', `${repoCfg.remote}/${repoCfg.baseBranch}`])
    if (!r.ok) await this.tryGit(dir, ['rebase', '--abort'])
    return r.ok
  }

  pushBranch(dir, remote, branch) {
    return this.git(dir, ['push', '--force-with-lease', remote, `HEAD:refs/heads/${branch}`])
  }

  pushToBase(dir, remote, baseBranch) {
    return this.tryGit(dir, ['push', remote, `HEAD:refs/heads/${baseBranch}`])
  }

  deleteRemoteBranch(dir, remote, branch) {
    return this.tryGit(dir, ['push', remote, '--delete', branch])
  }

  async removeWorktree(repoPath, dir, branch) {
    await this.tryGit(repoPath, ['worktree', 'remove', '--force', dir])
    await this.tryGit(repoPath, ['branch', '-D', branch])
  }
}
