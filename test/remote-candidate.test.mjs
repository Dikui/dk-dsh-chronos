// [medium/spec] Remote-candidate recovery: a real second checkout publishes to a temporary bare repository.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Chronos } from '../lib/chronos.js'
import { Git } from '../lib/git.js'
import * as remoteCandidate from '../lib/remote-candidate.js'
import { readReviewDiff } from '../lib/review-diff.js'

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture', ...args],
  { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
const put = (dir, name, text) => writeFileSync(join(dir, name), text)
async function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-candidate-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const remote = join(root, 'bare'), path = join(root, 'main'), author = join(root, 'author'), worktreeRoot = join(root, 'work')
  git(root, 'init', '--bare', '-b', 'main', remote); git(root, 'clone', remote, path)
  put(path, 'story', 'before\n'); put(path, 'gone', 'to be deleted\n'); put(path, '.gitignore', '/cache\n')
  git(path, 'add', '.'); git(path, 'commit', '-m', 'baseline'); git(path, 'push', 'origin', 'main')
  const base = git(path, 'rev-parse', 'HEAD')
  const repo = { repo: 'team/demo', owner: 'team', name: 'demo', remote: 'origin', baseBranch: 'main', mergeMode: 'branch', path, enabled: true }
  const engine = new Chronos({ config: { repos: [repo], worktreeRoot }, git: new Git() }); engine.repoInfo.set(repo.repo, { urls: [remote] })
  const { dir, branch } = await engine.git.prepareWorktree(repo, 1, worktreeRoot)
  const rec = { number: 1, revision: 'one', phase: 'needs-decision', worktree: dir, branch, workspacePath: path,
    reviewTarget: await engine.target(repo, 1), review: { headSha: base, commitsAhead: 0 }, publishedSha: '' }
  git(root, 'clone', remote, author); git(author, 'switch', '-c', branch)
  function change(where) {
    put(where, 'story', 'remote candidate\n'); chmodSync(join(where, 'story'), 0o755)
    put(where, 'new file', 'new content\n'); unlinkSync(join(where, 'gone'))
  }
  change(author); git(author, 'add', '.'); git(author, 'commit', '-m', 'external fix'); git(author, 'push', 'origin', branch)
  return { root, repo, engine, dir, author, remote, branch, rec, base, head: git(author, 'rev-parse', 'HEAD'), change,
    inspect: () => remoteCandidate.inspectRemoteCandidate(engine, repo, rec),
    align: c => remoteCandidate.alignRemoteCandidate(engine, repo, rec, c) }
}

const denied = (fn, code = 'REMOTE_NO_CANDIDATE') => assert.rejects(fn, { status: 409, code })

// The state record, even when usable for an older review, is never permission to replace published history.
test('only a changed remote tip can become a candidate, unless rechecking a previously adopted tip', async t => {
  const { rec, head, inspect } = await fixture(t)
  rec.publishedSha = head; await denied(inspect)
  rec.review.remoteCandidate = true; assert.equal((await inspect()).headSha, head)
})

test('candidate must include the previously reviewed and published commits', async t => {
  const { author, branch, head, base, rec, inspect } = await fixture(t)
  await inspect(); git(author, 'switch', '-c', 'replacement', base); put(author, 'replacement', 'other work\n')
  git(author, 'add', 'replacement'); git(author, 'commit', '-m', 'different work'); git(author, 'push', '-f', 'origin', `HEAD:${branch}`)
  rec.review = { headSha: head, commitsAhead: 1 }; await denied(inspect)
  rec.publishedSha = head; rec.review = null; await denied(inspect)
})

test('candidate cannot introduce the reserved result slot as a tree or as a file', async t => {
  const { author, branch, inspect } = await fixture(t)
  for (const name of ['.chronos', '.ChRoNoS']) {
    put(author, name, 'reserved\n'); git(author, 'add', name); git(author, 'commit', '-m', 'reserved file'); git(author, 'push', 'origin', branch)
    await denied(inspect); git(author, 'rm', name); git(author, 'commit', '-m', 'remove file')
  }
  mkdirSync(join(author, '.chronos')); put(author, '.chronos/data', 'reserved\n'); git(author, 'add', '.chronos/data'); git(author, 'commit', '-m', 'reserved directory'); git(author, 'push', 'origin', branch)
  await denied(inspect)
})

