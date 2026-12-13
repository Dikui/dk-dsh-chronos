import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { registerAnalysisWorkspace } from '../lib/analysis-workspace.js'
import { registerReviews } from '../lib/reviews.js'
import { StateStore } from '../lib/state.js'
import { buildIssuePage } from '../lib/status.js'

const repo = 'team/app', number = 3, revision = '11111111-1111-4111-8111-111111111111'
const nextRevision = '99999999-9999-4999-8999-999999999999'
const scope = { repo, number, revision }

function fixture(t, managementAccess) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-analysis-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repoPath = join(root, 'checkout')
  const worktreeRoot = join(root, 'trees')
  const worktree = join(worktreeRoot, 'team__app', `issue-${number}`)
  mkdirSync(repoPath, { recursive: true })
  mkdirSync(worktree, { recursive: true })
  writeFileSync(join(worktree, '.git'), 'gitdir: ../checkout/.git/worktrees/issue-3\n')

  const configured = { repo, owner: 'team', name: 'app', path: repoPath, baseBranch: 'main', remote: 'origin', mergeMode: 'pr', enabled: true }
  const config = { storageDir: root, worktreeRoot, githubApiUrl: 'https://api.github.com', repos: [configured] }
  const state = new StateStore(root)
  state.putIssue(repo, number, {
    revision,
    workspacePath: repoPath,
    worktree,
    phase: 'failed',
    attentionKind: 'blocked',
    title: 'Fix flaky parser',
    branch: 'fix/issue-3',
    reviewFailure: 'Tests failed in isolated check',
    solverStash: { ref: 'stash@{0}', sha: 'a'.repeat(40), at: '2026-12-01T00:00:00Z' },
    reviewTarget: { repo, number, checkout: repoPath, dir: worktree, branch: 'fix/issue-3', baseBranch: 'main', remote: 'origin', mergeMode: 'pr' },
  })

  let handler, watcher = { engine: { state, stopped: false, queue: { active: [], pending: [] }, pstackHostBackend: { hasActive: () => false } } }
  let isSessionWorking = () => false
  const workspaces = new Map(), createCalls = []
  let createError = null
  const workspaceRegistry = {
    async create(dir, title) {
      createCalls.push({ dir, title })
      if (createError) throw createError
      if (!workspaces.has(dir)) workspaces.set(dir, { id: `ws-${workspaces.size + 1}`, path: dir, title })
      return workspaces.get(dir)
    },
    list: () => [{ path: repoPath, sessionIds: ['ordinary'] }],
  }
  const peer = { principal: { kind: 'owner' } }
  const web = {
    connection: { browserPeer: peer, admit: () => ({ peer }), allowsRemoteAuthorities: false },
    'connection.authentication': {},
    webServer: { host: '127.0.0.1', port: 4500, protocol: 'http:' },
    configEditor: {},
    workspaceRegistry,
    on(event, fn) { assert.equal(event, 'connection/request'); handler = fn },
  }
  const entry = { options: { config: { repos: [{ ...configured }], ...(managementAccess !== undefined && { managementAccess }) } } }
  registerAnalysisWorkspace(
    { fiber: { entry }, inject: (deps, mount) => { assert.ok(deps.every(key => web[key])); mount(web) } },
    () => ({ config, watcher, isSessionWorking }),
  )

  async function post(body = scope, headers = {}, address = '127.0.0.1') {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', url: '/api/dk-dsh-chronos/analysis-workspace',
      socket: { remoteAddress: address },
      headers: { host: '127.0.0.1:4500', 'content-type': 'application/json', 'x-dk-chronos': '1', ...headers },
    })
    const result = {}
    await handler(req, { writeHead(status, h) { result.status = status; result.headers = h }, end(raw) { result.data = JSON.parse(raw) } }, assert.fail)
    return result
  }

  return {
    root, repoPath, worktreeRoot, worktree, configured, config, state, web, entry,
    createCalls, workspaces,
    setCreateError: err => { createError = err },
    setWatcher: value => { watcher = value },
    setSessionWorking: fn => { isSessionWorking = fn },
    post,
  }
}

