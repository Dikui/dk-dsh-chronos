import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export const RESULT_DIR = '.chronos'

// Resolve existing prefix before creating anything (including a configured path via symlink).
function physicalLocation(path) {
  if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync(path)
  return join(physicalLocation(dirname(path)), basename(path))
}

function contains(parent, path) {
  const rel = relative(parent, path)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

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

  async issueLocation(repoCfg, number, worktreeRoot, existing) {
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error('invalid issue number')
    if (![repoCfg.owner, repoCfg.name].every(s => typeof s === 'string' && /^[\w.-]+$/.test(s))) throw new Error('invalid worktree owner/name')
    if (!isAbsolute(repoCfg.path) || !isAbsolute(worktreeRoot)) throw new Error('repo and worktreeRoot must be absolute')
    const repoPath = realpathSync(repoCfg.path)
    const commonDir = realpathSync(await this.commonDir(repoPath))
    if (commonDir !== join(repoPath, '.git') || !lstatSync(commonDir).isDirectory()) throw new Error('expected a local .git directory for the writable metadata grant')
    if (realpathSync(await this.git(repoPath, ['rev-parse', '--show-toplevel'])) !== repoPath ||
        realpathSync(await this.git(repoPath, ['rev-parse', '--absolute-git-dir'])) !== commonDir) throw new Error('expected the main repo checkout')
    const dir = join(physicalLocation(resolve(worktreeRoot)), `${repoCfg.owner}__${repoCfg.name}`, `issue-${number}`)
    if ([repoPath, commonDir].some(path => contains(path, dir) || contains(dir, path))) throw new Error('worktree overlaps main checkout or git metadata')
    const branch = fixBranch(number)
    if (existing?.sessionId || existing?.worktree || existing?.branch || existing?.repoPath || existing?.commonDir) {
      if (!existing.worktree || !isAbsolute(existing.worktree) || existing.branch !== branch ||
          realpathSync(existing.worktree) !== realpathSync(dir) ||
          (existing.repoPath !== undefined && existing.repoPath !== repoPath) ||
          (existing.commonDir !== undefined && existing.commonDir !== commonDir)) throw new Error('recorded repo/worktree/branch identity mismatch')
    }
    return { repoPath, dir, branch, commonDir, base: `${repoCfg.remote}/${repoCfg.baseBranch}` }
  }

  /** Read-only checks; do not trust a .git marker, a process cwd, or a saved branch name alone. */
  async verifyWorktree(repoCfg, number, worktreeRoot, { existing } = {}) {
    const wt = await this.issueLocation(repoCfg, number, worktreeRoot, existing)
    const dir = realpathSync(wt.dir)
    const root = realpathSync(worktreeRoot)
    if (dir !== join(root, `${repoCfg.owner}__${repoCfg.name}`, `issue-${number}`) ||
        dir === wt.repoPath || !lstatSync(join(dir, '.git')).isFile()) throw new Error('invalid linked worktree location')
    if (realpathSync(await this.git(dir, ['rev-parse', '--show-toplevel'])) !== dir ||
        realpathSync(await this.commonDir(dir)) !== wt.commonDir) throw new Error('worktree belongs to another repo')
    if (await this.git(dir, ['symbolic-ref', '-q', 'HEAD']) !== `refs/heads/${wt.branch}`) throw new Error('worktree branch mismatch')
    const admin = realpathSync(await this.git(dir, ['rev-parse', '--absolute-git-dir']))
    if (dirname(admin) !== join(wt.commonDir, 'worktrees') ||
        realpathSync(readFileSync(join(admin, 'gitdir'), 'utf8').trimEnd()) !== join(dir, '.git')) throw new Error('worktree registration mismatch')
    const resultDir = join(dir, RESULT_DIR)
    const parent = lstatSync(resultDir, { throwIfNoEntry: false })
    if (parent && !parent.isDirectory()) throw new Error('invalid result directory')
    const report = lstatSync(join(resultDir, 'result.json'), { throwIfNoEntry: false })
    if (report && (!report.isFile() || report.nlink !== 1)) throw new Error('invalid result file')
    return { ...wt, dir, reused: true }
  }

  async prepareWorktree(repoCfg, number, worktreeRoot, { existing } = {}) {
    const wt = await this.issueLocation(repoCfg, number, worktreeRoot, existing)
    // Do not prune orphaned registrations or reset a branch to make a stale path fit.
    const found = lstatSync(wt.dir, { throwIfNoEntry: false }) !== undefined
    if (found) await this.verifyWorktree(repoCfg, number, worktreeRoot, { existing })
    else {
      mkdirSync(worktreeRoot, { recursive: true })
      const parent = dirname(wt.dir)
      const info = lstatSync(parent, { throwIfNoEntry: false })
      if (info && !info.isDirectory()) throw new Error('invalid linked worktree parent')
      mkdirSync(parent, { recursive: true })
    }
    await this.git(wt.repoPath, ['fetch', repoCfg.remote, repoCfg.baseBranch])
    if (!found) await this.git(wt.repoPath, ['worktree', 'add', '-b', wt.branch, wt.dir, wt.base])
    const checked = await this.verifyWorktree(repoCfg, number, worktreeRoot, { existing })
    this.excludeResultDir(checked.commonDir)
    return { ...checked, reused: found }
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
