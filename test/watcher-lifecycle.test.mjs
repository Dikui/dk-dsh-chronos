import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from 'node:test'
import { Chronos } from '../lib/chronos.js'
import { normalizeConfig } from '../lib/config.js'
import { JobQueue } from '../lib/queue.js'
import { StateStore } from '../lib/state.js'
import { registerWatcher } from '../lib/watcher-lifecycle.js'
import { FakeGitHub } from './fixtures/fake-github.mjs'

// Source: sidebar repository management — config edits replace a live watcher.
function gate() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}
const logger = { info() {}, warn() {}, error: assert.fail }
const config = (storageDir) => { const c = normalizeConfig({ storageDir, repos: [{ repo: 'me/proj', path: '/fake/proj', modelSelection: { provider: 'fixture', model: 'fixture-chat' } }] }); c.executionMode = 'legacy'; return c }
async function until(check, turns = 20) {
  for (let i = 0; i < turns; i++) { if (check()) return; await nextTurn() }
  assert.fail('condition did not settle')
}

// Fake Cordis effect scope and watcher; no network or profile writes.
test('[small/spec] config reload reports handover until the previous watcher drains, skipping superseded configs', async () => {
  const finished = gate(), startLast = gate(), active = []
  const c = config('/fake/store')
  function install(name) {
    let dispose
    const status = registerWatcher({ effect: fn => { dispose = fn() } }, c, logger, async () => {
      active.push(name)
      return { start: () => name === 'last' ? startLast.promise : undefined, stop: () => finished.promise }
    })
    return { dispose, status }
  }
  function expectStatus(watcher, phase, waitingForPrevious) {
    const snapshot = watcher.status()
    assert.deepEqual([snapshot.phase, snapshot.waitingForPrevious === true], [phase, waitingForPrevious])
  }
  const first = install('first')
  expectStatus(first, 'starting', false)
  await nextTurn()
  first.dispose()
  const superseded = install('superseded')
  expectStatus(superseded, 'starting', true)
  superseded.dispose()
  expectStatus(superseded, 'stopped', false)
  const last = install('last')
  await nextTurn(); await nextTurn()
  assert.deepEqual(active, ['first'])
  expectStatus(last, 'starting', true)
  finished.resolve()
  await until(() => active.length === 2)
  expectStatus(last, 'starting', false)
  assert.deepEqual(active, ['first', 'last'])
  startLast.resolve()
  await until(() => last.status().phase === 'running')
  expectStatus(last, 'running', false)
  last.dispose()
  expectStatus(last, 'stopped', false)
})

test('[small/spec] an explicitly requested unsupported host backend fails before reading credentials', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-host-refusal-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const c = { ...config(dir), sessionBackend: 'host', get githubToken() { assert.fail('accessed credentials before checking host isolation') } }
  const errors = []; let dispose
  const watcher = registerWatcher({ effect: fn => { dispose = fn() } }, c, { info: assert.fail, error: text => errors.push(text) })
  await nextTurn()
  const failed = watcher()
  assert.equal(failed.phase, 'error')
  assert.equal(failed.engine, undefined)
  assert.match(failed.error, /host Session unavailable/i)
  assert.match(failed.error, /移除 sessionBackend: host.*任务执行模式/)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /host Session unavailable/i)
  dispose()
  assert.equal(watcher().phase, 'stopped')
})

// Chronos #1: the fake GitHub stands in for the network; an unconfigured repo must keep its cursor.
test('[small/regression] a legacy repository does not poll or advance its cursor while another repository is active', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-legacy-repo-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const c = normalizeConfig({ storageDir: dir, repos: [
    { repo: 'me/legacy', path: '/fake/legacy', enabled: true }, config(dir).repos[0],
  ] })
  c.executionMode = 'legacy'
  const state = new StateStore(dir), github = new FakeGitHub(), checked = []
  state.setCursor('me/legacy', { issuesSince: '2025-01-01' })
  github.listIssues = async repo => { checked.push(repo); return [] }
  const watcher = new Chronos({ config: c, state, github, queue: new JobQueue(), logger })
  await watcher.pollAll()
  assert.deepEqual(checked, ['me/proj']); assert.equal(state.repo('me/legacy').issuesSince, '2025-01-01')
})

test('[small/regression] stopping during startup never schedules another poll', async (t) => {
  const fetched = gate(), release = gate()
  const github = new FakeGitHub()
  github.getRepo = async () => { fetched.resolve(); await release.promise; return { owner: github.owner } }
  const c = new Chronos({ config: config('/fake/store'), github, queue: new JobQueue(), logger })
  const interval = t.mock.method(globalThis, 'setInterval', () => { throw new Error('disposed watcher scheduled a poll') })
  const started = c.start()
  await fetched.promise
  const draining = c.stop()
  release.resolve()
  await Promise.all([started, draining])
  assert.equal(interval.mock.callCount(), 0)
})

test('[medium/regression] GitHub approvals cannot gain authority on config reload or restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-config-reload-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const c = config(dir)
  const repo = c.repos[0], github = new FakeGitHub(), finishJob = gate()
  const makeWatcher = () => new Chronos({ config: c, github, state: new StateStore(c.storageDir), queue: new JobQueue(), logger })
  const before = makeWatcher()
  before.state.setCursor(repo.repo, { startedAt: '2025-01-01', commentsSince: '2025-01-01' })
  const review = before.state.putIssue(repo.repo, 12, { phase: 'awaiting-approval', worktree: '/fake/worktree' })
  github.userComment(12, 'me', '/approve')
  github.userComment(12, 'me', 'later, unrelated comment')
  before.queue.push('another-issue', () => finishJob.promise)
  await before.pollAll()
  const stopped = before.stop()
  finishJob.resolve()
  await stopped

  const after = makeWatcher()
  github.openIssue(12, { title: 'demo' })
  await after.pollAll()
  await after.queue.onIdle()
  await after.pollAll()
  await after.queue.onIdle()
  assert.deepEqual(after.state.getIssue(repo.repo, 12), review)
  assert.equal(github.botComments(12).length, 0)
  await after.stop()
})
