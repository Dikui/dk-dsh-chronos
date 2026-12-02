import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, mkdirSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs'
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

test('review notices untracked changes even if status.showUntrackedFiles=no', async t => {
  const { git, cfg, worktrees, command } = fixture(t)
  const wt = await git.prepareWorktree(cfg, 1, worktrees)
  command(wt.dir, 'config', 'status.showUntrackedFiles', 'no')
  writeFileSync(join(wt.dir, 'draft'), 'draft')
  assert.match((await git.dirtyFiles(wt.dir)).join('\n'), /draft/)
})

test('report slot must not be tracked in the index or reviewed commit, or stale in an unowned worktree', async t => {
  const { git, cfg, worktrees, command } = fixture(t)
  const wt = await git.prepareWorktree(cfg, 1, worktrees)
  const existing = { worktree: wt.dir, branch: wt.branch }
  mkdirSync(join(wt.dir, '.chronos'))
  const name = '.chronos/result.json', file = join(wt.dir, name)
  writeFileSync(file, 'important')
  await assert.rejects(git.prepareWorktree(cfg, 1, worktrees), /stale|unowned/)
  await git.prepareWorktree(cfg, 1, worktrees, { existing }) // previously recorded task owns this slot
  command(wt.dir, 'add', '-f', name)
  await assert.rejects(git.verifyWorktree(cfg, 1, worktrees, { existing }), /tracked result/)
  command(wt.dir, '-c', 'user.name=test', '-c', 'user.email=test', 'commit', '-m', 'report belongs to repository')
  command(wt.dir, 'rm', '--cached', '--', name)
  await assert.rejects(git.prepareWorktree(cfg, 1, worktrees, { existing }), /tracked result/)
  assert.equal(readFileSync(file, 'utf8'), 'important')
})

test('cleanup preserves ignored user files, including report siblings, even with status configured to hide them', async t => {
  const { git, cfg, worktrees, command } = fixture(t)
  const wt = await git.prepareWorktree(cfg, 1, worktrees), sha = await git.head(wt.dir)
  command(wt.dir, 'config', 'status.showUntrackedFiles', 'no')
  mkdirSync(join(wt.dir, '.chronos'))
  const userFile = join(wt.dir, '.chronos', 'notes\nprivate')
  writeFileSync(userFile, 'keep')
  await assert.rejects(git.removeWorktree(wt.repoPath, wt.dir, wt.branch, sha), /untracked|ignored/)
  assert.equal(readFileSync(userFile, 'utf8'), 'keep')
  assert.equal(command(wt.repoPath, 'rev-parse', wt.branch), sha)
})

test('cleanup fails before deleting either tree or ref when reviewed HEAD differs or the tree is locked', async t => {
  const { git, cfg, worktrees, command } = fixture(t)
  const wt = await git.prepareWorktree(cfg, 1, worktrees), sha = await git.head(wt.dir)
  command(wt.dir, '-c', 'user.name=test', '-c', 'user.email=test', 'commit', '--allow-empty', '-m', 'moved')
  const tip = await git.head(wt.dir)
  await assert.rejects(git.removeWorktree(wt.repoPath, wt.dir, wt.branch, sha), /HEAD/)
  command(wt.repoPath, 'worktree', 'lock', wt.dir)
  await assert.rejects(git.removeWorktree(wt.repoPath, wt.dir, wt.branch, tip), /locked/)
  assert.ok(existsSync(wt.dir))
  assert.equal(command(wt.repoPath, 'rev-parse', wt.branch), tip)
})

test('cleanup removes only the normal clean worktree with its report and deletes exactly the reviewed ref', async t => {
  const { git, cfg, worktrees, command } = fixture(t)
  const wt = await git.prepareWorktree(cfg, 1, worktrees), sha = await git.head(wt.dir)
  mkdirSync(join(wt.dir, '.chronos'))
  writeFileSync(join(wt.dir, '.chronos', 'result.json'), '{}')
  await git.removeWorktree(wt.repoPath, wt.dir, wt.branch, sha)
  assert.ok(!existsSync(wt.dir))
  assert.equal(command(wt.repoPath, 'branch', '--list', wt.branch), '')
})

test('ref moved between worktree removal and CAS is not deleted', async t => {
  const { git, cfg, worktrees, command } = fixture(t)
  const wt = await git.prepareWorktree(cfg, 1, worktrees), sha = await git.head(wt.dir)
  command(wt.repoPath, '-c', 'user.name=test', '-c', 'user.email=test', 'commit', '--allow-empty', '-m', 'another tip')
  const moved = await git.head(wt.repoPath)
  const exec = git.exec
  git.exec = async (bin, args, opts) => {
    const result = await exec(bin, args, opts)
    if (args.includes('worktree') && args.includes('remove')) command(wt.repoPath, 'update-ref', `refs/heads/${wt.branch}`, moved, sha)
    return result
  }
  await assert.rejects(git.removeWorktree(wt.repoPath, wt.dir, wt.branch, sha))
  assert.ok(!existsSync(wt.dir))
  assert.equal(command(wt.repoPath, 'rev-parse', wt.branch), moved)
})

test('cleanup refuses index flags that make user edits appear clean', async t => {
  const { git, cfg, worktrees, command } = fixture(t)
  const wt = await git.prepareWorktree(cfg, 1, worktrees), file = join(wt.dir, 'notes')
  writeFileSync(file, 'base')
  command(wt.dir, 'add', '--', 'notes')
  command(wt.dir, '-c', 'user.name=test', '-c', 'user.email=test', 'commit', '-m', 'notes')
  const sha = await git.head(wt.dir)
  for (const flag of ['assume-unchanged', 'skip-worktree']) {
    command(wt.dir, 'update-index', `--${flag}`, '--', 'notes')
    writeFileSync(file, 'private')
    await assert.rejects(git.removeWorktree(wt.repoPath, wt.dir, wt.branch, sha), /index/)
    assert.equal(readFileSync(file, 'utf8'), 'private')
    writeFileSync(file, 'base')
    command(wt.dir, 'update-index', `--no-${flag}`, '--', 'notes')
  }
})

test('preserve a reviewed ref in use by another checkout', async t => {
  const { git, cfg, root, worktrees, command } = fixture(t)
  const wt = await git.prepareWorktree(cfg, 1, worktrees), other = join(root, 'other')
  command(wt.repoPath, 'worktree', 'add', '--force', other, wt.branch)
  const sha = await git.head(other)
  await assert.rejects(git.removeWorktree(wt.repoPath, wt.dir, wt.branch, sha), /checkout/)
  assert.equal(command(other, 'rev-parse', 'HEAD'), sha)
  assert.equal(command(wt.dir, 'rev-parse', 'HEAD'), sha)
})
