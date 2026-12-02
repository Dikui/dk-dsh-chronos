import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, mkdirSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Git } from '../lib/git.js'

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-git-identity-')))
  const repo = join(root, 'repo')
  const worktrees = join(root, 'trees')
  const command = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' }).trim()
  t.after(() => { if (realpathSync(root) === root && root.startsWith(realpathSync(tmpdir()) + '/chronos-git-identity-')) rmSync(root, { recursive: true }) })
  command(root, 'init', '-b', 'main', repo)
  command(repo, '-c', 'user.name=test', '-c', 'user.email=test', 'commit', '--allow-empty', '-m', 'init')
  command(repo, 'remote', 'add', 'origin', repo)
  return { root, repo, worktrees, command, cfg: { path: repo, owner: 'org', name: 'sample', remote: 'origin', baseBranch: 'main' }, git: new Git() }
}

test('verify actual Git registration and branch before reusing a recorded worktree', async t => {
  const { git, cfg, repo, worktrees, command } = fixture(t)
  const wt = await git.prepareWorktree(cfg, 42, worktrees)
  assert.equal(wt.repoPath, repo)
  const existing = { worktree: wt.dir, branch: wt.branch, repoPath: wt.repoPath, commonDir: wt.commonDir, sessionId: 'session-owned' }
  assert.equal((await git.verifyWorktree(cfg, 42, worktrees, { existing })).dir, wt.dir)
  command(wt.dir, 'switch', '-c', 'not-the-issue-branch')
  await assert.rejects(git.prepareWorktree(cfg, 42, worktrees, { existing }), /branch/i)
  assert.equal(command(wt.dir, 'branch', '--show-current'), 'not-the-issue-branch')
})

test('missing recorded checkout cannot silently reset its branch or create a new session checkout', async t => {
  const { git, cfg, worktrees, command, repo } = fixture(t)
  const wt = await git.prepareWorktree(cfg, 1, worktrees)
  const existing = { worktree: wt.dir, branch: wt.branch, sessionId: 'session-old' }
  command(repo, 'worktree', 'remove', wt.dir)
  await assert.rejects(git.prepareWorktree(cfg, 1, worktrees, { existing }))
  await assert.rejects(git.prepareWorktree(cfg, 1, worktrees), /already exists/)
})

test('reject foreign checkouts and copied worktree markers, not just a matching branch', async t => {
  const { git, cfg, root, worktrees, command, repo } = fixture(t)
  const foreign = join(root, 'foreign')
  command(root, 'clone', repo, foreign)
  const dir = join(worktrees, 'org__sample', 'issue-7')
  command(foreign, 'worktree', 'add', '-b', 'fix/issue-7', dir)
  await assert.rejects(git.prepareWorktree(cfg, 7, worktrees), /another repo/)
  command(foreign, 'worktree', 'remove', dir)
  const other = join(root, 'elsewhere')
  command(repo, 'worktree', 'add', '-b', 'fix/issue-7', other)
  mkdirSync(dir)
  writeFileSync(join(dir, '.git'), readFileSync(join(other, '.git')))
  await assert.rejects(git.verifyWorktree(cfg, 7, worktrees), /registration/)
})

test('reject replacement of a repo-scoped directory with a symlink, before fetch', async t => {
  const { git, cfg, root, worktrees } = fixture(t)
  mkdirSync(worktrees)
  symlinkSync(root, join(worktrees, 'org__sample'), 'dir')
  await assert.rejects(git.prepareWorktree(cfg, 9, worktrees), /parent/)
})

test('do not create linked worktrees in or above the main checkout', async t => {
  const { git, cfg, repo } = fixture(t)
  await assert.rejects(git.prepareWorktree(cfg, 1, join(repo, 'unsafe')), /main checkout/)
})

test('external main gitdir is never granted as a writable root', async t => {
  const { git, cfg, command, root, worktrees } = fixture(t)
  const checkout = join(root, 'checkout')
  command(root, 'init', '--separate-git-dir', join(root, 'admin'), checkout)
  await assert.rejects(git.prepareWorktree({ ...cfg, path: checkout }, 1, worktrees), /\.git directory/)
})

test('recovery refuses a different pinned repo or common directory', async t => {
  const { git, cfg, worktrees } = fixture(t)
  const wt = await git.prepareWorktree(cfg, 1, worktrees)
  const record = { worktree: wt.dir, branch: wt.branch, repoPath: wt.repoPath, commonDir: wt.commonDir }
  for (const field of ['repoPath', 'commonDir']) {
    await assert.rejects(git.verifyWorktree(cfg, 1, worktrees, { existing: { ...record, [field]: worktrees } }), /identity/)
  }
})

test('refuse aliased result directory and result file', async t => {
  const { git, cfg, repo, worktrees } = fixture(t)
  const wt = await git.prepareWorktree(cfg, 1, worktrees)
  const resultDir = join(wt.dir, '.chronos')
  symlinkSync(repo, resultDir)
  await assert.rejects(git.verifyWorktree(cfg, 1, worktrees), /result dir/)
  if (resultDir !== join(worktrees, 'org__sample', 'issue-1', '.chronos')) throw new Error('unexpected fixture path')
  rmSync(resultDir)
  mkdirSync(resultDir)
  symlinkSync(join(repo, '.git', 'HEAD'), join(resultDir, 'result.json'))
  await assert.rejects(git.verifyWorktree(cfg, 1, worktrees), /result file/)
})
