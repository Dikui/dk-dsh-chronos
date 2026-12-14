import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Chronos } from '../lib/chronos.js'
import { normalizeConfig } from '../lib/config.js'
import { functionalChange } from '../lib/functional-change.js'
import { Git } from '../lib/git.js'
import { JobQueue } from '../lib/queue.js'
import { StateStore } from '../lib/state.js'
import { FakeGitHub } from './fixtures/fake-github.mjs'

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const shaA = 'a'.repeat(40), shaB = 'b'.repeat(40)
const number = 9

// Real linked worktree and private bare remote; controllable CLI and REST observations.
function fixture(t, mergeMode = 'direct', isSessionWorking) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-recovery-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bare = join(root, 'fixture.git'), path = join(root, 'repo')
  git(root, 'init', '--bare', '-b', 'main', bare); git(root, 'clone', bare, path)
  git(path, 'commit', '--allow-empty', '-qm', 'base'); git(path, 'push', 'origin', 'HEAD:main')
  const config = normalizeConfig({ startFrom: 'all-open', storageDir: join(root, 'store'), repos: [{ repo: 'me/proj', path, mergeMode, closeOnMerge: false, modelSelection: { provider: 'fixture', model: 'fixture-chat' } }] })
  config.executionMode = 'legacy'
  const repo = config.repos[0], gh = new FakeGitHub(), stats = { runs: 0, merges: 0 }
  gh.getRepo = async () => ({ owner: gh.owner, clone_url: bare })
  gh.getPull = async (_, n) => {
    const p = gh.pulls.find(p => p.number === n)
    return { number: n, html_url: p.html_url, state: p.state, merged: p.state === 'closed', merge_commit_sha: p.sha,
      base: { repo: { full_name: repo.repo }, ref: p.base }, head: { repo: { full_name: repo.repo }, ref: p.head, sha: git(bare, 'rev-parse', p.head) } }
  }
  gh.mergePull = async (_, n, head) => {
    const pr = gh.pulls.find(p => p.number === n); assert.equal(head, git(bare, 'rev-parse', pr.head)); stats.merges++
    Object.assign(pr, { state: 'closed', sha: shaA }); return { merged: true, sha: shaA }
  }
  gh.openIssue(number, { title: 'report', author: 'reporter' })
  const verdict = { classification: 'bug', reproduced: true, testsPassed: true, fixed: true, publicApiChanged: false, needsDecision: false, summary: 'Closes #777' }
  const make = (state = new StateStore(config.storageDir)) => new Chronos({ config, state, github: gh, isSessionWorking, git: new Git(), queue: new JobQueue(), logger: { info() {}, warn() {}, error() {} }, now: () => new Date(gh.clock), runSession: async ({ cwd }) => {
    const i = ++stats.runs
    writeFileSync(join(cwd, 'change'), `${i}`); git(cwd, 'add', 'change'); git(cwd, 'commit', '-qm', 'issue fix')
    mkdirSync(join(cwd, '.chronos'), { recursive: true }); writeFileSync(join(cwd, '.chronos/result.json'), JSON.stringify(verdict))
    return { code: 0, sessionId: 'fixture-session' }
  } })
  const engine = make()
  const rec = (e = engine) => e.state.getIssue(repo.repo, number)
  const action = (name, e = engine) => e.reviewAction(repo, { number, action: name, revision: rec(e).revision }, 'local')
  const cycle = async (e = engine) => { await e.pollAll(); await e.queue.onIdle() }
  return { root, bare, path, gh, repo, config, stats, engine, make, rec, action, cycle, verdict }
}

