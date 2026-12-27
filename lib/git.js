import { execFile } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { classifyChangedPaths, isNonCorePath } from './safety-scan.js'
import { readPackageVersion } from './version.js'

const execFileAsync = promisify(execFile)
const GIT_BIN = existsSync('/usr/bin/git') ? '/usr/bin/git' : 'git'
const DIFF_LIMIT = 24 * 1024

async function gitRaw(cwd, args, opts = {}) {
  const { stdout } = await execFileAsync(GIT_BIN, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    timeout: opts.timeoutMs ?? 60_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  })
  return stdout
}

async function git(cwd, args, opts = {}) {
  return (await gitRaw(cwd, args, opts)).trim()
}

async function tryGit(cwd, args, opts = {}) {
  try {
    return { ok: true, out: await git(cwd, args, opts) }
  } catch (err) {
    return { ok: false, err, stderr: String(err?.stderr || err?.message || '').trim() }
  }
}

export function checkDailyEnvIsolation(repoPath, opts = {}) {
  const conflicts = []
  if (!repoPath || !existsSync(repoPath)) return { isolated: true, conflicts }
  const dshHome = opts.dshHome || (process.env.DSH_HOME && isAbsolute(process.env.DSH_HOME) ? process.env.DSH_HOME : join(homedir(), '.dsh'))
  const profilesDir = join(dshHome, 'profiles')
  if (!existsSync(profilesDir)) return { isolated: true, conflicts }
  const repoReal = canonicalOrResolved(repoPath)

  let profiles = []
  try { profiles = readdirSync(profilesDir, { withFileTypes: true }) } catch { return { isolated: true, conflicts } }

  for (const prof of profiles) {
    if (!prof.isDirectory()) continue
    const profDir = join(profilesDir, prof.name)
    const pkgPath = join(profDir, 'package.json')
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
        for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
          for (const [depName, spec] of Object.entries(pkg[section] || {})) {
            if (typeof spec !== 'string') continue
            if (!spec.startsWith('link:') && !spec.startsWith('file:')) continue
            const rawTarget = spec.replace(/^(?:link|file):/, '')
            if (!rawTarget || rawTarget.endsWith('.tgz') || rawTarget.endsWith('.tar.gz')) continue
            const resolvedTarget = isAbsolute(rawTarget) ? canonicalOrResolved(rawTarget) : canonicalOrResolved(resolve(profDir, rawTarget))
            if (isSameOrAncestor(repoReal, resolvedTarget) || isSameOrAncestor(resolvedTarget, repoReal)) {
              conflicts.push(`profile "${prof.name}" ${section}.${depName} -> ${spec}`)
            }
          }
        }
      } catch {
        // Ignore unreadable profile manifests.
      }
    }

    const nmDir = join(profDir, 'node_modules')
    if (!existsSync(nmDir)) continue
    let entries = []
    try { entries = readdirSync(nmDir, { withFileTypes: true }) } catch { continue }
    const checkLink = (label, entryPath) => {
      try {
        const st = lstatSync(entryPath)
        if (!st.isSymbolicLink()) return
        const targetReal = realpathSync(entryPath)
        if (isSameOrAncestor(repoReal, targetReal) || isSameOrAncestor(targetReal, repoReal)) {
          conflicts.push(`profile "${prof.name}" node_modules/${label} symlink -> ${targetReal}`)
        }
      } catch {
        // Broken symlink does not point into active repo.
      }
    }
    for (const ent of entries) {
      if (ent.name.startsWith('@')) {
        const scopeDir = join(nmDir, ent.name)
        let scoped = []
        try { scoped = readdirSync(scopeDir, { withFileTypes: true }) } catch { continue }
        for (const sub of scoped) checkLink(`${ent.name}/${sub.name}`, join(scopeDir, sub.name))
      } else {
        checkLink(ent.name, join(nmDir, ent.name))
      }
    }
  }

  return { isolated: conflicts.length === 0, conflicts }
}

