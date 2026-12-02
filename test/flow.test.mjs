import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Chronos } from '../lib/chronos.js'
import { normalizeConfig } from '../lib/config.js'
import { Git } from '../lib/git.js'
import { JobQueue } from '../lib/queue.js'
import { runSession, runTests } from '../lib/session.js'
import { StateStore } from '../lib/state.js'
import { FakeGitHub } from './fixtures/fake-github.mjs'

const FAKE_DSH = fileURLToPath(new URL('./fixtures/fake-dsh.mjs', import.meta.url))
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim()
const quiet = { info() {}, warn() {}, error: (m) => { throw new Error(m) } }

let root, remote, clone, dshLog

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'chronos-flow-'))
  remote = join(root, 'remote.git')
  clone = join(root, 'clone')
  dshLog = join(root, 'dsh.log')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote])
  execFileSync('git', ['clone', '-q', remote, clone])
  writeFileSync(join(clone, 'README'), 'hi\n')
  git(clone, 'add', '.')
  git(clone, 'commit', '-qm', 'init')
  git(clone, 'push', '-q', 'origin', 'HEAD:main')
})

function setup(repoOverrides = {}, globalOverrides = {}, gh = new FakeGitHub()) {
  process.env.FAKE_DSH_LOG = dshLog
  const config = normalizeConfig({
    storageDir: join(root, 'store'),
    dshCommand: FAKE_DSH,
    startFrom: 'all-open',
    ...globalOverrides,
    repos: [{ repo: 'me/proj', path: clone, testCommand: '! grep -q broken fix-*.txt 2>/dev/null', ...repoOverrides }],
  })
  const queue = new JobQueue({ concurrency: config.concurrency, onError: (e) => { throw e } })
  const c = new Chronos({ config, github: gh, git: new Git(), state: new StateStore(config.storageDir), queue, runSession, runTests, logger: quiet, now: () => new Date(gh.clock) })
  return { c, gh, queue, config }
}

async function cycle(c) {
  await c.pollAll()
  await c.queue.onIdle()
}

const remoteHas = (file, ref = 'main') => {
  try { execFileSync('git', ['--git-dir', remote, 'cat-file', '-e', `${ref}:${file}`]); return true } catch { return false }
}
const remoteBranches = () => execFileSync('git', ['--git-dir', remote, 'branch', '--format=%(refname:short)'], { encoding: 'utf8' }).trim().split('\n')

test('trusted author: reproduced + fixed -> merged into main, issue closed, worktree removed', async () => {
  const { c, gh } = setup()
  await c.setupRepo(c.config.repos[0])
  gh.openIssue(1, { title: '[fix] crash on empty input', author: 'me' })
  await cycle(c)
  assert.ok(remoteHas('fix-1.txt'), 'fix pushed to main')
  assert.equal(gh.issues.get(1).state, 'closed')
  assert.deepEqual(gh.labelsOf(1), ['chronos:done'])
  assert.match(gh.botComments(1).at(-1).body, /已合入 `main`/)
  assert.match(gh.botComments(1).at(-1).body, /session-fake/)
  assert.ok(!existsSync(c.state.getIssue('me/proj', 1).worktree))
  assert.ok(!remoteBranches().includes('fix/issue-1'))
  // The session's result file never lands in a commit.
  assert.ok(!remoteHas('.chronos/result.json'))
})

test('other author: fix pushed to branch, waits; untrusted /approve ignored, owner /approve merges', async () => {
  const { c, gh } = setup()
  await c.setupRepo(c.config.repos[0])
  gh.openIssue(2, { title: '[fix] typo', author: 'stranger' })
  await cycle(c)
  assert.ok(!remoteHas('fix-2.txt'))
  assert.ok(remoteHas('fix-2.txt', 'fix/issue-2'))
  assert.deepEqual(gh.labelsOf(2), ['chronos:awaiting-approval'])
  assert.match(gh.botComments(2).at(-1).body, /\/approve/)

  gh.userComment(2, 'stranger', '/approve')
  await cycle(c)
  assert.ok(!remoteHas('fix-2.txt'), 'stranger cannot approve')

  gh.userComment(2, 'me', '/approve')
  await cycle(c)
  assert.ok(remoteHas('fix-2.txt'))
  assert.equal(gh.issues.get(2).state, 'closed')
  assert.deepEqual(gh.labelsOf(2), ['chronos:done'])
})

test('session asks for a decision -> needs-decision, nothing merged; /retry resumes the same session', async () => {
  const { c, gh } = setup()
  await c.setupRepo(c.config.repos[0])
  gh.openIssue(3, { title: '[decide] which format?', author: 'me' })
  await cycle(c)
  assert.ok(!remoteHas('fix-3.txt'))
  assert.deepEqual(gh.labelsOf(3), ['chronos:needs-decision'])
  const body = gh.botComments(3).at(-1).body
  assert.match(body, /方案 A 还是 B/)
  assert.match(body, /fix\/issue-3/)
  const sid = c.state.getIssue('me/proj', 3).sessionId
  assert.match(sid, /^session-fake/)

  gh.userComment(3, 'me', '/retry 用方案 A')
  await cycle(c)
  const last = readFileSync(dshLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1)
  assert.equal(last.args[last.args.indexOf('--session-id') + 1], sid)
})