test('owner admission: local denies remote/forwarded/origin/header; network admits owner and still denies untrusted headers', async t => {
  const f = fixture(t, 'network')
  f.web.webServer.host = '192.0.2.1'
  const remote = { host: 'chronos.internal:4500', origin: 'http://chronos.internal:4500' }
  const ok = await f.post(undefined, remote, '192.0.2.10')
  assert.equal(ok.status, 200)
  for (const headers of [{ forwarded: 'for=192.0.2.10' }, { origin: 'http://other.invalid' }, { 'x-dk-chronos': '' }]) {
    assert.equal((await f.post(undefined, { ...remote, ...headers }, '192.0.2.10')).status, 403)
  }
  const local = fixture(t)
  assert.equal((await local.post(undefined, remote, '192.0.2.10')).status, 403)
  for (const headers of [{ origin: 'http://other.invalid' }, { 'x-forwarded-for': '127.0.0.1' }, { 'x-dk-chronos': '' }]) {
    assert.equal((await local.post(scope, headers)).status, 403)
  }
})

test('field validation, unknown repo/issue, and stale revision return 400/404/409', async t => {
  const f = fixture(t)
  for (const [body, status] of [
    [{ ...scope, extra: true }, 400],
    [{ repo, number: 0, revision }, 400],
    [{ repo, number, revision: 'bad' }, 400],
    [{ ...scope, repo: 'team/other' }, 404],
    [{ ...scope, number: 99 }, 404],
    [{ ...scope, revision: nextRevision }, 409],
  ]) {
    assert.equal((await f.post(body)).status, status)
  }
  assert.equal(f.createCalls.length, 0)
})

test('non-held, active, remoteCandidate, and invalid worktree records are rejected with 409', async t => {
  const f = fixture(t)

  // Active via queue
  f.setWatcher({ engine: { state: f.state, stopped: false, queue: { active: [`${repo}#${number}`], pending: [] } } })
  assert.equal((await f.post()).status, 409)

  // Active via isSessionWorking
  f.setWatcher({ engine: { state: f.state, stopped: false, queue: { active: [], pending: [] } } })
  f.setSessionWorking(() => true)
  assert.equal((await f.post()).status, 409)
  f.setSessionWorking(() => false)

  // Active via pstackHostBackend
  f.setWatcher({ engine: { state: f.state, stopped: false, queue: { active: [], pending: [] }, pstackHostBackend: { hasActive: id => id === revision } } })
  assert.equal((await f.post()).status, 409)
  f.setWatcher({ engine: { state: f.state, stopped: false, queue: { active: [], pending: [] }, pstackHostBackend: { hasActive: () => false } } })

  // Queued / done / major / remoteCandidate
  for (const patch of [
    { phase: 'queued', attentionKind: undefined },
    { phase: 'done', attentionKind: undefined },
    { phase: 'awaiting-approval', attentionKind: 'major' },
    { phase: 'awaiting-approval', attentionKind: 'policy', review: { remoteCandidate: true } },
  ]) {
    f.state.putIssue(repo, number, patch)
    assert.equal((await f.post()).status, 409)
  }

  // Restore held state, break worktree (.git as directory, missing, symlink)
  f.state.putIssue(repo, number, { phase: 'failed', attentionKind: 'blocked', review: null })
  rmSync(join(f.worktree, '.git'))
  mkdirSync(join(f.worktree, '.git'))
  assert.equal((await f.post()).status, 409)

  rmSync(f.worktree, { recursive: true, force: true })
  assert.equal((await f.post()).status, 409)

  const target = join(f.root, 'real-tree')
  mkdirSync(target, { recursive: true })
  writeFileSync(join(target, '.git'), 'gitdir: ...')
  symlinkSync(target, f.worktree)
  assert.equal((await f.post()).status, 409)
  assert.equal(f.createCalls.length, 0)
})

