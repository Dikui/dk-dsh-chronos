// medium/spec — real linked worktrees + CLI fixture + route, no model/network/GUI.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Chronos } from '../lib/chronos.js'
import { normalizeConfig } from '../lib/config.js'
import { Git } from '../lib/git.js'
import { JobQueue } from '../lib/queue.js'
import { registerReviews } from '../lib/reviews.js'
import { runSession, runTests } from '../lib/session.js'
import { StateStore } from '../lib/state.js'
import { FakeGitHub } from './fixtures/fake-github.mjs'

test('two issue worktrees share only the parent workspace panel; an ordinary session can approve the exact fix', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-card-flow-')))
  process.env.DSH_HOME = join(root, 'dsh-home') // this test file runs in an isolated Node process
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const remote = join(root, 'remote.git'), path = join(root, 'repo')
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=local', '-c', 'user.email=local@test.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git(root, 'init', '-q', '--bare', '-b', 'main', remote); git(root, 'clone', '-q', remote, path)
  writeFileSync(join(path, 'note'), 'baseline'); git(path, 'add', 'note'); git(path, 'commit', '-qm', 'init'); git(path, 'push', '-q', 'origin', 'HEAD:main')
  writeFileSync(join(path, 'note'), 'my pending work'); const pendingDiff = git(path, 'diff')
  const config = normalizeConfig({ storageDir: join(root, 'store'), startFrom: 'all-open', dshCommand: fileURLToPath(new URL('./fixtures/fake-dsh.mjs', import.meta.url)), repos: [{ repo: 'me/proj', path, mergeMode: 'direct', modelSelection: { provider: 'fixture', model: 'fixture-chat' } }] })
  config.executionMode = 'legacy'
  const gh = new FakeGitHub(); gh.getRepo = async () => ({ owner: gh.owner, clone_url: remote })
  const state = new StateStore(config.storageDir)
  const resumed = [], note = '这次只把 parser 的修复合入；renderer 留给我再看。'
  const c = new Chronos({ config, state, github: gh, git: new Git(), queue: new JobQueue(), runTests,
    runSession: opts => runSession({ ...opts, env: { ...process.env, FAKE_DSH_OWNER_INSTRUCTION: note },
      preflightResume: (id, cwd) => { const rec = state.getIssue('me/proj', 2); assert.equal(id, rec.sessionId); assert.equal(cwd, rec.worktree); resumed.push(id) } }) })
  gh.openIssue(2, { title: '[fix] parser', author: 'contributor' }); gh.openIssue(3, { title: '[fix] renderer', author: 'contributor' }); await c.pollAll(); await c.queue.onIdle()
  const a = state.getIssue('me/proj', 2), b = state.getIssue('me/proj', 3)
  for (const rec of [a, b]) { assert.equal(rec.workspacePath, path); assert.equal(rec.sessionBackend, 'cli'); assert.equal(rec.phase, 'awaiting-approval'); assert.notEqual(rec.worktree, path) }
  assert.notEqual(a.sessionId, b.sessionId); assert.notEqual(a.worktree, b.worktree)
  const peer = { principal: { kind: 'owner' } }; let route
  const web = { connection: { browserPeer: peer, allowsRemoteAuthorities: false, admit: () => ({ peer }) }, webServer: { host: '127.0.0.1', protocol: 'http:', port: 80 },
    workspaceRegistry: { list: () => [{ path, sessionIds: ['normal'] }] }, on: (_, handler) => { route = handler } }
  registerReviews({ fiber: { entry: { options: { config: { repos: config.repos } } } }, inject: (_, mount) => mount(web) }, config, () => c)
  async function request(body) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ sessionId: 'normal', ...body }))]), { method: 'POST', url: '/api/dk-dsh-chronos/reviews', socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost', 'content-type': 'application/json', 'x-dk-chronos': '1' } })
    let status, out; await route(req, { writeHead: s => { status = s }, end: buf => { out = JSON.parse(buf) } }, assert.fail); assert.equal(status, 200, JSON.stringify(out)); return out
  }
  const initial = await request({ action: 'list' }); assert.deepEqual(initial.pending.map(r => r.number), [3, 2]); assert.deepEqual(initial.merged, [])
  // Chronos #1: the process-level model check reaches the owner’s issue card, not just the runner log.
  for (const row of initial.pending) {
    assert.deepEqual(row.requestedModel, config.repos[0].modelSelection)
    assert.deepEqual(row.confirmedModel, row.requestedModel)
  }
  const { number, repo, revision } = initial.pending[1]; assert.equal(initial.pending[1].canInstruct, true)
  assert.deepEqual(await request({ action: 'instruction', number, repo, revision, note }), {ok:true, action:'instruction', number})
  await c.queue.onIdle(); assert.deepEqual(resumed, [a.sessionId])
  const after = await request({ action: 'list' }); assert.deepEqual(after.pending.map(r => r.number), [3]); assert.equal(after.merged.length, 1)
  assert.equal(after.merged[0].sha, git(remote, 'rev-parse', 'main')); assert.equal(after.merged[0].trigger, 'manual'); assert.equal(after.merged[0].actor, 'local'); assert.equal(git(path, 'diff'), pendingDiff)
})