test('feedback on a trusted feature goes through the worker and requires separate approval of its revision', async t => {
  const { engine, repo, gh, bare, verdict, rec, action, cycle } = fixture(t)
  repo.trustedAuthors.push('reporter')
  const base = git(bare, 'rev-parse', 'main')
  const change = {before:'旧版列表只能按日期排序。', after:'现在可以按名称排序。'}
  Object.assign(verdict, { classification: 'feature', publicApiChanged: true, reproduced: false, needsDecision: true, decisionReason: '保留旧接口吗？', functionalChange:{...change, approve:true, reason:'自动放行'} })
  await cycle()
  assert.equal(rec().phase, 'needs-decision')
  const first = rec(), note = '保留旧接口，并加回归测试。'
  assert.deepEqual(first.review.functionalChange, {revision:first.revision,headSha:first.review.headSha,...change})
  assert.deepEqual(functionalChange(first), change)
  const run = engine.runSession
  engine.runSession = async opts => {
    assert.equal(opts.sessionId, first.sessionId); assert.equal(opts.cwd, first.worktree)
    assert.match(opts.prompt, /按已受理的修改意见/); assert.ok(opts.prompt.includes(note))
    Object.assign(verdict, { needsDecision: false, decisionReason: '' }); return run(opts)
  }
  assert.deepEqual(await engine.reviewAction(repo, { number, action: 'retry', revision: first.revision, note }, 'local'), { ok: true, action: 'retry', number })
  await engine.queue.onIdle()
  const proposal = rec()
  assert.equal(proposal.phase, 'awaiting-approval'); assert.equal(proposal.review.verification.status, 'not-run')
  assert.notEqual(proposal.revision, first.revision); assert.equal(git(bare, 'rev-parse', 'fix/issue-9'), proposal.review.headSha)
  assert.equal(git(bare, 'rev-parse', 'main'), base); assert.equal(gh.issues.get(number).state, 'open'); assert.ok(!proposal.mergeReceipt)
  await assert.rejects(engine.reviewAction(repo, { number, action: 'approve', revision: first.revision }, 'local'), { status: 409 })
  await engine.queue.onIdle(); await action('approve')
  assert.equal(rec().mergeReceipt.trigger, 'manual'); assert.equal(rec().mergeReceipt.headSha, proposal.review.headSha)
})

test('a test command leaving the revision dirty cannot produce a ready proposal', async t => {
  const { engine, repo, rec, action, cycle } = fixture(t); await cycle()
  repo.testCommand = 'fixture verification'
  engine.runTests = async ({ cwd }) => { writeFileSync(join(cwd, 'new-untracked'), 'local change'); return { ok: true } }
  await action('retry'); await engine.queue.onIdle()
  assert.equal(rec().phase, 'needs-decision'); assert.match(rec().reasons.join(' '), /工作区有未提交的改动/)
})

for (const mismatch of ['merge SHA', 'target branch', 'merged flag']) test(`PR receipt requires final ${mismatch} evidence; restart never submits again`, async t => {
  const { gh, rec, stats, action, cycle, repo, engine, make } = fixture(t, 'pr')
  await cycle()
  const read = gh.getPull
  gh.getPull = async (...args) => {
    const pr = await read(...args)
    if (stats.merges) {
      if (mismatch === 'merge SHA') pr.merge_commit_sha = shaB
      if (mismatch === 'target branch') pr.base.ref = 'other'
      if (mismatch === 'merged flag') pr.merged = false
    }
    return pr
  }
  await assert.rejects(action('approve'), { status: 409 }); assert.equal(stats.merges, 1)
  assert.equal(rec().mergeReceipt, undefined); assert.equal(rec().mergeIntent.responseSha, shaA)
  await engine.stop(); const restarted = make(); await restarted.start(); await restarted.queue.onIdle()
  assert.equal(rec(restarted).phase, 'needs-decision'); assert.equal(rec(restarted).mergeReceipt, undefined); assert.equal(stats.merges, 1)
  gh.getPull = read; await restarted.reconcile(repo, number); await restarted.stop()
  assert.equal(rec(restarted).mergeReceipt.sha, shaA); assert.equal(stats.merges, 1)
})