test('branches with no unmerged commits or no shared ancestor are not reviewable', async t => {
  const { author, branch, root, remote, inspect } = await fixture(t)
  git(author, 'push', 'origin', 'HEAD:main'); await denied(inspect)
  git(author, 'switch', 'main'); git(author, 'pull', '--ff-only'); put(author, 'later', 'later'); git(author, 'add', 'later'); git(author, 'commit', '-m', 'advance main'); git(author, 'push', 'origin', 'main'); await denied(inspect)
  const other = join(root, 'other'); git(root, 'init', other); put(other, 'root', 'unrelated'); git(other, 'add', 'root'); git(other, 'commit', '-m', 'unrelated history'); git(other, 'push', '-f', remote, `HEAD:refs/heads/${branch}`); await denied(inspect)
})

test('clean fast-forward leaves the base checkout and remote alone and can be retried', async t => {
  const { dir, repo, author, base, inspect, align } = await fixture(t), c = await inspect()
  put(dir, 'cache', 'unrelated ignored cache'); mkdirSync(join(dir, '.chronos')); put(dir, '.chronos/result.json', '{}')
  const refs = git(author, 'ls-remote', 'origin'); await align(c); await align(c)
  assert.equal(git(dir, 'rev-parse', 'HEAD'), c.headSha); assert.equal(git(dir, 'status', '--porcelain'), '')
  assert.equal(readFileSync(join(dir, 'cache'), 'utf8'), 'unrelated ignored cache'); assert.equal(readFileSync(join(dir, '.chronos/result.json'), 'utf8'), '{}')
  assert.equal(git(repo.path, 'rev-parse', 'HEAD'), base); assert.equal(git(repo.path, 'status', '--porcelain'), ''); assert.equal(git(author, 'ls-remote', 'origin'), refs)
})

test('matching unstaged edits, executable mode, deletion and new file are adopted without rewriting any files', async t => {
  const { dir, change, inspect, align } = await fixture(t), c = await inspect()
  change(dir)
  const stat = () => ['story', 'new file'].map(path => { const s = lstatSync(join(dir, path), { bigint: true }); return [s.ino, s.mtimeNs, s.mode] })
  const before = stat(); await align(c)
  assert.equal(git(dir, 'rev-parse', 'HEAD'), c.headSha); assert.equal(git(dir, 'status', '--porcelain'), ''); assert.deepEqual(stat(), before)
})

test('refusal preserves mismatching bytes, executable mode, deletion, untracked paths and intermediate index versions', async t => {
  const { dir, base, change, inspect, align } = await fixture(t), c = await inspect()
  const story = () => readFileSync(join(dir, 'story'), 'utf8')
  change(dir); put(dir, 'story', 'unpublished bytes'); await denied(() => align(c), 'REMOTE_WORKTREE_CONFLICT'); assert.equal(story(), 'unpublished bytes')
  put(dir, 'story', 'remote candidate\n'); chmodSync(join(dir, 'story'), 0o644); git(dir, 'config', 'core.filemode', 'false')
  await denied(() => align(c), 'REMOTE_WORKTREE_CONFLICT'); assert.equal(lstatSync(join(dir, 'story')).mode & 0o111, 0)
  chmodSync(join(dir, 'story'), 0o755); put(dir, 'gone', 'work not deleted'); await denied(() => align(c), 'REMOTE_WORKTREE_CONFLICT'); assert.equal(readFileSync(join(dir, 'gone'), 'utf8'), 'work not deleted'); unlinkSync(join(dir, 'gone'))
  put(dir, 'extra', 'untracked'); await denied(() => align(c), 'REMOTE_WORKTREE_CONFLICT'); assert.equal(readFileSync(join(dir, 'extra'), 'utf8'), 'untracked'); unlinkSync(join(dir, 'extra'))
  put(dir, 'story', 'index-only version'); git(dir, 'add', 'story'); put(dir, 'story', 'remote candidate\n')
  await denied(() => align(c), 'REMOTE_WORKTREE_CONFLICT'); assert.equal(git(dir, 'show', ':story'), 'index-only version'); assert.equal(story(), 'remote candidate\n'); assert.equal(git(dir, 'rev-parse', 'HEAD'), base)
})

test('ignored file obscuring even a clean fast-forward is preserved', async t => {
  const { dir, author, branch, base, inspect, align } = await fixture(t)
  put(author, 'cache', 'remote value'); git(author, 'add', '-f', 'cache'); git(author, 'commit', '-m', 'track cache'); git(author, 'push', 'origin', branch)
  const c = await inspect(); put(dir, 'cache', 'private cache'); await denied(() => align(c), 'REMOTE_WORKTREE_CONFLICT')
  assert.equal(readFileSync(join(dir, 'cache'), 'utf8'), 'private cache'); assert.equal(git(dir, 'rev-parse', 'HEAD'), base); assert.equal(git(dir, 'status', '--porcelain'), '')
})

