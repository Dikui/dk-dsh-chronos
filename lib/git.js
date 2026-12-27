import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { readPackageVersion } from './version.js'

const execFileAsync = promisify(execFile)
const GIT_BIN = existsSync('/usr/bin/git') ? '/usr/bin/git' : 'git'
const DIFF_LIMIT = 24 * 1024

async function git(cwd, args, opts = {}) {
  const { stdout } = await execFileAsync(GIT_BIN, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    timeout: opts.timeoutMs ?? 60_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  })
  return stdout.trim()
}

async function tryGit(cwd, args, opts = {}) {
  try {
    return { ok: true, out: await git(cwd, args, opts) }
  } catch (err) {
    return { ok: false, err, stderr: String(err?.stderr || err?.message || '').trim() }
  }
}

export async function inspectRepo(repoPath, remote = 'origin', baseBranch = 'main') {
  if (!existsSync(repoPath)) {
    throw new Error(`插件目录不存在：${repoPath}`)
  }
  const top = await tryGit(repoPath, ['rev-parse', '--show-toplevel'])
  if (!top.ok) {
    throw new Error(`目录不是有效的 Git 仓库：${repoPath}`)
  }
  const branchCheck = await tryGit(repoPath, ['rev-parse', '--verify', `refs/heads/${baseBranch}`])
  if (!branchCheck.ok) {
    throw new Error(`未找到目标分支 ${baseBranch}`)
  }
  const baseSha = branchCheck.out
  const currentBranchRes = await tryGit(repoPath, ['symbolic-ref', '--short', 'HEAD'])
  const currentBranch = currentBranchRes.ok ? currentBranchRes.out : ''
  const remoteRes = await tryGit(repoPath, ['remote', 'get-url', remote])
  const hasRemote = remoteRes.ok && Boolean(remoteRes.out)
  const remoteUrl = hasRemote ? remoteRes.out : ''
  const statusRes = await git(repoPath, ['status', '--porcelain'])
  const clean = statusRes === ''
  let version = '0.1.0'
  try {
    version = readPackageVersion(repoPath)
  } catch {
    // Allow listing non-initialized repos cleanly.
  }
  return {
    baseBranch,
    baseSha,
    currentBranch,
    hasRemote,
    remoteUrl,
    clean,
    version,
  }
}

export async function createWorktree({ repoPath, worktreeDir, branchName, baseSha }) {
  mkdirSync(dirname(worktreeDir), { recursive: true })
  if (existsSync(worktreeDir)) {
    await tryGit(repoPath, ['worktree', 'remove', '--force', worktreeDir])
    if (existsSync(worktreeDir)) rmSync(worktreeDir, { recursive: true, force: true })
  }
  await tryGit(repoPath, ['worktree', 'prune'])
  await tryGit(repoPath, ['branch', '-D', branchName])
  await git(repoPath, ['worktree', 'add', '-b', branchName, worktreeDir, baseSha])
  const canonicalDir = realpathSync(worktreeDir)
  return { worktreeDir: canonicalDir, branchName, baseSha }
}

export async function worktreeDiffSummary(worktreeDir, baseSha) {
  const statusShort = await git(worktreeDir, ['status', '--short', '--untracked-files=all'])
  const nameOnlyRes = await tryGit(worktreeDir, ['diff', '--name-only', baseSha])
  const untrackedRes = await tryGit(worktreeDir, ['ls-files', '--others', '--exclude-standard'])
  const trackedFiles = nameOnlyRes.ok && nameOnlyRes.out ? nameOnlyRes.out.split('\n') : []
  const untrackedFiles = untrackedRes.ok && untrackedRes.out ? untrackedRes.out.split('\n') : []
  const filesChanged = [...new Set([...trackedFiles, ...untrackedFiles].filter(Boolean))]
  const statRes = await tryGit(worktreeDir, ['diff', '--stat', baseSha])
  const diffRes = await tryGit(worktreeDir, ['diff', '--no-ext-diff', '--no-textconv', baseSha])
  let diffExcerpt = diffRes.ok ? diffRes.out : ''
  if (Buffer.byteLength(diffExcerpt, 'utf8') > DIFF_LIMIT) {
    diffExcerpt = `${Buffer.from(diffExcerpt, 'utf8').subarray(0, DIFF_LIMIT).toString('utf8').replace(/\ufffd$/, '')}\n…(diff truncated)`
  }
  return {
    filesChanged,
    stat: statRes.ok ? statRes.out : '',
    diffExcerpt,
    statusShort,
  }
}

export async function commitWorktreeChanges(worktreeDir, message) {
  await git(worktreeDir, ['add', '-A'])
  const staged = await git(worktreeDir, ['diff', '--cached', '--name-only'])
  if (!staged) {
    const headSha = await git(worktreeDir, ['rev-parse', 'HEAD'])
    return { committed: false, headSha }
  }
  await git(worktreeDir, ['-c', 'user.name=Chronos', '-c', 'user.email=chronos@local', 'commit', '-m', message])
  const headSha = await git(worktreeDir, ['rev-parse', 'HEAD'])
  return { committed: true, headSha }
}

function canonicalOrResolved(p) {
  try { return realpathSync(p) } catch { return resolve(p) }
}

function isSameOrAncestor(candidate, target) {
  const rel = relative(candidate, target)
  return rel === '' || (!rel.startsWith('..') && rel !== '..' && !rel.startsWith('/'))
}