export async function inspectRepo(repoPath, remote = 'origin', baseBranch = 'main', opts = {}) {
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

  let ahead = 0
  let behind = 0
  let diverged = false
  let syncChecked = false
  let syncError = ''

  if (hasRemote) {
    if (opts.fetchRemote === true) {
      const fetched = await tryGit(repoPath, ['fetch', remote, baseBranch], { timeoutMs: 20_000 })
      if (!fetched.ok) {
        syncError = fetched.stderr || 'fetch failed'
      }
    }
    const remoteRef = `refs/remotes/${remote}/${baseBranch}`
    const countsRes = await tryGit(repoPath, ['rev-list', '--left-right', '--count', `refs/heads/${baseBranch}...${remoteRef}`])
    if (countsRes.ok && countsRes.out) {
      const [aStr, bStr] = countsRes.out.trim().split(/\s+/)
      ahead = Number(aStr) || 0
      behind = Number(bStr) || 0
      diverged = ahead > 0 && behind > 0
      syncChecked = opts.fetchRemote === true ? !syncError : true
    }
  }

  return {
    baseBranch,
    baseSha,
    currentBranch,
    hasRemote,
    remoteUrl,
    clean,
    version,
    ahead,
    behind,
    diverged,
    syncChecked,
    syncError,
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

export async function worktreeDiffSummary(worktreeDir, baseSha, opts = {}) {
  const statusShort = await git(worktreeDir, ['status', '--short', '--untracked-files=all'])
  const nameOnlyRes = await tryGit(worktreeDir, ['diff', '--name-only', baseSha])
  const untrackedRes = await tryGit(worktreeDir, ['ls-files', '--others', '--exclude-standard'])
  const trackedFiles = nameOnlyRes.ok && nameOnlyRes.out ? nameOnlyRes.out.split('\n') : []
  const untrackedFiles = untrackedRes.ok && untrackedRes.out ? untrackedRes.out.split('\n') : []
  const { core: coreUntracked, nonCore: nonCoreUntracked } = classifyChangedPaths(untrackedFiles, {
    buildArtifacts: opts.buildArtifacts || [],
  })
  const filesChanged = [...new Set([...trackedFiles, ...coreUntracked].filter(Boolean))]
  const statRes = await tryGit(worktreeDir, ['diff', '--stat', baseSha])
  const diffRes = await tryGit(worktreeDir, ['diff', '--no-ext-diff', '--no-textconv', baseSha])
  let diffExcerpt = diffRes.ok ? diffRes.out : ''
  if (Buffer.byteLength(diffExcerpt, 'utf8') > DIFF_LIMIT) {
    diffExcerpt = `${Buffer.from(diffExcerpt, 'utf8').subarray(0, DIFF_LIMIT).toString('utf8').replace(/\ufffd$/, '')}\n…(diff truncated)`
  }
  return {
    filesChanged,
    skippedNonCore: nonCoreUntracked,
    stat: statRes.ok ? statRes.out : '',
    diffExcerpt,
    statusShort,
  }
}

export async function commitWorktreeChanges(worktreeDir, message, opts = {}) {
  const trackedMod = await tryGit(worktreeDir, ['diff', '--name-only'])
  const trackedDel = await tryGit(worktreeDir, ['ls-files', '--deleted'])
  const untracked = await tryGit(worktreeDir, ['ls-files', '--others', '--exclude-standard'])
  const allPaths = [...new Set([
    ...(trackedMod.ok && trackedMod.out ? trackedMod.out.split('\n') : []),
    ...(trackedDel.ok && trackedDel.out ? trackedDel.out.split('\n') : []),
    ...(untracked.ok && untracked.out ? untracked.out.split('\n') : []),
  ].filter(Boolean))]

  let stageTargets = []
  let skippedNonCore = []
  if (Array.isArray(opts.paths)) {
    const allowed = new Set(opts.paths.filter(Boolean))
    stageTargets = allPaths.filter(p => allowed.has(p))
    skippedNonCore = allPaths.filter(p => !allowed.has(p))
  } else {
    const classified = classifyChangedPaths(allPaths, { buildArtifacts: opts.buildArtifacts || [] })
    stageTargets = classified.core
    skippedNonCore = classified.nonCore
  }

  for (let i = 0; i < stageTargets.length; i += 64) {
    const chunk = stageTargets.slice(i, i + 64)
    await git(worktreeDir, ['add', '-A', '--', ...chunk])
  }

  const staged = await git(worktreeDir, ['diff', '--cached', '--name-only'])
  if (!staged) {
    const headSha = await git(worktreeDir, ['rev-parse', 'HEAD'])
    return { committed: false, headSha, stagedPaths: [], skippedNonCore }
  }
  const stagedPaths = staged.split('\n').filter(Boolean)
  await git(worktreeDir, ['-c', 'user.name=Chronos', '-c', 'user.email=chronos@local', 'commit', '-m', message])
  const headSha = await git(worktreeDir, ['rev-parse', 'HEAD'])
  return { committed: true, headSha, stagedPaths, skippedNonCore }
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

export async function restoreWorktreePaths(worktreeDir, relPaths = []) {
  const targets = [...new Set((relPaths || []).map(p => String(p || '').trim()).filter(Boolean))]
  for (let i = 0; i < targets.length; i += 64) {
    const chunk = targets.slice(i, i + 64)
    await tryGit(worktreeDir, ['checkout', 'HEAD', '--', ...chunk])
  }
}

export async function deliverWorktree({ repoPath, worktreeDir, branchName, baseBranch, baseSha, remote = 'origin', versionTag = null, pushRemote = true, buildArtifacts = [] }) {
  const artifactSet = new Set((buildArtifacts || []).map(p => String(p || '').replaceAll('\\', '/').replace(/^\.\//, '')))
  const rawStatus = await gitRaw(worktreeDir, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  const entries = rawStatus.split('\0').filter(Boolean)
  const blockingDirty = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const xy = entry.slice(0, 2)
    const filePath = entry.slice(3)
    if (xy.includes('R') || xy.includes('C')) i += 1
    const norm = filePath.replaceAll('\\', '/').replace(/^\.\//, '')
    if (xy === '??' && !artifactSet.has(norm) && isNonCorePath(filePath)) {
      continue
    }
    blockingDirty.push(filePath)
  }
  if (blockingDirty.length > 0) {
    return {
      ok: false,
      code: 'DIRTY_WORKTREE',
      reason: `独立工作树存在未提交改动（${blockingDirty.slice(0, 3).join(', ')}），请重新执行隔离验收后再交付。`,
    }
  }

  const headSha = await git(worktreeDir, ['rev-parse', 'HEAD'])
  const info = await inspectRepo(repoPath, remote, baseBranch)
  const alreadyMerged = info.baseSha === headSha
  const shouldPush = Boolean(info.hasRemote && pushRemote !== false)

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

  if (shouldPush) {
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

  if (shouldPush) {
    const refs = [`refs/heads/${baseBranch}`, ...(createdTag ? [`refs/tags/${createdTag}`] : [])]
    const pushed = await tryGit(repoPath, ['-c', 'push.followTags=false', 'push', remote, ...refs], { timeoutMs: 60_000 })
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
    pushedRemote: shouldPush,
    worktreeCleaned: true,
  }
}
