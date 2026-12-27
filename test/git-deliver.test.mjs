import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { cleanupWorktree, commitWorktreeChanges, createWorktree, deliverWorktree, inspectRepo, worktreeDiffSummary } from '../lib/git.js'

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function makeTempRepo({ withRemote = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'chronos-git-'))
  const repoDir = join(root, 'plugin')
  const remoteDir = join(root, 'origin.git')
  const wtDir = join(root, 'wt')
  execFileSync('mkdir', ['-p', repoDir])
  git(repoDir, 'init', '-b', 'main')
  writeFileSync(join(repoDir, 'package.json'), `${JSON.stringify({ name: 'dk-git', version: '0.1.0' }, null, 2)}\n`)
  git(repoDir, 'add', '-A')
  git(repoDir, '-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-m', 'init')
  if (withRemote) {
    git(root, 'init', '--bare', '-b', 'main', remoteDir)
    git(repoDir, 'remote', 'add', 'origin', remoteDir)
    git(repoDir, 'push', '-u', 'origin', 'main')
  }
  return { root, repoDir, remoteDir, wtDir }
}

test('deliverWorktree fast-forwards, tags, pushes, and cleans worktree', async () => {
  const { root, repoDir, remoteDir, wtDir } = makeTempRepo({ withRemote: true })
  try {
    const info = await inspectRepo(repoDir)
    assert.equal(info.hasRemote, true)
    await createWorktree({ repoPath: repoDir, worktreeDir: wtDir, branchName: 'chronos/test-1', baseSha: info.baseSha })
    writeFileSync(join(wtDir, 'feature.js'), 'export const ok = true\n')
    const diff = await worktreeDiffSummary(wtDir, info.baseSha)
    assert.ok(diff.filesChanged.includes('feature.js'))
    await commitWorktreeChanges(wtDir, 'feat: add feature')

    const res = await deliverWorktree({
      repoPath: repoDir,
      worktreeDir: wtDir,
      branchName: 'chronos/test-1',
      baseBranch: 'main',
      baseSha: info.baseSha,
      remote: 'origin',
      versionTag: 'v0.1.1',
    })
    assert.equal(res.ok, true)
    assert.equal(res.tag, 'v0.1.1')
    assert.equal(res.pushedRemote, true)
    assert.equal(existsSync(wtDir), false)
    assert.equal(git(remoteDir, 'rev-parse', 'refs/heads/main'), res.commit)
    assert.equal(git(remoteDir, 'rev-parse', 'refs/tags/v0.1.1^{commit}'), res.commit)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('deliverWorktree refuses force push when remote main is ahead', async () => {
  const { root, repoDir, remoteDir, wtDir } = makeTempRepo({ withRemote: true })
  const cloneDir = join(root, 'other')
  try {
    const info = await inspectRepo(repoDir)
    await createWorktree({ repoPath: repoDir, worktreeDir: wtDir, branchName: 'chronos/test-2', baseSha: info.baseSha })
    writeFileSync(join(wtDir, 'a.js'), 'export const a = 1\n')
    await commitWorktreeChanges(wtDir, 'feat: local change')

    // Advance remote main independently.
    git(root, 'clone', remoteDir, cloneDir)
    writeFileSync(join(cloneDir, 'remote.txt'), 'upstream\n')
    git(cloneDir, 'add', '-A')
    git(cloneDir, '-c', 'user.name=Other', '-c', 'user.email=other@local', 'commit', '-m', 'upstream')
    git(cloneDir, 'push', 'origin', 'main')

    const res = await deliverWorktree({
      repoPath: repoDir,
      worktreeDir: wtDir,
      branchName: 'chronos/test-2',
      baseBranch: 'main',
      baseSha: info.baseSha,
      remote: 'origin',
      versionTag: 'v0.1.1',
    })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'REMOTE_AHEAD')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('deliverWorktree blocks dirty main checkout and supports local-only no-remote delivery', async () => {
  const { root, repoDir, wtDir } = makeTempRepo({ withRemote: false })
  try {
    const info = await inspectRepo(repoDir)
    assert.equal(info.hasRemote, false)
    await createWorktree({ repoPath: repoDir, worktreeDir: wtDir, branchName: 'chronos/test-3', baseSha: info.baseSha })
    writeFileSync(join(wtDir, 'local.js'), 'export const local = true\n')
    await commitWorktreeChanges(wtDir, 'feat: local')

    writeFileSync(join(repoDir, 'dirty.txt'), 'uncommitted\n')
    const blocked = await deliverWorktree({
      repoPath: repoDir,
      worktreeDir: wtDir,
      branchName: 'chronos/test-3',
      baseBranch: 'main',
      baseSha: info.baseSha,
      versionTag: 'v0.1.0',
    })
    assert.equal(blocked.ok, false)
    assert.equal(blocked.code, 'DIRTY_CHECKOUT')

    rmSync(join(repoDir, 'dirty.txt'))
    const delivered = await deliverWorktree({
      repoPath: repoDir,
      worktreeDir: wtDir,
      branchName: 'chronos/test-3',
      baseBranch: 'main',
      baseSha: info.baseSha,
      versionTag: 'v0.1.0',
    })
    assert.equal(delivered.ok, true)
    assert.equal(delivered.pushedRemote, false)
    assert.equal(readFileSync(join(repoDir, 'local.js'), 'utf8'), 'export const local = true\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('deliverWorktree recovers idempotently after PUSH_FAILED, rejects dirty worktree, and cleanupWorktree protects main repo', async () => {
  const { root, repoDir, remoteDir, wtDir } = makeTempRepo({ withRemote: true })
  try {
    const info = await inspectRepo(repoDir)
    await createWorktree({ repoPath: repoDir, worktreeDir: wtDir, branchName: 'chronos/test-4', baseSha: info.baseSha })
    writeFileSync(join(wtDir, 'recover.js'), 'export const recovered = true\n')

    const dirtyRes = await deliverWorktree({
      repoPath: repoDir,
      worktreeDir: wtDir,
      branchName: 'chronos/test-4',
      baseBranch: 'main',
      baseSha: info.baseSha,
      remote: 'origin',
      versionTag: 'v0.1.1',
    })
    assert.equal(dirtyRes.ok, false)
    assert.equal(dirtyRes.code, 'DIRTY_WORKTREE')

    await commitWorktreeChanges(wtDir, 'feat: recover test')
    // Break push target via pre-receive hook so fetch succeeds and push fails cleanly.
    const hookPath = join(remoteDir, 'hooks', 'pre-receive')
    writeFileSync(hookPath, '#!/bin/sh\necho rejected >&2\nexit 1\n', { mode: 0o755 })

    const pushFailed = await deliverWorktree({
      repoPath: repoDir,
      worktreeDir: wtDir,
      branchName: 'chronos/test-4',
      baseBranch: 'main',
      baseSha: info.baseSha,
      remote: 'origin',
      versionTag: 'v0.1.1',
    })
    assert.equal(pushFailed.ok, false)
    assert.equal(pushFailed.code, 'PUSH_FAILED')
    assert.equal(existsSync(wtDir), true)

    // Remove rejecting hook and retry delivery with original baseSha.
    rmSync(hookPath)
    const recovered = await deliverWorktree({
      repoPath: repoDir,
      worktreeDir: wtDir,
      branchName: 'chronos/test-4',
      baseBranch: 'main',
      baseSha: info.baseSha,
      remote: 'origin',
      versionTag: 'v0.1.1',
    })
    assert.equal(recovered.ok, true)
    assert.equal(recovered.tag, 'v0.1.1')
    assert.equal(recovered.pushedRemote, true)
    assert.equal(git(remoteDir, 'rev-parse', 'refs/heads/main'), recovered.commit)
    assert.equal(git(remoteDir, 'rev-parse', 'refs/tags/v0.1.1^{commit}'), recovered.commit)

    // cleanupWorktree must refuse deleting main repo or base branch.
    await cleanupWorktree({ repoPath: repoDir, worktreeDir: repoDir, branchName: 'main', baseBranch: 'main' })
    assert.equal(existsSync(repoDir), true)
    assert.equal(git(repoDir, 'rev-parse', '--verify', 'refs/heads/main'), recovered.commit)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
