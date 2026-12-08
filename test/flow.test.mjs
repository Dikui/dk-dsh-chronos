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
import { preflightCliResume, runSession, runTests } from '../lib/session.js'
import { StateStore } from '../lib/state.js'
import { FakeGitHub } from './fixtures/fake-github.mjs'

const FAKE_DSH = fileURLToPath(new URL('./fixtures/fake-dsh.mjs', import.meta.url))
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim()
const quiet = { info() {}, warn() {}, error: (m) => { throw new Error(m) } }

let root, remote, clone, dshLog

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'chronos-flow-'))
  process.env.DSH_HOME = join(root, 'dsh-home') // keep the per-run CLI profile out of the user's home
  remote = join(root, 'remote.git')
  clone = join(root, 'clone')
  dshLog = join(root, 'dsh.log')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote])
  execFileSync('git', ['clone', '-q', remote, clone])
  git(clone, 'config', 'user.name', 'Chronos Fixture'); git(clone, 'config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(clone, 'README'), 'hi\n')
  git(clone, 'add', '.')
  git(clone, 'commit', '-qm', 'init')
  git(clone, 'push', '-q', 'origin', 'HEAD:main')
})

function setup(repoOverrides = {}, globalOverrides = {}, gh = new FakeGitHub()) {
  // Fake GitHub names this fixture's bare repo as its canonical clone URL.
  gh.getRepo = async () => ({ owner: gh.owner, clone_url: remote })
  const addComment = gh.addComment.bind(gh)
  gh.addComment = async (...args) => { await addComment(...args); return gh.comments.at(-1) }
  // Model GitHub's PR detail and merge response, including its SHA precondition.
  gh.getPull = async (repo, n) => {
    const p = gh.pulls.find(p => p.number === n)
    return { ...p, merged: p.state === 'merged', merge_commit_sha: p.mergeSha,
      head: { ref: p.head, sha: git(remote, 'rev-parse', p.head), repo: { full_name: repo } },
      base: { ref: p.base, repo: { full_name: repo } } }
  }
  gh.mergePull = async (repo, n, sha) => {
    const p = gh.pulls.find(p => p.number === n)
    assert.equal((await gh.getPull(repo, n)).head.sha, sha)
    p.state = 'merged'; p.mergeSha = 'b'.repeat(40)
    return { merged: true, sha: p.mergeSha }
  }
  process.env.FAKE_DSH_LOG = dshLog
  const config = normalizeConfig({
    storageDir: join(root, 'store'),
    dshCommand: FAKE_DSH,
    startFrom: 'all-open',
    ...globalOverrides,
    repos: [{ repo: 'me/proj', path: clone, modelSelection: { provider: 'fixture', model: 'fixture-chat' }, testCommand: '! grep -q broken fix-*.txt 2>/dev/null', ...repoOverrides }],
  })
  config.executionMode = 'legacy'
  const queue = new JobQueue({ concurrency: config.concurrency, onError: (e) => { throw e } })
  const query = { observeSession: id => {
    const row = readFileSync(dshLog, 'utf8').trim().split('\n').map(line => JSON.parse(line)).find(row => row.sessionId === id)
    assert.ok(row, 'opening record from a previous CLI fixture run')
    return { source: 'prepared', header: { id, cwd: row.cwd }, events: [], [Symbol.dispose]() {} }
  } }
  const c = new Chronos({ config, github: gh, git: new Git(), state: new StateStore(config.storageDir), queue,
    runSession: opts => runSession({ ...opts, preflightResume: (id, cwd) => preflightCliResume(query, id, cwd) }), runTests, logger: quiet, now: () => new Date(gh.clock) })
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

// Chronos #1 [medium/regression]: fake CLI boundary, real worktree and trusted retry.
test('initial dispatch and retry bind the repository selection and record only backend-confirmed models', async () => {
  const selected = { provider: 'fixture', model: 'first-chat', reasoningEffort: 'high' }
  const { c, gh, config } = setup({ modelSelection: selected })
  c.logger = { ...quiet, error() {} }
  const calls = []
  c.runSession = async opts => {
    calls.push({ selection: opts.modelSelection, sessionId: opts.sessionId })
    if (calls.length === 1) { opts.onModelConfirmed(opts.modelSelection); opts.onSessionId('session-fixture') }
    throw new Error('private transport details')
  }
  gh.openIssue(11, { title: 'check parsing', author: 'me' })
  await cycle(c)
  const first = c.state.getIssue('me/proj', 11)
  assert.deepEqual(calls, [{ selection: selected, sessionId: '' }]); assert.deepEqual(first.requestedModel, selected); assert.deepEqual(first.confirmedModel, selected)
  const next = { provider: 'other-fixture', model: 'second-chat' }
  config.repos[0].modelSelection = next
  gh.userComment(11, 'me', '/retry use updated selection'); await cycle(c)
  const second = c.state.getIssue('me/proj', 11)
  assert.deepEqual(calls[1], { selection: next, sessionId: 'session-fixture' }); assert.deepEqual(second.requestedModel, next); assert.equal(second.confirmedModel, null)
  assert.doesNotMatch(gh.botComments(11).at(-1).body, /private transport/)
})

test('trusted author: reproduced + fixed -> merged into main, issue closed, worktree removed', async () => {
  const { c, gh } = setup()
  await c.setupRepo(c.config.repos[0])
  gh.openIssue(1, { title: '[fix] crash on empty input', author: 'me' })
  await cycle(c)
  const rec = c.state.getIssue('me/proj', 1)
  assert.equal(rec.mergeReceipt?.sha, git(remote, 'rev-parse', 'main'), 'receipt names the observed remote commit')
  assert.equal(rec.mergeReceipt.headSha, rec.review.headSha)
  assert.equal(rec.mergeReceipt.trigger, 'auto')
  assert.equal(rec.mergeReceipt.source, 'policy')
  assert.equal(rec.mergeReceipt.method, 'direct')
  assert.ok(remoteHas('fix-1.txt'), 'fix pushed to main')
  assert.equal(gh.issues.get(1).state, 'closed')
  assert.deepEqual(gh.labelsOf(1), ['chronos:done'])
  assert.match(gh.botComments(1).at(-1).body, /已合入 `main`/)
  assert.ok(gh.botComments(1).at(-1).body.includes(rec.sessionId))
  assert.ok(!existsSync(c.state.getIssue('me/proj', 1).worktree))
  assert.ok(!remoteBranches().includes('fix/issue-1'))
  // The session's result file never lands in a commit.
  assert.ok(!remoteHas('.chronos/result.json'))
})

// Plan 4 [medium/spec]: only the plugin's own verification is review evidence.
test('review evidence pins one attempt and distinguishes not-run from passed', async () => {
  const { c, gh } = setup({ testCommand: '' })
  gh.openIssue(14, { title: '[fix] report', author: 'stranger' })
  await cycle(c)
  const { review, revision, attempt } = c.state.getIssue('me/proj', 14)
  assert.equal(attempt, 1)
  assert.ok(revision)
  assert.equal(review.headSha, git(clone, 'ls-remote', 'origin', 'refs/heads/fix/issue-14').split('\t')[0])
  assert.equal(review.baseBranch, 'main')
  assert.equal(review.verification.status, 'not-run')
  assert.equal(review.commitsAhead, 1)
})

// Plan 4: clients cannot choose the checkout/ref, or retry a different proposal.
test('[medium/spec] review action rejects a displaced worktree and stale revisions without changing the target', async () => {
  const { c, gh, config } = setup()
  gh.openIssue(15, { title: '[fix] pending', author: 'stranger' })
  await cycle(c)
  const { revision, worktree } = c.state.getIssue('me/proj', 15)
  const input = { action: 'approve', number: 15, revision }
  const repo = config.repos[0]
  await assert.rejects(c.reviewAction(repo, { ...input, revision: 'stale' }, 'local'), { status: 409 })
  git(worktree, 'switch', '-qc', 'other')
  await assert.rejects(c.reviewAction(repo, input, 'local'), { status: 409 })
  await assert.rejects(c.reviewAction(repo, { ...input, action: 'retry' }, 'local'), { status: 409 })
  assert.equal(c.state.getIssue('me/proj', 15).phase, 'awaiting-approval')
  assert.equal(remoteBranches().includes('other'), false)
  assert.ok(!remoteHas('fix-15.txt'))
})

// Local-owner review [medium/regression]: the forge supplies issue data, not approval authority.
test('GitHub comments cannot land a pending CLI fix, even from a trusted author', async () => {
  const { c, gh } = setup({ trustedAuthors: ['maintainer', 'local'] }, { approveCommand: '/ship' })
  await c.setupRepo(c.config.repos[0])
  gh.openIssue(2, { title: '[fix] typo', author: 'stranger' })
  await cycle(c)
  assert.ok(!remoteHas('fix-2.txt'))
  assert.ok(remoteHas('fix-2.txt', 'fix/issue-2'))
  assert.deepEqual(gh.labelsOf(2), ['chronos:awaiting-approval'])
  const first = c.state.getIssue('me/proj', 2)
  for (const [login, body] of [['stranger','/ship'], ['me','/approve'], ['maintainer','/ship'], ['local','/retry please merge'], ['me','I approve this change']]) {
    gh.userComment(2, login, body)
    await cycle(c)
    assert.deepEqual(c.state.getIssue('me/proj', 2), first)
  }
  assert.ok(!remoteHas('fix-2.txt')); assert.equal(gh.issues.get(2).state, 'open')
  const guidance = gh.botComments(2).at(-1).body
  assert.match(guidance, /本机/); assert.doesNotMatch(guidance, /\/approve|\/ship|\/retry/)
  await c.reviewAction(c.config.repos[0], {action:'approve', number:2, revision:first.revision}, 'local')
  assert.equal(c.state.getIssue('me/proj', 2).mergeReceipt.source, 'gui')
})

test('a product decision ignores GitHub feedback until the local owner resumes the same CLI session', async () => {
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
  assert.match(sid, /^session-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)

  const run = c.runSession
  let resumedPhase, resumedLabels
  c.runSession = opts => { resumedPhase = c.state.getIssue('me/proj', 3).phase; resumedLabels = gh.labelsOf(3); return run(opts) }
  const {revision} = c.state.getIssue('me/proj', 3)
  gh.userComment(3, 'me', '/retry 用方案 B'); gh.userComment(3, 'me', '直接合入')
  await cycle(c)
  assert.equal(c.state.getIssue('me/proj', 3).revision, revision); assert.equal(resumedPhase, undefined)
  await c.reviewAction(c.config.repos[0], {action:'retry', number:3, revision, note:'用方案 A'}, 'local')
  await c.queue.onIdle()
  assert.equal(resumedPhase, 'working'); assert.deepEqual(resumedLabels, ['chronos:working'])
  const last = readFileSync(dshLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1)
  assert.equal(last.args[last.args.indexOf('--session-id') + 1], sid)
  const next = c.state.getIssue('me/proj', 3)
  assert.equal(next.exitCode, 0, 'retry completed the second turn')
  assert.equal(next.retryNote, '用方案 A')
  assert.match(git(remote, 'show', 'fix/issue-3:fix-3.txt'), /用方案 A/)
  assert.equal(next.review.publishedSha, git(remote, 'rev-parse', 'fix/issue-3'))
  assert.equal(next.result.summary, 'analysis for #3')
})

test('needs-decision with commits can still be approved by the owner', async () => {
  const { c, gh } = setup()
  await c.setupRepo(c.config.repos[0])
  gh.openIssue(4, { title: '[decide] api shape', author: 'me' })
  await cycle(c)
  await c.reviewAction(c.config.repos[0], {action:'approve', number:4, revision:c.state.getIssue('me/proj', 4).revision}, 'local')
  assert.ok(remoteHas('fix-4.txt'))
})

test('no result file or failing tests -> needs-decision with reasons', async () => {
  const { c, gh } = setup()
  await c.setupRepo(c.config.repos[0])
  gh.openIssue(5, { title: '[nothing] vague', author: 'me' })
  gh.openIssue(6, { title: '[breaktests] risky', author: 'me' })
  await cycle(c)
  const rec = c.state.getIssue('me/proj', 5)
  await assert.rejects(c.reviewAction(c.config.repos[0], { action: 'approve', number: 5, revision: rec.revision }, 'local'), { status: 409 })
  assert.equal(rec.review.verification.status, 'not-run')
  assert.equal(c.state.getIssue('me/proj', 6).review.verification.status, 'failed')
  assert.match(gh.botComments(5).at(-1).body, /session wrote no result file/)
  assert.match(gh.botComments(6).at(-1).body, /插件复跑测试命令失败/)
  assert.equal(c.state.getIssue('me/proj', 6).attentionKind, 'blocked')
  assert.doesNotMatch(gh.botComments(6).at(-1).body, /\/approve/)
  gh.userComment(6, 'me', '/approve'); await cycle(c)
  assert.ok(!remoteHas('fix-6.txt'), 'even the owner cannot approve a failed test into the base')
})

test('startFrom=now ignores issues opened before the first poll; skip label honoured', async () => {
  const { c, gh } = setup({}, { startFrom: 'now' })
  gh.openIssue(7, { title: '[fix] old', author: 'me' })
  gh.openIssue(17, { title: '[fix] also old', author: 'me' })
  gh.tick()
  await c.setupRepo(c.config.repos[0])
  await cycle(c)
  assert.equal(gh.botComments(7).length, 0)
  gh.openIssue(12, { title: '[fix] new but skipped', author: 'me', labels: ['chronos:skip'] })
  await cycle(c)
  assert.equal(gh.botComments(12).length, 0)
  // An explicit /retry from the owner picks up an old issue anyway.
  gh.userComment(7, 'me', '/retry')
  gh.userComment(17, 'me', '/retry implement option A')
  await cycle(c)
  for (const n of [7,17]) {
    assert.equal(c.state.getIssue('me/proj', n).phase, 'awaiting-approval', 'admission is not an approval')
    assert.ok(!remoteHas(`fix-${n}.txt`))
  }
})

test('pr mode: trusted fix goes through a PR that is merged via the API', async () => {
  const { c, gh } = setup({ mergeMode: 'pr' })
  await c.setupRepo(c.config.repos[0])
  gh.openIssue(8, { title: '[fix] via pr', author: 'me' })
  await cycle(c)
  assert.equal(gh.pulls.length, 1)
  assert.equal(gh.pulls[0].state, 'merged')
  assert.equal(gh.pulls[0].head, 'fix/issue-8')
  assert.match(gh.pulls[0].body, /#8\b/)
  assert.doesNotMatch(`${gh.pulls[0].title}\n${gh.pulls[0].body}`, /\b(?:close[ds]?|fix(?:es|ed)?|resolve[ds]?)\s+#/i)
})

// Plan 5: a 2xx response is not itself evidence of a merge.
test('[medium/spec] merged:false never closes an issue or records a successful merge', async () => {
  const { c, gh, config } = setup({ mergeMode: 'pr' })
  gh.openIssue(16, { title: '[fix] refused', author: 'stranger' })
  await cycle(c)
  gh.mergePull = async () => ({ merged: false, sha: 'b'.repeat(40) })
  const rec = c.state.getIssue('me/proj', 16)
  await assert.rejects(c.reviewAction(config.repos[0], { action: 'approve', revision: rec.revision, number: 16 }, 'local'), { status: 409 })
  assert.equal(gh.issues.get(16).state, 'open')
  assert.equal(c.state.getIssue('me/proj', 16).mergeReceipt, undefined)
})

// Plan 5 [medium/regression]: durable intent survives loss of the success response.
for (const mode of ['direct', 'pr']) test(`restart reconciles ${mode} without repeating remote merge`, async () => {
  const { c, gh, config } = setup({ mergeMode: mode })
  const repo = config.repos[0], n = 19
  gh.openIssue(n, { title: '[fix] lost acknowledgment', author: 'stranger' })
  await cycle(c)
  let sideEffects = 0
  const loseResponse = (obj, method) => {
    const original = obj[method].bind(obj)
    obj[method] = async (...args) => {
      assert.ok(new StateStore(config.storageDir).getIssue(repo.repo, n).mergeIntent)
      await original(...args); sideEffects++; throw new Error('connection lost after write')
    }
  }
  if (mode === 'direct') loseResponse(c.git, 'pushToBase')
  else loseResponse(gh, 'mergePull')
  const { revision, review } = c.state.getIssue(repo.repo, n)
  await assert.rejects(c.reviewAction(repo, { action: 'approve', number: n, revision }, 'local'))
  await c.stop()
  const restarted = new Chronos({ ...c, state: new StateStore(config.storageDir), queue: new JobQueue() })
  await restarted.start(); await restarted.queue.onIdle(); await restarted.stop()
  assert.equal(sideEffects, 1)
  const rec = restarted.state.getIssue(repo.repo, n)
  assert.equal(rec.phase, 'done')
  assert.equal(rec.mergeReceipt.trigger, 'manual')
  assert.equal(rec.mergeReceipt.headSha, review.headSha)
  assert.equal(rec.mergeReceipt.sha, mode === 'direct' ? git(remote, 'rev-parse', 'main') : 'b'.repeat(40))
  assert.equal(gh.issues.get(n).state, 'closed')
  assert.equal(sideEffects, 1)
})

test('branch mode: even the owner waits for a local review', async () => {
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
  await c.reviewAction(c.config.repos[0], {action:'approve', number:10, revision:c.state.getIssue('me/proj', 10).revision}, 'local')
  assert.ok(remoteHas('fix-10.txt'))
  assert.ok(remoteHas('other.txt'))
  const { review, mergeReceipt } = c.state.getIssue('me/proj', 10)
  assert.notEqual(mergeReceipt.sha, review.headSha)
  assert.equal(mergeReceipt.verification.headSha, mergeReceipt.sha)
  assert.equal(mergeReceipt.verification.status, 'passed')
})

// Plan 4/5 [medium/spec]: preparing a different base must not move the review branch.
test('rebased candidate failing verification preserves the reviewed head for retry', async () => {
  const { c, gh, config } = setup({ testCommand: 'test ! -e incompatible' })
  const repo = config.repos[0], n = 20
  gh.openIssue(n, { title: '[fix] changing base', author: 'stranger' })
  await cycle(c)
  const { revision, worktree, review } = c.state.getIssue(repo.repo, n)
  writeFileSync(join(clone, 'incompatible'), '\n')
  git(clone, 'add', 'incompatible'); git(clone, 'commit', '-qm', 'base advanced'); git(clone, 'push', '-q', 'origin', 'HEAD:main')
  await assert.rejects(c.reviewAction(repo, { action: 'approve', number: n, revision }, 'local'), { status: 409 })
  assert.equal(git(worktree, 'rev-parse', 'HEAD'), review.headSha)
  assert.equal(c.state.getIssue(repo.repo, n).mergeReceipt, undefined)
  await c.queue.onIdle()
  const fresh = c.state.getIssue(repo.repo, n)
  assert.equal(fresh.mergeVerification.status, 'failed'); assert.notEqual(fresh.mergeVerification.headSha, review.headSha)
  assert.deepEqual(await c.reviewAction(repo, { action: 'retry', number: n, revision: fresh.revision, note: 'adjust test' }, 'local'), { ok: true, action: 'retry', number: n })
  await c.queue.onIdle()
  assert.equal(c.state.getIssue(repo.repo, n).attempt, 2)
})

// Plan 4: a command is for the proposal on screen when the maintainer made it.
test('old GitHub review comments cannot approve an attempt prepared after they were written', async () => {
  const { c, gh, config } = setup()
  const repo = config.repos[0], n = 23
  gh.openIssue(n, { title: '[fix] outdated command', author: 'stranger' })
  await cycle(c)
  gh.userComment(n, 'me', '/approve')
  gh.tick()
  const rec = c.state.getIssue(repo.repo, n)
  await c.reviewAction(repo, { action: 'retry', number: n, revision: rec.revision }, 'local')
  await c.queue.onIdle()
  await cycle(c)
  assert.equal(c.state.getIssue(repo.repo, n).mergeReceipt, undefined)
  assert.equal(gh.issues.get(n).state, 'open')
})

// Local review migration: an old phase proves neither a merge nor authority to start again.
test('pre-revision CLI reviews cannot be reopened or adopted through GitHub', async () => {
  const { c, gh, config } = setup()
  gh.openIssue(24, { title: '[fix] pending', author: 'stranger' })
  await cycle(c)
  const { worktree, branch } = c.state.getIssue('me/proj', 24)
  const legacy = new StateStore(join(root, 'legacy'))
  legacy.putIssue('me/proj', 24, { phase: 'awaiting-approval', worktree, branch, sessionId: 'old-unbound' })
  legacy.putIssue('me/proj', 25, { phase: 'done' })
  legacy.setCursor('me/proj', { startedAt: '2025-01-01', commentsSince: '2025-01-01' })
  c.state = legacy
  gh.userComment(24, 'me', '/approve')
  await cycle(c)
  assert.equal(gh.issues.get(24).state, 'open')
  gh.userComment(24, 'me', '/retry reconsider')
  await cycle(c)
  const rec = legacy.getIssue(config.repos[0].repo, 24)
  assert.equal(rec.phase, 'awaiting-approval'); assert.equal(rec.sessionId, 'old-unbound')
  assert.equal(rec.revision, undefined); assert.equal(rec.retryNote, undefined)
  assert.equal(legacy.getIssue('me/proj', 25).mergeReceipt, undefined)
})

test('an externally closed issue discards its checkout without becoming a merge', async () => {
  const { c, gh } = setup(), number = 30
  gh.openIssue(number, { title: '[fix] proposed', author: 'contributor' }); await cycle(c)
  assert.equal(c.state.getIssue('me/proj', number).phase, 'awaiting-approval')
  await gh.closeIssue('me/proj', number); gh.issues.get(number).updated_at = gh.tick()
  await cycle(c)
  const closed = c.state.getIssue('me/proj', number)
  assert.equal(closed.phase, 'done'); assert.equal(closed.mergeReceipt, undefined)
  assert.ok(!existsSync(closed.worktree), 'external close discards the clean checkout')
  assert.equal(git(clone, 'rev-parse', `refs/heads/${closed.branch}`), closed.review.headSha, 'the proposed commits stay recoverable')
})

test('target edits, dirty tree and displaced published ref cannot be approved', async () => {
  const { c, gh, config } = setup(), repo = config.repos[0]
  gh.openIssue(26, { title: '[fix] pending', author: 'stranger' })
  await cycle(c)
  const rec = c.state.getIssue(repo.repo, 26), original = git(remote, 'rev-parse', 'main')
  const approve = override => c.reviewAction({ ...repo, ...override }, { action: 'approve', number: 26, revision: c.state.getIssue(repo.repo, 26).revision }, 'local')
  await assert.rejects(approve({ baseBranch: 'other-base' }), { status: 409 })
  await c.queue.onIdle()
  await assert.rejects(approve({ path: rec.worktree }), { status: 409 })
  await c.queue.onIdle()
  writeFileSync(join(rec.worktree, 'valuable.txt'), 'do not discard')
  await assert.rejects(approve({}), { status: 409 }); await c.queue.onIdle()
  assert.equal(readFileSync(join(rec.worktree, 'valuable.txt'), 'utf8'), 'do not discard')
  git(remote, 'update-ref', 'refs/heads/fix/issue-26', original, rec.review.headSha)
  await assert.rejects(approve({}), { status: 409 })
  assert.equal(git(remote, 'rev-parse', 'main'), original)
})

test('double click cannot land twice; comment failure after merge leaves a durable receipt', async () => {
  const { c, gh, config } = setup(), repo = config.repos[0]
  gh.openIssue(27, { title: '[fix] double', author: 'stranger' }); await cycle(c)
  const { revision } = c.state.getIssue(repo.repo, 27), input = { action: 'approve', number: 27, revision }
  const addComment = gh.addComment.bind(gh)
  gh.addComment = async (...args) => {
    assert.ok(new StateStore(config.storageDir).getIssue(repo.repo, 27).mergeReceipt)
    await addComment(...args); throw new Error('success acknowledgment lost')
  }
  const outcomes = await Promise.allSettled([c.reviewAction(repo, input, 'local'), c.reviewAction(repo, input, 'local')])
  assert.deepEqual(outcomes.map(r => r.status), ['fulfilled', 'rejected'])
  assert.equal(outcomes[1].reason.status, 409)
  await c.stop()
  const restarted = new Chronos({ ...c, state: new StateStore(config.storageDir), queue: new JobQueue() })
  await restarted.start(); await restarted.queue.onIdle(); await restarted.stop()
  const rec = restarted.state.getIssue(repo.repo, 27)
  assert.equal(rec.mergeReceipt.actor, 'local')
  assert.equal(rec.mergeReceipt.source, 'gui')
  assert.equal(rec.finishPending, false)
  assert.equal(gh.botComments(27).filter(comment => comment.body.includes('chronos-merged:')).length, 1)
})

test('unverified direct push cannot mark done, retry or repeat push on restart', async () => {
  const { c, gh, config } = setup(), repo = config.repos[0]
  gh.openIssue(28, { title: '[fix] unverifiable', author: 'me' })
  let pushes = 0
  c.git.pushToBase = async () => { pushes++; return { ok: true } }
  await cycle(c)
  const rec = c.state.getIssue(repo.repo, 28)
  assert.equal(rec.phase, 'needs-decision'); assert.ok(rec.mergeIntent); assert.equal(rec.mergeReceipt, undefined)
  await c.stop()
  const restarted = new Chronos({ ...c, state: new StateStore(config.storageDir), queue: new JobQueue() })
  await restarted.start(); await restarted.queue.onIdle()
  await assert.rejects(restarted.reviewAction(repo, { number: 28, revision: rec.revision, action: 'retry' }, 'local'), { status: 409 })
  await restarted.stop()
  assert.equal(pushes, 1)
  assert.equal(gh.issues.get(28).state, 'open')
  assert.ok(!remoteHas('fix-28.txt'))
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