test('needs-decision with commits can still be approved by the owner', async () => {
  const { c, gh } = setup()
  await c.setupRepo(c.config.repos[0])
  gh.openIssue(4, { title: '[decide] api shape', author: 'me' })
  await cycle(c)
  gh.userComment(4, 'me', '/approve')
  await cycle(c)
  assert.ok(remoteHas('fix-4.txt'))
})

test('no result file or failing tests -> needs-decision with reasons', async () => {
  const { c, gh } = setup()
  await c.setupRepo(c.config.repos[0])
  gh.openIssue(5, { title: '[nothing] vague', author: 'me' })
  gh.openIssue(6, { title: '[breaktests] risky', author: 'me' })
  await cycle(c)
  assert.match(gh.botComments(5).at(-1).body, /session wrote no result file/)
  assert.match(gh.botComments(6).at(-1).body, /插件复跑测试命令失败/)
  assert.ok(!remoteHas('fix-6.txt'))
})

test('startFrom=now ignores issues opened before the first poll; skip label honoured', async () => {
  const { c, gh } = setup({}, { startFrom: 'now' })
  gh.openIssue(7, { title: '[fix] old', author: 'me' })
  gh.tick()
  await c.setupRepo(c.config.repos[0])
  await cycle(c)
  assert.equal(gh.botComments(7).length, 0)
  gh.openIssue(12, { title: '[fix] new but skipped', author: 'me', labels: ['chronos:skip'] })
  await cycle(c)
  assert.equal(gh.botComments(12).length, 0)
  // An explicit /retry from the owner picks up an old issue anyway.
  gh.userComment(7, 'me', '/retry')
  await cycle(c)
  assert.ok(remoteHas('fix-7.txt'))
})

test('pr mode: trusted fix goes through a PR that is merged via the API', async () => {
  const { c, gh } = setup({ mergeMode: 'pr' })
  await c.setupRepo(c.config.repos[0])
  gh.openIssue(8, { title: '[fix] via pr', author: 'me' })
  await cycle(c)
  assert.equal(gh.pulls.length, 1)
  assert.equal(gh.pulls[0].state, 'merged')
  assert.equal(gh.pulls[0].head, 'fix/issue-8')
  assert.match(gh.pulls[0].body, /Closes #8/)
})

test('branch mode: even the owner waits for /approve', async () => {
  const { c, gh } = setup({ mergeMode: 'branch' })
  await c.setupRepo(c.config.repos[0])
  gh.openIssue(9, { title: '[fix] careful repo', author: 'me' })
  await cycle(c)
  assert.deepEqual(gh.labelsOf(9), ['chronos:awaiting-approval'])
  assert.ok(!remoteHas('fix-9.txt'))
})

test('org-owned repo: owner login is not trusted unless listed', async () => {
  const gh = new FakeGitHub({ owner: 'acme', ownerType: 'Organization' })
  const { c } = setup({ trustedAuthors: ['alice'] }, {}, gh)
  await c.setupRepo(c.config.repos[0])
  assert.equal(c.isTrusted(c.config.repos[0], 'acme'), false)
  assert.equal(c.isTrusted(c.config.repos[0], 'Alice'), true)
})

test('main moved meanwhile: fix is rebased, re-tested and pushed', async () => {
  const { c, gh } = setup()
  await c.setupRepo(c.config.repos[0])
  gh.openIssue(10, { title: '[fix] later', author: 'stranger' })
  await cycle(c)
  writeFileSync(join(clone, 'other.txt'), 'x\n')
  git(clone, 'add', '.')
  git(clone, 'commit', '-qm', 'someone else')
  git(clone, 'push', '-q', 'origin', 'HEAD:main')
  gh.userComment(10, 'me', '/approve')
  await cycle(c)
  assert.ok(remoteHas('fix-10.txt'))
  assert.ok(remoteHas('other.txt'))
})

test('restart: an issue left in working is picked up again', async () => {
  const { c, gh, config } = setup()
  await c.setupRepo(c.config.repos[0])
  gh.openIssue(11, { title: '[fix] interrupted', author: 'me' })
  // Simulate a process that died mid-run: the record is still `working`.
  c.state.putIssue('me/proj', 11, { phase: 'working' })
  const queue = new JobQueue({ concurrency: 1 })
  const c2 = new Chronos({ config, github: gh, git: new Git(), state: new StateStore(config.storageDir), queue, runSession, runTests, logger: quiet, now: () => new Date(gh.clock) })
  await c2.start()
  await queue.onIdle()
  c2.stop()
  assert.ok(remoteHas('fix-11.txt'))
})
