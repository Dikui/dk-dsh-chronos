// small/regression — a failed host round leaves uncommitted work; the next
// round must start from a clean tree without discarding that work.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Chronos } from '../lib/chronos.js'
import { normalizeConfig } from '../lib/config.js'
import { Git } from '../lib/git.js'
import { JobQueue } from '../lib/queue.js'
import { StateStore } from '../lib/state.js'

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=noreply@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const revision = '11111111-1111-4111-8111-111111111111'

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-stash-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bare = join(root, 'fixture.git'), path = join(root, 'repo')
  git(root, 'init', '--bare', '-b', 'main', bare)
  git(root, 'clone', bare, path)
  writeFileSync(join(path, 'tracked.txt'), 'base\n')
  git(path, 'add', 'tracked.txt'); git(path, 'commit', '-qm', 'base'); git(path, 'push', 'origin', 'HEAD:main')
  // Stash needs an identity even where the machine has no global git config.
  git(path, 'config', 'user.name', 'test'); git(path, 'config', 'user.email', 'noreply@example.invalid')
  const config = normalizeConfig({ startFrom: 'all-open', storageDir: join(root, 'store'), worktreeRoot: join(root, 'worktrees'),
    repos: [{ repo: 'me/proj', path, mergeMode: 'direct', closeOnMerge: false }] })
  const state = new StateStore(config.storageDir), repoCfg = config.repos[0]
  const engine = new Chronos({ config, state, git: new Git(), queue: new JobQueue(), logger: { info() {}, warn() {}, error() {} } })
  return { engine, state, repoCfg, git: engine.git, head: git(path, 'rev-parse', 'main') }
}

test('a failed host round is stashed before a new round and the record names the stash', async t => {
  const f = fixture(t)
  const wt = await f.git.prepareWorktree(f.repoCfg, 1, f.engine.config.worktreeRoot)
  writeFileSync(join(wt.dir, 'tracked.txt'), 'work in progress\n')
  writeFileSync(join(wt.dir, 'scratch.txt'), 'untracked\n')
  f.state.putIssue(f.repoCfg.repo, 1, { phase: 'failed', solver: 'pstack', solverRoute: 'host', worktree: wt.dir, revision })

  const stash = await f.engine.stashFailedRound(f.repoCfg, 1, revision)
  assert.match(stash.ref, /^stash@\{\d+\}$/)
  assert.match(stash.sha, /^[\da-f]{40}$/)
  assert.equal(stash.head, f.head)
  assert.deepEqual(await f.git.dirtyFiles(wt.dir), [])
  assert.equal(readFileSync(join(wt.dir, 'tracked.txt'), 'utf8'), 'base\n')
  assert.equal(existsSync(join(wt.dir, 'scratch.txt')), false)
  assert.match(git(wt.dir, 'stash', 'list'), /chronos retry me\/proj#1/)
  assert.deepEqual(f.state.getIssue(f.repoCfg.repo, 1).solverStash, stash)

  // Nothing left to preserve, and rounds that are not failed never touch the tree.
  assert.equal(await f.engine.stashFailedRound(f.repoCfg, 1, revision), null)
  writeFileSync(join(wt.dir, 'tracked.txt'), 'another edit\n')
  f.state.putIssue(f.repoCfg.repo, 1, { phase: 'awaiting-approval' })
  assert.equal(await f.engine.stashFailedRound(f.repoCfg, 1, revision), null)
  assert.equal(readFileSync(join(wt.dir, 'tracked.txt'), 'utf8'), 'another edit\n')
})

test('only a failed pstack round with an existing worktree is stashed', async t => {
  const f = fixture(t)
  const missing = join(f.engine.config.worktreeRoot, 'missing')
  f.state.putIssue(f.repoCfg.repo, 2, { phase: 'failed', solver: 'legacy', worktree: missing })
  assert.equal(await f.engine.stashFailedRound(f.repoCfg, 2, revision), null)
  f.state.putIssue(f.repoCfg.repo, 2, { phase: 'failed', solver: 'pstack', worktree: missing })
  assert.equal(await f.engine.stashFailedRound(f.repoCfg, 2, revision), null)
  assert.equal(f.state.getIssue(f.repoCfg.repo, 2).solverStash, undefined)
})