test('blocked and policy holds idempotently create/reuse workspace, return distinct prompts, and never leak worktree path', async t => {
  const f = fixture(t)
  const first = await f.post()
  assert.equal(first.status, 200)
  assert.equal(first.headers['cache-control'], 'no-store')
  assert.deepEqual(f.createCalls, [{ dir: f.worktree, title: 'team/app #3' }])
  assert.equal(first.data.workspaceId, 'ws-1')
  assert.doesNotMatch(JSON.stringify(first.data), new RegExp(f.worktree.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(first.data.prompt, /Read-only rule: analyze only/)
  assert.match(first.data.prompt, /blocked \/ failed/)
  assert.match(first.data.prompt, /stash@\{0\}/)
  assert.match(first.data.prompt, /Tests failed in isolated check/)

  // Repeat call reuses the same workspaceId idempotently
  const second = await f.post()
  assert.equal(second.status, 200)
  assert.equal(second.data.workspaceId, 'ws-1')

  // Policy hold uses policy template
  f.state.putIssue(repo, number, {
    phase: 'awaiting-approval',
    attentionKind: 'policy',
    solverStash: null,
    reviewFailure: '',
    reasons: ['Sensitive path scripts/release requires review'],
    review: { branch: 'fix/issue-3', baseBranch: 'main', headSha: 'b'.repeat(40) },
  })
  const policyRes = await f.post()
  assert.equal(policyRes.status, 200)
  assert.equal(policyRes.data.workspaceId, 'ws-1')
  assert.match(policyRes.data.prompt, /policy hold/)
  assert.match(policyRes.data.prompt, /Read-only rule: analyze only/)
  assert.match(policyRes.data.prompt, /Sensitive path scripts\/release/)
  assert.doesNotMatch(policyRes.data.prompt, /stash@\{0\}/)
})

test('workspaceRegistry.create failure returns 503 without leaking host paths', async t => {
  const f = fixture(t)
  f.setCreateError(new Error(`failed at ${f.worktree}`))
  const res = await f.post()
  assert.equal(res.status, 503)
  assert.doesNotMatch(JSON.stringify(res.data), new RegExp(f.root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
})

test('status and reviews projections expose canAnalyzeWorktree safely without leaking worktree path', async t => {
  const f = fixture(t)
  let reviewHandler
  const reviewsWeb = {
    connection: f.web.connection,
    'connection.authentication': f.web['connection.authentication'],
    webServer: f.web.webServer,
    workspaceRegistry: f.web.workspaceRegistry,
    on(event, fn) { if (event === 'connection/request') reviewHandler = fn },
  }
  registerReviews(
    { fiber: { entry: f.entry }, inject: (deps, mount) => { assert.ok(deps.every(k => reviewsWeb[k])); mount(reviewsWeb) } },
    f.config,
    () => ({ phase: 'running', engine: { state: f.state, stopped: false, queue: { active: [], pending: [] } } }),
    () => false,
  )

  const readReviews = async () => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ action: 'list', sessionId: 'ordinary' }))]), {
      method: 'POST', url: '/api/dk-dsh-chronos/reviews',
      socket: { remoteAddress: '127.0.0.1' },
      headers: { host: '127.0.0.1:4500', 'content-type': 'application/json', 'x-dk-chronos': '1' },
    })
    const res = {}
    await reviewHandler(req, { writeHead(status) { res.status = status }, end(raw) { res.data = JSON.parse(raw) } }, assert.fail)
    return res
  }

  const page = buildIssuePage({ config: f.config, watcher: { engine: { state: f.state, stopped: false, queue: { active: [], pending: [] } } }, isSessionWorking: () => false },
    repo, 1, ['awaiting-approval', 'needs-decision', 'failed'], [repo], 'held', null)
  assert.equal(page.records[0].canAnalyzeWorktree, true)
  assert.doesNotMatch(JSON.stringify(page), new RegExp(f.worktree.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))

  const rev = await readReviews()
  assert.equal(rev.status, 200)
  assert.equal(rev.data.pending[0].canAnalyzeWorktree, true)
  assert.doesNotMatch(JSON.stringify(rev.data), new RegExp(f.worktree.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))

  // Major or missing worktree hides flag
  f.state.putIssue(repo, number, { phase: 'awaiting-approval', attentionKind: 'major' })
  const revMajor = await readReviews()
  assert.equal(revMajor.data.pending[0].canAnalyzeWorktree, undefined)

  f.state.putIssue(repo, number, { phase: 'failed', attentionKind: 'blocked' })
  rmSync(f.worktree, { recursive: true, force: true })
  const pageMissing = buildIssuePage({ config: f.config, watcher: { engine: { state: f.state, stopped: false, queue: { active: [], pending: [] } } }, isSessionWorking: () => false },
    repo, 1, ['awaiting-approval', 'needs-decision', 'failed'], [repo], 'held', null)
  assert.equal(pageMissing.records[0].canAnalyzeWorktree, undefined)
})