export async function cleanupWorktree({ repoPath, worktreeDir, branchName, baseBranch = 'main' }) {
  if (worktreeDir) {
    const repoReal = canonicalOrResolved(repoPath)
    const wtReal = canonicalOrResolved(worktreeDir)
    if (!isSameOrAncestor(wtReal, repoReal)) {
      await tryGit(repoPath, ['worktree', 'remove', '--force', wtReal])
      if (existsSync(wtReal)) rmSync(wtReal, { recursive: true, force: true })
    }
  }
  await tryGit(repoPath, ['worktree', 'prune'])
  if (branchName && branchName !== baseBranch && branchName !== 'main') {
    await tryGit(repoPath, ['branch', '-D', branchName])
  }
}

export async function deliverWorktree({ repoPath, worktreeDir, branchName, baseBranch, baseSha, remote = 'origin', versionTag = null }) {
  const wtStatus = await git(worktreeDir, ['status', '--porcelain'])
  if (wtStatus !== '') {
    return {
      ok: false,
      code: 'DIRTY_WORKTREE',
      reason: '独立工作树存在未提交改动，请重新执行隔离验收后再交付。',
    }
  }

  const headSha = await git(worktreeDir, ['rev-parse', 'HEAD'])
  const info = await inspectRepo(repoPath, remote, baseBranch)
  const alreadyMerged = info.baseSha === headSha

  if (info.currentBranch === baseBranch && !info.clean) {
    return {
      ok: false,
      code: 'DIRTY_CHECKOUT',
      reason: '插件主检出目录有未提交改动，请先提交或暂存后再继续交付。',
    }
  }

  if (info.baseSha !== baseSha && !alreadyMerged) {
    return {
      ok: false,
      code: 'LOCAL_BASE_MOVED',
      reason: `本地 ${baseBranch} 分支已有新提交，无法快进合入；请同步后再继续。`,
    }
  }

  if (info.hasRemote) {
    const fetched = await tryGit(repoPath, ['fetch', remote, baseBranch], { timeoutMs: 60_000 })
    if (!fetched.ok) {
      return {
        ok: false,
        code: 'FETCH_FAILED',
        reason: `读取远端 ${remote}/${baseBranch} 失败：${fetched.stderr || '网络不可用'}`,
      }
    }
    const remoteRef = `refs/remotes/${remote}/${baseBranch}`
    let remoteShaRes = await tryGit(repoPath, ['rev-parse', '--verify', remoteRef])
    if (!remoteShaRes.ok) {
      remoteShaRes = await tryGit(repoPath, ['rev-parse', '--verify', 'FETCH_HEAD'])
    }
    if (remoteShaRes.ok && remoteShaRes.out) {
      const ancestor = await tryGit(repoPath, ['merge-base', '--is-ancestor', remoteShaRes.out, headSha])
      if (!ancestor.ok) {
        return {
          ok: false,
          code: 'REMOTE_AHEAD',
          reason: `远端 ${remote}/${baseBranch} 已包含本地未合并的新提交，拒绝强推；请先同步后再继续交付。`,
        }
      }
    }
  }

  if (versionTag) {
    const tagExists = await tryGit(repoPath, ['rev-parse', '-q', '--verify', `refs/tags/${versionTag}^{commit}`])
    if (tagExists.ok && tagExists.out !== headSha) {
      return {
        ok: false,
        code: 'TAG_EXISTS',
        reason: `版本标签 ${versionTag} 已存在且指向其他提交，已暂停交付。`,
      }
    }
  }

  if (!alreadyMerged) {
    if (info.currentBranch === baseBranch) {
      const merged = await tryGit(repoPath, ['merge', '--ff-only', headSha])
      if (!merged.ok) {
        return {
          ok: false,
          code: 'MERGE_FAILED',
          reason: `快进合入 ${baseBranch} 失败：${merged.stderr}`,
        }
      }
    } else {
      const updated = await tryGit(repoPath, ['update-ref', `refs/heads/${baseBranch}`, headSha, baseSha])
      if (!updated.ok) {
        return {
          ok: false,
          code: 'MERGE_FAILED',
          reason: `更新分支 ${baseBranch} 失败：${updated.stderr}`,
        }
      }
    }
  }

  let createdTag = null
  if (versionTag) {
    const tagExists = await tryGit(repoPath, ['rev-parse', '-q', '--verify', `refs/tags/${versionTag}^{commit}`])
    if (!tagExists.ok) {
      const tagged = await tryGit(repoPath, ['-c', 'user.name=Chronos', '-c', 'user.email=chronos@local', 'tag', '-a', versionTag, headSha, '-m', `Release ${versionTag}`])
      if (!tagged.ok) {
        return {
          ok: false,
          code: 'TAG_FAILED',
          reason: `创建标签 ${versionTag} 失败：${tagged.stderr}`,
        }
      }
    }
    createdTag = versionTag
  }

  if (info.hasRemote) {
    const refs = [`refs/heads/${baseBranch}`, ...(createdTag ? [`refs/tags/${createdTag}`] : [])]
    const pushed = await tryGit(repoPath, ['push', remote, ...refs], { timeoutMs: 60_000 })
    if (!pushed.ok) {
      return {
        ok: false,
        code: 'PUSH_FAILED',
        reason: `推送至 ${remote} 失败（未执行强推）：${pushed.stderr}`,
      }
    }
  }

  await cleanupWorktree({ repoPath, worktreeDir, branchName, baseBranch })

  return {
    ok: true,
    commit: headSha,
    tag: createdTag,
    pushedRemote: info.hasRemote,
    worktreeCleaned: true,
  }
}