test('a case-alias of an ignored obstruction is never overwritten', async t => {
  const { dir, author, branch, base, change, inspect, align } = await fixture(t)
  put(author, 'CACHE', 'remote value'); git(author, 'add', '-f', 'CACHE'); git(author, 'commit', '-m', 'track case alias'); git(author, 'push', 'origin', branch)
  const c = await inspect(); put(dir, 'cache', 'private cache')
  if (!existsSync(join(dir, 'CACHE'))) {
    // On case-sensitive filesystems the ignored entry is unrelated, not an obstruction.
    await align(c); assert.equal(readFileSync(join(dir, 'CACHE'), 'utf8'), 'remote value'); assert.equal(git(dir, 'rev-parse', 'HEAD'), c.headSha)
  } else {
    await denied(() => align(c), 'REMOTE_WORKTREE_CONFLICT'); assert.equal(git(dir, 'rev-parse', 'HEAD'), base)
    change(dir); put(dir, 'cache', 'remote value') // identical content is still an ignored obstruction
    await denied(() => align(c), 'REMOTE_WORKTREE_CONFLICT'); assert.equal(git(dir, 'rev-parse', 'HEAD'), base); return
  }
  assert.equal(readFileSync(join(dir, 'cache'), 'utf8'), 'private cache')
})

test('a special file at a deleted tracked path is not mistaken for absence', async t => {
  const { dir, change, base, inspect, align } = await fixture(t), c = await inspect(); change(dir)
  execFileSync('mkfifo', [join(dir, 'gone')]); await denied(() => align(c), 'REMOTE_WORKTREE_CONFLICT')
  assert.ok(lstatSync(join(dir, 'gone')).isFIFO()); assert.equal(git(dir, 'rev-parse', 'HEAD'), base)
})

test('an ignored empty directory is not silently replaced by a candidate file', async t => {
  const { dir, author, branch, base, inspect, align } = await fixture(t)
  put(author, 'cache', 'remote value'); git(author, 'add', '-f', 'cache'); git(author, 'commit', '-m', 'tracked cache'); git(author, 'push', 'origin', branch)
  const c = await inspect(); mkdirSync(join(dir, 'cache')); await denied(() => align(c), 'REMOTE_WORKTREE_CONFLICT')
  assert.ok(lstatSync(join(dir, 'cache')).isDirectory()); assert.equal(git(dir, 'rev-parse', 'HEAD'), base)
})

test('Git attributes cannot make different bytes look safe to overwrite', async t => {
  const { dir, base, inspect, align } = await fixture(t), c = await inspect()
  const attrs = git(dir, 'rev-parse', '--path-format=absolute', '--git-path', 'info/attributes')
  writeFileSync(attrs, 'story text\n'); put(dir, 'story', 'before\r\n')
  await denied(() => align(c), 'REMOTE_WORKTREE_CONFLICT'); assert.equal(readFileSync(join(dir, 'story'), 'utf8'), 'before\r\n'); assert.equal(git(dir, 'rev-parse', 'HEAD'), base)
})

test('a concurrent staging operation cannot have its index version overwritten', async t => {
  const { dir, base, change, engine, inspect, align } = await fixture(t), c = await inspect(); change(dir)
  const exec = engine.git.exec; let staged = false, blocked = false
  // Scheduler seam: after disk inspection, a second real Git client attempts to stage an intermediate version.
  engine.git.exec = async (cmd, args, opts) => {
    if (!staged && args.includes('read-tree')) {
      staged = true; put(dir, 'story', 'concurrent stage\n')
      try { git(dir, 'add', 'story') } catch { blocked = true }
      put(dir, 'story', 'remote candidate\n')
    }
    return exec(cmd, args, opts)
  }
  let accepted = false; try { await align(c); accepted = true } catch (err) { assert.equal(err.code, 'REMOTE_WORKTREE_CONFLICT') }
  assert.ok(staged); assert.ok(blocked || !accepted); if (!blocked) { assert.equal(git(dir, 'show', ':story'), 'concurrent stage'); assert.equal(git(dir, 'rev-parse', 'HEAD'), base) }
})

test('interruption after index alignment but before moving the branch is retryable', async t => {
  const { dir, base, change, engine, inspect, align } = await fixture(t), c = await inspect(); change(dir)
  const exec = engine.git.exec
  engine.git.exec = (cmd, args, opts) => { if (args.includes('update-ref')) throw new Error('simulated interruption'); return exec(cmd, args, opts) }
  await denied(() => align(c), 'REMOTE_WORKTREE_CONFLICT'); assert.equal(git(dir, 'rev-parse', 'HEAD'), base)
  engine.git.exec = exec; await align(c); assert.equal(git(dir, 'rev-parse', 'HEAD'), c.headSha); assert.equal(git(dir, 'status', '--porcelain'), '')
})