test('PR body never requests early GitHub issue closure; recheck retargeting immediately before PUT', async t => {
  const { gh, engine, stats, rec, action, cycle } = fixture(t, 'pr'); await cycle()
  assert.equal(gh.pulls[0].title, 'Chronos: changes for issue #9')
  assert.match(gh.pulls[0].body, /#9\b/); assert.doesNotMatch(gh.pulls[0].body, /closes\s+#/i)
  const remoteBase = engine.git.remoteBase.bind(engine.git)
  engine.git.remoteBase = async (...args) => { const base = await remoteBase(...args); gh.pulls[0].base = 'other'; return base }
  await assert.rejects(action('approve'), { status: 409 }); assert.equal(stats.merges, 0); assert.ok(!rec().mergeIntent)
  assert.match(rec().reviewFailure, /PR repository, base/)
})

for (const displaced of [false, true]) test(`restart during CLI retry ${displaced ? 'rejects a displaced' : 'preserves the prior'} publication anchor`, async t => {
  const { root, bare, path, engine, repo, rec, config, make, stats, action, cycle } = fixture(t); await cycle()
  // Trusting the author now must not turn the accepted retry into approval on restart.
  repo.trustedAuthors.push('reporter')
  const anchor = rec().review.headSha, snapshot = join(root, 'checkpoint'); mkdirSync(snapshot)
  // Capture the actual persisted working record before any new review exists.
  engine.runSession = async () => { copyFileSync(engine.state.path, join(snapshot, 'state.json')); throw new Error('fixture CLI halted') }
  await action('retry'); await engine.queue.onIdle(); await engine.stop()
  assert.equal(new StateStore(snapshot).getIssue(config.repos[0].repo, number).review, null)
  const other = git(path, 'rev-parse', 'main'); if (displaced) git(bare, 'update-ref', 'refs/heads/fix/issue-9', other, anchor)
  const restarted = make(new StateStore(snapshot)); await restarted.start(); await restarted.queue.onIdle(); await restarted.stop()
  if (displaced) {
    assert.equal(stats.runs, 1, 'do not resume the CLI against displaced evidence'); assert.equal(rec(restarted).phase, 'failed'); assert.equal(git(bare, 'rev-parse', 'fix/issue-9'), other)
  } else {
    assert.equal(rec(restarted).phase, 'awaiting-approval'); assert.notEqual(rec(restarted).review.headSha, anchor); assert.equal(git(bare, 'rev-parse', 'fix/issue-9'), rec(restarted).review.headSha)
  }
})

test('an interrupted pre-anchor attempt cannot adopt an already published branch without evidence', async t => {
  const { engine, rec, repo, stats, make, cycle } = fixture(t); await cycle(); await engine.stop()
  engine.state.putIssue(repo.repo, number, { phase: 'working', review: null, publishedSha: null })
  const restarted = make(); await restarted.start(); await restarted.queue.onIdle(); await restarted.stop()
  assert.equal(stats.runs, 1); assert.equal(rec(restarted).phase, 'failed'); assert.ok(!rec(restarted).mergeReceipt)
})

test('GitHub retry cannot bind a workspace after the first target check failed', async t => {
  const { gh, engine, bare, repo, rec, stats, cycle } = fixture(t)
  gh.getRepo = async () => ({ owner: gh.owner, clone_url: '/fixture-wrong-remote' }); await cycle()
  assert.equal(rec().phase, 'failed'); assert.ok(!rec().reviewTarget); assert.equal(stats.runs, 0)
  gh.getRepo = async () => ({ owner: gh.owner, clone_url: bare }); await engine.setupRepo(repo)
  gh.userComment(number, 'reporter', '/retry'); await cycle(); assert.equal(stats.runs, 0)
  gh.userComment(number, 'me', '/retry after setup'); await cycle(); assert.equal(rec().phase, 'failed'); assert.equal(stats.runs, 0)
})

test('review commands cannot retry or merge an issue while its original desktop session is working', async t => {
  let working = false
  const { gh, rec, stats, cycle, action } = fixture(t, 'branch', () => working); await cycle()
  const revision = rec().revision; working = true
  for (const cmd of ['retry', 'approve']) {
    gh.userComment(number, 'me', `/${cmd}`); await cycle()
    assert.equal(rec().revision, revision); assert.equal(rec().phase, 'awaiting-approval'); assert.equal(stats.runs, 1)
    await assert.rejects(action(cmd), { status: 409 })
  }
  working = false; await action('retry'); await cycle(); assert.equal(stats.runs, 2)
})

test('a closed issue is retired without inventing a merge receipt', async t => {
  const { gh, action, rec, cycle } = fixture(t); await cycle()
  gh.issues.get(number).state = 'closed'
  await assert.rejects(action('approve'), { status: 409 }); assert.equal(rec().phase, 'done'); assert.ok(!rec().mergeReceipt)
})

// Chronos #1 [medium/regression]: use the runtime's credential-error contract, never its text.
test('missing model credentials give the operator a safe reason to retry', async t => {
  const { gh, engine, rec, cycle } = fixture(t)
  engine.runSession = async () => { throw Object.assign(new Error('fixture-secret'), { code: 'CHRONOS_MODEL_CREDENTIAL_UNAVAILABLE' }) }
  await cycle()
  assert.equal(rec().phase, 'failed')
  assert.match(rec().reviewFailure, /凭据|认证|鉴权/)
  const comment = gh.botComments(number).at(-1).body
  assert.ok(comment.includes(rec().reviewFailure)); assert.match(comment, /本机/); assert.doesNotMatch(comment, /fixture-secret|\/retry/)
})

test('a busy original session has an actionable retry reason without leaking private exceptions', async t => {
  const { engine, action, rec, cycle } = fixture(t); await cycle()
  engine.runSession = async () => { throw Object.assign(new Error('fixture-secret'), { code: 'CHRONOS_SESSION_IN_USE' }) }
  await action('retry'); await engine.queue.onIdle()
  assert.equal(rec().phase, 'failed'); assert.equal(rec().reviewFailure, '原议题会话仍被占用，请先释放原会话再重试。')
})

for (const [method, label] of [['prepareWorktree', /工作树准备/], ['runSession', /会话执行/]]) {
  test(`${method} failure gives stage-specific guidance without private details`, async t => {
    const { engine, gh, rec, cycle } = fixture(t)
    const target = method === 'runSession' ? engine : engine.git
    target[method] = async () => { throw new Error('fixture-secret') }
    await cycle()
    assert.equal(rec().phase, 'failed')
    assert.match(rec().reviewFailure, label)
    const comment = gh.botComments(number).at(-1).body
    assert.ok(comment.includes(rec().reviewFailure))
    assert.doesNotMatch(comment, /fixture-secret/)
  })
}

test('private exception details never become reviewFailure', async t => {
  const { engine, action, rec, cycle } = fixture(t); await cycle()
  engine.git.withMergeCandidate = async () => { throw Object.assign(new Error('fixture-secret'), { status: 409 }) }
  await assert.rejects(action('approve')); assert.ok(rec().reviewFailure); assert.doesNotMatch(rec().reviewFailure, /fixture-secret/)
  engine.runSession = async () => { throw new Error('fixture-secret') }
  await action('retry'); await engine.queue.onIdle(); assert.equal(rec().phase, 'failed'); assert.ok(rec().reviewFailure); assert.doesNotMatch(rec().reviewFailure, /fixture-secret/)
})

test('retrying one failed issue resumes its recorded session instead of starting a new one', async t => {
  const { engine, action, rec, repo, cycle } = fixture(t)
  const base = engine.runSession, sessions = []
  engine.runSession = async ({ sessionId, onSessionId }) => {
    sessions.push(sessionId); onSessionId?.('fixture-session')
    throw Object.assign(new Error('fixture offline'), { code: 'CHRONOS_MODEL_CREDENTIAL_UNAVAILABLE' })
  }
  await cycle()
  assert.equal(rec().phase, 'failed'); assert.equal(rec().sessionId, 'fixture-session'); assert.ok(rec().worktree)
  engine.runSession = async opts => { sessions.push(opts.sessionId); return base(opts) }
  assert.deepEqual(await action('retry'), { ok: true, action: 'retry', number })
  await engine.queue.onIdle()
  assert.deepEqual(sessions, ['', 'fixture-session'], 'the retry continues the recorded session, not a new one')
  assert.equal(rec().phase, 'awaiting-approval'); assert.equal(rec().attempt, 2)
  assert.equal(rec().sessionId, 'fixture-session')
  await engine.stop()
})