test('concealing index flags or a second checkout of the issue branch block alignment', async t => {
  const { dir, root, repo, branch, base, inspect, align } = await fixture(t), c = await inspect()
  git(dir, 'update-index', '--assume-unchanged', 'story'); await denied(() => align(c), 'REMOTE_WORKTREE_CONFLICT'); git(dir, 'update-index', '--no-assume-unchanged', 'story')
  git(dir, 'update-index', '--skip-worktree', 'story'); await denied(() => align(c), 'REMOTE_WORKTREE_CONFLICT'); git(dir, 'update-index', '--no-skip-worktree', 'story')
  git(repo.path, 'worktree', 'add', '--force', join(root, 'duplicate'), branch); await denied(() => align(c), 'REMOTE_WORKTREE_CONFLICT'); assert.equal(git(dir, 'rev-parse', 'HEAD'), base)
})

test('align refuses a stale remote head or base, a diverged local branch and an invalid checkout binding', async t => {
  const { dir, repo, rec, author, branch, base, inspect, align } = await fixture(t); const first = await inspect()
  git(author, 'switch', 'main'); put(author, 'next', 'base change'); git(author, 'add', 'next'); git(author, 'commit', '-m', 'base moved'); git(author, 'push', 'origin', 'main')
  await denied(() => align(first), 'REMOTE_CANDIDATE_CHANGED'); const second = await inspect()
  git(author, 'switch', branch); put(author, 'second', 'fix change'); git(author, 'add', 'second'); git(author, 'commit', '-m', 'fix moved'); git(author, 'push', 'origin', branch)
  await denied(() => align(second), 'REMOTE_CANDIDATE_CHANGED'); assert.equal(git(dir, 'rev-parse', 'HEAD'), base)
  put(dir, 'local', 'not shared'); git(dir, 'add', 'local'); git(dir, 'commit', '-m', 'local only'); const local = git(dir, 'rev-parse', 'HEAD')
  const current = await inspect(); await denied(() => align(current), 'REMOTE_WORKTREE_CONFLICT'); assert.equal(git(dir, 'rev-parse', 'HEAD'), local)
  rec.worktree = repo.path; await denied(inspect, 'REMOTE_CANDIDATE_CHANGED'); await denied(() => align(current), 'REMOTE_CANDIDATE_CHANGED')
})

test('a bounded candidate patch is also used for the adopted review despite stale tracking refs', async t => {
  const { dir, engine, repo, rec, author, branch, inspect } = await fixture(t)
  git(author, 'push', 'origin', 'HEAD:main'); put(author, 'lots', 'more content\n'.repeat(20000) + 'patch-end\n'); git(author, 'add', 'lots'); git(author, 'commit', '-m', 'large fix'); git(author, 'push', 'origin', branch)
  const c = await inspect(); assert.equal(c.truncated, true); assert.ok(c.text.length <= 65536); assert.match(c.text, /more content/); assert.doesNotMatch(c.text, /patch-end|remote candidate/)
  // Approval need not align the issue checkout; an adopted review is about committed remote objects.
  rec.review = { ...c, remoteCandidate: true }; const preview = await readReviewDiff(engine, repo, rec)
  assert.notEqual(git(dir, 'rev-parse', 'HEAD'), c.headSha); assert.equal(preview.text, c.text)
})

function metadata(path) {
  return ['index', 'FETCH_HEAD'].map(name => {
    const file = git(path, 'rev-parse', '--path-format=absolute', '--git-path', name)
    try { return readFileSync(file) } catch (err) { if (err.code !== 'ENOENT') throw err; return null }
  })
}

test('preview pins the actual two remote tips without touching checkout indexes, refs, or FETCH_HEAD', async t => {
  const { repo, dir, author, branch, head, base, inspect } = await fixture(t)
  git(author, 'switch', 'main'); put(author, 'base-only', 'not part of the fix\n'); git(author, 'add', 'base-only')
  git(author, 'commit', '-m', 'new base'); git(author, 'push', 'origin', 'main'); const baseSha = git(author, 'rev-parse', 'HEAD')
  put(repo.path, 'story', 'primary draft\n'); git(repo.path, 'add', 'story'); put(dir, 'story', 'private scratch\n')
  const before = () => [git(repo.path, 'show-ref'), ...metadata(repo.path), ...metadata(dir)]
  const snapshot = before(), result = await inspect()
  assert.deepEqual(before(), snapshot); assert.equal(git(dir, 'rev-parse', 'HEAD'), base)
  assert.deepEqual(result, { branch, headSha: head, baseSha, baseBranch: 'main', commitsAhead: 1, truncated: false, text: result.text })
  assert.match(result.text, /\n-before\n\+remote candidate\n/); assert.doesNotMatch(result.text, /private scratch|primary draft|base-only/)
})
